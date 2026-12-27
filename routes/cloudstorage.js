const express = require("express");
const app = express.Router();
const fs = require("fs");
const crypto = require("crypto");
const path = require("path");

const { verifyToken, verifyClient } = require("../tokenManager/tokenVerify.js");
const functions = require("../structs/functions.js");
const modpaks = require("../structs/modpaks.js");
const aimassist = require("../structs/aimassist.js");
const network = require("../structs/network.js");

let seasons = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];

// The lobby only offers playlists listed in FrontEndPlaylistData, so the modded playlists in the installed mod paks are added
// to DefaultGame.ini. The game reads this file at login: a playlist installed later shows up after logging in again.
function modPlaylistLines() {
    let playlists = [];

    try {
        playlists = modpaks.scan().playlists;
    } catch (err) {
        return "";
    }

    if (playlists.length == 0) return "";

    const lines = playlists.map((rules, index) =>
        `+FrontEndPlaylistData=(PlaylistName=${rules.name}, PlaylistAccess=(bEnabled=true, bIsDefaultPlaylist=false, bVisibleWhenDisabled=false, bDisplayAsNew=true, bDisplayAsLimitedTime=false, DisplayPriority=${30 + index}))`);

    return `\n\n; Modded playlists from the installed mod paks (added by the backend)\n[/Script/FortniteGame.FortGameInstance]\n${lines.join("\n")}\n`;
}

// a hotfix file as the game gets it
function cloudFile(name, userAgent) {
    const file = path.join(__dirname, "..", "CloudStorage", path.basename(name));
    if (!fs.existsSync(file)) return null;

    let data = fs.readFileSync(file);
    if (file.toLowerCase().endsWith(".ini")) data = Buffer.from(network.hotfix(path.basename(file), data.toString("latin1")), "latin1");
    if (path.basename(name).toLowerCase() != "defaultgame.ini") return data;

    const aimLines = aimassist.appliesTo(userAgent) ? aimassist.hotfixLines() : "";
    return Buffer.concat([data, Buffer.from(modPlaylistLines() + aimLines, "utf8")]);
}

app.get("/fortnite/api/cloudstorage/system", (req, res) => {
    const dir = path.join(__dirname, "..", "CloudStorage");

    let CloudFiles = [];

    fs.readdirSync(dir).forEach(name => {
        if (name.toLowerCase().endsWith(".ini")) {
            const ParsedFile = cloudFile(name, req.headers["user-agent"]).toString();
            const ParsedStats = fs.statSync(path.join(dir, name));

            CloudFiles.push({
                "uniqueFilename": name,
                "filename": name,
                "hash": crypto.createHash('sha1').update(ParsedFile).digest('hex'),
                "hash256": crypto.createHash('sha256').update(ParsedFile).digest('hex'),
                "length": ParsedFile.length,
                "contentType": "application/octet-stream",
                "uploaded": ParsedStats.mtime,
                "storageType": "S3",
                "storageIds": {},
                "doNotCache": true
            });
        }
    });

    res.json(CloudFiles);
});

app.get("/fortnite/api/cloudstorage/system/:file", (req, res) => {
    const data = cloudFile(req.params.file, req.headers["user-agent"]);

    if (data) return res.status(200).send(data);

    res.status(200).end();
});

// The mobile clients store their settings under their own file name (ClientSettingsAndroid.Sav / ClientSettingsIOS.Sav), the PC client uses
// ClientSettings.Sav. The server only accepted the PC name, so the phone's uploads were answered with 204 and thrown away (settings never saved),
// and its file listing named a file the phone never asked for. Each platform now gets its own file, so a phone and the PC don't overwrite each other.
function settingsFile(name) {
    const m = /^clientsettings(android|ios|xboxone)?\.sav$/i.exec(name || "");
    if (!m) return null;

    const raw = m[1] ? m[1].toLowerCase() : "";
    const platform = raw == "ios" ? "IOS" : raw == "android" ? "Android" : raw == "xboxone" ? "XboxOne" : "";
    return { platform: platform, filename: `ClientSettings${platform}.Sav` };
}

function settingsPath(dir, season, platform) {
    return path.join(dir, `ClientSettings-${season}${platform ? "-" + platform : ""}.Sav`);
}

app.get("/fortnite/api/cloudstorage/user/*/:file", verifyToken, (req, res) => {
    let clientSettingsPath = path.join(__dirname, "..", "ClientSettings", req.user.accountId);
    if (!fs.existsSync(clientSettingsPath)) fs.mkdirSync(clientSettingsPath);

    const settings = settingsFile(req.params.file);
    if (!settings) return res.status(200).end();

    const memory = functions.GetVersionInfo(req);
    if (!seasons.includes(memory.season)) return res.status(200).end();

    let file = settingsPath(clientSettingsPath, memory.season, settings.platform);

    if (fs.existsSync(file)) return res.status(200).send(fs.readFileSync(file));
    
    res.status(200).end();
});

app.get("/fortnite/api/cloudstorage/user/:accountId", verifyToken, (req, res) => {
    let clientSettingsPath = path.join(__dirname, "..", "ClientSettings", req.user.accountId);
    if (!fs.existsSync(clientSettingsPath)) fs.mkdirSync(clientSettingsPath);

    const memory = functions.GetVersionInfo(req);
    if (!seasons.includes(memory.season)) return res.json([]);
    
    const list = [];

    // a client is only told about its own platform's file
    const ua = String(req.headers["user-agent"] || "");
    const platform = /\bAndroid\b/i.test(ua) ? "Android" : /\b(IOS|iPhone|iPad)\b/i.test(ua) ? "IOS" : /\bXboxOne\b/i.test(ua) ? "XboxOne" : "";

    const file = settingsPath(clientSettingsPath, memory.season, platform);
    if (fs.existsSync(file)) {
        const ParsedFile = fs.readFileSync(file, 'latin1');
        const ParsedStats = fs.statSync(file);
        const name = `ClientSettings${platform}.Sav`;

        list.push({
            "uniqueFilename": name,
            "filename": name,
            "hash": crypto.createHash('sha1').update(ParsedFile).digest('hex'),
            "hash256": crypto.createHash('sha256').update(ParsedFile).digest('hex'),
            "length": Buffer.byteLength(ParsedFile),
            "contentType": "application/octet-stream",
            "uploaded": ParsedStats.mtime,
            "storageType": "S3",
            "storageIds": {},
            "accountId": req.user.accountId,
            "doNotCache": false
        });
    }

    res.json(list);
});

app.put("/fortnite/api/cloudstorage/user/*/:file", verifyToken, getRawBody, (req, res) => {
    if (Buffer.byteLength(req.rawBody) >= 400000) return res.status(403).json({ "error": "File size must be less than 400kb." });

    let clientSettingsPath = path.join(__dirname, "..", "ClientSettings", req.user.accountId);
    if (!fs.existsSync(clientSettingsPath)) fs.mkdirSync(clientSettingsPath);

    const settings = settingsFile(req.params.file);
    if (!settings) return res.status(204).end();

    const memory = functions.GetVersionInfo(req);
    if (!seasons.includes(memory.season)) return res.status(204).end();

    let file = settingsPath(clientSettingsPath, memory.season, settings.platform);
    fs.writeFileSync(file, req.rawBody, 'latin1');

    res.status(204).end();
});

function getRawBody(req, res, next) {
    if (req.headers["content-length"]) {
        if (Number(req.headers["content-length"]) >= 400000) return res.status(403).json({ "error": "File size must be less than 400kb." });
    }

    // Get raw body in encoding latin1 for ClientSettings
    try {
        req.rawBody = "";
        req.setEncoding("latin1");

        req.on("data", (chunk) => req.rawBody += chunk);
        req.on("end", () => next());
    } catch {
        res.status(400).json({ "error": "Something went wrong while trying to access the request body." });
    }
}

module.exports = app;
