// node tests/setup.test.js
// Invite key helpers (pure) and, when MongoDB answers on 127.0.0.1, the setup flow and sign up with an invite key against a throwaway database
// (setup_test_<pid>, dropped at the end). Does not touch the real database.
const assert = require("assert");
const invites = require("../structs/invites.js");

const code = invites.makeCode();
assert.ok(/^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/.test(code), "code format " + code);
assert.strictEqual(invites.normalize(" abcde fghjk "), "ABCDE-FGHJK");
assert.strictEqual(invites.normalize("abcde-fghjk"), "ABCDE-FGHJK");
assert.strictEqual(invites.status({ usedBy: null, expiresAt: null }), "unused");
assert.strictEqual(invites.status({ usedBy: null, expiresAt: new Date(Date.now() - 1000) }), "expired");
assert.strictEqual(invites.status({ usedBy: "", expiresAt: null }), "claimed");
assert.strictEqual(invites.status({ usedBy: "bob", usedAt: new Date() }), "used");

// the Host account is not a player: peak CCU and the online count skip it
{
    const setup = require("../structs/setup.js");
    const ccu = require("../structs/ccu.js");

    global.Clients = [{ accountId: "host1" }, { accountId: "host1" }, { accountId: "a" }, { accountId: "b" }];
    setup.setHostForTests(null, null);
    assert.strictEqual(ccu.online(), 3, "without a Host account every account counts");
    setup.setHostForTests({ email: "h", password: "p" }, "host1");
    assert.strictEqual(ccu.online(), 2, "the Host account (even with several sessions) is left out");
    setup.setHostForTests(null, null);
    global.Clients = [];
}

(async () => {
    const mongoose = require("mongoose");
    const dbName = `setup_test_${process.pid}`;

    try {
        await mongoose.connect(`mongodb://127.0.0.1/${dbName}`, { serverSelectionTimeoutMS: 2000 });
    } catch {
        console.log("setup: pure parts ok (no MongoDB, flow skipped)");
        process.exit(0);
    }

    process.env.INTERNAL_API_KEY = "test-key";
    global.JWT_SECRET = "x";
    global.accessTokens = []; global.refreshTokens = []; global.clientTokens = []; global.Clients = [];
    global.log = { backend() {}, error() {} };

    const express = require("express");
    const app = express();
    app.use(express.json());
    app.use(require("../routes/setup.js"));
    app.use(require("../routes/settings.js"));
    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (path, body, key) => {
        const response = await fetch(base + path, { method: body ? "POST" : "GET", redirect: "manual", headers: { "Content-Type": "application/json", ...(key ? { "X-Localnite-Api-Key": key } : {}) }, body: body ? JSON.stringify(body) : undefined });
        return { status: response.status, data: await response.json().catch(() => ({})) };
    };

    try {
        const User = require("../model/user.js");
        const setup = require("../structs/setup.js");

        assert.strictEqual((await call("/")).status, 200, "setup page on a new database");
        assert.deepStrictEqual((await call("/api/setup/status")).data, { needed: true, keyConfigured: true });
        assert.strictEqual((await call("/api/setup/begin", {}, "wrong")).status, 401);
        assert.strictEqual((await call("/api/setup/admin", { username: "Owner", email: "o@x.lan", password: "password1" }, "wrong")).status, 401);
        assert.strictEqual((await call("/api/setup/host", { username: "Host" }, "test-key")).status, 409, "host before admin");
        assert.strictEqual((await call("/api/setup/begin", {}, "test-key")).data.step, "admin");

        assert.strictEqual((await call("/api/setup/admin", { username: "Owner", email: "o@x.lan", password: "short" }, "test-key")).status, 400);
        assert.strictEqual((await call("/api/setup/admin", { username: "Owner", email: "o@x.lan", password: "password1" }, "test-key")).data.step, "host");
        assert.strictEqual((await User.findOne({ username: "Owner" }).lean()).admin, true, "first account is an admin");
        assert.strictEqual((await call("/api/setup/admin", { username: "Two", email: "t@x.lan", password: "password1" }, "test-key")).status, 409, "no second admin");

        assert.strictEqual(setup.hostLogin({}), null);
        assert.strictEqual((await call("/api/setup/host", { email: "host@host.lan" }, "test-key")).status, 400, "the Host needs a password");
        assert.strictEqual((await call("/api/setup/host", { email: "Host@Host.lan", password: "short" }, "test-key")).status, 400);
        assert.strictEqual((await call("/api/setup/host", { email: "Hosty@Host.lan", password: "my-host-pass" }, "test-key")).data.step, "done");
        const host = setup.hostLogin();
        assert.strictEqual(host.email, "hosty@host.lan");
        assert.strictEqual(host.password, "my-host-pass");
        assert.strictEqual(setup.hostAccountId(), (await User.findOne({ username: "Host" }).lean()).accountId, "the Host account id is kept for the CCU count");
        assert.strictEqual((await User.findOne({ username: "Host" }).lean()).admin, false, "the Host is no admin");

        assert.strictEqual((await call("/api/setup/begin", {}, "test-key")).status, 409, "setup closed");
        assert.strictEqual((await call("/")).status, 302, "root redirects once done");

        // sign up needs an invite key while config.accounts.AllowSignUp is off
        const signUp = (await call("/account/settings/api/signup")).data;
        if (signUp.inviteRequired) {
            const body = invite => ({ username: "Player1", email: "p@x.lan", password: "password1", invite });
            assert.strictEqual((await call("/account/settings/api/register", body(undefined))).status, 403);
            assert.strictEqual((await call("/account/settings/api/register", body("AAAAA-AAAAA"))).status, 403);

            const [made] = await invites.create({ note: "t" }, "test");
            const bad = await call("/account/settings/api/register", { username: "x", email: "bad", password: "password1", invite: made.code });
            assert.strictEqual(bad.status, 400, "a failed sign up");
            assert.strictEqual((await invites.list())[0].status, "unused", "...gives the key back");

            assert.strictEqual((await call("/account/settings/api/register", body(made.code.toLowerCase()))).status, 200);
            assert.strictEqual((await invites.list())[0].usedBy, "Player1");
            assert.strictEqual((await call("/account/settings/api/register", { ...body(made.code), username: "Player2", email: "q@x.lan" })).status, 403, "a key works once");

            const old = (await invites.create({ expiresInDays: 1 }, "test"))[0];
            await require("../model/invitekey.js").updateOne({ code: old.code }, { expiresAt: new Date(Date.now() - 1000) });
            assert.strictEqual((await call("/account/settings/api/register", { ...body(old.code), username: "Player3", email: "r@x.lan" })).status, 403, "expired");
            assert.ok(await invites.remove(old.code));
        } else console.log("setup: sign up is open in config.json, invite checks skipped");

        console.log("setup: ok");
    } finally {
        server.close();
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
        process.exit(0);
    }
})().catch(err => { console.error(err); process.exit(1); });
