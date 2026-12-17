const crypto = require("crypto");
const fs = require("fs");
const log = require("../structs/log.js");
const launcher = require("./stwlauncher.js");

// Save the World finds its game the old way (OnlineSubsystemMcp's session search), not with the ticket and websocket Battle Royale uses:
//   POST /fortnite/api/matchmaking/session/matchMakingRequest   {criteria: [{type, key, value}], maxCurrentPlayers, buildUniqueId ...}
// answers a list of sessions. The client first looks for a session that already plays its mission (it sends no maxCurrentPlayers), and when
// that finds nothing for a few tries it asks for an empty server (maxCurrentPlayers 0, GAMEMODE_s FORTEMPTY). For each session it gets it
// connects to the server's reservation beacon (attributes.BEACONPORT_i), reserves for its party with the session id, waits until the server
// says it may proceed, joins the session and connects to serverAddress:serverPort.
//
// Sessions are the Zone servers that registered themselves (Reboot, ZoneMatchmaking.cpp): every 10 s each server POSTs
//   /fortnite/api/game/v2/stwserver/register  {sessionId, state: open|reserved|closed, port, beaconPort, maxPlayers, players, map}
// and gets its session id back. The server's reservation beacon only accepts that id. A server is offered while it is "open" (no party
// reserved yet, the mission not over) and has sent a heartbeat in the last StaleSeconds. config.json matchmaking.StwServer:
//   Enabled     false = no Save the World sessions at all
//   Address     the address clients connect to (the servers run next to the backend and register from 127.0.0.1; on a public host put
//               the public address here)
//   Region      REGION_s of the sessions
const DEFAULTS = { Enabled: true, Address: "127.0.0.1", Region: "EU" };
const StaleSeconds = 30;

// sessionId -> { id, port, beaconPort, maxPlayers, players, state, map, registered, lastSeen }
const servers = new Map();

function settings() {
    let cfg = {};

    try {
        cfg = JSON.parse(fs.readFileSync("./Config/config.json").toString()).matchmaking || {};
    } catch {}

    const address = require("../structs/network.js").publicIp();
    return { ...DEFAULTS, ...(cfg.StwServer || {}), ...(address && { Address: address }) };
}

function alive(server) {
    return Date.now() - server.lastSeen < StaleSeconds * 1000;
}

function prune() {
    for (const [id, server] of servers) {
        if (alive(server)) continue;
        servers.delete(id);
        log.backend(`STW matchmaking: server session ${id} (port ${server.port}) stopped sending heartbeats, removed`);
    }
}

// a Zone server's heartbeat; returns its session id (a new one on its first call or after the backend restarted)
function register(body) {
    prune();

    const port = Number(body.port), beaconPort = Number(body.beaconPort);
    if (!Number.isInteger(port) || !Number.isInteger(beaconPort)) return null;

    let server = typeof body.sessionId == "string" ? servers.get(body.sessionId.toUpperCase()) : null;

    // one session per game port: a restarted server on the same port replaces its old session
    if (!server) {
        for (const [id, old] of servers) if (old.port == port) servers.delete(id);

        const id = crypto.randomBytes(16).toString("hex").toUpperCase();
        // the AES key of the session's connections (beacon and game): the server gets it as hex in the register answer, the client as
        // base64 from /fortnite/api/game/v2/matchmaking/account/:accountId/session/:sessionId (key() below)
        server = { id, key: crypto.randomBytes(32), registered: new Date().toISOString() };
        servers.set(id, server);
        log.backend(`STW matchmaking: Zone server registered on port ${port} (beacon ${beaconPort}) as session ${id}`);
    }

    const state = ["open", "reserved", "closed"].includes(body.state) ? body.state : "open";
    if (server.state && server.state != state) log.backend(`STW matchmaking: session ${server.id} is now ${state}`);

    Object.assign(server, {
        port, beaconPort, state,
        maxPlayers: Number(body.maxPlayers) || 4,
        players: Number(body.players) || 0,
        map: String(body.map || ""),
        theaterId: String(body.theaterId || ""),
        theaterMissionId: String(body.theaterMissionId || ""),
        launchId: String(body.launchId || ""),
        lastSeen: Date.now()
    });

    launcher.heartbeat(server.launchId, server);
    for (const waiter of [...registerWaiters]) waiter();

    return server.id;
}

// called (once each) on every registration, for searches waiting for a server that is starting
const registerWaiters = new Set();

// the session's key as base64 (what the client decodes), or null when it is not a Zone session
function key(id) {
    const server = typeof id == "string" ? servers.get(id.toUpperCase()) : null;
    return server ? server.key.toString("base64") : null;
}

// the session's key as hex, for the register answer
function keyHex(id) {
    const server = typeof id == "string" ? servers.get(id.toUpperCase()) : null;
    return server ? server.key.toString("hex") : null;
}

function buildSession(cfg, server, buildUniqueId) {
    return {
        "id": server.id,
        "ownerId": "STW" + server.id.slice(3),
        "ownerName": "[DS]fortnite-stw-zone",
        "serverName": "[DS]fortnite-stw-zone",
        "serverAddress": cfg.Address,
        "serverPort": server.port,
        "maxPublicPlayers": server.maxPlayers,
        "openPublicPlayers": Math.max(0, server.maxPlayers - server.players),
        "maxPrivatePlayers": 0,
        "openPrivatePlayers": 0,
        "attributes": {
            "REGION_s": cfg.Region,
            "GAMEMODE_s": "FORTEMPTY",
            "ALLOWBROADCASTING_b": true,
            "tenant_s": "Fortnite",
            "TENANT_s": "Fortnite",
            "MATCHMAKINGPOOL_s": "Any",
            "HOTFIXVERSION_i": 0,
            "SESSIONKEY_s": server.id,
            "BEACONPORT_i": server.beaconPort
        },
        "publicPlayers": [],
        "privatePlayers": [],
        "totalPlayers": server.players,
        "allowJoinInProgress": true,
        "shouldAdvertise": true,
        "isDedicated": true,
        "usesStats": false,
        "allowInvites": false,
        "usesPresence": false,
        "allowJoinViaPresence": true,
        "allowJoinViaPresenceFriendsOnly": false,
        "buildUniqueId": String(buildUniqueId || "0"),
        "lastUpdated": new Date(server.lastSeen).toISOString(),
        "started": false
    };
}

// the empty server search is the only one that sends maxCurrentPlayers, as 0
function wantsEmptyServer(body) {
    return body && body.maxCurrentPlayers === 0;
}

// The mission a search asks for, or null. The 7.30 client names it in the search (its zone instance: FortZoneInstanceInfo as JSON, with
// theaterId and theaterMissionId); where exactly in the body is not confirmed yet, so the whole body is searched for those two keys, also when
// they sit escaped inside a string value.
function missionOf(body) {
    const text = JSON.stringify(body || {});
    const value = key => {
        const match = text.match(new RegExp(`${key}\\\\*"\\s*:\\s*\\\\*"([0-9A-Za-z-]+)`, "i"));
        return match ? match[1] : "";
    };
    const theaterId = value("theaterId"), theaterMissionId = value("theaterMissionId");
    return theaterId && theaterMissionId ? { theaterId, theaterMissionId } : null;
}

let loggedBodies = 0;
const WaitForServerSeconds = 150;

function openServers() {
    return [...servers.values()].filter(server => server.state == "open" && server.players < server.maxPlayers && alive(server));
}

// waits until a server for the mission registers (or the time is up); resolves with the open servers for it
function waitForMission(theaterMissionId, seconds) {
    return new Promise(resolve => {
        const done = () => {
            registerWaiters.delete(check);
            clearTimeout(timeout);
            resolve(openServers().filter(server => launcher.sameMission(server.theaterMissionId, theaterMissionId)));
        };
        const check = () => {
            if (openServers().some(server => launcher.sameMission(server.theaterMissionId, theaterMissionId))) done();
        };
        const timeout = setTimeout(done, seconds * 1000);
        registerWaiters.add(check);
    });
}

// The sessions answering a matchMakingRequest body: for the empty server search, the open Zone servers that play the mission asked for. When
// none does and the backend may start servers (StwServer.AutoStart), it starts one and holds the answer until that server registers (about
// 60-90 s), so the client's search finds it instead of giving up. A search that names no mission gets every open server (as before).
async function search(body) {
    const cfg = settings();
    if (!cfg.Enabled) return [];

    prune();
    const empty = wantsEmptyServer(body);
    const wanted = missionOf(body);
    const open = openServers();

    // until the exact place of the mission in the body is known, log a few bodies whole
    if (loggedBodies < 6) {
        loggedBodies++;
        log.backend(`STW matchmaking search body: ${JSON.stringify(body)}`);
    }
    log.backend(`STW matchmaking search (${empty ? "empty server" : "existing session"}${wanted ? `, theater mission ${wanted.theaterMissionId}` : ", no mission found in it"}): ${open.length} open Zone server(s) of ${servers.size}`);
    if (!empty) return [];

    const reply = list => list.map(server => buildSession(cfg, server, body && body.buildUniqueId));
    if (!wanted) return reply(open);

    const matching = open.filter(server => launcher.sameMission(server.theaterMissionId, wanted.theaterMissionId));
    if (matching.length || !launcher.enabled()) return reply(matching);

    const mission = launcher.resolve(wanted.theaterId, wanted.theaterMissionId);
    if (!mission) {
        log.backend(`STW matchmaking: theater mission ${wanted.theaterMissionId} is not in the world data (or has no map), no server started`);
        return [];
    }
    if (!launcher.start(mission)) return [];

    return reply(await waitForMission(wanted.theaterMissionId, WaitForServerSeconds));
}

// GET /session/:id for a session above (also once it is reserved: the party reading it is the one that reserved it)
function get(id, buildUniqueId) {
    const cfg = settings();
    const server = cfg.Enabled && typeof id == "string" ? servers.get(id.toUpperCase()) : null;

    return server && alive(server) ? buildSession(cfg, server, buildUniqueId) : null;
}

// for /internal or logs: what is registered
function list() {
    prune();
    return {
        servers: [...servers.values()].map(({ id, port, beaconPort, state, players, maxPlayers, map, theaterMissionId, launchId, registered, lastSeen }) =>
            ({ id, port, beaconPort, state, players, maxPlayers, map, theaterMissionId, launchId, registered, lastSeen: new Date(lastSeen).toISOString() })),
        launches: launcher.list()
    };
}

module.exports = { search, get, register, list, settings, key, keyHex };
