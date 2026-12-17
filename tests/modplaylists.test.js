// Modded playlists (made with FortToolkit): finding their rules in mod paks (structs/modpaks.js) and starting a server for them
// (matchmaker/matchmanager.js). Uses made up paks in a temporary folder and a stubbed launcher: no game process is started.
// Run: node tests/modplaylists.test.js
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");
const modpaks = require("../structs/modpaks.js");
const manager = require("../matchmaker/matchmanager.js");
require("../structs/setup.js").setHostForTests({ email: "host", password: "pw" });

// ---- a pak the way FortToolkit writes it: every file is stored uncompressed, after a copy of its index entry
function string(text) {
    const data = Buffer.from(text + "\0", "latin1"), length = Buffer.alloc(4);
    length.writeInt32LE(data.length);
    return Buffer.concat([length, data]);
}

function entry(offset, size) {
    const out = Buffer.alloc(53);
    out.writeBigInt64LE(BigInt(offset), 0);
    out.writeBigInt64LE(BigInt(size), 8);
    out.writeBigInt64LE(BigInt(size), 16);
    return out; // no compression, zero sha1, not encrypted, block size 0
}

function makePak(files) {
    const parts = [], index = [string("../../../"), Buffer.alloc(4)];
    index[1].writeInt32LE(Object.keys(files).length);
    let offset = 0;

    for (const [name, text] of Object.entries(files)) {
        const data = Buffer.from(text, "utf8");
        parts.push(entry(0, data.length), data);
        index.push(string(name), entry(offset, data.length));
        offset += 53 + data.length;
    }

    const indexData = Buffer.concat(index), footer = Buffer.alloc(61);
    footer.writeUInt32LE(0x5A6F12E1, 17);
    footer.writeUInt32LE(7, 21);
    footer.writeBigInt64LE(BigInt(offset), 25);
    footer.writeBigInt64LE(BigInt(indexData.length), 33);
    return Buffer.concat([...parts, indexData, footer]);
}

const rules = (name, extra = {}) => JSON.stringify({
    playlist: `/Game/Athena/Playlists/${name}.${name}`, name, displayName: "Development", description: "No bus.",
    teamSize: 1, maxPlayers: 16, startBus: false, bots: false, ...extra
});

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "modplaylists-"));

// ---- which rules count
assert.throws(() => modpaks.toPlaylistRules("FortToolkit/Playlists/Playlist_Mod_A.json", rules("Playlist_Mod_B")), /does not describe/);
assert.strictEqual(modpaks.toPlaylistRules("FortToolkit/Playlists/Playlist_Other.json", rules("Playlist_Other")), null, "only Playlist_Mod_ names");
assert.strictEqual(modpaks.toPlaylistRules("Somewhere/Playlist_Mod_A.json", rules("Playlist_Mod_A")), null, "only the rules folder");
const defaults = modpaks.toPlaylistRules("FortToolkit/Playlists/Playlist_Mod_A.json", JSON.stringify({
    playlist: "/Game/Athena/Playlists/Playlist_Mod_A.Playlist_Mod_A", name: "Playlist_Mod_A", maxPlayers: 500
}));
assert.strictEqual(defaults.startBus, true, "the bus starts unless the rules say otherwise");
assert.strictEqual(defaults.bots, true);
assert.strictEqual(defaults.maxPlayers, 100, "numbers out of range fall back");

// a development playlist always has no bus and no bots, even if its file says otherwise
const dev = modpaks.toPlaylistRules("FortToolkit/Playlists/Playlist_Mod_DevA.json", rules("Playlist_Mod_DevA", { development: true, startBus: true, bots: true }));
assert.strictEqual(dev.development, true);
assert.strictEqual(dev.startBus, false, "development: no bus");
assert.strictEqual(dev.bots, false, "development: no bots");
assert.strictEqual(defaults.development, false, "other playlists are not development ones");

// ---- reading them from paks
fs.writeFileSync(path.join(folder, "z_mod_dev-WindowsClient_P.pak"), makePak({
    "FortniteGame/AssetRegistry.bin": "registry",
    "FortniteGame/Content/Athena/Playlists/Playlist_Mod_Development.uasset": "asset",
    "FortToolkit/Playlists/Playlist_Mod_Development.json": rules("Playlist_Mod_Development"),
    "FortToolkit/Playlists/Playlist_Mod_Broken.json": "{ not json",
    "FortniteGame/Content/Athena/Items/Cosmetics/LoadingScreens/LSID_Mod_A.uasset": "asset"
}));

const found = modpaks.scanFolders([folder]);
assert.deepStrictEqual(found.templateIds, ["AthenaLoadingScreen:lsid_mod_a"], "cosmetics are still found");
assert.strictEqual(found.playlists.length, 1, "the broken rules file is skipped");
assert.strictEqual(found.playlists[0].name, "Playlist_Mod_Development");
assert.strictEqual(found.playlists[0].startBus, false);
assert.strictEqual(found.playlists[0].maxPlayers, 16);

// ---- starting a server for one
const calls = [];
manager._setPortCheck(async () => true); // no real UDP ports are probed
manager._setLauncher((cmd, args) => {
    const proc = new EventEmitter();
    proc.pid = undefined; // no pid: stopping a server must not send a signal to a real process that happens to have that number
    proc.unref = () => {};
    calls.push({ cmd, args, proc });
    return proc;
});

const launcher = path.join(folder, "launcher");
for (const name of ["launcher", "Tellurium.dll", "Project Reboot 3.0.dll"]) fs.writeFileSync(path.join(folder, name), "");

const cfg = {
    matchmaking: {
        AutoCreateMatches: true, DisableMatchMaking: false, LauncherPath: launcher, ServerBuildPaths: { S7_30: folder },
        PreWarmEnabled: false, JoinWindowSeconds: 15, BusPauseSeconds: 3.5,
        BusCountdownSeconds: 10, DrainGraceSeconds: 10, MatchEndGraceSeconds: 90, ServerStartTimeoutSeconds: 240
    },
    gameServerIP: "127.0.0.1:47998",
    PORT: 5000
};

const tick = () => new Promise(resolve => setTimeout(resolve, 40));
const arg = (args, name) => args.filter(item => item.startsWith(name));
const logs = [];

async function main() {
    const development = found.playlists[0];

    // the arguments
    assert.deepStrictEqual(manager._playlistArgs(cfg.matchmaking, null), ["-PROD_BUS_PAUSE=3.5"], "official playlists: as before");
    assert.deepStrictEqual(manager._playlistArgs(cfg.matchmaking, development), [
        "-PROD_BUS_PAUSE=1000000000", `-PROD_PLAYLIST=${development.playlist}`, "-PROD_FILL=1"
    ]);
    assert.deepStrictEqual(manager._playlistArgs(cfg.matchmaking, { ...development, startBus: true, bots: true }), [
        "-PROD_BUS_PAUSE=3.5", `-PROD_PLAYLIST=${development.playlist}`
    ]);
    assert.deepStrictEqual(manager._playlistArgs(cfg.matchmaking, { name: "playlist_defaultduo" }), [
        "-PROD_BUS_PAUSE=3.5", "-PROD_PLAYLIST=playlist_defaultduo"
    ], "official playlists are passed by name");

    // a development playlist: no bus, one player is the whole match, a short join window and a long wait for the first player
    const devRules = { ...development, development: true, startBus: false, bots: false };
    assert.deepStrictEqual(manager._playlistArgs(cfg.matchmaking, { name: devRules.name, playlist: devRules.playlist, development: true }), [
        "-PROD_BUS_PAUSE=1000000000", `-PROD_PLAYLIST=${devRules.playlist}`, "-PROD_FILL=1"
    ], "development implies no bus and no bots even when startBus and bots are missing");
    assert.strictEqual(manager._matchSettings(cfg.matchmaking, null), cfg.matchmaking, "official playlists: the settings as they are");
    assert.strictEqual(manager._matchSettings(cfg.matchmaking, development), cfg.matchmaking, "ordinary modded playlists too");
    const devSettings = manager._matchSettings({ ...cfg.matchmaking, IdleServerSeconds: 180 }, devRules);
    assert.strictEqual(devSettings.JoinWindowSeconds, 2);
    assert.strictEqual(devSettings.IdleServerSeconds, 3600);
    assert.strictEqual(manager._matchSettings({ ...cfg.matchmaking, IdleServerSeconds: 0 }, devRules).IdleServerSeconds, 0, "never stays never");

    // which playlist a lobby choice becomes
    assert.strictEqual(manager.choosePlaylist("playlist_defaultsolo"), null, "Solo is the server's default");
    assert.strictEqual(manager.choosePlaylist(undefined), null);
    assert.strictEqual(manager.choosePlaylist("playlist_x -PROD_FILL=1"), null, "nothing but a name reaches the command line");
    assert.deepStrictEqual(manager.choosePlaylist("playlist_defaultduo"), { name: "playlist_defaultduo" });

    // which server suits whom
    assert.ok(manager._suits({ key: "S7_30", playlist: null }, { key: "S7_30", playlist: null }));
    assert.ok(!manager._suits({ key: "S7_30", playlist: null }, { key: "S7_30", playlist: development }), "default server, modded wish");
    assert.ok(!manager._suits({ key: "S7_30", playlist: development }, { key: "S7_30", playlist: null }), "modded server, default wish");
    assert.ok(manager._suits({ key: "S7_30", external: true }, { key: "S7_30", playlist: development }), "a server started by hand takes everybody");

    // a player who wants the modded playlist gets a server started with it
    manager._reset(); manager._setConfig(cfg);
    const waiter = manager.request({ key: "S7_30", playlist: development });
    await tick();
    assert.strictEqual(calls.length, 1);
    const match = manager._current();
    logs.push(match.logFile);
    assert.strictEqual(manager.getStatus().server.playlist, "playlist_mod_development");
    assert.deepStrictEqual(arg(calls[0].args, "-PROD_PLAYLIST="), [`-PROD_PLAYLIST=${development.playlist}`]);
    assert.deepStrictEqual(arg(calls[0].args, "-PROD_BUS_PAUSE="), ["-PROD_BUS_PAUSE=1000000000"], "the setting appears once");
    manager.handleEvent(match.id, match.token, { event: "ready", humans: 0 });
    assert.strictEqual(await waiter.promise, match);

    // a server for a development playlist gets the short join window and the long idle timeout on its command line
    manager._reset(); calls.length = 0; manager._setConfig(cfg);
    const devWaiter = manager.request({ key: "S7_30", playlist: devRules });
    await tick();
    assert.strictEqual(calls.length, 1);
    logs.push(manager._current().logFile);
    assert.deepStrictEqual(arg(calls[0].args, "-PROD_JOIN_WINDOW="), ["-PROD_JOIN_WINDOW=2"]);
    assert.deepStrictEqual(arg(calls[0].args, "-PROD_IDLE_TIMEOUT="), ["-PROD_IDLE_TIMEOUT=3600"]);
    assert.deepStrictEqual(arg(calls[0].args, "-PROD_BUS_PAUSE="), ["-PROD_BUS_PAUSE=1000000000"]);
    assert.deepStrictEqual(arg(calls[0].args, "-PROD_FILL="), ["-PROD_FILL=1"]);
    devWaiter.cancel();

    // an idle server for the default playlist makes room for a modded one
    manager._reset(); calls.length = 0; manager._setConfig(cfg);
    const first = manager.request({ key: "S7_30" });
    await tick();
    const plain = manager._current();
    logs.push(plain.logFile);
    assert.deepStrictEqual(arg(calls[0].args, "-PROD_PLAYLIST="), [], "the default playlist is not named");
    manager.handleEvent(plain.id, plain.token, { event: "ready", humans: 0 });
    await first.promise;
    const second = manager.request({ key: "S7_30", playlist: development });
    second.promise.catch(() => {});
    await tick();
    assert.ok(plain.state == "closing" || plain.state == "closed" || manager._current() != plain, "the idle default server is stopped");
    second.cancel();

    // two official playlists don't share a server, and Duos is started by name
    manager._reset(); calls.length = 0; manager._setConfig(cfg);
    const duo = manager.request({ key: "S7_30", playlist: manager.choosePlaylist("playlist_defaultduo") });
    await tick();
    logs.push(manager._current().logFile);
    assert.deepStrictEqual(arg(calls[0].args, "-PROD_PLAYLIST="), ["-PROD_PLAYLIST=playlist_defaultduo"]);
    assert.ok(!manager._suits(manager._current(), { key: "S7_30", playlist: manager.choosePlaylist("playlist_defaultsquad") }));
    assert.ok(manager._suits(manager._current(), { key: "S7_30", playlist: { name: "Playlist_DefaultDuo" } }), "names in any case");
    duo.cancel();

    manager._reset();
    console.log("modded playlists: all checks passed");
}

main()
    .catch(err => { console.error(err); process.exitCode = 1; })
    .finally(() => {
        manager._reset();
        for (const file of logs) if (file) fs.rmSync(file, { force: true }); // the stubbed servers still got a log file
        fs.rmSync(folder, { recursive: true, force: true });
    });
