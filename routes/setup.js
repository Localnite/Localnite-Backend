const express = require("express");
const app = express.Router();
const path = require("path");
const rateLimit = require("express-rate-limit");

const User = require("../model/user.js");
const functions = require("../structs/functions.js");
const setup = require("../structs/setup.js");
const requireInternalKey = require("../structs/internalkey.js");

// First start: the setup page at / (web/setup.html). It needs the INTERNAL_API_KEY, which is sent as X-Localnite-Api-Key with every call.
// 1. the owner's account, made an admin   2. the Host account the game servers log in with.
// Once it is done the page redirects to the account settings and these routes answer 409.

const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "too many attempts, try again later" }
});

async function requireSetup(req, res, next) {
    try {
        if (!await setup.needed()) return res.status(409).json({ error: "The setup is already done." });
    } catch {
        return res.status(500).json({ error: "The database is not ready." });
    }

    next();
}

app.get("/", async (req, res, next) => {
    try {
        if (!await setup.needed()) return res.redirect("/account/settings");
    } catch {
        return next();
    }

    res.set("Cache-Control", "no-store");
    res.sendFile(path.join(__dirname, "..", "web", "setup.html"));
});

// no key needed: the page asks whether there is a setup to do, and whether the key exists at all
app.get("/api/setup/status", limiter, async (req, res) => {
    try {
        res.json({ needed: await setup.needed(), keyConfigured: !!process.env.INTERNAL_API_KEY });
    } catch {
        res.status(500).json({ error: "The database is not ready." });
    }
});

// checks the key and says which step is next
app.post("/api/setup/begin", limiter, requireInternalKey, requireSetup, async (req, res) => {
    res.json({ step: await setup.step() });
});

// the 1st step: { username, email, password }. The account is made an admin.
app.post("/api/setup/admin", limiter, requireInternalKey, requireSetup, async (req, res) => {
    if (await setup.step() != "admin") return res.status(409).json({ error: "The admin account is already made." });

    const { username, email, password } = req.body || {};
    if ([username, email, password].some(value => typeof value != "string")) return res.status(400).json({ error: "username, email and password are required" });

    const result = await functions.registerUser(username.trim(), email.trim(), password);
    if (result.status >= 400) return res.status(result.status).json({ error: result.message });

    await User.updateOne({ username_lower: username.trim().toLowerCase() }, { $set: { admin: true } });
    await setup.setStep("host");

    res.json({ step: "host" });
});

// the 2nd step: { username (Host when empty), email, password }. The login is kept in the database for the launchers, it is never shown again.
app.post("/api/setup/host", limiter, requireInternalKey, requireSetup, async (req, res) => {
    if (await setup.step() != "host") return res.status(409).json({ error: "Make the admin account first." });

    const body = req.body || {};
    if (typeof body.email != "string" || typeof body.password != "string") return res.status(400).json({ error: "email and password are required" });

    const username = typeof body.username == "string" && body.username.trim() ? body.username.trim() : "Host";
    const email = body.email.trim();
    const password = body.password;

    const result = await functions.registerUser(username, email, password);
    if (result.status >= 400) return res.status(result.status).json({ error: result.message });

    await setup.saveHost({ username, email: email.toLowerCase(), password });
    await setup.setStep("done");

    res.json({ step: "done" });
});

module.exports = app;
