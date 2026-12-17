const fs = require("fs");
const path = require("path");

// GET /fortnite/api/game/v2/world/info: the theaters (Stonewood, Plankerton ...), their missions and the mission alerts.
// responses/Campaign/world.json is built by tools/stw_templates.js; its mission timestamps are a placeholder that is replaced
// by the next refresh (the missions rotate every 6 hours in the seasons before 9).
const PLACEHOLDER = /2017-07-25T23:59:59\.999Z/g;

let source = null;

function load() {
    if (!source) source = fs.readFileSync(path.join(__dirname, "..", "..", "responses", "Campaign", "world.json"), "utf8");
    return source;
}

function nextRefresh(now = new Date()) {
    const date = new Date(now);
    const hour = date.getHours();

    if (hour < 6) date.setHours(5, 59, 59, 999);
    else if (hour < 12) date.setHours(11, 59, 59, 999);
    else if (hour < 18) date.setHours(17, 59, 59, 999);
    else date.setHours(23, 59, 59, 999);

    return date.toISOString();
}

// {"en": "Stonewood", "de": "Steinwald", ...} -> "Stonewood"
function pickLanguage(obj, language) {
    if (Array.isArray(obj)) {
        obj.forEach(item => pickLanguage(item, language));
    } else if (obj && typeof obj == "object") {
        for (const key in obj) {
            const value = obj[key];
            if (!value || typeof value != "object") continue;

            if (!Array.isArray(value) && (typeof value[language] == "string" || typeof value.en == "string")) obj[key] = value[language] || value.en;
            else pickLanguage(value, language);
        }
    }
}

function languageOf(req) {
    const header = req.headers["accept-language"];
    if (!header) return "en";

    if (header.includes("-") && header != "es-419" && header != "pt-BR") return header.split("-")[0];
    return header;
}

function getWorld(req, season) {
    const world = JSON.parse(load().replace(PLACEHOLDER, nextRefresh()));
    const seasonal = world.Seasonal && world.Seasonal[`Season${season}`];

    if (seasonal) {
        world.theaters = world.theaters.concat(seasonal.theaters);
        world.missions = world.missions.concat(seasonal.missions);
        world.missionAlerts = world.missionAlerts.concat(seasonal.missionAlerts);
    }

    delete world.Seasonal;
    pickLanguage(world, languageOf(req));

    return world;
}

module.exports = {
    getWorld,
    nextRefresh
};
