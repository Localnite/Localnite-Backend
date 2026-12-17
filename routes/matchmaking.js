const express = require("express");
const app = express.Router();
const fs = require("fs");
const functions = require("../structs/functions.js");
const error = require("../structs/error.js");

const { verifyToken, verifyClient } = require("../tokenManager/tokenVerify.js");
const manager = require("../matchmaker/matchmanager.js");
const stwSessions = require("../matchmaker/stwsessions.js");
const log = require("../structs/log.js");

let buildUniqueId = {};

app.get("/fortnite/api/matchmaking/session/findPlayer/*", (req, res) => {
    res.status(200).end();
});

app.get("/fortnite/api/game/v2/matchmakingservice/ticket/player/*", verifyToken, (req, res) => {
    if (typeof req.query.bucketId != "string") return res.status(400).end();
    if (req.query.bucketId.split(":").length != 4) return res.status(400).end();
    if (req.user.matchmakingId == null) return res.status(400).end();

    buildUniqueId[req.user.accountId] = req.query.bucketId.split(":")[0];

    const config = require("../structs/network.js").withEnv(JSON.parse(fs.readFileSync("./Config/config.json").toString()));
     if (config.matchmaking.DisableMatchMaking){
        return error.createError(
                    "errors.com.epicgames.fortnite.playlist_unavailable",
                    "Matchmaking is currently disabled.", 
                    [], 2000, "invalid_client", 403, res
                );
    }
    if (manager.isEnabled()) {
        // matches are started by the backend: say so now if there is no server for this version, instead of leaving the player in the queue
        const memory = functions.GetVersionInfo(req);
        const build = manager.resolveBuild(memory);

        log.backend(`Matchmaking ticket from ${req.user.username}: ${req.headers["user-agent"] || "no user agent"} -> ${build ? build.key : "no server for this version"}`);

        if (!build) {
            return error.createError(
                "errors.com.epicgames.fortnite.playlist_unavailable",
                "There is no server for this version of the game.",
                [], 2000, "invalid_client", 403, res
            );
        }

        // bucketId = build:0:region:playlist (in lower case). The server is started with that playlist (see manager.choosePlaylist)
        const playlist = manager.choosePlaylist(req.query.bucketId.split(":")[3]);
        if (playlist) log.backend(`Matchmaking ticket from ${req.user.username} is for ${playlist.modded ? "the modded playlist " : ""}${playlist.name}`);

        manager.recordTicket(req.user.matchmakingId, { accountId: req.user.accountId, key: build.key, playlist, userAgent: req.headers["user-agent"] || "" });
    }

if (!config.matchmaking.DisableMatchMaking){
    res.json({
        "serviceUrl": `${require("../structs/network.js").wsScheme()}://${config.matchmakerIP}`,
        "ticketType": "mms-player",
        "payload": `${req.user.matchmakingId}`,
        "signature": "account"
    });
}
    res.end();
});

// The session's network encryption key (base64), asked for by the client before it connects. A Save the World Zone session has a real one
// (its server got the same key when it registered and both ends turn AES on, see matchmaker/stwsessions.js); everything else keeps "none".
app.get("/fortnite/api/game/v2/matchmaking/account/:accountId/session/:sessionId", (req, res) => {
    res.json({
        "accountId": req.params.accountId,
        "sessionId": req.params.sessionId,
        "key": stwSessions.key(req.params.sessionId) || "none"
    });
});

app.get("/fortnite/api/matchmaking/session/:sessionId", verifyToken, (req, res) => {
    const config = require("../structs/network.js").withEnv(JSON.parse(fs.readFileSync("./Config/config.json").toString()));
    console.log("/fortnite/api/matchmaking/session/:sessionId called")

    // the Save the World server's session
    const stw = stwSessions.get(req.params.sessionId, buildUniqueId[req.user.accountId]);
    if (stw) return res.json(stw);

    // gameServerIP from the config, checked against this machine's addresses (matchmaker/matchmanager.js)
    const configured = manager.gameAddress();
    let gameServerInfo = {
        serverAddress: configured.address,
        serverPort: configured.port
    }

    // a session made by the match manager says where its own server is
    const managed = manager.resolveSession(req.params.sessionId);
    // A managed match that has already started (filling, countdown, bus or later) must not
    // advertise free slots: a client that asks for this session after the fact is too late.
    const joinable = managed ? manager.isSessionJoinable(req.params.sessionId) : true;

    if (managed) {
        gameServerInfo.serverAddress = managed.address;
        gameServerInfo.serverPort = managed.port;
    }

    res.json({
        "id": req.params.sessionId,
        "ownerId": functions.MakeID().replace(/-/ig, "").toUpperCase(),
        "ownerName": "[DS]fortnite-liveeugcec1c2e30ubrcore0a-z8hj-1968",
        "serverName": "[DS]fortnite-liveeugcec1c2e30ubrcore0a-z8hj-1968",
        "serverAddress": gameServerInfo.serverAddress,
        "serverPort": gameServerInfo.serverPort,
        "maxPublicPlayers": 220,
        "openPublicPlayers": joinable ? 175 : 0,
        "maxPrivatePlayers": 0,
        "openPrivatePlayers": 0,
        "attributes": {
          "REGION_s": "EU",
          "GAMEMODE_s": "FORTATHENA",
          "ALLOWBROADCASTING_b": true,
          "SUBREGION_s": "GB",
          "DCID_s": "FORTNITE-LIVEEUGCEC1C2E30UBRCORE0A-14840880",
          "tenant_s": "Fortnite",
          "MATCHMAKINGPOOL_s": "Any",
          "STORMSHIELDDEFENSETYPE_i": 0,
          "HOTFIXVERSION_i": 0,
          "PLAYLISTNAME_s": ((manager.sessionMatch(req.params.sessionId) || {}).playlist || {}).name || "Playlist_DefaultSolo",
          "SESSIONKEY_s": functions.MakeID().replace(/-/ig, "").toUpperCase(),
          "TENANT_s": "Fortnite",
          "BEACONPORT_i": 15009
        },
        "publicPlayers": [],
        "privatePlayers": [],
        "totalPlayers": 45,
        "allowJoinInProgress": false,
        "shouldAdvertise": false,
        "isDedicated": false,
        "usesStats": false,
        "allowInvites": false,
        "usesPresence": false,
        "allowJoinViaPresence": true,
        "allowJoinViaPresenceFriendsOnly": false,
        "buildUniqueId": buildUniqueId[req.user.accountId] || "0",
        "lastUpdated": new Date().toISOString(),
        "started": !!managed && !joinable
      });
});

app.post("/fortnite/api/matchmaking/session/*/join", (req, res) => {
    res.status(204).end();
});

// Save the World searches for its game with this (matchmaker/stwsessions.js); Battle Royale uses the ticket route above
app.post("/fortnite/api/matchmaking/session/matchMakingRequest", async (req, res) => {
    // a search for a mission no server plays yet waits here while one starts (matchmaker/stwlauncher.js)
    res.json(await stwSessions.search(req.body));
});

module.exports = app;