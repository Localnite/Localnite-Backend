// The Save the World session search answers: node tests/stw-matchmaking.test.js
const assert = require("assert");
const launcher = require("../matchmaker/stwlauncher.js");
const stw = require("../matchmaker/stwsessions.js");

launcher.setAutoStartForTests({ Enabled: false }); // never start a real server from a test

const empty = { maxCurrentPlayers: 0, buildUniqueId: "4834550", criteria: [{ type: "EQUAL", key: "GAMEMODE_s", value: "FORTEMPTY" }] };

(async () => {
    // no Zone server registered: nothing to offer
    assert.deepStrictEqual(await stw.search(empty), []);

    // a Zone server registers and keeps its session id over heartbeats
    const id = stw.register({ state: "open", port: 7777, beaconPort: 15000, maxPlayers: 4, players: 0, map: "Zone_Onboarding_FarmsteadFort" });
    assert.match(id, /^[0-9A-F]{32}$/);
    assert.strictEqual(stw.register({ sessionId: id, state: "open", port: 7777, beaconPort: 15000, maxPlayers: 4, players: 0 }), id);
    assert.strictEqual(stw.register({ port: "x", beaconPort: 15000 }), null);

    // the session key: 32 bytes, hex for the server and base64 for the client, the same bytes
    assert.match(stw.keyHex(id), /^[0-9a-f]{64}$/);
    assert.strictEqual(Buffer.from(stw.key(id.toLowerCase()), "base64").toString("hex"), stw.keyHex(id));
    assert.strictEqual(stw.key("nope"), null);

    // the search for a session that already plays the mission finds none, so the client goes on to ask for an empty server
    assert.deepStrictEqual(await stw.search({ criteria: [{ type: "EQUAL", key: "GAMEMODE_s", value: "FORTPVE" }] }), []);

    const found = await stw.search(empty);
    assert.strictEqual(found.length, 1);

    // every key the client's session parser needs
    for (const key of ["id", "ownerId", "ownerName", "serverName", "serverAddress", "serverPort", "maxPublicPlayers", "maxPrivatePlayers", "openPublicPlayers", "openPrivatePlayers",
        "shouldAdvertise", "allowJoinInProgress", "isDedicated", "usesStats", "allowInvites", "usesPresence", "allowJoinViaPresence", "allowJoinViaPresenceFriendsOnly",
        "buildUniqueId", "attributes", "publicPlayers", "privatePlayers"]) assert.ok(key in found[0], key);

    assert.strictEqual(found[0].id, id);
    assert.strictEqual(found[0].serverPort, 7777);
    assert.strictEqual(found[0].attributes.BEACONPORT_i, 15000);
    assert.strictEqual(found[0].buildUniqueId, "4834550");
    assert.strictEqual(found[0].attributes.GAMEMODE_s, "FORTEMPTY");
    assert.strictEqual(stw.get(id).serverPort, 7777);
    assert.strictEqual(stw.get(id.toLowerCase()).id, id);
    assert.strictEqual(stw.get("00000000000000000000000000000000"), null);

    // a reserved (or finished) server is not offered again, but its session still resolves for the party that reserved it
    stw.register({ sessionId: id, state: "reserved", port: 7777, beaconPort: 15000, maxPlayers: 4, players: 0 });
    assert.deepStrictEqual(await stw.search(empty), []);
    assert.strictEqual(stw.get(id).id, id);

    // a server restarted on the same port replaces its old session
    const id2 = stw.register({ state: "open", port: 7777, beaconPort: 15000, maxPlayers: 4, players: 0 });
    assert.notStrictEqual(id2, id);
    assert.strictEqual(stw.get(id), null);
    assert.strictEqual((await stw.search(empty)).length, 1);

    // a search that names a mission (its zone instance, also as an escaped JSON string) only gets the servers that play that mission
    const ssd1 = { theaterId: "33A2311D4AE64B361CCE27BC9F313C8B", theaterMissionId: "79856d10-4c4a-4b46-9ad4-fbc29597575c" };
    const ssd1Search = { ...empty, criteria: [...empty.criteria, { type: "EQUAL", key: "ZONEINSTANCEID_s", value: JSON.stringify({ worldId: "", ...ssd1, theaterMissionAlertId: "" }) }] };
    stw.register({ sessionId: id2, state: "open", port: 7777, beaconPort: 15000, maxPlayers: 4, players: 0, theaterId: "8633333E41A86F67F78EAEAF25BF4735", theaterMissionId: "b9c086b0-d157-446b-b52c-0648752201d3" });
    assert.deepStrictEqual(await stw.search(ssd1Search), []);   // the tutorial server is not offered for SSD 1
    const id3 = stw.register({ state: "open", port: 7778, beaconPort: 15001, maxPlayers: 4, players: 0, ...ssd1 });
    const ssdFound = await stw.search(ssd1Search);
    assert.deepStrictEqual(ssdFound.map(s => s.id), [id3]);

    // what a server needs to play a mission, from the world data and the paks: SSD 1 and the tutorial
    const plan = launcher.resolve(ssd1.theaterId, ssd1.theaterMissionId);
    assert.strictEqual(plan.map, "Zone_Outpost_Stonewood");
    assert.strictEqual(plan.gameMode, "/Game/Missions/Primary/Outpost/BP_GameModeOutpost.BP_GameModeOutpost_C");
    assert.strictEqual(plan.mission, "/Game/Missions/Primary/Outpost/MissionInfo_Outpost_PvE_01.MissionInfo_Outpost_PvE_01");
    assert.strictEqual(launcher.resolve("nope", "nope"), null);

    console.log("stw matchmaking ok");
})().catch(err => { console.error(err); process.exit(1); });
