// node tests/athena-progress.test.js
// The challenges a "stats" match report moved go back to the game server (structs/athenaStats.js applyReport, routes/prodmatch.js), so it
// can show them in the match. The database, the match manager and the log are stand-ins: nothing is read or saved.
const assert = require("assert");
const http = require("http");
const path = require("path");

const root = path.join(__dirname, "..");
const stub = (file, exports) => { const id = require.resolve(path.join(root, file)); require.cache[id] = { id, filename: id, loaded: true, exports }; };

const accountId = "0123456789abcdef0123456789abcdef";
const profile = JSON.parse(JSON.stringify(require("../Config/DefaultProfiles/athena.json")));
require("../structs/athenaQuests.js").clientQuestLogin(profile, 7);

let saves = 0, failing = false;
stub("model/profiles.js", {
    findOne: async query => {
        if (failing) throw new Error("no database");
        return query.accountId == accountId ? { profiles: { athena: profile, common_core: { items: {}, stats: { attributes: {} } } }, updateOne: async () => { saves++; } } : null;
    }
});
stub("structs/log.js", { backend() {}, error() {} });

const stats = require("../structs/athenaStats.js");
const headshot = amount => ({ accountId, type: "Damage", amount, target: ["Athena.Player"], source: ["Homebase.Class", "Gameplay.Damage.Critical"] });
const body = shot => ({ accountId, type: "Damage", amount: shot, target: ["Athena.Player"], source: ["Homebase.Class"] });
const find = (progress, objective) => progress.filter(entry => entry.objective == objective);

(async () => {
    // two hits in one report: one entry with the total, not two
    let progress = await stats.applyReport({ matchId: "a", stats: [headshot(100), headshot(50)] });
    let entries = find(progress, "battlepass_damage_athena_player_head_shots");
    assert.strictEqual(entries.length, 1);
    assert.deepStrictEqual(entries[0], { accountId, quest: entries[0].quest, objective: "battlepass_damage_athena_player_head_shots", count: 150 });
    assert.strictEqual(entries[0].quest.toLowerCase(), "quest:quest_br_damage_headshot");
    assert.strictEqual(saves, 1);
    console.log("ok 1 one entry per objective, with the total");

    // the hit that completes it reports the full count, and later hits report nothing
    progress = await stats.applyReport({ matchId: "a", stats: [headshot(1000)] });
    assert.strictEqual(find(progress, "battlepass_damage_athena_player_head_shots")[0].count, 500);
    progress = await stats.applyReport({ matchId: "a", stats: [headshot(10)] });
    assert.strictEqual(find(progress, "battlepass_damage_athena_player_head_shots").length, 0);
    console.log("ok 2 completion is reported once");

    assert.deepStrictEqual(await stats.applyReport({ matchId: "a", stats: [{ ...headshot(5), accountId: "f".repeat(32) }] }), [], "unknown account");
    assert.deepStrictEqual(await stats.applyReport({}), []);
    console.log("ok 3 nothing moved, nothing reported");

    // through the route
    let next = null;
    stub("matchmaker/matchmanager.js", { handleEvent: () => next, getStatus: () => ({}) });
    const app = require("express")();
    app.use(require("express").json());
    app.use(require("../routes/prodmatch.js"));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));

    const post = () => new Promise((resolve, reject) => {
        const request = http.request({ host: "127.0.0.1", port: server.address().port, path: "/internal/matches/x/event", method: "POST", headers: { "Content-Type": "application/json" } }, response => {
            let text = "";
            response.on("data", chunk => { text += chunk; });
            response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(text) }));
        });
        request.on("error", reject);
        request.end("{}");
    });

    next = { status: 200, body: { ok: true } };
    assert.deepStrictEqual(await post(), { status: 200, body: { ok: true } }, "other reports are answered as before");
    next = { status: 200, body: { ok: true }, progress: Promise.resolve([{ quest: "q" }]) };
    assert.deepStrictEqual(await post(), { status: 200, body: { ok: true, progress: [{ quest: "q" }] } });
    next = { status: 200, body: { ok: true }, progress: new Promise(() => {}) };
    const started = Date.now();
    assert.deepStrictEqual((await post()).body, { ok: true, progress: [] });
    assert.ok(Date.now() - started < 2800, "answered before the game server gives up");
    server.close();
    console.log("ok 4 the route sends it back, and does not wait for a stuck database");

    console.log("athena progress: all tests passed");
    process.exit(0);
})().catch(err => { console.error(err); process.exit(1); });
