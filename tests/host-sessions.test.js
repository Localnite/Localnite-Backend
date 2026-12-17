// node tests/host-sessions.test.js
// The Host account is the login of every game server and several run at once: a new Host login must not end the sessions of the running ones.
// A normal account still has one session per client. Uses a throwaway MongoDB database when one answers on 127.0.0.1 (dropped at the end).
(async () => {
    const mongoose = require("mongoose");

    try {
        await mongoose.connect(`${process.env.TEST_MONGO || "mongodb://127.0.0.1"}/host_sessions_test_${process.pid}`, { serverSelectionTimeoutMS: 2000 });
    } catch {
        console.log("host sessions: skipped (no MongoDB)");
        process.exit(0);
    }

    const assert = require("assert");
    global.JWT_SECRET = "x";
    global.accessTokens = []; global.refreshTokens = []; global.clientTokens = []; global.Clients = [];
    global.log = { backend() {}, error() {}, xmpp() {} };

    const functions = require("../structs/functions.js");
    functions.UpdateTokens = () => {}; // would overwrite tokenManager/tokens.json

    const User = require("../model/user.js");
    const setup = require("../structs/setup.js");
    const express = require("express");
    const app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: true }));
    app.use(require("../routes/auth.js"));
    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;

    const login = async (email, password) => {
        const response = await fetch(`${base}/account/api/oauth/token`, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "basic " + Buffer.from("client1:secret").toString("base64") },
            body: new URLSearchParams({ grant_type: "password", username: email, password })
        });
        return response.json();
    };
    const live = token => global.accessTokens.some(entry => entry.token == token);

    try {
        for (const [username, email] of [["Host", "host@host.lan"], ["Player", "player@x.lan"]]) {
            const made = await functions.registerUser(username, email, "password1");
            assert.ok(made.status < 400, made.message);
        }
        setup.setHostForTests({ email: "host@host.lan", password: "password1" }, (await User.findOne({ email: "host@host.lan" }).lean()).accountId);

        const hostA = await login("host@host.lan", "password1");
        const hostB = await login("host@host.lan", "password1");
        const hostC = await login("host@host.lan", "password1");
        assert.ok(hostA.access_token && hostB.access_token && hostC.access_token, "the Host logs in");
        assert.ok(live(hostA.access_token) && live(hostB.access_token) && live(hostC.access_token), "all Host sessions stay valid");
        assert.strictEqual(global.refreshTokens.filter(entry => entry.accountId == hostA.account_id).length, 3, "...and keep their refresh tokens");

        const playerA = await login("player@x.lan", "password1");
        const playerB = await login("player@x.lan", "password1");
        assert.ok(!live(playerA.access_token) && live(playerB.access_token), "a player's new login replaces the old session of that client");

        console.log("host sessions: ok");
    } catch (err) {
        console.error(err);
        process.exitCode = 1;
    } finally {
        server.close();
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
        process.exit(process.exitCode || 0);
    }
})().catch(err => { console.error(err); process.exit(1); });
