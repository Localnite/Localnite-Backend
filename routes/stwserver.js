const express = require("express");
const app = express.Router();

const log = require("../structs/log.js");
const User = require("../model/user.js");
const stwProfiles = require("../structs/stw/profiles.js");
const stwSessions = require("../matchmaker/stwsessions.js");

// What a Save the World mission server asks the backend for. The 7.30 server (FortMcpWorlds) POSTs /world/validate?sessionId=... to learn which
// zone instance it hosts. Every server hosts the Onboarding Fort mission for now, so that is what is answered (the 7.30 paks hold many more zone maps:
// Zone_Outpost_Stonewood and the other storm shields, the Temperate/Arid mission tiles, unique zones; checked 2026-11-07).
// The key names follow FortZoneInstanceInfo (WorldId, TheaterId, TheaterMissionId, TheaterMissionAlertId, ZoneThemeClass); the exact JSON the
// server expects is unverified, so every call is logged to see what it sends.
const ONBOARDING = {
    worldId: "B9C086B0D157446BB52C0648752201D3",
    theaterId: "8633333E41A86F67F78EAEAF25BF4735",
    theaterMissionId: "b9c086b0-d157-446b-b52c-0648752201d3",
    theaterMissionAlertId: "",
    zoneThemeClass: "/Game/World/ZoneThemes/Onboarding/ZT_OnboardingFort/BP_ZT_Onboarding_Fort.BP_ZT_Onboarding_Fort_C"
};

function zoneInstance(req, res) {
    log.backend(`STW server: ${req.method} ${req.originalUrl} body=${JSON.stringify(req.body)}`);
    res.json(ONBOARDING);
}

app.get("/fortnite/api/game/v2/world/validate", zoneInstance);
app.post("/fortnite/api/game/v2/world/validate", zoneInstance);

// The Zone server (Reboot, ZoneSearch.cpp ReportZoneCompleteToBackend) reports a won tutorial with the names of the players in it:
//   POST /fortnite/api/game/v2/stwserver/zone-complete  { usernames: [...] }
// A real server credited this on the MCP itself; here it marks "complete zone" of their HomebaseOnboarding quest, so their frontend goes on
// to the satellite movie and naming the homebase.
// A Zone server's heartbeat (Reboot, ZoneMatchmaking.cpp), every 10 s: it registers the server for the Save the World session search and
// answers its session id, the one its reservation beacon accepts. See matchmaker/stwsessions.js.
app.post("/fortnite/api/game/v2/stwserver/register", (req, res) => {

    const sessionId = stwSessions.register(req.body || {});
    if (!sessionId) return res.status(400).json({ error: "port and beaconPort are required" });

    res.json({ sessionId, key: stwSessions.keyHex(sessionId) });
});

app.get("/fortnite/api/game/v2/stwserver/sessions", (req, res) => {
    res.json(stwSessions.list());
});

app.post("/fortnite/api/game/v2/stwserver/zone-complete", async (req, res) => {

    const usernames = Array.isArray(req.body && req.body.usernames) ? req.body.usernames.filter(name => typeof name == "string") : [];
    const users = await User.find({ username_lower: { $in: usernames.map(name => name.toLowerCase()) } }).lean();
    const changed = await stwProfiles.completeOnboardingZone(users.map(user => user.accountId));

    log.backend(`STW server: zone won by ${JSON.stringify(usernames)}, onboarding zone completed for ${changed.length} account(s)`);
    res.json({ accounts: users.length, completed: changed.length });
});

// The backpack (theater0) of a player in a Zone, by backend username (structs/stw/profiles.js getBackpack/saveBackpack). The server reads it as plain lines (its C++ has no JSON reader), one item per line: path, count, loaded ammo, level, durability
// separated by tabs; it saves it as JSON { items: [{ templateId, path, count, loadedAmmo, level, durability }] }.
async function accountOf(username) {
    const user = await User.findOne({ username_lower: String(username || "").toLowerCase() }).lean();
    return user ? user.accountId : null;
}

app.get("/fortnite/api/game/v2/stwserver/backpack/:username", async (req, res) => {

    const accountId = await accountOf(req.params.username);
    if (!accountId) return res.status(404).type("text/plain").send("");

    const items = await stwProfiles.getBackpack(accountId);
    log.backend(`STW server: backpack of ${req.params.username} read, ${items.length} item(s)`);
    res.type("text/plain").send(items.map(item => [item.path, item.count, item.loadedAmmo, item.level, item.durability].join("\t")).join("\n"));
});

app.post("/fortnite/api/game/v2/stwserver/backpack/:username", async (req, res) => {

    const accountId = await accountOf(req.params.username);
    if (!accountId) return res.status(404).json({ error: "no such user" });

    const items = Array.isArray(req.body && req.body.items) ? req.body.items : [];
    const saved = await stwProfiles.saveBackpack(accountId, items);
    if (saved === null) return res.status(404).json({ error: "no theater0 profile" });

    log.backend(`STW server: backpack of ${req.params.username} saved, ${saved} item(s)`);
    res.json({ saved });
});

// The characters a homebase name may use, asked for by the "name your homebase" screen before it sends SetHomebaseName (without it the
// screen stayed on saving the homebase data, 2026-11-07). The same answer as LawinServer v1 (structure/main.js): code point ranges as
// start/end pairs, single extra code points, and code points excluded from the ranges.
const HOMEBASE_NAME_CHARS = {
    ranges: [
        48, 57, 65, 90, 97, 122, 192, 255, 260, 265, 280, 281,
        286, 287, 304, 305, 321, 324, 346, 347, 350, 351, 377, 380,
        1024, 1279, 1536, 1791, 4352, 4607, 11904, 12031, 12288, 12351, 12352, 12543,
        12592, 12687, 12800, 13055, 13056, 13311, 13312, 19903, 19968, 40959, 43360, 43391,
        44032, 55215, 55216, 55295, 63744, 64255, 65072, 65103, 65281, 65470, 131072, 173791,
        194560, 195103
    ],
    singlePoints: [
        32, 39, 45, 46, 95, 126
    ],
    excludedPoints: [
        208, 215, 222, 247
    ]
};

app.get("/fortnite/api/game/v2/homebase/allowed-name-chars", (req, res) => {
    res.json(HOMEBASE_NAME_CHARS);
});

module.exports = app;
