const express = require("express");
const app = express.Router();
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const rateLimit = require("express-rate-limit");

const User = require("../model/user.js");
const vbucks = require("../structs/vbucks.js");
const locker = require("../structs/locker.js");
const customcosmetics = require("../structs/customcosmetics.js");
const stwProfiles = require("../structs/stw/profiles.js");
const season7 = require("../structs/season7unlocks.js");

// Login session and progression API (V-Bucks, skin, Season 7, Save the World) of the account settings page (routes/settings.js, web/settings.html).

const cookieName = "manage_session";
const sessionHours = 2;
const maxAmount = 1000000000;

function readCookie(req, name) {
    for (const part of String(req.headers.cookie || "").split(";")) {
        const [key, ...value] = part.trim().split("=");
        if (key == name) return decodeURIComponent(value.join("="));
    }
}

// the cookie is only sent from this site (SameSite) and every post also needs a header a form can not set
async function requireSession(req, res, next) {
    if (req.method == "POST" && req.headers["x-requested-with"] != "manage") return res.status(400).json({ error: "bad request" });

    try {
        const session = jwt.verify(readCookie(req, cookieName) || "", global.JWT_SECRET, {algorithms: ['HS256']});
        const user = await User.findOne({ accountId: session.accountId }).lean();
        if (!user || user.banned) throw new Error("no user");

        req.manageUser = user;
        next();
    } catch {
        res.status(401).json({ error: "not logged in" });
    }
}

const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 15,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "too many attempts, try again later" }
});

app.post("/account/settings/api/login", loginLimiter, async (req, res) => {
    const { username, password } = req.body || {};
    if (typeof username != "string" || typeof password != "string") return res.status(400).json({ error: "username and password are required" });

    const user = await User.findOne({ username_lower: username.toLowerCase() }).lean();
    if (!user || user.banned || !await bcrypt.compare(password, user.password)) return res.status(401).json({ error: "wrong username or password" });

    const token = jwt.sign({ accountId: user.accountId }, global.JWT_SECRET, { expiresIn: `${sessionHours}h` });
    res.setHeader("Set-Cookie", `${cookieName}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/account/settings; Max-Age=${sessionHours * 3600}`);

    res.json({ ok: true });
});

app.post("/account/settings/api/logout", (req, res) => {
    res.setHeader("Set-Cookie", `${cookieName}=; HttpOnly; SameSite=Strict; Path=/account/settings; Max-Age=0`);
    res.json({ ok: true });
});

app.get("/account/settings/api/me", requireSession, async (req, res) => {
    res.json({
        username: req.manageUser.username,
        vbucks: await vbucks.getVbucks(req.manageUser.accountId),
        skin: await locker.getCurrentSkin(req.manageUser.accountId),
        modded: await customcosmetics.getOwned(req.manageUser.accountId),
        stwBackup: stwProfiles.snapshotInfo(req.manageUser.accountId),
        season7: await season7.getStatus(req.manageUser.accountId)
    });
});

// puts the default Recruit back as the equipped skin, for when a skin crashes the game
app.post("/account/settings/api/skin/reset", requireSession, async (req, res) => {
    if (!await locker.resetSkin(req.manageUser.accountId)) return res.status(404).json({ error: "this account has no locker" });

    res.json({ skin: "" });
});

// removes and un-equips every modded cosmetic ("_Mod_" in the ID), the next login gives the installed ones back (not equipped)
app.post("/account/settings/api/skin/remove-modded", requireSession, async (req, res) => {
    const removed = await customcosmetics.removeAll(req.manageUser.accountId);
    if (removed === null) return res.status(404).json({ error: "this account has no locker" });

    res.json({ removed, skin: await locker.getCurrentSkin(req.manageUser.accountId) });
});

// Season 7 (Chapter 1): level and battle pass tier back to 1, and the battle pass / challenge cosmetics taken out (structs/season7unlocks.js)
app.post("/account/settings/api/season7/reset-level", requireSession, async (req, res) => {
    if (await season7.resetLevel(req.manageUser.accountId) === null) return res.status(404).json({ error: "this account has no Battle Royale profile" });

    res.json({ season7: await season7.getStatus(req.manageUser.accountId) });
});

app.post("/account/settings/api/season7/remove-unlockables", requireSession, async (req, res) => {
    const removed = await season7.removeUnlockables(req.manageUser.accountId);
    if (removed === null) return res.status(404).json({ error: "this account has no Battle Royale profile" });

    res.json({ removed, season7: await season7.getStatus(req.manageUser.accountId), skin: await locker.getCurrentSkin(req.manageUser.accountId) });
});

// Save the World profile: "complete" = everything unlocked and the onboarding done, "reset" = a new player's (the tutorial again).
// Both save the current profiles first, so "restore" can put them back.
async function replaceStw(req, res, mode, reason) {
    const accountId = req.manageUser.accountId;
    if (!await stwProfiles.snapshot(accountId, reason)) return res.status(404).json({ error: "this account has no profiles" });
    if (!await stwProfiles.reset(accountId, mode)) return res.status(404).json({ error: "this account has no profiles" });

    res.json({ backup: stwProfiles.snapshotInfo(accountId) });
}

app.post("/account/settings/api/stw/complete", requireSession, (req, res) => replaceStw(req, res, "complete", "before auto-complete"));
app.post("/account/settings/api/stw/reset", requireSession, (req, res) => replaceStw(req, res, "fresh", "before reset"));

app.post("/account/settings/api/stw/restore", requireSession, async (req, res) => {
    if (!await stwProfiles.restore(req.manageUser.accountId)) return res.status(404).json({ error: "there is no saved Save the World profile to restore" });

    res.json({ backup: stwProfiles.snapshotInfo(req.manageUser.accountId) });
});

// body: { action: "add" | "remove" | "reset", amount }
app.post("/account/settings/api/vbucks", requireSession, async (req, res) => {
    const { action, amount } = req.body || {};
    let change;

    if (action == "reset") change = { set: 0 };
    else if (action == "add" || action == "remove") {
        if (!Number.isInteger(amount) || amount < 1 || amount > maxAmount) return res.status(400).json({ error: `amount must be a whole number from 1 to ${maxAmount}` });

        change = { add: action == "add" ? amount : -amount };
    } else return res.status(400).json({ error: "unknown action" });

    const balance = await vbucks.changeVbucks(req.manageUser.accountId, change);
    if (balance === null) return res.status(404).json({ error: "this account has no V-Bucks" });

    res.json({ vbucks: balance });
});

// the settings page (routes/settings.js) shares this login session
app.requireSession = requireSession;
app.readCookie = readCookie;
app.cookieName = cookieName;

module.exports = app;
