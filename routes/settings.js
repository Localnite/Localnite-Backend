const express = require("express");
const app = express.Router();
const path = require("path");
const fs = require("fs");
const bcrypt = require("bcrypt");
const rateLimit = require("express-rate-limit");

const User = require("../model/user.js");
const Profile = require("../model/profiles.js");
const functions = require("../structs/functions.js");
const bans = require("../structs/bans.js");
const invites = require("../structs/invites.js");
const account = require("./account.js");

// Account settings page: create account, details, change username / password, login code, sign out, clear item shop items,
// plus the progression tools in routes/account.js.
// Everything lives under /account/settings so the session cookie is sent along.

const requireSession = account.requireSession;
const base = "/account/settings/api";

const sensitiveLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "too many attempts, try again later" }
});

const registerLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "too many accounts created from this address, try again later" }
});

app.get("/account/settings", (req, res) => {
    res.set("Cache-Control", "no-store");
    res.sendFile(path.join(__dirname, "..", "web", "settings.html"));
});

// config.json "accounts.AllowSignUp", off unless it is set to true
function signUpAllowed() {
    try {
        return JSON.parse(fs.readFileSync("./Config/config.json").toString()).accounts.AllowSignUp === true;
    } catch {
        return false;
    }
}

// The Create account tab is always there: with sign up off an invite key (structs/invites.js) is needed
app.get(`${base}/signup`, (req, res) => res.json({ enabled: true, inviteRequired: !signUpAllowed() }));

// create an account, needs no login
app.post(`${base}/register`, registerLimiter, async (req, res) => {
    const { username, email, password, invite } = req.body || {};
    if ([username, email, password].some(value => typeof value != "string")) return res.status(400).json({ error: "email, username and password are required" });

    // with sign up off the account needs an invite key, which is taken first so it can not be used twice at once
    let claimed = null;

    if (!signUpAllowed()) {
        if (typeof invite != "string" || !invite.trim()) return res.status(403).json({ error: "Creating an account needs an invite key on this server." });

        claimed = await invites.claim(invite);
        if (!claimed) return res.status(403).json({ error: "That invite key is not valid, was used already or has expired." });
    }

    let result;

    try {
        result = await functions.registerUser(username, email, password);
    } catch (err) {
        if (claimed) await invites.release(claimed.code);
        throw err;
    }

    if (result.status >= 400) {
        if (claimed) await invites.release(claimed.code);
        return res.status(result.status).json({ error: result.message });
    }

    if (claimed) await invites.finish(claimed.code, username);

    res.json({ message: result.message });
});

function maskEmail(email) {
    const [name, domain] = String(email).split("@");
    return `${name.slice(0, 2)}${"•".repeat(Math.max(1, name.length - 2))}@${domain}`;
}

function sessionInfo(accountId) {
    return {
        online: global.Clients.some(client => client.accountId == accountId),
        sessions: global.accessTokens.filter(token => token.accountId == accountId).length + global.refreshTokens.filter(token => token.accountId == accountId).length
    };
}

app.get(`${base}/details`, requireSession, (req, res) => {
    const user = req.manageUser;

    res.json({
        username: user.username,
        accountId: user.accountId,
        email: maskEmail(user.email),
        created: user.created,
        ...sessionInfo(user.accountId)
    });
});

app.post(`${base}/username`, sensitiveLimiter, requireSession, async (req, res) => {
    const { username } = req.body || {};
    if (typeof username != "string") return res.status(400).json({ error: "enter a new username" });

    const user = req.manageUser;
    if (global.accessTokens.some(token => token.accountId == user.accountId)) return res.status(409).json({ error: "You are logged in to Fortnite. Sign out of all sessions first." });

    if (username.length >= 25) return res.status(400).json({ error: "Your username must be less than 25 characters long." });
    if (username.length < 3) return res.status(400).json({ error: "Your username must be at least 3 characters long." });
    if (!/^[ -~]+$/.test(username)) return res.status(400).json({ error: "Your username has special characters, please remove them and try again." });

    try {
        await User.updateOne({ accountId: user.accountId }, { $set: { username, username_lower: username.toLowerCase() } });
    } catch {
        return res.status(409).json({ error: "This username is already in use." });
    }

    res.json({ username });
});

app.post(`${base}/password`, sensitiveLimiter, requireSession, async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword != "string" || typeof newPassword != "string") return res.status(400).json({ error: "enter your current and your new password" });

    if (!await bcrypt.compare(currentPassword, req.manageUser.password)) return res.status(403).json({ error: "The current password is wrong." });
    if (newPassword.length >= 128) return res.status(400).json({ error: "Your password must be less than 128 characters long." });
    if (newPassword.length < 8) return res.status(400).json({ error: "Your password must be at least 8 characters long." });

    await User.updateOne({ accountId: req.manageUser.accountId }, { $set: { password: await bcrypt.hash(newPassword, 10) } });

    // whoever knew the old password must not stay logged in to the game
    res.json({ ok: true, signedOut: bans.kick(req.manageUser.accountId) });
});

// one time login code for the game, valid for 5 minutes
app.post(`${base}/exchange-code`, sensitiveLimiter, requireSession, (req, res) => {
    const code = functions.MakeID().replace(/-/ig, "");

    global.exchangeCodes.push({ accountId: req.manageUser.accountId, exchange_code: code, creatingClientId: "" });

    setTimeout(() => {
        const index = global.exchangeCodes.findIndex(entry => entry.exchange_code == code);
        if (index != -1) global.exchangeCodes.splice(index, 1);
    }, 300000);

    res.json({ code, expiresInSeconds: 300 });
});

app.post(`${base}/sign-out`, requireSession, (req, res) => {
    const accountId = req.manageUser.accountId;
    let signedOut = false;

    const refreshIndex = global.refreshTokens.findIndex(token => token.accountId == accountId);
    if (refreshIndex != -1) {
        global.refreshTokens.splice(refreshIndex, 1);
        signedOut = true;
    }

    const accessIndex = global.accessTokens.findIndex(token => token.accountId == accountId);
    if (accessIndex != -1) {
        global.accessTokens.splice(accessIndex, 1);
        signedOut = true;

        const xmppClient = global.Clients.find(client => client.accountId == accountId);
        if (xmppClient) xmppClient.client.close();
    }

    if (signedOut) functions.UpdateTokens();

    res.json({ signedOut });
});

function shopGrants() {
    const config = JSON.parse(fs.readFileSync("./Config/catalog_config.json").toString());
    const grants = new Set();

    for (const key in config) {
        if (!Array.isArray(config[key].itemGrants)) continue;
        for (const grant of config[key].itemGrants) if (typeof grant == "string" && grant.length) grants.add(grant.toLowerCase());
    }

    return grants;
}

app.post(`${base}/clear-shop-items`, sensitiveLimiter, requireSession, async (req, res) => {
    const accountId = req.manageUser.accountId;
    const profiles = await Profile.findOne({ accountId });
    const athena = profiles && profiles.profiles.athena;
    if (!athena) return res.status(404).json({ error: "this account has no Battle Royale profile" });

    const grants = shopGrants();
    let removed = 0;

    for (const itemId in athena.items || {}) {
        if (!grants.has(String(athena.items[itemId].templateId).toLowerCase())) continue;

        delete athena.items[itemId];
        removed++;
    }

    if (removed) {
        athena.rvn += 1;
        athena.commandRevision += 1;
        athena.updated = new Date().toISOString();

        await profiles.updateOne({ $set: { "profiles.athena": athena } });

        if (global.Clients.some(client => client.accountId == accountId)) global.giftReceived[accountId] = true;

        functions.sendXmppMessageToId({ type: "com.epicgames.gift.received", payload: {}, timestamp: new Date().toISOString() }, accountId);
    }

    res.json({ removed });
});

module.exports = app;
