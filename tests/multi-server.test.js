// Several game servers at once, each on its own random port of 7777-7888: node tests/multi-server.test.js
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");
const manager = require("../matchmaker/matchmanager.js");
require("../structs/setup.js").setHostForTests({ email: "host", password: "pw" });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "multi-"));
const launcher = path.join(dir, "launcher");
fs.writeFileSync(launcher, "");
fs.writeFileSync(path.join(dir, "Tellurium.dll"), "");
fs.writeFileSync(path.join(dir, "Project Reboot 3.0.dll"), "");

const calls = [];
manager._setLauncher((cmd, args) => {
    const proc = new EventEmitter();
    proc.pid = 500000 + calls.length;
    proc.unref = () => {};
    calls.push({ args, proc });
    return proc;
});

const cfg = (extra = {}) => ({
    matchmaking: {
        AutoCreateMatches: true, DisableMatchMaking: false, LauncherPath: launcher,
        ServerBuildPaths: { S7_0: dir }, 
        PreWarmEnabled: false, MaxServers: 3, ...extra
    },
    gameServerIP: "127.0.0.1:47999", PORT: 5000
});

const tick = () => new Promise(resolve => setTimeout(resolve, 60));
const portOf = call => Number(call.args.find(arg => arg.startsWith("-PORT=")).slice(6));
const ready = match => manager.handleEvent(match.id, match.token, { event: "ready", humans: 0 });
const lock = match => manager.handleEvent(match.id, match.token, { event: "countdown", humans: 5 });

async function main() {
    const busy = new Set();
    manager._setPortCheck(async port => !busy.has(port));
    manager._setConfig(cfg());
    manager._reset();

    // first player: a server on a port inside the range
    const first = manager.request({ key: "S7_0" });
    await tick();
    assert.strictEqual(calls.length, 1);
    assert.ok(portOf(calls[0]) >= 7777 && portOf(calls[0]) <= 7888, "port is inside 7777-7888");

    // the server is ready and takes the next player too: no second server
    const [one] = manager._servers();
    ready(one);
    const second = manager.request({ key: "S7_0" });
    await tick();
    assert.strictEqual(calls.length, 1, "a ready server takes more players");
    assert.strictEqual(await second.promise, one);
    assert.strictEqual(await first.promise, one);

    // the match starts: the next player gets a new server on another port
    lock(one);
    const third = manager.request({ key: "S7_0" });
    await tick();
    assert.strictEqual(calls.length, 2, "a locked server needs a second one");
    assert.notStrictEqual(portOf(calls[1]), portOf(calls[0]), "each server has its own port");

    // ports that are in use are skipped: only 7800 is free in the range
    manager._reset(); calls.length = 0;
    for (let port = 7777; port <= 7888; port++) if (port != 7800) busy.add(port);
    manager.request({ key: "S7_0" });
    await tick();
    assert.strictEqual(portOf(calls[0]), 7800, "the only free port is chosen");
    busy.clear();

    // nothing free: no server, the player keeps waiting
    manager._reset(); calls.length = 0;
    for (let port = 7777; port <= 7888; port++) busy.add(port);
    manager.request({ key: "S7_0" });
    await tick();
    assert.strictEqual(calls.length, 0, "no port, no server");
    busy.clear();

    // random: many servers never share a port, and a port of a running server is not given again
    manager._reset(); calls.length = 0; manager._setConfig(cfg({ MaxServers: 20 }));
    const seen = new Set();
    for (let i = 0; i < 12; i++) {
        manager.request({ key: "S7_0" });
        await tick();
        const [live] = manager._servers().slice(-1);
        lock(live); // so the next player needs a new one
    }
    for (const call of calls) seen.add(portOf(call));
    assert.strictEqual(calls.length, 12);
    assert.strictEqual(seen.size, 12, "no two servers share a port");

    // MaxServers: the fourth waits
    manager._reset(); calls.length = 0; manager._setConfig(cfg({ MaxServers: 2 }));
    for (let i = 0; i < 3; i++) {
        manager.request({ key: "S7_0" });
        await tick();
        const servers = manager._servers();
        lock(servers[servers.length - 1]);
    }
    assert.strictEqual(calls.length, 2, "MaxServers stops a third server");

    // a finished server frees its slot, and its events are only accepted for its own id
    const [firstServer] = manager._servers();
    assert.strictEqual(manager.handleEvent("nope", firstServer.token, { event: "ready" }).status, 410);
    calls[0].proc.emit("exit", 0, null);
    await tick();
    assert.strictEqual(calls.length, 3, "the waiting player gets a server once one has ended");

    manager._reset();
    manager._setPortCheck(null);
    fs.rmSync(dir, { recursive: true, force: true });
    console.log("multi server: all checks passed");
}

main().catch(err => { console.error(err); process.exitCode = 1; });
