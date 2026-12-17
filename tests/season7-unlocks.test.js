// node tests/season7-unlocks.test.js
// Account page, Season 7: resetting the level, and removing the battle pass and challenge cosmetics (structs/season7unlocks.js), on a copy
// of the default athena profile with some of them equipped. Nothing here touches the database.
const assert = require("assert");
const s7 = require("../structs/season7unlocks.js");

const profile = JSON.parse(JSON.stringify(require("../Config/DefaultProfiles/athena.json")));
const attributes = profile.stats.attributes;
const has = templateId => Object.values(profile.items).some(item => item.templateId.toLowerCase() == templateId.toLowerCase());

const unlockables = s7.season7Unlockables();
assert.ok(unlockables.size > 100, "battle pass and challenge cosmetics known");
assert.ok(unlockables.has("athenacharacter:cid_288_athena_commando_m_iceking"), "Ice King (battle pass)");
assert.ok(unlockables.has("athenacharacter:cid_332_athena_commando_m_prisoner"), "The Prisoner (Snowfall challenges)");

// equip some of them
const slots = profile.items[attributes.loadouts[0]].attributes.locker_slots_data.slots;
slots.Character.items = ["AthenaCharacter:cid_288_athena_commando_m_iceking"];
slots.Pickaxe.items = ["AthenaPickaxe:pickaxe_id_133_iceking"];
slots.Dance.items[1] = "AthenaDance:eid_iceking";
attributes.favorite_character = "AthenaCharacter:cid_288_athena_commando_m_iceking";
attributes.favorite_pickaxe = "AthenaPickaxe:pickaxe_id_133_iceking";
attributes.favorite_dance = ["AthenaDance:eid_dancemoves", "AthenaDance:eid_iceking", "", "", "", ""];

const shopSkin = Object.values(profile.items).find(item => /^athenacharacter:/i.test(item.templateId) && !unlockables.has(item.templateId.toLowerCase())).templateId;
const before = Object.keys(profile.items).length;

// level
s7.resetLevelOfProfile(profile);
assert.deepStrictEqual([attributes.level, attributes.xp, attributes.book_level, attributes.book_xp], [1, 0, 1, 0], "level and tier back to 1");
console.log("ok 1 level reset");

// unlockables
const removed = s7.removeFromProfile(profile);
assert.strictEqual(removed, 112, "all 112 Season 7 unlockables removed");
assert.strictEqual(Object.keys(profile.items).length, before - removed);
assert.ok(!has("AthenaCharacter:cid_288_athena_commando_m_iceking") && !has("AthenaCharacter:cid_332_athena_commando_m_prisoner"));
assert.ok(has(shopSkin), "shop skins stay");
assert.strictEqual(slots.Character.items[0], "", "equipped skin cleared");
assert.strictEqual(slots.Pickaxe.items[0], "AthenaPickaxe:defaultpickaxe", "equipped pickaxe back to the default");
assert.strictEqual(slots.Dance.items[1], "", "emote slot cleared");
assert.strictEqual(slots.Dance.items[0], "AthenaDance:eid_dancemoves", "other emotes stay");
assert.strictEqual(attributes.favorite_character, "");
assert.strictEqual(attributes.favorite_pickaxe, "AthenaPickaxe:defaultpickaxe");
assert.deepStrictEqual(attributes.favorite_dance.slice(0, 2), ["AthenaDance:eid_dancemoves", ""]);
assert.strictEqual(attributes.book_purchased, false, "battle pass not bought");
assert.strictEqual(s7.removeFromProfile(profile), 0, "a second run removes nothing");
console.log(`ok 2 removed ${removed} cosmetics, un-equipped them, battle pass not bought`);

console.log("season 7 unlocks: all tests passed");
