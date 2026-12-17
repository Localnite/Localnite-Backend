const crypto = require("crypto");
const InviteKey = require("../model/invitekey.js");

// Invite keys: an admin makes them in the panel, each one lets one person create an account on the account settings page
// (routes/settings.js) even when config.json accounts.AllowSignUp is off. A key works once.

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
const MAX_AT_ONCE = 50;

function makeCode() {
    const bytes = crypto.randomBytes(10);
    const chars = Array.from(bytes, byte => ALPHABET[byte % ALPHABET.length]).join("");

    return `${chars.slice(0, 5)}-${chars.slice(5)}`;
}

// what a person typed: upper case, without spaces; the dash is put back
function normalize(code) {
    const clean = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

    return clean.length == 10 ? `${clean.slice(0, 5)}-${clean.slice(5)}` : clean;
}

function fail(message) {
    const error = new Error(message);
    error.status = 400;
    throw error;
}

async function create({ note = "", expiresInDays = null, count = 1 }, createdBy) {
    if (typeof note != "string" || note.length > 100) fail("the note must be text of up to 100 characters");
    if (!Number.isInteger(count) || count < 1 || count > MAX_AT_ONCE) fail(`count must be a whole number from 1 to ${MAX_AT_ONCE}`);
    if (expiresInDays !== null && (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 3650)) fail("expiresInDays must be a whole number of days, or empty for no expiry");

    const expiresAt = expiresInDays === null ? null : new Date(Date.now() + expiresInDays * 86400000);
    const made = [];

    while (made.length < count) {
        try {
            made.push(await InviteKey.create({ code: makeCode(), note: note.trim(), created: new Date(), createdBy, expiresAt }));
        } catch (err) {
            if (err.code != 11000) throw err; // a code that exists already: try another
        }
    }

    return made.map(view);
}

function status(key, now = Date.now()) {
    if (key.usedBy === "") return "claimed"; // somebody is signing up with it right now
    if (key.usedBy) return "used";
    if (key.expiresAt && new Date(key.expiresAt).getTime() <= now) return "expired";

    return "unused";
}

function view(key) {
    return { code: key.code, note: key.note, created: key.created, createdBy: key.createdBy, expiresAt: key.expiresAt, usedBy: key.usedBy || null, usedAt: key.usedAt, status: status(key) };
}

async function list() {
    return (await InviteKey.find({}).sort({ created: -1 }).limit(500).lean()).map(view);
}

async function remove(code) {
    return (await InviteKey.deleteOne({ code: normalize(code) })).deletedCount > 0;
}

// Takes the key for one sign up (null when it does not exist, is used or has expired). Give it back with release() when the sign up fails,
// or finish it with finish().
async function claim(code) {
    return InviteKey.findOneAndUpdate(
        { code: normalize(code), usedBy: null, $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] },
        { $set: { usedBy: "", usedAt: new Date() } },
        { new: true }
    ).lean();
}

async function release(code) {
    await InviteKey.updateOne({ code: normalize(code) }, { $set: { usedBy: null, usedAt: null } });
}

async function finish(code, username) {
    await InviteKey.updateOne({ code: normalize(code) }, { $set: { usedBy: username, usedAt: new Date() } });
}

module.exports = { makeCode, normalize, create, list, remove, claim, release, finish, status, MAX_AT_ONCE };
