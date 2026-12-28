// Starts, watches and stops the game servers that matches are played on.
//
// The server (Project Reboot, started with -PROD_MATCH) does the match itself: waits for players, adds the bots, runs the bus countdown and closes
// when everybody has left. This module only
//   - starts it through the launcher when someone is looking for a match (and not before),
//   - hears from it (POST /internal/matches/:id/event, see routes/prodmatch.js) when it is ready, who is in and when it stops taking players,
//   - hands it to the players waiting in the matchmaker, and
//   - makes sure nothing is left running when a match is over.
//
// Several servers can run at once (MaxServers), each on its own UDP game port (-PORT) picked at random between GamePortMin and GamePortMax
// (7777 to 7888) from the ports nothing else uses. A player who looks for a match while every running server has already started one gets a new
// server; when MaxServers is reached they wait in the queue until a server is free.

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const dgram = require("dgram");
const crypto = require("crypto");
const os = require("os");

const log = require("../structs/log.js");
const { snowArgs } = require("./snow.js");
const athenaStats = require("../structs/athenaStats.js");
const modpaks = require("../structs/modpaks.js");

// the redirect dll and the server dll live next to the launcher
const DEFAULTS = {
    DisableMatchMaking: false,
    AutoCreateMatches: false,
    IdleServerSeconds: 180,
    InjectDelayMs: 100,        // 100 ms is verified reliable on S3/S5/S7; the old 3000 ms only delayed joinability
    ProtonTag: "",             // e.g. "GE-Proton11-12": pins the installed Proton so the launcher skips its GitHub "latest release" query
    PreWarmEnabled: true,      // keep one server starting/ready before the first player queues, so joinability (~50 s of boot) is not on the critical path
    PreWarmKey: "",            // build to warm, e.g. "S7_0"; empty = the first configured build (defaultKey)
    PreWarmDelaySeconds: 0,    // wait this long after backend start before warming (0 = immediately)
    PreWarmIdleTimeoutSeconds: 0, // 0 = keep the warm server up indefinitely (24/7); >0 = close it after this many idle seconds, then warm a new one
    JoinWindowSeconds: 15,
    BusPauseSeconds: 3.5,
    BusCountdownSeconds: 10,
    DrainGraceSeconds: 10,
    MatchEndGraceSeconds: 90,
    ServerStartTimeoutSeconds: 240,
    QueueTimeoutSeconds: 900,
    MaxServers: 4,             // game servers running at once (an idle one is stopped to make room for another build or playlist)
    GamePortMin: 7777,         // a server gets a random free UDP port from this range, passed as -PORT
    GamePortMax: 7888
};

const HEARTBEAT_STALE_MS = 45000;   // a server that has not been heard from this long is considered dead
const STOP_TERM_AFTER_MS = 4000;    // after the server said it is closing, the launcher gets asked to stop...
const STOP_KILL_AFTER_MS = 10000;   // ...and is killed if it has not
const MAX_FAILED_STARTS = 3;
const FAILED_START_PAUSE_MS = 30000;

let configOverride = null; // tests

let portCheck = udpFree;            // whether a UDP port is free; swappable by tests
let launch = spawn;                 // the process launcher; swappable by tests so no real game process is started
let managerStartedAt = 0;           // when start() ran, for PreWarmDelaySeconds

const matches = new Map();          // id -> a managed server (or the "external" stand-in for one started by hand, see spawnServer)
const waiters = new Set();
const sessions = new Map();         // sessionId -> { matchId, address, port, expires }
const tickets = new Map();          // matchmakingId -> what the ticket request told us
let timer = null;
let spawning = false;
let shuttingDown = false;
let failedStarts = 0;
let spawnPausedUntil = 0;
let handlersSet = false;

function fullConfig() {
    if (configOverride) return configOverride;

    return require("../structs/network.js").withEnv(JSON.parse(fs.readFileSync("./Config/config.json").toString()));
}

function settings() {
    return { ...DEFAULTS, ...(fullConfig().matchmaking || {}) };
}

function isEnabled() {
    const cfg = settings();

    return cfg.AutoCreateMatches === true && !cfg.DisableMatchMaking;
}

// address and port players are sent to
// this machine's IPv4 addresses, by network interface
function localAddresses() {
    return Object.entries(os.networkInterfaces()).flatMap(([name, list]) =>
        (list || []).filter(item => item.family == "IPv4" || item.family === 4).map(item => ({ name, address: item.address, internal: item.internal })));
}

// the address other devices on the network reach this machine at (not Docker's, a VM's or the loopback one)
const VIRTUAL_INTERFACE = /^(docker|virbr|br-|veth|vmnet|vboxnet|tun|tap|lo)/;

function lanAddress() {
    const found = localAddresses().find(item => !item.internal && !VIRTUAL_INTERFACE.test(item.name));
    return found ? found.address : "127.0.0.1";
}

let warnedAddress = null;

// Where players connect to: gameServerIP from the config ("address:port", the port defaults to 7777). "auto" means this machine's
// network address. A number address that this machine no longer has (the network gave it another one, for example after
// reconnecting to Wi-Fi) is replaced by the current one, since the server runs here: otherwise nobody could connect.
function gameAddress() {
    const cfg = fullConfig();
    let address = "127.0.0.1", port = 7777;

    try {
        const parts = String(cfg.gameServerIP).split(":");
        if (parts[0]) address = parts[0];
        const parsed = Number(parts[1]);
        if (parts[1] && Number.isInteger(parsed) && parsed > 0 && parsed < 65536) port = parsed;
    } catch {}

    if (address.toLowerCase() == "auto") {
        address = lanAddress();
    } else if (/^\d+\.\d+\.\d+\.\d+$/.test(address) && !address.startsWith("127.") && !localAddresses().some(item => item.address == address)) {
        const current = lanAddress();

        if (warnedAddress != address) {
            warnedAddress = address;
            log.error(`Matches: gameServerIP ${address} is not an address of this machine any more, sending players to ${current} instead. Set gameServerIP to "auto" or to the new address in Config/config.json.`);
        }

        address = current;
    }

    return { address, port };
}

// ---- which build a player needs ----

function buildKeys() {
    const paths = settings().ServerBuildPaths || {};

    return Object.keys(paths).filter(key => /^S\d+_\d+$/.test(key) && typeof paths[key] == "string" && paths[key].length > 0);
}

// "S<season>_<minor>": 7.00 -> S7_0, 7.40 -> S7_40. A build with no folder of its own uses another folder of the same season (a 7.01 client plays on the 7.00 server).
function resolveBuild(memory) {
    const keys = buildKeys();
    if (keys.length == 0) return null;

    const paths = settings().ServerBuildPaths;
    let key = null;

    if (memory && Number.isFinite(memory.season) && memory.season > 0) {
        const minor = Math.round((memory.build - memory.season) * 100);
        const exact = `S${memory.season}_${minor}`;

        if (keys.includes(exact)) key = exact;
        else {
            const sameSeason = keys.filter(k => k.startsWith(`S${memory.season}_`));
            sameSeason.sort((a, b) => Math.abs(Number(a.split("_")[1]) - minor) - Math.abs(Number(b.split("_")[1]) - minor));
            if (sameSeason.length > 0) key = sameSeason[0];
        }
    } else {
        // the client's version could not be read: fine if there is no choice
        const seasons = new Set(keys.map(k => k.split("_")[0]));
        if (seasons.size == 1) key = keys[0];
    }

    if (!key) return null;

    return { key, buildPath: paths[key] };
}

function defaultKey() {
    const keys = buildKeys().sort();

    return keys[0] || null;
}

// Which build to have warming when the manager is idle. An explicit PreWarmKey wins (if it is a real
// configured build); otherwise we warm the default build. Null means there is nothing to warm.
function preWarmKey(cfg) {
    const paths = cfg.ServerBuildPaths || {};

    if (cfg.PreWarmKey && paths[cfg.PreWarmKey] && /^S\d+_\d+$/.test(cfg.PreWarmKey)) return cfg.PreWarmKey;

    return defaultKey();
}

// ---- tickets ----

function recordTicket(matchmakingId, info) {
    tickets.set(matchmakingId, { ...info, time: Date.now() });

    for (const [id, ticket] of tickets) {
        if (Date.now() - ticket.time > 10 * 60 * 1000) tickets.delete(id);
    }
}

// the matchmaker connection carries the ticket in its headers
function ticketForRequest(req) {
    if (!req || !req.headers) return null;

    const haystack = [req.headers["authorization"], req.headers["sec-websocket-protocol"], req.url].filter(Boolean).join(" ");

    for (const [id, ticket] of tickets) {
        if (haystack.includes(id)) return ticket;
    }

    // not found there: the newest ticket from the last two minutes
    let newest = null;

    for (const ticket of tickets.values()) {
        if (Date.now() - ticket.time < 2 * 60 * 1000 && (!newest || ticket.time > newest.time)) newest = ticket;
    }

    return newest;
}

// ---- a server's state ----
// starting: launched, not heard from yet     ready: waiting for the first player      lobby: players are in, others may still join
// locked: bots added / match under way, no more players    closing: told us it is stopping    closed: gone

function joinable(match) {
    if (!match) return false;
    if (match.external) return match.state == "ready";

    return (match.state == "ready" || match.state == "lobby") && Date.now() - match.lastBeat < HEARTBEAT_STALE_MS;
}

function udpFree(port) {
    return new Promise(resolve => {
        const socket = dgram.createSocket("udp4");

        socket.once("error", () => {
            try { socket.close(); } catch {}
            resolve(false);
        });

        socket.bind(port, "0.0.0.0", () => socket.close(() => resolve(true)));
    });
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function killGroup(match, signal) {
    if (!match || !match.pid) return;

    try {
        process.kill(-match.pid, signal);
    } catch {}
}

function groupAlive(match) {
    try {
        process.kill(-match.pid, 0);
        return true;
    } catch {
        return false;
    }
}

function pruneLogs(dir) {
    try {
        const files = fs.readdirSync(dir).filter(f => f.startsWith("match-")).map(f => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);

        for (const old of files.slice(20)) fs.unlinkSync(path.join(dir, old.f));
    } catch {}
}

function failAllWaiters(reason) {
    for (const waiter of [...waiters]) {
        waiters.delete(waiter);
        waiter.reject(new Error(reason));
    }
}

// Servers of one build share its reboot.ini; RebootArgs (config.json, matchmaking) are extra game arguments for every server this backend starts, e.g.
// ["-reboot.Bots.Count=20", "-reboot.SaveTheWorld.Enabled=false"] (see RebootConfig.h in Reboot for the settings).
// The playlist a player picked in the lobby, as the server gets it. null = the server's default playlist, which pre-warmed servers play too.
// A modded playlist (structs/modpaks.js) comes with rules: { name, playlist (its path), startBus, bots, ... }, marked modded: true.
// Any other playlist is passed by name ({ name }), and the server finds it among the game's playlists (-PROD_PLAYLIST in prodopts.h).
const DEFAULT_PLAYLIST = "playlist_defaultsolo";

function choosePlaylist(name) {
    // only plain names: the value ends up on the server's command line
    if (typeof name != "string" || !/^[A-Za-z0-9_]{1,100}$/.test(name)) return null;
    if (name.toLowerCase() == DEFAULT_PLAYLIST) return null;

    const modded = modpaks.findPlaylist(name);

    return modded ? { ...modded, modded: true } : { name };
}

// A playlist's rules replace some of the match settings: no bus = the bus countdown never comes (and without a bus there is no storm),
// no bots = the match counts as full with 1 player. Each setting may only appear once on the command line (the server reads the first
// one), so these replace the defaults.
const NEVER_SECONDS = 1000000000; // about 31 years

// A development playlist (see structs/modpaks.js) is used by one modder who restarts it often: the join window is short (nobody else comes, and
// without bots there is nothing to wait for) and the server waits much longer for its player, because a modded game loads slowly.
const DEVELOPMENT_JOIN_WINDOW_SECONDS = 2;
const DEVELOPMENT_IDLE_SECONDS = 3600;

function matchSettings(cfg, playlist) {
    if (!playlist || !playlist.development) return cfg;

    return {
        ...cfg,
        JoinWindowSeconds: Math.min(Number(cfg.JoinWindowSeconds) || DEVELOPMENT_JOIN_WINDOW_SECONDS, DEVELOPMENT_JOIN_WINDOW_SECONDS),
        IdleServerSeconds: Number(cfg.IdleServerSeconds) === 0 ? 0 : Math.max(Number(cfg.IdleServerSeconds) || 0, DEVELOPMENT_IDLE_SECONDS) // 0 = never, as configured
    };
}

function playlistArgs(cfg, playlist) {
    const development = !!(playlist && playlist.development);
    const busPause = playlist && (playlist.startBus === false || development) ? NEVER_SECONDS : cfg.BusPauseSeconds;
    const args = [`-PROD_BUS_PAUSE=${busPause}`];

    if (playlist) {
        args.push(`-PROD_PLAYLIST=${playlist.playlist || playlist.name}`);
        if (playlist.bots === false || development) args.push("-PROD_FILL=1");
    }

    return args;
}

// the servers that are not gone
function liveMatches() {
    return [...matches.values()].filter(match => match.state != "closed");
}

// A server that takes players now or will once it has started
function open(match) {
    if (match.external) return match.state == "ready";

    return match.state == "starting" || match.state == "ready" || match.state == "lobby";
}

// A random port of the range that none of our servers has and nothing else listens on. A port that is in use is skipped and another one tried.
async function allocatePort(cfg) {
    const min = Math.max(1024, Math.min(65535, Math.floor(Number(cfg.GamePortMin)) || 7777));
    const max = Math.max(min, Math.min(65535, Math.floor(Number(cfg.GamePortMax)) || 7888));
    const ours = new Set(liveMatches().map(match => match.port));
    const candidates = [];

    for (let port = min; port <= max; port++) {
        if (!ours.has(port)) candidates.push(port);
    }

    while (candidates.length) {
        const index = Math.floor(Math.random() * candidates.length);
        const [port] = candidates.splice(index, 1);

        if (await portCheck(port)) return port;
    }

    return null;
}

// which playlist a server or waiter is for, in lower case: "" for the server's default one
function playlistOf(item) {
    return item && item.playlist ? item.playlist.name.toLowerCase() : "";
}

// whether a server suits a waiting player. A server started by hand plays whatever it plays, so it suits everybody of its build
function suits(match, waiter) {
    if (waiter.key && match.key != waiter.key) return false;

    return match.external || playlistOf(match) == playlistOf(waiter);
}

function describe(item) {
    return item.playlist ? `${item.key} (${item.playlist.name})` : item.key;
}

function rebootArgs(cfg) {
    return Array.isArray(cfg.RebootArgs) ? cfg.RebootArgs.filter(arg => typeof arg == "string" && arg.startsWith("-")) : [];
}

async function spawnServer(key, opts) {
    if (spawning || shuttingDown) return;

    spawning = true;

    try {
        if (Date.now() < spawnPausedUntil) return;

        const playlist = (opts && opts.playlist) || null;
        const cfg = matchSettings(settings(), playlist);
        const preWarm = !!(opts && opts.preWarm);
        const paths = cfg.ServerBuildPaths || {};
        const buildPath = paths[key];
        const launcher = cfg.LauncherPath;
        const host = await require("../structs/setup.js").hostLoginFresh();
        const dlls = launcher && fs.existsSync(launcher) ? require("../structs/launcherdlls.js").find(path.dirname(launcher), cfg) : {};
        const problem = !launcher || !fs.existsSync(launcher) ? `the launcher '${launcher}' does not exist`
            : !buildPath || !fs.existsSync(buildPath) ? `the build folder '${buildPath}' for ${key} does not exist`
            : dlls.error ? dlls.error
            : !host ? "no Host account: finish the setup at /"
            : null;

        if (problem) {
            log.error(`Matches: cannot start a server: ${problem}`);
            failAllWaiters("server_not_configured");
            spawnPausedUntil = Date.now() + FAILED_START_PAUSE_MS;
            return;
        }

        const { address, port: configuredPort } = gameAddress();

        if (liveMatches().filter(match => !match.external).length >= cfg.MaxServers) return;

        // somebody holds the configured game port and it is not one of our servers, most likely a server started by hand: send the players there
        if (!liveMatches().some(match => match.port == configuredPort) && !await portCheck(configuredPort)) {
            log.backend(`Matches: UDP port ${configuredPort} is in use and it is not ours, assuming a server started by hand`);
            matches.set("external", { id: "external", external: true, key, state: "ready", address, port: configuredPort, startedAt: Date.now(), lastBeat: Date.now() });
            return;
        }

        const port = await allocatePort(cfg);
        if (shuttingDown) return;

        if (!port) {
            log.error(`Matches: no free UDP port between ${cfg.GamePortMin} and ${cfg.GamePortMax} for a new server`);
            spawnPausedUntil = Date.now() + 5000;
            return;
        }

        const id = crypto.randomBytes(8).toString("hex");
        const token = crypto.randomBytes(16).toString("hex");
        const callback = `http://127.0.0.1:${fullConfig().PORT || 5000}/internal/matches/${id}/event`;
        const logDir = path.join(__dirname, "..", "MatchLogs");

        fs.mkdirSync(logDir, { recursive: true });
        pruneLogs(logDir);

        const logFile = path.join(logDir, `match-${new Date().toISOString().replace(/[:.]/g, "-")}-${id}.log`);
        const out = fs.openSync(logFile, "a");

        // a slow or missing database must not hold a server back
        const connected = require("mongoose").connection.readyState == 1;
        const snowList = !connected ? snowArgs(cfg) : await Promise.race([require("../structs/snowsettings.js").args(), sleep(2000).then(() => snowArgs(cfg))]).catch(() => snowArgs(cfg));
        const seasonalArgs = require("mongoose").connection.readyState != 1 ? [] : await Promise.race([require("../structs/timelineevents.js").serverArgsFor(key), sleep(2000).then(() => [])]).catch(() => []);

        const args = [
            "--buildpath", buildPath,
            "--dll", `./${dlls.redirect}`,
            "--inject-delay", String(Math.max(100, Math.min(3000, Number(cfg.InjectDelayMs) || 100))),
            ...(cfg.ProtonTag ? ["--proton-tag", String(cfg.ProtonTag)] : []),
            "--helpers",
            "--server",
            "--server-dll", `./${dlls.server}`,
            "--email", host.email,
            "--password", host.password,
            "--",
            `-PORT=${port}`,
            "-PROD_MATCH",
            `-PROD_MATCH_ID=${id}`,
            `-PROD_CALLBACK=${callback}`,
            `-PROD_TOKEN=${token}`,
            `-PROD_JOIN_WINDOW=${cfg.JoinWindowSeconds}`,
            ...playlistArgs(cfg, playlist),
            `-PROD_COUNTDOWN=${cfg.BusCountdownSeconds}`,
            `-PROD_DRAIN_GRACE=${cfg.DrainGraceSeconds}`,
            `-PROD_END_GRACE=${cfg.MatchEndGraceSeconds}`,
            `-PROD_IDLE_TIMEOUT=${preWarm ? cfg.PreWarmIdleTimeoutSeconds : cfg.IdleServerSeconds}`, // warm servers stay up indefinitely by default (0); on-demand ones close if their player leaves before joining
            ...snowList,                                    // holiday snow by date (settings in the database, structs/snowsettings.js)
            ...seasonalArgs,                                // seasonal events active now for this build (admin panel, e.g. -ADAMANTIUM_WINTERFEST)
            ...rebootArgs(cfg)
        ];

        let proc;

        try {
            proc = launch(launcher, args, { cwd: path.dirname(launcher), detached: true, stdio: ["ignore", out, out], env: process.env });
        } catch (err) {
            log.error(`Matches: could not start the launcher: ${err.message}`);
            fs.closeSync(out);
            noteFailedStart();
            return;
        }

        fs.closeSync(out);

        const match = { id, token, key, playlist, state: "starting", proc, pid: proc.pid, address, port, startedAt: Date.now(), lastBeat: Date.now(), humans: 0, players: 0, logFile, everReady: false };
        matches.set(id, match);

        proc.on("error", err => {
            log.error(`Matches: the launcher failed: ${err.message}`);
            onExit(match, `launcher error: ${err.message}`);
        });

        proc.on("exit", (code, signal) => onExit(match, `launcher exited (${signal || code})`));
        proc.unref();

        log.backend(`Matches: started ${preWarm ? "pre-warmed " : ""}server ${id} for ${describe(match)} on port ${port} (pid ${proc.pid}), log: ${logFile}`);
    } finally {
        spawning = false;
    }
}

function noteFailedStart() {
    if (++failedStarts >= MAX_FAILED_STARTS) {
        log.error(`Matches: ${failedStarts} servers in a row failed to start, pausing for ${FAILED_START_PAUSE_MS / 1000}s`);
        spawnPausedUntil = Date.now() + FAILED_START_PAUSE_MS;
        failedStarts = 0;
        failAllWaiters("server_failed");
    }
}

// the launcher process is gone (or we gave up on it): whatever it left behind goes too
function onExit(match, why) {
    if (match.state == "closed") return;

    const wasUseful = match.everReady;
    match.state = "closed";
    log.backend(`Matches: server ${match.id} is gone (${why})`);

    killGroup(match, "SIGTERM");

    setTimeout(() => {
        if (groupAlive(match)) killGroup(match, "SIGKILL");
    }, 5000).unref();

    if (matches.get(match.id) === match) matches.delete(match.id);

    for (const [sessionId, session] of sessions) {
        if (session.matchId == match.id) sessions.delete(sessionId);
    }

    if (!wasUseful && Date.now() - match.startedAt < 120000) noteFailedStart();

    setImmediate(pump);
}

function stopServer(match, why) {
    if (!match || match.state == "closed") return;

    log.backend(`Matches: stopping server ${match.id}: ${why}`);
    match.state = "closing";
    match.closingAt = match.closingAt || Date.now();
    killGroup(match, "SIGTERM");
}

// ---- the queue ----

function request(ticket) {
    const waiter = { ticket, key: (ticket && ticket.key) || defaultKey(), playlist: (ticket && ticket.playlist) || null, created: Date.now() };

    const promise = new Promise((resolve, reject) => {
        waiter.resolve = resolve;
        waiter.reject = reject;
    });

    promise.catch(() => {}); // whoever waits handles it; a waiter nobody listens to any more must not bring the process down
    waiters.add(waiter);
    setImmediate(pump);

    return {
        promise,
        cancel() {
            waiters.delete(waiter);
        }
    };
}

function pump() {
    if (shuttingDown || !isEnabled()) return;

    // players go to a server that takes them: one that already has players first, so matches fill up
    for (const waiter of [...waiters]) {
        const server = liveMatches().filter(match => joinable(match) && suits(match, waiter)).sort((a, b) => (b.humans || 0) - (a.humans || 0))[0];
        if (!server) continue;

        waiters.delete(waiter);
        waiter.resolve(server);
    }

    if (spawning || Date.now() < spawnPausedUntil) return;

    const cfg = settings();
    const live = liveMatches();
    const startServer = (key, preWarm, playlist) => spawnServer(key, { preWarm, playlist }).then(() => setImmediate(pump), err => log.error(`Matches: ${err && err.stack || err}`));

    // somebody waits for a server that nobody is starting: start one
    const wanted = [...waiters].find(waiter => !live.some(match => open(match) && suits(match, waiter)));

    if (wanted) {
        if (live.filter(match => !match.external).length >= cfg.MaxServers) {
            // no room: an idle server for another build or playlist than anybody wants makes way
            const idle = live.find(match => !match.external && match.state == "ready" && match.humans == 0 && ![...waiters].some(waiter => suits(match, waiter)));

            if (idle) stopServer(idle, `another build or playlist (${describe(wanted)}) is wanted`);
            return;
        }

        startServer(wanted.key || defaultKey(), false, wanted.playlist);
        return;
    }

    if (waiters.size) return;

    // nobody is waiting: keep a server warming so the next player does not pay the ~50 s boot cost.
    // PreWarmDelaySeconds keeps the manager from doing this before it has finished coming up.
    if (cfg.PreWarmEnabled !== true || Date.now() < spawnPausedUntil || (Date.now() - managerStartedAt) < Number(cfg.PreWarmDelaySeconds || 0) * 1000) return;

    const key = preWarmKey(cfg);

    if (key && !live.some(match => open(match) && (match.external || match.key == key)) && live.filter(match => !match.external).length < cfg.MaxServers) {
        const idle = Number(cfg.PreWarmIdleTimeoutSeconds) || 0;

        log.backend(`Matches: pre-warming a server for ${key}${idle > 0 ? ` (idle timeout ${idle}s)` : " (no idle timeout)"}`);
        startServer(key, true);
    }
}

function registerSession(sessionId, match) {
    sessions.set(sessionId, { matchId: match.id, address: match.address, port: match.port, expires: Date.now() + 2 * 60 * 60 * 1000, match });
}

function resolveSession(sessionId) {
    const session = sessions.get(sessionId);

    return session && session.expires > Date.now() ? { address: session.address, port: session.port } : null;
}

// A match can start in the seconds between handing a player a session and the client connecting.
// Keep the match object on the session so both the websocket handshake and the session lookup can
// check that it is still taking players before letting anybody in.
function sessionMatch(sessionId) {
    const session = sessions.get(sessionId);

    if (!session || session.expires <= Date.now()) return null;
    return session.match || null;
}

function isSessionJoinable(sessionId) {
    const match = sessionMatch(sessionId);

    if (!match) return false;

    // The match must still be the one the manager owns, and still in its join window.
    return matches.get(match.id) === match && joinable(match);
}

function unregisterSession(sessionId) {
    sessions.delete(sessionId);
}

// ---- what the server tells us ----

const STATE_OF_REPORTED = {
    waiting: "ready", join_window: "lobby", filling: "locked", bus_pause: "locked", countdown: "locked", in_match: "locked", closing: "closing"
};

function handleEvent(matchId, token, body) {
    const match = matches.get(String(matchId));
    if (!match || match.external || match.state == "closed") return { status: 410, body: { error: "unknown match" } };
    const given = Buffer.from(typeof token == "string" ? token : ""), expected = Buffer.from(match.token);
    if (given.length != expected.length || !crypto.timingSafeEqual(given, expected)) return { status: 403, body: { error: "bad token" } };

    match.lastBeat = Date.now();
    if (Number.isFinite(body.humans)) match.humans = body.humans;
    if (Number.isFinite(body.players)) match.players = body.players;
    if (match.state == "closing") return { status: 200, body: { ok: true } }; // nothing changes anymore

    const before = match.state;
    const event = String(body.event || "");
    let progress = null;

    switch (event) {
        // challenge progress from what the players did (Reboot questStats.h): applied to their profiles in the background. The route waits
        // for what moved and sends it back, so the server can show it to the player in the match.
        case "stats":
            progress = athenaStats.applyReport(body, 7).catch(err => {
                log.error(`Challenges: could not apply a stats report: ${err.message}`);
                return [];
            });
            break;

        case "ready":
        case "window_cancelled":
            match.state = "ready";
            match.everReady = true;
            failedStarts = 0;
            break;

        case "first_join":
        case "joined":
            match.state = "lobby";
            break;

        case "filling":
        case "filled":
        case "countdown":
        case "bus":
            match.state = "locked";
            break;

        case "closing":
            match.state = "closing";
            match.closingAt = Date.now();
            break;

        case "heartbeat": {
            // a report we missed is made up for by the state the server says it is in; it only ever moves forward (or between ready and lobby)
            const reported = STATE_OF_REPORTED[body.state];
            const rank = { starting: 0, ready: 1, lobby: 1, locked: 2, closing: 3 };

            if (reported && (rank[reported] > rank[match.state] || (rank[reported] == 1 && rank[match.state] == 1))) {
                if (match.state == "starting") {
                    match.everReady = true;
                    failedStarts = 0;
                }

                match.state = reported;
                if (reported == "closing") match.closingAt = Date.now();
            }

            break;
        }

        default:
            break;
    }

    if (match.state != before) log.backend(`Matches: server ${match.id}: ${before} -> ${match.state} (${event}, ${match.humans} connected)`);

    setImmediate(pump);

    return progress ? { status: 200, body: { ok: true }, progress } : { status: 200, body: { ok: true } };
}

// ---- upkeep ----

async function upkeep() {
    if (shuttingDown) return;

    const now = Date.now();
    const cfg = settings();

    // players who waited too long
    for (const waiter of [...waiters]) {
        if (now - waiter.created > cfg.QueueTimeoutSeconds * 1000) {
            waiters.delete(waiter);
            waiter.reject(new Error("queue_timeout"));
        }
    }

    for (const [sessionId, session] of sessions) {
        if (session.expires <= now) sessions.delete(sessionId);
    }

    for (const [id, ticket] of tickets) {
        if (now - ticket.time > 10 * 60 * 1000) tickets.delete(id);
    }

    for (const match of [...matches.values()]) {
        if (match.external) {
            // the server somebody started by hand went away: from now on we can start our own
            if (now - match.lastBeat > 5000) {
                match.lastBeat = now;

                if (await portCheck(match.port)) {
                    log.backend("Matches: the server that was started by hand is gone");
                    if (matches.get(match.id) === match) matches.delete(match.id);
                }
            }
        } else if (match.state != "closed") {
            if (match.state == "starting" && now - match.startedAt > cfg.ServerStartTimeoutSeconds * 1000) {
                log.error(`Matches: server ${match.id} did not become ready in ${cfg.ServerStartTimeoutSeconds}s`);
                stopServer(match, "it never became ready");
                setTimeout(() => onExit(match, "start timeout"), STOP_TERM_AFTER_MS).unref();
            } else if (match.state != "starting" && match.state != "closing" && now - match.lastBeat > HEARTBEAT_STALE_MS) {
                log.error(`Matches: server ${match.id} stopped answering`);
                stopServer(match, "no heartbeat");
                setTimeout(() => onExit(match, "no heartbeat"), STOP_TERM_AFTER_MS).unref();
            } else if (match.state == "closing") {
                // it said it is closing; the launcher does not exit by itself when the game does
                const since = now - match.closingAt;

                if (since > STOP_TERM_AFTER_MS) killGroup(match, "SIGTERM");
                if (since > STOP_KILL_AFTER_MS) killGroup(match, "SIGKILL");
                if (since > STOP_KILL_AFTER_MS + 2000) onExit(match, "closed");
            }
        }
    }

    pump();
}

function start() {
    if (timer) return;

    managerStartedAt = Date.now();

    timer = setInterval(() => upkeep().catch(err => log.error(`Matches: ${err && err.stack || err}`)), 1000);
    timer.unref();

    if (!handlersSet) {
        handlersSet = true;
        process.once("exit", () => shutdown());
        process.once("SIGINT", () => { shutdown(); process.exit(0); });
        process.once("SIGTERM", () => { shutdown(); process.exit(0); });
    }

    if (isEnabled()) {
        const cfg = settings();
        const warming = cfg.PreWarmEnabled === true;

        log.backend(`Matches: automatic matches are on, servers start ${warming ? "ahead of the first player (pre-warm)" : "when somebody queues"} (builds: ${buildKeys().join(", ") || "none"})`);
        pump(); // warm immediately instead of waiting for the first upkeep tick
    }
}

// the backend is going away: take the servers with it (the ones with players in them would stop on their own once these leave, but without a backend
// nobody can join them anyway)
function shutdown() {
    if (shuttingDown) return;

    shuttingDown = true;

    if (timer) {
        clearInterval(timer);
        timer = null;
    }

    for (const match of matches.values()) {
        if (!match.external && match.state != "closed") killGroup(match, "SIGTERM");
    }

    failAllWaiters("shutdown");
}

function serverStatus(match) {
    return { id: match.id, key: match.key, playlist: playlistOf(match) || null, state: match.state, external: !!match.external, port: match.port, humans: match.humans, players: match.players, pid: match.pid, ageSeconds: Math.round((Date.now() - match.startedAt) / 1000), log: match.logFile };
}

function getStatus() {
    const servers = liveMatches();

    return {
        enabled: isEnabled(),
        waiting: waiters.size,
        sessions: sessions.size,
        server: servers[0] ? serverStatus(servers[0]) : null, // the first one, for callers that expect a single server
        servers: servers.map(serverStatus)
    };
}

module.exports = {
    isEnabled, resolveBuild, choosePlaylist, gameAddress, recordTicket, ticketForRequest, request, registerSession, resolveSession, sessionMatch, isSessionJoinable, unregisterSession, handleEvent, getStatus, start, shutdown,
    // for tests
    _setConfig(config) { configOverride = config; },
    _reset() {
        if (timer) { clearInterval(timer); timer = null; }
        matches.clear(); waiters.clear(); sessions.clear(); tickets.clear(); spawning = false; shuttingDown = false; failedStarts = 0; spawnPausedUntil = 0; managerStartedAt = 0;
    },
    _upkeep: upkeep,
    _pump: pump,
    _current() { const live = liveMatches(); return live.length ? live[live.length - 1] : null; },
    _servers() { return liveMatches(); },
    _setCurrent(match) { matches.clear(); if (match) matches.set(match.id, match); },
    _setPortCheck(fn) { portCheck = typeof fn == "function" ? fn : udpFree; },
    _preWarmKey: preWarmKey,
    _playlistArgs: playlistArgs,
    _matchSettings: matchSettings,
    _suits: suits,
    _setLauncher(fn) { launch = typeof fn == "function" ? fn : spawn; }
};
