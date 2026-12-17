// Joining a match that has already started: node tests/match-join-gating.test.js
const assert = require("assert");
const manager = require("../matchmaker/matchmanager.js");

manager._setConfig({
    matchmaking: { AutoCreateMatches: true, DisableMatchMaking: false, ServerBuildPaths: { S7_0: "somewhere" } },
    gameServerIP: "127.0.0.1:7777",
    PORT: 5000
});
manager._reset();

const match = {
    id: "match1", key: "S7_0", state: "ready", external: false,
    address: "127.0.0.1", port: 7777, startedAt: Date.now(), lastBeat: Date.now(),
    humans: 0, players: 0, everReady: true
};

manager._setCurrent(match);

// a freshly handed-out session is joinable
manager.registerSession("session1", match);
assert.ok(manager.resolveSession("session1"), "session resolves for the client's session lookup");
assert.strictEqual(manager.isSessionJoinable("session1"), true);
assert.strictEqual(manager.sessionMatch("session1"), match);

// the first player joining keeps it joinable (lobby)
match.state = "lobby";
assert.strictEqual(manager.isSessionJoinable("session1"), true);

// filling / countdown / bus are all locked: no new players
for (const state of ["filling", "filled", "countdown", "bus", "closing", "closed"]) {
    match.state = state;
    assert.strictEqual(manager.isSessionJoinable("session1"), false, `${state} must not accept players`);
}

// the session still resolves while the match runs: players already in it are unaffected
assert.ok(manager.resolveSession("session1"), "an existing player's session still resolves");

// a stale heartbeat also makes it unjoinable even if the state looks open
match.state = "ready";
match.lastBeat = Date.now() - 120000;
assert.strictEqual(manager.isSessionJoinable("session1"), false, "stale server must not accept players");

// a session for a match the manager no longer owns must not be accepted
match.lastBeat = Date.now();
manager._setCurrent({ ...match, id: "match2" });
assert.strictEqual(manager.isSessionJoinable("session1"), false, "old match is no longer current");

manager.unregisterSession("session1");
assert.strictEqual(manager.isSessionJoinable("session1"), false);

console.log("match join gating: all checks passed");
