// node tests/athena-battlestars.test.js
// A challenge that rewards AccountResource:athenabattlestar must actually raise the battle pass tier (book_level),
// count the battle stars, and hand out the rewards of the tiers reached (structs/battlepass.js), just like a tier
// purchase does. Nothing here touches the database or a game.
const assert = require("assert");
const quests = require("../structs/athenaQuests.js");
const battlepass = require("../structs/battlepass.js");

const base = JSON.parse(JSON.stringify(require("../Config/DefaultProfiles/athena.json")));
const common = JSON.parse(JSON.stringify(require("../Config/DefaultProfiles/common_core.json")));
const season = 7;
const seasonData = quests.seasonQuests(season);
const pass = battlepass.passData(season);

// a quest whose reward is battle stars
const starQuest = Object.entries(seasonData.Quests).find(([, q]) => (q.rewards || []).some(r => /^accountresource:athenabattlestar$/i.test(r.templateId)));
assert.ok(starQuest, "the season has a battle star challenge");
const [questId, quest] = starQuest;
const stars = Number(quest.rewards.find(r => /^accountresource:athenabattlestar$/i.test(r.templateId)).quantity);
assert.ok(stars > 0, "the reward has a positive quantity");

// a stripped profile so the tier cosmetics are actually granted (the default profile already owns them)
function profileWithQuest(tier, purchased) {
    const p = JSON.parse(JSON.stringify(base));
    p.items = { [questId]: { templateId: quest.templateId, attributes: { quest_state: "Active" }, quantity: 1 } };
    p.stats.attributes.book_level = tier;
    p.stats.attributes.book_purchased = purchased;
    p.stats.attributes.battlestars = 0;
    p.stats.attributes.battlestars_season_total = 0;
    return p;
}

const startTier = 2;
const athena = profileWithQuest(startTier, true);
const changes = [];
const commonChanges = [];
const notifications = [];
quests.completeQuest(athena, changes, questId, season, notifications, common, commonChanges);

assert.strictEqual(athena.stats.attributes.book_level, startTier + stars, "the battle stars are tiers");
assert.strictEqual(athena.stats.attributes.battlestars, stars, "battle stars counted");
assert.strictEqual(athena.stats.attributes.battlestars_season_total, stars, "season battle stars counted");
assert.ok(changes.some(c => c.name == "book_level" && c.value == startTier + stars), "book_level change reported to the client");
assert.strictEqual(athena.items[questId].attributes.quest_state, "Claimed", "quest claimed");
assert.ok(notifications.some(n => n.type == "questClaim"), "claim notification");

// the tiers reached also give their pass rewards (free + paid, since the pass is owned)
const expected = [];
for (let tier = startTier + 1; tier <= startTier + stars; tier++) {
    for (const list of [pass.freeRewards[tier - 1] || {}, pass.paidRewards[tier - 1] || {}])
        for (const id of Object.keys(list)) if (/^athena/i.test(id)) expected.push(id.toLowerCase());
}
const granted = Object.values(athena.items).map(i => i.templateId.toLowerCase());
for (const id of expected) assert.ok(granted.includes(id), `tier reward ${id} granted`);
console.log(`ok 1 ${quest.templateId}: +${stars} stars -> tier ${athena.stats.attributes.book_level}, ${expected.length} tier cosmetics`);

// tiers are capped at the highest one, not past it
const capped = profileWithQuest(battlepass.MAX_TIER - 1, true);
quests.completeQuest(capped, [], questId, season, [], common, []);
assert.strictEqual(capped.stats.attributes.book_level, battlepass.MAX_TIER, "tiers capped at the maximum");
console.log(`ok 2 capped at tier ${battlepass.MAX_TIER}`);

// without the pass, challenge tiers still rise (only the free tier rewards)
const free = profileWithQuest(1, false);
quests.completeQuest(free, [], questId, season, [], common, []);
assert.strictEqual(free.stats.attributes.book_level, 1 + stars, "battle stars work without the pass bought");
const freeExpected = [];
for (let tier = 2; tier <= 1 + stars; tier++)
    for (const id of Object.keys(pass.freeRewards[tier - 1] || {})) if (/^athena/i.test(id)) freeExpected.push(id.toLowerCase());
const freeGranted = Object.values(free.items).map(i => i.templateId.toLowerCase());
for (const id of freeExpected) assert.ok(freeGranted.includes(id), `free tier reward ${id} granted`);
const paidOnly = Object.keys(pass.paidRewards[1] || {}).find(id => /^athena/i.test(id) && !(pass.freeRewards[1] || {})[id]);
if (paidOnly) assert.ok(!freeGranted.includes(paidOnly.toLowerCase()), "paid tier reward withheld without the pass");
console.log("ok 3 free account still gains tiers (paid rewards withheld)");

// seasonal battle pass XP is book_xp, not tiers
const xpEntry = Object.entries(seasonData.Quests).find(([, q]) => (q.rewards || []).some(r => /^accountresource:athenaseasonalbp$/i.test(r.templateId)));
assert.ok(xpEntry, "the season has a battle pass XP challenge");
const [xpId, xpQuest] = xpEntry;
const xp = Number(xpQuest.rewards.find(r => /^accountresource:athenaseasonalbp$/i.test(r.templateId)).quantity);
const xpProfile = JSON.parse(JSON.stringify(base));
xpProfile.items = { [xpId]: { templateId: xpQuest.templateId, attributes: { quest_state: "Active" }, quantity: 1 } };
xpProfile.stats.attributes.book_level = 5;
xpProfile.stats.attributes.book_xp = 10;

const xpChanges = [];
quests.completeQuest(xpProfile, xpChanges, xpId, season, [], common, []);
assert.strictEqual(xpProfile.stats.attributes.book_xp, 10 + xp, "seasonal battle pass XP added to book_xp");
assert.strictEqual(xpProfile.stats.attributes.book_level, 5, "battle pass XP does not change tiers");
assert.ok(xpChanges.some(c => c.name == "book_xp" && c.value == 10 + xp), "book_xp change reported to the client");
console.log(`ok 4 ${xpQuest.templateId}: +${xp} book_xp, tiers unchanged`);

console.log("athena battlestars: all tests passed");
