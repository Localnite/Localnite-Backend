// Builds the Save the World profile templates and the world map for the 7.20 client from Lawin V1's data.
//
//   node tools/stw_templates.js [path to LawinServer V1] [file list of the build's paks]
//
// The file list comes from tools/ListPaks:  dotnet run --project tools/ListPaks -- <Paks dir> <aes key> s7_files.txt
//
// V1 targets modern clients, so it holds heroes, schematics, quests and mission generators that 7.20 does not have. Every
// template whose asset is not a package of the 7.20 client (ObjectsDump.txt of the build) is dropped and the references to it
// are cleaned. Types that are not assets (homebase nodes, collection book pages, loadouts ...) are kept as they are.
const fs = require("fs");
const path = require("path");

const V1 = process.argv[2] || path.join(__dirname, "..", "..", "LawinServer");
const FILES = process.argv[3] || path.join(__dirname, "s7_files.txt");
const OUT = path.join(__dirname, "..", "Config", "STW");
const RESPONSES = path.join(__dirname, "..", "responses", "Campaign");

// lowercase asset name -> package path, and the set of lowercase package paths
const assets = new Map();
const packages = new Set();
for (const line of fs.readFileSync(FILES, "utf8").split("\n")) {
    const m = line.trim().match(/^FortniteGame\/Content\/(.+)\.uasset$/);
    if (!m) continue;
    assets.set(m[1].split("/").pop().toLowerCase(), "/Game/" + m[1]);
    packages.add("/game/" + m[1].toLowerCase());
}
console.log(`${assets.size} assets in the paks`);

// item types whose templates are assets of the client: a template of these types that is missing from the dump does not exist in 7.20
const ASSET_TYPES = new Set(["Hero", "Schematic", "Worker", "Defender", "Quest", "AccountResource", "ConversionControl", "Ingredient", "Weapon", "Ammo", "WorldItem", "Outpost", "DeployableBaseCloudSave", "PersonalVehicle", "Stat", "Quota", "ConsumableAccountItem"]);
// types that have no asset in 7.20 at all
const DROP_TYPES = new Set(["TeamPerk", "PrerollData"]);

// rows of the collection book DataTable of the 7.20 build (Config/STW/s7_collection_book_pages.json); the later pages are unknown to the client
const bookPages = new Set(JSON.parse(fs.readFileSync(path.join(OUT, "s7_collection_book_pages.json"), "utf8")).map(name => name.toLowerCase()));

function exists(templateId) {
    const [type, name] = templateId.split(":");
    if (DROP_TYPES.has(type)) return false;
    if (type == "CollectionBookPage") return bookPages.has(name.toLowerCase());
    // the 7.20 crafting table has no recipe for the hydraulic launcher schematics
    if (type == "Schematic" && /hydraulic/i.test(name)) return false;
    if (!ASSET_TYPES.has(type)) return true;
    return assets.has(name.toLowerCase());
}

function read(name) { return JSON.parse(fs.readFileSync(path.join(V1, "profiles", name + ".json"), "utf8")); }

function clean(profile, accountId) {
    const dropped = {};
    const ids = new Set();

    for (const id of Object.keys(profile.items)) {
        if (exists(profile.items[id].templateId)) { ids.add(id); continue; }
        const type = profile.items[id].templateId.split(":")[0];
        dropped[type] = (dropped[type] || 0) + 1;
        delete profile.items[id];
    }

    profile.accountId = accountId;
    profile.rvn = 1;
    profile.commandRevision = 1;
    profile.wipeNumber = 1;
    delete profile._id;
    delete profile.created;
    delete profile.updated;

    return dropped;
}

fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(RESPONSES, { recursive: true });

// the commander of the default loadout must exist
const firstHero = ids => Object.keys(ids).find(id => id.startsWith("Hero:"));

for (const name of ["campaign", "theater0", "outpost0", "metadata", "collection_book_people0", "collection_book_schematics0", "common_public", "collections"]) {
    const profile = read(name);
    const dropped = clean(profile, "{{accountId}}");

    // the collection book lists its pages in the stats
    if (profile.stats.attributes.collection_book && profile.stats.attributes.collection_book.pages) profile.stats.attributes.collection_book.pages = profile.stats.attributes.collection_book.pages.filter(page => exists(page));

    if (name == "campaign") {
        const fallback = firstHero(profile.items);

        // some schematics of V1 carry garbage for this array
        for (const item of Object.values(profile.items)) {
            if (item.templateId.startsWith("Schematic:") && item.attributes.alteration_base_rarities !== undefined && !Array.isArray(item.attributes.alteration_base_rarities)) item.attributes.alteration_base_rarities = [];
        }

        // the account has played the tutorial: without this the client starts the onboarding cinematic and mission
        for (const item of Object.values(profile.items)) {
            if (!/^Quest:homebaseonboarding$/i.test(item.templateId)) continue;
            item.attributes.quest_state = "Claimed";
            for (const key of Object.keys(item.attributes)) if (key.startsWith("completion_")) item.attributes[key] = 1;
        }

        for (const item of Object.values(profile.items)) {
            if (item.templateId.startsWith("CampaignHeroLoadout:")) {
                for (const slot in item.attributes.crew_members) {
                    const ref = item.attributes.crew_members[slot];
                    if (ref && !profile.items[ref] && !profile.items[ref.replace(/^Worker:/, "")]) item.attributes.crew_members[slot] = slot == "commanderslot" ? fallback : "";
                }
                item.attributes.team_perk = "";
            }
        }

        // 7.20 has no team perks and no loadout page of the later seasons
        delete profile.stats.attributes.selected_team_perk;
    }

    fs.writeFileSync(path.join(OUT, name + ".json"), JSON.stringify(profile));
    console.log(`${name}: ${Object.keys(profile.items).length} items kept, dropped ${JSON.stringify(dropped)}`);
}

// the world map: keep the missions whose generator exists in 7.20
const world = JSON.parse(fs.readFileSync(path.join(V1, "responses", "Campaign", "worldstw.json"), "utf8"));
const generatorExists = generator => packages.has(generator.split(".")[0].toLowerCase());

function filterWorld(w) {
    let kept = 0, dropped = 0;

    for (const entry of w.missions) {
        const before = entry.availableMissions.length;
        entry.availableMissions = entry.availableMissions.filter(m => generatorExists(m.missionGenerator));
        kept += entry.availableMissions.length;
        dropped += before - entry.availableMissions.length;
    }

    return { kept, dropped };
}

const base = { theaters: world.theaters, missions: world.missions, missionAlerts: world.missionAlerts };
console.log("world base", filterWorld(base));
const seasonal = world.Seasonal.Season7 ? { theaters: world.Seasonal.Season7.theaters, missions: world.Seasonal.Season7.missions, missionAlerts: world.Seasonal.Season7.missionAlerts } : { theaters: [], missions: [], missionAlerts: [] };
console.log("world season 7", filterWorld(seasonal));
fs.writeFileSync(path.join(RESPONSES, "world.json"), JSON.stringify({ ...base, Seasonal: { Season7: seasonal } }));

for (const file of ["cardPackData", "dailyRewards", "expeditionData", "heroNames", "quests", "rewards", "survivorData", "transformItemIDS"]) {
    fs.copyFileSync(path.join(V1, "responses", "Campaign", file + ".json"), path.join(RESPONSES, file + ".json"));
}

// the daily quests the client can have: only the ones the 7.20 paks know
const quests = JSON.parse(fs.readFileSync(path.join(RESPONSES, "quests.json"), "utf8"));
const before = quests.Daily.length;
quests.Daily = quests.Daily.filter(q => assets.has(q.templateId.split(":")[1].toLowerCase()));
console.log(`daily quests: ${quests.Daily.length} of ${before}`);
fs.writeFileSync(path.join(RESPONSES, "quests.json"), JSON.stringify(quests));
