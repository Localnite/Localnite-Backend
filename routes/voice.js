const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const app = express.Router();

const { verifyToken } = require("../tokenManager/tokenVerify.js");
const error = require("../structs/error.js");

// REALM in .env. It must be the same as FortVoice's
const VIVOX_REALM = require("../structs/network.js").realm();
// The key shared with FortVoice. Whichever server starts first creates the file
function loadKey() {
    if (process.env.VIVOX_SIGNING_KEY) return process.env.VIVOX_SIGNING_KEY;

    const file = path.join(os.homedir(), ".config", "fortvoice", "signing.key");
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
        fs.writeFileSync(file, crypto.randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
    } catch (err) {
        if (err.code !== "EEXIST") throw err;
    }
    const key = fs.readFileSync(file, "utf8").trim();
    if (key.length < 32) throw new Error(`${file} is too short, delete it and restart both servers`);
    return key;
}

const SIGNING_KEY = loadKey();

let serial = 0;

const b64url = (data) => Buffer.from(data).toString("base64url");
const userUri = (accountId) => `sip:.${accountId}.@${VIVOX_REALM}`;

// Vivox access token: an empty header, the claims, and an HMAC-SHA256 of both
function vivoxToken(claims) {
    const payload = {
        iss: "fortvoice",
        exp: Math.floor(Date.now() / 1000) + 90,
        vxi: ++serial,
        ...claims
    };
    const body = `${b64url("{}")}.${b64url(JSON.stringify(payload))}`;
    return `${body}.${b64url(crypto.createHmac("sha256", SIGNING_KEY).update(body).digest())}`;
}

// A player may only get tokens for their own account
function ownAccount(req, res, next) {
    if (req.user.accountId === req.params.accountId) return next();

    error.createError(
        "errors.com.epicgames.common.authorization.authorization_failed",
        `Authorization failed for ${req.originalUrl}`,
        [req.originalUrl], 1032, undefined, 403, res
    );
}

app.get("/fortnite/api/game/v2/voice/:accountId/login", verifyToken, ownAccount, (req, res) => {
    console.log(`[VOICE] login token for ${req.params.accountId}`);
    res.json({ token: vivoxToken({ vxa: "login", f: userUri(req.params.accountId) }) });
});

// The channel name matches what the client passes to JoinPartyChannelUsingToken
app.all("/fortnite/api/game/v2/voice/:accountId/join/:channelId", verifyToken, ownAccount, (req, res) => {
    console.log(`[VOICE] join ${req.method} channel=${req.params.channelId} for ${req.params.accountId}`);
    res.json({
        token: vivoxToken({
            vxa: "join",
            f: userUri(req.params.accountId),
            t: `sip:confctl-g-Party-${req.params.channelId}@${VIVOX_REALM}`
        })
    });
});

module.exports = app;
