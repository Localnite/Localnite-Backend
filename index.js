require("dotenv").config();
const express = require("express");
const app = express();
const mongoose = require("mongoose");
const fs = require("fs");
const jwt = require("jsonwebtoken");
const config = require("./structs/network.js").withEnv(JSON.parse(fs.readFileSync("./Config/config.json").toString()));

const log = require("./structs/log.js");
const error = require("./structs/error.js");
const functions = require("./structs/functions.js");

if (!fs.existsSync("./ClientSettings")) fs.mkdirSync("./ClientSettings");

global.JWT_SECRET = functions.MakeID();
const PORT = config.PORT;

const tokens = JSON.parse(fs.readFileSync("./tokenManager/tokens.json").toString());

for (let tokenType in tokens) {
    for (let tokenIndex in tokens[tokenType]) {
        let decodedToken = jwt.decode(tokens[tokenType][tokenIndex].token.replace("eg1~", ""));

        if (DateAddHours(new Date(decodedToken.creation_date), decodedToken.hours_expire).getTime() <= new Date().getTime()) {
            tokens[tokenType].splice(Number(tokenIndex), 1);
        }
    }
}

fs.writeFileSync("./tokenManager/tokens.json", JSON.stringify(tokens, null, 2));

global.accessTokens = tokens.accessTokens;
global.refreshTokens = tokens.refreshTokens;
global.clientTokens = tokens.clientTokens;

global.exchangeCodes = [];

mongoose.connect(config.mongodb.database, () => {
    log.backend("App successfully connected to MongoDB!");

    require("./structs/stw/index.js").ensureProfiles().catch(err => log.error(`Adding the Save the World profiles failed: ${err.message}`));
    require("./structs/stwaccess.js").grantAll().catch(err => log.error(`Unlocking Save the World failed: ${err.message}`));
    require("./structs/aimassist.js").load().catch(err => log.error(`Loading the aim assist setting failed: ${err.message}`));
    require("./structs/setup.js").load().catch(err => log.error(`Loading the setup state failed: ${err.message}`));
    require("./structs/bans.js").start();
    require("./structs/ccu.js").start().catch(err => log.error(`Peak CCU tracking failed: ${err.message}`));
    require("./structs/timelineevents.js").all().catch(err => log.error(`Loading the timeline events failed: ${err.message}`));
    require("./structs/customcosmetics.js").syncAll().catch(err => log.error(`Cleaning custom cosmetics failed: ${err.message}`));
});

mongoose.connection.on("error", err => {
    log.error("MongoDB failed to connect, please make sure you have MongoDB installed and running.");
    throw err;
});

// a rejected promise in a route handler (Express 4 does not catch those) must not take the whole backend down
process.on("unhandledRejection", err => log.error(`Unhandled rejection: ${err && err.stack || err}`));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// TEMPORARY: logs every http request (headers, body, status and response) to http-debug.log, remove once the store works
app.use((req, res, next) => {
    const start = Date.now();
    let responseBody = "";

    const redact = text => String(text).replace(/("(?:password|access_token|refresh_token|exchange_code|token|client_secret)"\s*:\s*")[^"]*"/gi, '$1<redacted>"').replace(/((?:password|access_token|refresh_token|exchange_code)=)[^&\s]*/gi, "$1<redacted>");

    for (const method of ["json", "send"]) {
        const original = res[method];

        res[method] = function (body) {
            if (!responseBody && body !== undefined) responseBody = typeof body == "string" || Buffer.isBuffer(body) ? body.toString() : JSON.stringify(body);
            return original.apply(this, arguments);
        };
    }

    res.on("finish", () => {
        try {
            const headers = { ...req.headers };
            delete headers.cookie; // session cookies
            if (headers.authorization) headers.authorization = headers.authorization.split(" ")[0] + " <redacted>";
            if (headers["x-localnite-api-key"]) headers["x-localnite-api-key"] = "<redacted>";

            const entry = [
                `${new Date().toISOString()} ${req.method} ${req.originalUrl} -> ${res.statusCode} (${Date.now() - start}ms)`,
                `  req headers: ${JSON.stringify(headers)}`,
                req.method != "GET" ? `  req body: ${redact(JSON.stringify(req.body)).slice(0, 3000)}` : null,
                `  res body: ${redact(responseBody).slice(0, 3000)}`,
                ""
            ].filter(i => i !== null).join("\n") + "\n";

            fs.appendFileSync("./http-debug.log", entry);
            console.log(`${req.method} ${req.originalUrl} -> ${res.statusCode}`);
        } catch {}
    });

    next();
});

fs.readdirSync("./routes").forEach(fileName => {
    app.use(require(`./routes/${fileName}`));
});

app.listen(PORT, () => {
    log.backend(`App started listening on port ${PORT}`);

    require("./xmpp/xmpp.js");
    require("./matchmaker/matchmanager.js").start();
}).on("error", async (err) => {
    if (err.code == "EADDRINUSE") {
        log.error(`Port ${PORT} is already in use!\nClosing in 3 seconds...`);
        await functions.sleep(3000)
        process.exit(0);
    } else throw err;
});

// if endpoint not found, return this error
app.use((req, res, next) => {
    error.createError(
        "errors.com.epicgames.common.not_found", 
        "Sorry the resource you were trying to find could not be found", 
        undefined, 1004, undefined, 404, res
    );
});

function DateAddHours(pdate, number) {
    let date = pdate;
    date.setHours(date.getHours() + number);

    return date;
}
