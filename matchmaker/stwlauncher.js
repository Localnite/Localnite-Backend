// Starts a Zone server (Project Reboot in Save the World mode) for the mission a player queues for, and stops it when it is no longer needed.
//
// A mission is a theater id + theater mission id (the missionGuid of /world/info). From the world data it has a tile, the tile a zone theme and
// a mission generator, and responses/Campaign/zoneLaunch.json (exported from the 7.30 paks) turns those into what the server needs:
//   zone theme        -> the map (BP_ZT_TheOutpost_PvE_01 -> Zone_Outpost_Stonewood) and its game mode when it has its own (BP_GameModeOutpost)
//   mission generator -> the primary FortMissionInfo (MissionGen_TheOutpost_PvE_01 -> MissionInfo_Outpost_PvE_01)
// The server gets them as -reboot.SaveTheWorld.Map/GameMode/Mission/Options (RebootConfig.h in Reboot) and sends the theater mission id and the
// launchId back in its heartbeats (matchmaker/stwsessions.js), which is how the search knows the server plays that mission.
//
// config.json matchmaking: LauncherPath, ServerBuildPaths.S7_30, HostUsername/HostPassword (shared with the Battle Royale matches) and
// StwServer.AutoStart:
//   Enabled          false = nothing is started, only servers started by hand are offered
//   ServerDll        the Reboot dll for Zone servers (absolute path; the one next to the launcher is the Battle Royale build)
//   ProtonTag        passed to the launcher as -proton-tag (empty = the launcher's default)
//   MaxServers       Zone servers this backend runs at once
//   BootSeconds      a server that has not registered after this long is stopped
//   EmptySeconds     a registered server nobody joined (or everybody left) is stopped after this long
//   DoneSeconds      a server whose mission is over (state closed) is stopped after this long, so its players are back in the menu first

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const log = require("../structs/log.js");
const world = require("../structs/stw/world.js");

const DEFAULTS = { Enabled: false, ServerDll: "", ProtonTag: "", MaxServers: 2, BootSeconds: 240, EmptySeconds: 300, DoneSeconds: 30 };
const SEASON = 7;

// launchId -> { launchId, mission, pid, proc, startedAt, sessionId, registeredAt, emptySince, doneSince, state }
const launches = new Map();
let timer = null;

function fullConfig() {
    try {
        return JSON.parse(fs.readFileSync(path.join(__dirname, "..", "Config", "config.json")).toString());
    } catch {
        return {};
    }
}

let autoOverride = null; // tests: replaces StwServer.AutoStart

function settings() {
    const mm = fullConfig().matchmaking || {};
    return { mm, auto: { ...DEFAULTS, ...(autoOverride || (mm.StwServer || {}).AutoStart || {}) } };
}

let launchTable = null;
function table() {
    if (!launchTable) launchTable = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "responses", "Campaign", "zoneLaunch.json")).toString());
    return launchTable;
}

const stripClass = p => String(p || "").split(".")[0];

// What a server needs to play a mission, or null when the world data does not have it (or the paks have no map for it).
function resolve(theaterId, theaterMissionId) {
    if (!theaterId || !theaterMissionId) return null;

    const w = world.getWorld({ headers: {} }, SEASON);
    const theater = w.theaters.find(t => t.uniqueId.toLowerCase() == theaterId.toLowerCase());
    const missions = w.missions.find(m => m.theaterId.toLowerCase() == theaterId.toLowerCase());
    const mission = missions && missions.availableMissions.find(m => m.missionGuid.toLowerCase() == theaterMissionId.toLowerCase());
    if (!theater || !mission) return null;

    const tile = theater.tiles[mission.tileIndex];
    const theme = tile && table().themes[stripClass(tile.zoneTheme)];
    const primary = table().generators[stripClass(mission.missionGenerator)];
    if (!theme || !primary) return null;

    return {
        theaterId: theater.uniqueId,
        theaterMissionId: mission.missionGuid,
        zoneTheme: tile.zoneTheme,
        map: theme.map,
        gameMode: theme.gameMode || "",
        mission: primary
    };
}

function sameMission(a, b) {
    return a && b && String(a).toLowerCase() == String(b).toLowerCase();
}

function killGroup(launch, signal) {
    try {
        process.kill(-launch.pid, signal);
    } catch {}
}

function stop(launch, why) {
    if (launch.state == "stopping" || launch.state == "gone") return;
    launch.state = "stopping";
    log.backend(`STW zone servers: stopping ${launch.launchId} (${launch.mission.map}): ${why}`);
    killGroup(launch, "SIGTERM");
    setTimeout(() => { if (launch.state != "gone") killGroup(launch, "SIGKILL"); }, 15000).unref();
}

// Starts a server for a resolved mission unless one is already starting for it. Returns the launch, or null when it can not.
function start(mission) {
    const { mm, auto } = settings();
    if (!auto.Enabled) return null;

    for (const launch of launches.values()) {
        if (launch.state == "starting" && sameMission(launch.mission.theaterMissionId, mission.theaterMissionId)) return launch;
    }

    const running = [...launches.values()].filter(l => l.state != "gone");
    if (running.length >= auto.MaxServers) {
        log.backend(`STW zone servers: ${running.length} already running (MaxServers ${auto.MaxServers}), not starting one for ${mission.map}`);
        return null;
    }

    const setup = require("../structs/setup.js");
    const host = setup.hostLogin();
    if (!host) setup.load().catch(() => {}); // set up after this process started: read it now, the next search finds it
    const launcher = mm.LauncherPath;
    const buildPath = (mm.ServerBuildPaths || {}).S7_30;
    const dlls = launcher && fs.existsSync(launcher) ? require("../structs/launcherdlls.js").find(path.dirname(launcher), mm, ["redirect"]) : {};
    const problem = !launcher || !fs.existsSync(launcher) ? `the launcher '${launcher}' does not exist`
        : !buildPath || !fs.existsSync(buildPath) ? `the build folder '${buildPath}' (ServerBuildPaths.S7_30) does not exist`
        : dlls.error ? dlls.error
        : !auto.ServerDll || !fs.existsSync(auto.ServerDll) ? `the Zone server dll '${auto.ServerDll}' (StwServer.AutoStart.ServerDll) does not exist`
        : !host ? "no Host account: finish the setup at /"
        : null;
    if (problem) {
        log.error(`STW zone servers: cannot start one: ${problem}`);
        return null;
    }

    const launchId = crypto.randomBytes(8).toString("hex");
    const logDir = path.join(__dirname, "..", "MatchLogs");
    fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, `zone-${new Date().toISOString().replace(/[:.]/g, "-")}-${launchId}.log`);
    const out = fs.openSync(logFile, "a");

    // The zone theme goes as its own setting, not as zoneThemeClass in the URL: with it in the URL the Zone asks the backend for the theater
    // information, a request the server has no permission to send ("Unable to find service permissions for server"), and the world manager
    // failed; Reboot writes it into the new world record instead (SaveTheWorld.ZoneTheme).
    const options = `worldId=?theaterId=${mission.theaterId}?theaterMissionId=${mission.theaterMissionId}?launchId=${launchId}`;
    const args = [
        ...(auto.ProtonTag ? ["-proton-tag", auto.ProtonTag] : []),
        "--buildpath", buildPath,
        "--dll", `./${dlls.redirect}`,
        "--inject-delay", "3000",
        "--helpers",
        "--server",
        "--server-dll", auto.ServerDll,
        "--email", host.email,
        "--password", host.password,
        "--",
        "-reboot.Bots.Enabled=false",
        "-reboot.SaveTheWorld.Enabled=true",
        "-reboot.SaveTheWorld.Replication=graph",
        `-reboot.SaveTheWorld.Map=${mission.map}`,
        ...(mission.gameMode ? [`-reboot.SaveTheWorld.GameMode=${mission.gameMode}`] : []),
        `-reboot.SaveTheWorld.Mission=${mission.mission}`,
        `-reboot.SaveTheWorld.ZoneTheme=${mission.zoneTheme}`,
        `-reboot.SaveTheWorld.Options=${options}`
    ];

    let proc;
    try {
        proc = spawn(launcher, args, { cwd: path.dirname(launcher), detached: true, stdio: ["ignore", out, out], env: process.env });
    } catch (err) {
        fs.closeSync(out);
        log.error(`STW zone servers: could not start the launcher: ${err.message}`);
        return null;
    }
    fs.closeSync(out);

    const launch = { launchId, mission, proc, pid: proc.pid, startedAt: Date.now(), state: "starting", logFile };
    launches.set(launchId, launch);

    const gone = why => {
        if (launch.state == "gone") return;
        log.backend(`STW zone servers: ${launchId} (${mission.map}) is gone (${why})`);
        launch.state = "gone";
        killGroup(launch, "SIGTERM");
        launches.delete(launchId);
    };
    proc.on("error", err => gone(`launcher error: ${err.message}`));
    proc.on("exit", (code, signal) => gone(`launcher exited (${signal || code})`));
    proc.unref();

    log.backend(`STW zone servers: started ${launchId} for ${mission.map} (mission ${mission.mission.split(".").pop()}, theater mission ${mission.theaterMissionId}), pid ${proc.pid}, log ${logFile}`);
    ensureTimer();
    return launch;
}

// A heartbeat of a server this backend started (its launchId came back): the server's state drives when it is stopped.
function heartbeat(launchId, server) {
    const launch = launchId && launches.get(launchId);
    if (!launch) return;

    const now = Date.now();
    if (!launch.sessionId) {
        launch.sessionId = server.id;
        launch.registeredAt = now;
        log.backend(`STW zone servers: ${launchId} (${launch.mission.map}) registered as session ${server.id} after ${Math.round((now - launch.startedAt) / 1000)}s`);
    }
    if (launch.state == "starting") launch.state = "running";

    launch.emptySince = server.players > 0 ? null : (launch.emptySince || now);
    launch.doneSince = server.state == "closed" ? (launch.doneSince || now) : null;
}

function tick() {
    const { auto } = settings();
    const now = Date.now();

    for (const launch of launches.values()) {
        if (launch.state == "starting" && now - launch.startedAt > auto.BootSeconds * 1000) stop(launch, `did not register within ${auto.BootSeconds}s`);
        else if (launch.state == "running" && launch.doneSince && now - launch.doneSince > auto.DoneSeconds * 1000) stop(launch, "its mission is over");
        else if (launch.state == "running" && launch.emptySince && now - launch.emptySince > auto.EmptySeconds * 1000) stop(launch, `nobody in it for ${auto.EmptySeconds}s`);
    }

    if (launches.size == 0 && timer) {
        clearInterval(timer);
        timer = null;
    }
}

function ensureTimer() {
    if (timer) return;
    timer = setInterval(tick, 5000);
    timer.unref();
}

// the backend is going away: its servers go too
function stopAll() {
    for (const launch of launches.values()) stop(launch, "the backend is shutting down");
}

// the launchers are in their own process groups, so they would outlive the backend
process.on("exit", stopAll);

function enabled() {
    return settings().auto.Enabled;
}

function list() {
    return [...launches.values()].map(({ launchId, mission, pid, startedAt, state, sessionId, logFile }) =>
        ({ launchId, map: mission.map, mission: mission.mission, theaterMissionId: mission.theaterMissionId, pid, state, sessionId, startedAt: new Date(startedAt).toISOString(), logFile }));
}

module.exports = { resolve, start, heartbeat, stopAll, enabled, list, sameMission, setAutoStartForTests: value => { autoOverride = value; } };
