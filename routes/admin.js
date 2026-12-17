const express = require("express");
const app = express.Router();
const path = require("path");

const Profile = require("../model/profiles.js");
const User = require("../model/user.js");
const vbucks = require("../structs/vbucks.js");
const aimassist = require("../structs/aimassist.js");
const invites = require("../structs/invites.js");
const bcrypt = require("bcrypt");
const rateLimit = require("express-rate-limit");
const bans = require("../structs/bans.js");
const banReasons = require("../structs/banreasons.js");
const timelineEvents = require("../structs/timelineevents.js");
const snowSettings = require("../structs/snowsettings.js");
const { requireAdmin, requireKey, setSession, clearSession } = require("../structs/adminauth.js");

// Admin API, authenticated with the same INTERNAL_API_KEY as /internal/account/create
const verifyApiKey = require("../structs/internalkey.js");

// Sets the V-Bucks of every account to 0, body: { "confirm": true }
app.post("/api/admin/vbucks/reset", verifyApiKey, async (req, res) => {
    if (!req.body || req.body.confirm !== true) return res.status(400).json({ error: "send { \"confirm\": true } to reset the V-Bucks of every account" });

    let accounts = 0;

    for await (const profiles of Profile.find()) {
        const changes = {};

        for (const profileId of ["common_core", "profile0"]) {
            const profile = profiles.profiles[profileId];
            if (!profile || !profile.items) continue;

            let changed = false;

            for (const itemId in profile.items) {
                if (!profile.items[itemId].templateId.toLowerCase().startsWith("currency:mtx")) continue;
                if (profile.items[itemId].quantity == 0) continue;

                profile.items[itemId].quantity = 0;
                changed = true;
            }

            if (!changed) continue;

            profile.rvn += 1;
            profile.commandRevision += 1;
            profile.updated = new Date().toISOString();

            changes[`profiles.${profileId}`] = profile;
        }

        if (Object.keys(changes).length == 0) continue;

        await profiles.updateOne({ $set: changes });
        accounts++;

        // tell an open game about it, so it refreshes the balance
        vbucks.notifyProfileChanged(profiles.accountId);
    }

    res.json({ accountsReset: accounts });
});

// Adds V-Bucks to one account, body: { "username": "name", "amount": 1000 } (or "accountId" instead of the username), a negative amount takes them away.
// The game is told about it the way it is for a gift, so an open game refreshes the balance on its own.
app.post("/api/admin/vbucks/add", verifyApiKey, async (req, res) => {
    const { username, accountId, amount } = req.body || {};

    if (!Number.isInteger(amount) || amount == 0) return res.status(400).json({ error: "amount must be a whole number that is not 0" });
    if (!username && !accountId) return res.status(400).json({ error: "send a username or an accountId" });

    const user = username ? await User.findOne({ username_lower: String(username).toLowerCase() }).lean() : await User.findOne({ accountId: String(accountId) }).lean();
    if (!user) return res.status(404).json({ error: "account not found" });

    const balance = await vbucks.changeVbucks(user.accountId, { add: amount });
    if (balance === null) return res.status(404).json({ error: "account has no V-Bucks item" });

    res.json({ username: user.username, accountId: user.accountId, added: amount, balance: balance });
});

// The aim assist panel. The page itself holds nothing secret, it asks for the key and sends it with every request.
app.get("/admin/aimassist", (req, res) => res.sendFile(path.join(__dirname, "..", "admin", "aimassist.html")));

function aimAssistState() {
    const saved = aimassist.get();
    const strength = saved === null ? aimassist.STOCK : saved;

    return { strength: strength, saved: saved !== null, level: aimassist.levelName(strength), stock: aimassist.STOCK, max: aimassist.MAX, step: aimassist.STEP, levels: aimassist.LEVELS };
}

app.get("/api/admin/aimassist", verifyApiKey, (req, res) => res.json(aimAssistState()));

// body: { "strength": 100 }, a percentage of the game's own aim assist. Phones get it the next time they log in.
app.post("/api/admin/aimassist", verifyApiKey, async (req, res) => {
    const strength = req.body ? req.body.strength : undefined;

    if (!aimassist.isValid(strength)) return res.status(400).json({ error: `strength must be a whole number from 0 to ${aimassist.MAX} in steps of ${aimassist.STEP}` });

    await aimassist.set(strength);
    res.json(aimAssistState());
});

// ---- The admin panel (web/admin.html): accounts, timeline, seasonal events ----
// Signed in with the API key (sent as X-Localnite-Api-Key) or with an account that is marked as admin.

app.get("/admin", (req, res) => {
    res.set("Cache-Control", "no-store");
    res.sendFile(path.join(__dirname, "..", "web", "admin.html"));
});

const adminLoginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 15,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "too many attempts, try again later" }
});

app.post("/api/admin/login", adminLoginLimiter, async (req, res) => {
    const { username, password } = req.body || {};
    if (typeof username != "string" || typeof password != "string") return res.status(400).json({ error: "username and password are required" });

    const user = await User.findOne({ username_lower: username.toLowerCase() }).lean();
    if (!user || user.banned || !user.admin || !await bcrypt.compare(password, user.password)) return res.status(401).json({ error: "wrong username or password, or the account is not an admin" });

    setSession(res, user.accountId);
    res.json({ ok: true });
});

app.post("/api/admin/logout", (req, res) => {
    clearSession(res);
    res.json({ ok: true });
});

app.get("/api/admin/session", requireAdmin, (req, res) => {
    res.json({ via: req.admin.via, username: req.admin.username || null, canManageAdmins: req.admin.via == "key" });
});

// numbers for the top of the accounts section. playtimeSeconds is null until the game servers report how long they ran to the backend.
// peakCcu: the most accounts connected at once, for all time and today (structs/ccu.js)
app.get("/api/admin/stats", requireAdmin, async (req, res) => {
    const peaks = require("../structs/ccu.js").peaks();

    res.json({
        accounts: await User.countDocuments(),
        online: new Set(global.Clients.map(client => client.accountId)).size,
        peakCcu: peaks.allTime,
        peakCcuToday: peaks.today,
        playtimeSeconds: null
    });
});

function escapeRegex(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function userCard(user, skins) {
    return {
        accountId: user.accountId,
        username: user.username,
        email: user.email,
        created: user.created,
        online: global.Clients.some(client => client.accountId == user.accountId),
        banned: user.banned === true,
        banReason: user.banReason || "",
        banCategory: user.banCategory || "",
        bannedUntil: user.bannedUntil || null,
        admin: user.admin === true,
        skin: skins[user.accountId] || ""
    };
}

// ?q=text (username, account id or email), ?filter=all|online|banned|admin, ?skip=0 (24 per page)
app.get("/api/admin/users", requireAdmin, async (req, res) => {
    const pageSize = 24;
    const query = {};
    const q = String(req.query.q || "").trim().slice(0, 100);
    const skip = Math.max(0, parseInt(req.query.skip) || 0);
    const filter = String(req.query.filter || "all");

    if (q) {
        const pattern = new RegExp(escapeRegex(q.toLowerCase()));
        query.$or = [{ username_lower: pattern }, { email: pattern }, { accountId: q }];
    }

    if (filter == "banned") query.banned = true;
    else if (filter == "admin") query.admin = true;
    else if (filter == "online") query.accountId = { $in: global.Clients.map(client => client.accountId) };

    const [total, users] = await Promise.all([
        User.countDocuments(query),
        User.find(query).sort({ username_lower: 1 }).skip(skip).limit(pageSize).lean()
    ]);

    const skins = {};

    for (const profiles of await Profile.find({ accountId: { $in: users.map(user => user.accountId) } }, { accountId: 1, "profiles.athena.stats.attributes.favorite_character": 1 }).lean()) {
        const skin = profiles.profiles && profiles.profiles.athena && profiles.profiles.athena.stats.attributes.favorite_character;
        if (skin) skins[profiles.accountId] = String(skin).replace(/^AthenaCharacter:/i, "");
    }

    res.json({ total, pageSize, users: users.map(user => userCard(user, skins)) });
});

async function findTarget(req, res) {
    const user = await User.findOne({ accountId: String(req.params.accountId) }).lean();
    if (!user) res.status(404).json({ error: "account not found" });

    return user;
}

// the reasons to pick from when banning: what the game itself knows (structs/banreasons.js)
app.get("/api/admin/ban-reasons", requireAdmin, (req, res) => {
    res.json({ reasons: banReasons.REASONS.map(({ id, label, description }) => ({ id, label, description })) });
});

// body: { hours: 24 | null (permanent), category: "exploiting" | ... | "custom", reason: "why" (needed for "custom", the reason's name otherwise) }
app.post("/api/admin/users/:accountId/ban", requireAdmin, async (req, res) => {
    const { hours, category = banReasons.CUSTOM } = req.body || {};
    const preset = banReasons.find(category);
    let reason = (req.body || {}).reason;

    if (category != banReasons.CUSTOM && !preset) return res.status(400).json({ error: "unknown ban reason" });
    if (preset && (typeof reason != "string" || !reason.trim())) reason = preset.label;

    if (hours !== null && !(typeof hours == "number" && hours > 0 && hours <= 24 * 365 * 20)) return res.status(400).json({ error: "hours must be a number above 0, or null for a permanent ban" });
    if (typeof reason != "string" || !reason.trim()) return res.status(400).json({ error: "give a reason" });
    if (reason.length > 300) return res.status(400).json({ error: "the reason is too long" });

    const user = await findTarget(req, res);
    if (!user) return;
    if (req.admin.accountId == user.accountId) return res.status(400).json({ error: "you can not ban yourself" });
    if (user.admin && req.admin.via != "key") return res.status(403).json({ error: "only the API key can ban an admin" });

    const online = bans.isOnline(user.accountId);

    res.json({ bannedUntil: await bans.ban(user.accountId, hours, reason.trim(), category), online });
});

app.post("/api/admin/users/:accountId/unban", requireAdmin, async (req, res) => {
    const user = await findTarget(req, res);
    if (!user) return;

    await bans.unban(user.accountId);
    res.json({ ok: true });
});

app.post("/api/admin/users/:accountId/kick", requireAdmin, async (req, res) => {
    const user = await findTarget(req, res);
    if (!user) return;

    res.json({ kicked: bans.kick(user.accountId) });
});

// body: { admin: true | false }, only with the API key
app.post("/api/admin/users/:accountId/admin", requireKey, async (req, res) => {
    if (typeof (req.body || {}).admin != "boolean") return res.status(400).json({ error: "send { \"admin\": true } or { \"admin\": false }" });

    const user = await findTarget(req, res);
    if (!user) return;

    await User.updateOne({ accountId: user.accountId }, { $set: { admin: req.body.admin } });
    res.json({ admin: req.body.admin });
});

// the holiday snow level of the game servers (structs/snowsettings.js)
app.get("/api/admin/snow", requireAdmin, async (req, res) => {
    const status = await snowSettings.status();
    const events = (await timelineEvents.all()).filter(event => !event.linkedTo).map(event => ({ id: String(event._id), label: event.label }));

    res.json({ settings: status.settings, level: status.level, following: status.following, active: status.active, events });
});

app.put("/api/admin/snow", requireAdmin, async (req, res) => {
    try {
        await snowSettings.set(req.body);

        const status = await snowSettings.status();
        const events = (await timelineEvents.all()).filter(event => !event.linkedTo).map(event => ({ id: String(event._id), label: event.label }));

        res.json({ settings: status.settings, level: status.level, following: status.following, active: status.active, events });
    } catch (err) {
        failure(res, err);
    }
});

// timeline and seasonal events (structs/timelineevents.js)
app.get("/api/admin/timeline", requireAdmin, async (req, res) => {
    res.json({ events: await timelineEvents.allWithWindows(), servers: timelineEvents.buildKeys() || [] });
});

function failure(res, err) {
    res.status(err.status || 500).json({ error: err.message });
}

app.post("/api/admin/timeline", requireAdmin, async (req, res) => {
    try {
        res.json(await timelineEvents.create(req.body));
    } catch (err) {
        failure(res, err);
    }
});

app.put("/api/admin/timeline/:id", requireAdmin, async (req, res) => {
    try {
        const event = await timelineEvents.update(req.params.id, req.body);
        if (!event) return res.status(404).json({ error: "not found" });

        res.json(event);
    } catch (err) {
        failure(res, err);
    }
});

app.delete("/api/admin/timeline/:id", requireAdmin, async (req, res) => {
    try {
        if (!await timelineEvents.remove(req.params.id)) return res.status(404).json({ error: "not found" });

        res.json({ ok: true });
    } catch (err) {
        failure(res, err);
    }
});

// puts an entry that ships with the backend back to its shipped name, description, seasons and builds
app.post("/api/admin/timeline/:id/reset", requireAdmin, async (req, res) => {
    try {
        const event = await timelineEvents.reset(req.params.id);
        if (!event) return res.status(404).json({ error: "not found" });

        res.json(event);
    } catch (err) {
        failure(res, err);
    }
});

module.exports = app;

// ---- Invite keys: one key lets one person create an account on the account settings page, even with sign up turned off ----
app.get("/api/admin/invites", requireAdmin, async (req, res) => {
    res.json({ invites: await invites.list(), max: invites.MAX_AT_ONCE });
});

// body: { note?, expiresInDays? (empty = never), count? (1-50) }
app.post("/api/admin/invites", requireAdmin, async (req, res) => {
    const body = req.body || {};

    try {
        const made = await invites.create({
            note: body.note === undefined ? "" : body.note,
            expiresInDays: body.expiresInDays === undefined || body.expiresInDays === null || body.expiresInDays === "" ? null : body.expiresInDays,
            count: body.count === undefined ? 1 : body.count
        }, req.admin.username || "API key");

        res.json({ invites: made });
    } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        throw err;
    }
});

app.delete("/api/admin/invites/:code", requireAdmin, async (req, res) => {
    if (!await invites.remove(req.params.code)) return res.status(404).json({ error: "no such invite key" });

    res.json({ ok: true });
});
