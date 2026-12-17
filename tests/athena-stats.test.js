// node tests/athena-stats.test.js
// Challenge progress from the game server's stat facts (structs/athenaStats.js) on a copy of the default athena profile after a quest
// login: Week 1's ammo box search (5 in a single match) and headshot damage (500), and the tag matching behind them.
const assert = require("assert");
const quests = require("../structs/athenaQuests.js");
const stats = require("../structs/athenaStats.js");

const profile = JSON.parse(JSON.stringify(require("../Config/DefaultProfiles/athena.json")));
quests.clientQuestLogin(profile, 7);

const quest = templateId => Object.entries(profile.items).find(([, item]) => item.templateId.toLowerCase() == templateId)?.[1];
const ammo = () => quest("quest:quest_br_interact_chain_chests_search_a");
const headshot = () => quest("quest:quest_br_damage_headshot");

const ammoBox = { type: "Interact", amount: 1, target: ["Building.Type.Container.Ammobox"], source: ["Homebase.Class"] };
const chest = { type: "Interact", amount: 1, target: ["Building.Type.Container.Chest"], source: ["Homebase.Class"] };

// matching
assert.ok(stats.matchingStats(ammoBox).has("interact_athena_ammobox"), "ammo box row");
assert.ok(!stats.matchingStats(chest).has("interact_athena_ammobox"), "a chest is not an ammo box");
assert.ok(stats.matchingStats({ type: "Damage", amount: 10, source: ["Homebase.Class", "Gameplay.Damage.Critical"] }).has("damage_athena_player_head_shots"), "headshot row");
assert.ok(!stats.matchingStats({ type: "Damage", amount: 10, source: ["Homebase.Class"] }).has("damage_athena_player_head_shots"), "body shot is not a headshot");
assert.ok(stats.matchingStats({ type: "Damage", amount: 10, source: ["Homebase.Class", "Weapon.Melee.Impact.Pickaxe"] }).has("damage_athena_player_with_pickaxe"), "pickaxe by its weapon tag");
console.log("ok 1 tag matching");

// ammo boxes: 4 in match A, then a new match starts again
assert.strictEqual(ammo().attributes.quest_state, "Active");
for (let i = 0; i < 4; i++) stats.applyFact(profile, 7, ammoBox, "match-a");
assert.strictEqual(ammo().attributes.completion_battlepass_chain_chests_search_a, 4);
stats.applyFact(profile, 7, chest, "match-a");
assert.strictEqual(ammo().attributes.completion_battlepass_chain_chests_search_a, 4, "chests do not count");
stats.applyFact(profile, 7, ammoBox, "match-b");
assert.strictEqual(ammo().attributes.completion_battlepass_chain_chests_search_a, 1, "single match: starts again in a new match");
console.log("ok 2 ammo boxes count per match");

for (let i = 0; i < 4; i++) stats.applyFact(profile, 7, ammoBox, "match-b");
assert.strictEqual(ammo().attributes.quest_state, "Claimed", "5 ammo boxes in one match complete stage 1");
assert.ok(quest("quest:quest_br_interact_chain_chests_search_b"), "stage 2 granted");
console.log("ok 3 stage 1 done, stage 2 granted");

// headshots: 500 (the game's count, not v1's 250)
const result = stats.applyFact(profile, 7, { type: "Damage", amount: 300, target: ["Athena.Player"], source: ["Homebase.Class", "Gameplay.Damage.Critical"] }, "match-b");
assert.strictEqual(headshot().attributes.completion_battlepass_damage_athena_player_head_shots, 300);
assert.strictEqual(headshot().attributes.quest_state, "Active", "300 of 500");
stats.applyFact(profile, 7, { type: "Damage", amount: 300, target: ["Athena.Player"], source: ["Homebase.Class"] }, "match-b");
assert.strictEqual(headshot().attributes.completion_battlepass_damage_athena_player_head_shots, 300, "body shots do not count");
stats.applyFact(profile, 7, { type: "Damage", amount: 250, target: ["Athena.Player"], source: ["Homebase.Class", "Gameplay.Damage.Critical"] }, "match-c");
assert.strictEqual(headshot().attributes.completion_battlepass_damage_athena_player_head_shots, 500, "capped at 500, carried over between matches");
assert.strictEqual(headshot().attributes.quest_state, "Claimed");
assert.ok(result.progressed.includes(headshot().templateId));
console.log("ok 4 headshot damage 500 over two matches");

console.log("athena stats: all tests passed");
