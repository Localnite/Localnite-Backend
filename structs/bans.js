const User = require("../model/user.js");
const Profile = require("../model/profiles.js");
const functions = require("./functions.js");
const banReasons = require("./banreasons.js");

// Bans (optionally for a limited time, with a reason) and kicks. Expired bans are lifted by sweep().

function message(user) {
    const reason = user.banReason ? ` Reason: ${user.banReason}.` : "";

    if (!user.bannedUntil) return `You have been permanently banned from Fortnite.${reason}`;

    return `You have been banned from Fortnite until ${new Date(user.bannedUntil).toUTCString()}.${reason}`;
}

// drops the sessions of the account and closes its xmpp connection, returns whether there was one
function kick(accountId) {
    let had = false;

    const refresh = global.refreshTokens.findIndex(token => token.accountId == accountId);
    if (refresh != -1) { global.refreshTokens.splice(refresh, 1); had = true; }

    const access = global.accessTokens.findIndex(token => token.accountId == accountId);
    if (access != -1) { global.accessTokens.splice(access, 1); had = true; }

    const xmpp = global.Clients.find(client => client.accountId == accountId);
    if (xmpp) { xmpp.client.close(); had = true; }

    if (had) functions.UpdateTokens();

    return had;
}

// What the game shows of a ban (the ban_status stat, see McpBanInfo in the client). A permanent ban counts as 9999 days.
// The client's strings do not say whether it reads ban_status from common_core or from common_public, so both get it (a stat a profile does not use is ignored).
const BAN_PROFILES = ["common_core", "common_public"];
const NO_BAN = { bRequiresUserAck: false, banReasons: [], bBanHasStarted: false, banStartTimeUtc: "0001-01-01T00:00:00.000Z", banDurationDays: 0 };

async function writeBanStatus(accountId, status) {
    const profiles = await Profile.findOne({ accountId });
    if (!profiles) return;

    const changes = {};

    for (const id of BAN_PROFILES) {
        const profile = profiles.profiles[id];
        if (!profile || !profile.stats || !profile.stats.attributes) continue;

        profile.stats.attributes.ban_status = { ...status };
        profile.rvn += 1;
        profile.commandRevision += 1;
        profile.updated = new Date().toISOString();

        changes[`profiles.${id}`] = profile;
    }

    if (Object.keys(changes).length) await profiles.updateOne({ $set: changes });
}

function isOnline(accountId) {
    return (global.Clients || []).some(client => client.accountId == accountId);
}

// The game re-reads the profile when it gets this message, so a player who is in the lobby sees the ban notice (or has it taken away) at once
function nudge(accountId) {
    if (isOnline(accountId)) require("./vbucks.js").notifyProfileChanged(accountId);
}

// hours: a number, or null for a permanent ban. category: the id of a reason in banreasons.js, or "custom"
async function ban(accountId, hours, reason, category = banReasons.CUSTOM) {
    const now = new Date();
    const until = hours === null ? null : new Date(now.getTime() + hours * 3600 * 1000);
    const preset = banReasons.find(category);

    await User.updateOne({ accountId }, { $set: { banned: true, banReason: reason, bannedUntil: until, bannedAt: now, banCategory: preset ? preset.id : banReasons.CUSTOM } });
    await writeBanStatus(accountId, {
        bRequiresUserAck: true,
        banReasons: preset && preset.game ? [preset.game] : [],
        bBanHasStarted: true,
        banStartTimeUtc: now.toISOString(),
        banDurationDays: hours === null ? 9999 : Math.max(1, Math.ceil(hours / 24))
    }).catch(() => {});

    // A player who is online keeps their session: the game shows the ban notice from ban_status, and everything else already refuses a banned account.
    // The sessions of one who is not online are dropped, so they meet the ban message when they log in.
    if (isOnline(accountId)) nudge(accountId);
    else kick(accountId);

    return until;
}

const LIFTED = { banned: false, banReason: "", bannedUntil: null, bannedAt: null, banCategory: "" };

async function unban(accountId) {
    await User.updateOne({ accountId }, { $set: LIFTED });
    await writeBanStatus(accountId, { ...NO_BAN }).catch(() => {});
    nudge(accountId);
}

async function sweep() {
    const expired = await User.find({ banned: true, bannedUntil: { $ne: null, $lte: new Date() } }, { accountId: 1 }).lean();
    if (!expired.length) return;

    await User.updateMany({ accountId: { $in: expired.map(user => user.accountId) } }, { $set: LIFTED });

    for (const user of expired) {
        await writeBanStatus(user.accountId, { ...NO_BAN }).catch(() => {});
        nudge(user.accountId);
    }
}

function start() {
    sweep().catch(() => {});
    setInterval(() => sweep().catch(() => {}), 15000).unref();
}

module.exports = { message, kick, ban, unban, sweep, start, isOnline, BAN_PROFILES };
