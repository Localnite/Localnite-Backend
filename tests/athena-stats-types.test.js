// node tests/athena-stats-types.test.js
// The other kinds of stat facts the game server reports (Reboot questStats.h): eliminations (with a weapon, at a named location: the
// rows with "Source.Tags HasTag ... || Target.Tags HasTag ..." conditions), visits, landings, items collected by rarity and dances at
// places, against real Season 7 quests on a copy of the default athena profile after a quest login.
const assert = require("assert");
const quests = require("../structs/athenaQuests.js");
const stats = require("../structs/athenaStats.js");

const profile = JSON.parse(JSON.stringify(require("../Config/DefaultProfiles/athena.json")));
quests.clientQuestLogin(profile, 7);

const item = templateId => Object.values(profile.items).find(i => i.templateId.toLowerCase() == templateId);
const progress = (templateId, objective) => item(templateId).attributes[`completion_${objective}`];
const fact = (type, source, target = [], amount = 1) => stats.applyFact(profile, 7, { type, amount, source, target }, "match-1");

// conditions
assert.strictEqual(stats.conditionHolds("Source.Tags HasTag Athena.Location.POI.TiltedTowers || Target.Tags HasTag Athena.Location.POI.TiltedTowers", ["athena.location.poi.tiltedtowers"], []), true);
assert.strictEqual(stats.conditionHolds("Source.Tags HasTag Athena.Location.POI.TiltedTowers || Target.Tags HasTag Athena.Location.POI.TiltedTowers", ["athena.location.poi.retailrow"], []), false);
assert.strictEqual(stats.conditionHolds("Athena.Kills >= 1", [], []), null, "other conditions are not evaluated");
console.log("ok 1 conditions");

// an elimination at Tilted Towers (the victim there): only Tilted's objective of the "different named locations" quest
fact("Kill", ["Homebase.Class", "Athena.Location.POI.RetailRow", "Weapon.Ranged.Assault.Standard"], ["Homebase.Class", "Athena.Player", "Athena.Location.POI.TiltedTowers"]);
assert.strictEqual(progress("quest:quest_br_eliminate_location_different", "battlepass_killingblow_athena_player_different_tiltedtowers"), 1);
assert.strictEqual(progress("quest:quest_br_eliminate_location_different", "battlepass_killingblow_athena_player_different_retailrow"), 1, "the killer stood in Retail Row: that counts too (Source || Target)");
assert.strictEqual(progress("quest:quest_br_eliminate_location_different", "battlepass_killingblow_athena_player_different_dustydivot"), 0);
console.log("ok 2 eliminations at named locations");

// shotgun eliminations (3)
for (let i = 0; i < 3; i++) fact("Kill", ["Homebase.Class", "Weapon.Ranged.Shotgun.Pump"], ["Homebase.Class", "Athena.Player"]);
assert.strictEqual(item("quest:quest_br_eliminate_weapon_shotgun").attributes.quest_state, "Claimed", "three shotgun eliminations");
console.log("ok 3 shotgun eliminations");

// visits: Snobby Shores and Pleasant Park (the game's quest; v1's list called it Risky Reels / Wailing Woods)
fact("Visit", ["Homebase.Class", "Athena.Location.POI.SnobbyShores"]);
assert.strictEqual(item("quest:quest_br_visit_twonamedlocs_chain_01_a").attributes.quest_state, "Active", "one of two");
fact("Visit", ["Homebase.Class", "Athena.Location.POI.PleasantPark"]);
assert.strictEqual(item("quest:quest_br_visit_twonamedlocs_chain_01_a").attributes.quest_state, "Claimed", "both visited");
console.log("ok 4 visits");

// landing at Lonely Lodge (stage 1 of the landing chain)
const landing = item("quest:quest_br_land_chain_01_a");
if (landing) {
    fact("Land", ["Homebase.Class", "Athena.Location.POI.RetailRow"]);
    assert.strictEqual(landing.attributes.quest_state, "Active", "landed elsewhere");
    fact("Land", ["Homebase.Class", "Athena.Location.POI.LonelyLodge"]);
    assert.strictEqual(landing.attributes.quest_state, "Claimed", "landed at Lonely Lodge");
    console.log("ok 5 landing");
} else console.log("skip 5 landing chain stage 1 not granted at login");

// items of every rarity
for (const rarity of ["Common", "Uncommon", "Rare", "VeryRare"]) fact("Collect", ["Homebase.Class"], [`Rarity.${rarity}`]);
assert.strictEqual(item("quest:quest_br_collect_item_all_rarity").attributes.quest_state, "Active", "no legendary yet");
fact("Collect", ["Homebase.Class"], ["Rarity.SuperRare", "Weapon.Ranged.Assault"]);
assert.strictEqual(item("quest:quest_br_collect_item_all_rarity").attributes.quest_state, "Claimed", "every rarity");
console.log("ok 6 every rarity");

// dancing at a forbidden location
fact("Emote", ["Homebase.Class", "Athena.Location.Quest.Dance.Forbidden.03"]);
assert.strictEqual(progress("quest:quest_br_dance_scavengerhunt_forbidden", "battlepass_dance_athena_location_forbidden_03"), 1);
assert.strictEqual(progress("quest:quest_br_dance_scavengerhunt_forbidden", "battlepass_dance_athena_location_forbidden_01"), 0);
fact("Emote", ["Homebase.Class"]);
assert.strictEqual(progress("quest:quest_br_dance_scavengerhunt_forbidden", "battlepass_dance_athena_location_forbidden_01"), 0, "dancing anywhere else counts for nothing");
console.log("ok 7 dance at a location");

console.log("athena stat types: all tests passed");
