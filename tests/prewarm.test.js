// Pre-warm: a server is started before the first player queues.
// Run: node tests/prewarm.test.js
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");
const manager = require("../matchmaker/matchmanager.js");
require("../structs/setup.js").setHostForTests({ email: "host", password: "pw" });

// A fake launcher dir so spawnServer clears its config/existence checks. launch() is stubbed, so no
// real game process is started and no UDP port is bound by the launcher.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prewarm-"));
const launcher = path.join(dir, "launcher");
fs.writeFileSync(launcher, "");
fs.writeFileSync(path.join(dir, "Tellurium.dll"), "");
fs.writeFileSync(path.join(dir, "Project Reboot 3.0.dll"), "");

const calls = [];
manager._setPortCheck(async () => true); // no real UDP ports are probed
manager._setLauncher((cmd, args) => {
    const proc = new EventEmitter();
    proc.pid = 424242;
    proc.unref = () => {};
    calls.push({ cmd, args, proc });
    return proc;
});

const cfg = (extra = {}) => ({
    matchmaking: {
        AutoCreateMatches: true, DisableMatchMaking: false,
        LauncherPath: launcher,
        ServerBuildPaths: { S3_5: dir, S7_0: dir },
        
        PreWarmEnabled: true, PreWarmKey: "", PreWarmDelaySeconds: 0, PreWarmIdleTimeoutSeconds: 0,
        JoinWindowSeconds: 15, BusPauseSeconds: 3.5, BusCountdownSeconds: 10,
        DrainGraceSeconds: 10, MatchEndGraceSeconds: 90, ServerStartTimeoutSeconds: 240,
        ...extra
    },
    gameServerIP: "127.0.0.1:47999",
    PORT: 5000
});

const tick = () => new Promise(r => setTimeout(r, 40));

async function main() {
    // key selection -----------------------------------------------------------
    manager._setConfig(cfg());
    const settings = cfg().matchmaking;
    assert.strictEqual(manager._preWarmKey(settings), "S3_5", "default is the first configured build");
    assert.strictEqual(manager._preWarmKey({ ...settings, PreWarmKey: "S7_0" }), "S7_0", "explicit PreWarmKey wins");
    assert.strictEqual(manager._preWarmKey({ ...settings, PreWarmKey: "S9_9" }), "S3_5", "unknown PreWarmKey falls back to default");
    manager._setConfig(cfg({ ServerBuildPaths: {} }));
    assert.strictEqual(manager._preWarmKey(cfg({ ServerBuildPaths: {} }).matchmaking), null, "no builds -> nothing to warm");
    manager._setConfig(cfg());

    // idle manager pre-warms the default build ---------------------------------
    manager._reset(); calls.length = 0; manager._setConfig(cfg());
    manager._pump();
    await tick();
    assert.strictEqual(calls.length, 1, "one server launched while idle");
    assert.ok(calls[0].args.includes("-PROD_MATCH"), "pre-warmed server runs in prod match mode");
    assert.strictEqual(calls[0].args.find(a => a.startsWith("-PROD_IDLE_TIMEOUT=")), "-PROD_IDLE_TIMEOUT=0", "warm server never times out by default");
    assert.strictEqual(manager.getStatus().server.key, "S3_5");

    // repeated pumps must not launch a second server ---------------------------
    manager._pump(); manager._pump(); manager._pump();
    await tick();
    assert.strictEqual(calls.length, 1, "no duplicate server while one is warming/running");

    // a real waiter wins over the pre-warm default -----------------------------
    manager._reset(); calls.length = 0; manager._setConfig(cfg());
    const waiter = manager.request({ key: "S7_0" });
    await tick();
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(manager.getStatus().server.key, "S7_0", "waiter's build takes priority over pre-warm");
    assert.strictEqual(calls[0].args.find(a => a.startsWith("-PROD_IDLE_TIMEOUT=")), "-PROD_IDLE_TIMEOUT=180", "on-demand server keeps the normal idle timeout");
    waiter.cancel();

    // explicit PreWarmKey ------------------------------------------------------
    manager._reset(); calls.length = 0; manager._setConfig(cfg({ PreWarmKey: "S7_0" }));
    manager._pump();
    await tick();
    assert.strictEqual(manager.getStatus().server.key, "S7_0");

    // a finite idle timeout is available as an option --------------------------
    manager._reset(); calls.length = 0; manager._setConfig(cfg({ PreWarmIdleTimeoutSeconds: 600 }));
    manager._pump();
    await tick();
    assert.strictEqual(calls[0].args.find(a => a.startsWith("-PROD_IDLE_TIMEOUT=")), "-PROD_IDLE_TIMEOUT=600", "a finite warm-server timeout can be set");

    // disabled -> no warm server ----------------------------------------------
    manager._reset(); calls.length = 0; manager._setConfig(cfg({ PreWarmEnabled: false }));
    manager._pump();
    await tick();
    assert.strictEqual(calls.length, 0, "no server launched when pre-warm is off");

    // a warmed server hands itself straight to the next waiter ----------------
    manager._reset(); calls.length = 0; manager._setConfig(cfg());
    manager._pump();
    await tick();
    const match = manager._current();
    manager.handleEvent(match.id, match.token, { event: "ready", humans: 0 });
    const joined = await Promise.race([
        manager.request({ key: "S3_5" }).promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error("waiter was not resolved by the warm server")), 500))
    ]);
    assert.strictEqual(joined, match, "waiter is handed the already-ready warm server");

    // when a warm server goes away with nobody waiting, a replacement is warmed right away --------
    manager._reset(); calls.length = 0; manager._setConfig(cfg());
    manager._pump();
    await tick();
    assert.strictEqual(calls.length, 1);
    calls[0].proc.emit("exit", 0, null); // onExit -> current = null -> pump -> pre-warm again
    await tick();
    assert.strictEqual(calls.length, 2, "a replacement warm server is started after the old one exits");

    // a delayed pump from the last spawn may still fire: disable warming first so teardown is quiet
    manager._setConfig(cfg({ PreWarmEnabled: false }));
    manager._reset();
    fs.rmSync(dir, { recursive: true, force: true });
    console.log("pre-warm: all checks passed");
}

main().catch(err => { console.error(err); process.exitCode = 1; });
