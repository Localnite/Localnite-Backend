// node tests/athena-quests.test.js
// Battle Royale challenges (structs/athenaQuests.js) on a copy of the default athena profile: the login hands out the season's
// challenges and a daily quest, a second login changes nothing and keeps progress, objectives complete a quest (and grant the next stage
// of a staged challenge), and a daily quest can be rerolled once. Nothing here touches the database or a game.
const assert = require("assert");
const quests = require("../structs/athenaQuests.js");

const profile = JSON.parse(JSON.stringify(require("../Config/DefaultProfiles/athena.json")));
const season = 7;
const data = quests.seasonQuests(season);
const count = prefix => Object.keys(profile.items).filter(id => id.startsWith(prefix)).length;

// first login
let changes = quests.clientQuestLogin(profile, season);
assert.strictEqual(count("QS07-"), Object.keys(data.ChallengeBundleSchedules).length + Object.keys(data.ChallengeBundles).length
    + Object.values(data.ChallengeBundles).reduce((n, b) => n + (b.grantedquestinstanceids || []).length, 0), "schedules, bundles and first-stage quests");
const dailies = () => Object.values(profile.items).filter(i => i.templateId.toLowerCase().startsWith("quest:athenadaily"));
assert.strictEqual(dailies().length, 1, "one daily quest on the first login of the day");
assert.ok(changes.some(c => c.changeType == "itemAdded"), "changes reported");
console.log(`ok 1 login: ${count("QS07-")} season 7 items, ${dailies().length} daily (${changes.length} changes)`);

// pick a first-stage quest of a bundle, give it some progress
const bundleId = Object.keys(data.ChallengeBundles).find(id => (data.ChallengeBundles[id].grantedquestinstanceids || []).some(q => Object.keys(data.Quests[q].objectives || {}).length));
const questId = data.ChallengeBundles[bundleId].grantedquestinstanceids.find(q => Object.keys(data.Quests[q].objectives || {}).length);
const objectives = Object.entries(data.Quests[questId].objectives);
const [firstName] = objectives[0];

quests.updateQuestClientObjectives(profile, { advance: [{ statName: firstName, count: 0 }] }, season);
profile.items[questId].attributes[`completion_${firstName.toLowerCase()}`] = 0;

// second login: nothing added again, nothing reset
const before = JSON.stringify(profile.items[questId]);
changes = quests.clientQuestLogin(profile, season);
assert.strictEqual(changes.filter(c => c.changeType == "itemAdded").length, 0, "second login adds nothing");
assert.strictEqual(JSON.stringify(profile.items[questId]), before, "second login keeps the quest as it was");
console.log("ok 2 second login changes nothing");

// complete every objective of the quest
const result = quests.updateQuestClientObjectives(profile, { advance: objectives.map(([statName, n]) => ({ statName, count: n })) }, season);
assert.strictEqual(profile.items[questId].attributes.quest_state, "Claimed", "quest completed");
assert.strictEqual(profile.items[bundleId].attributes.num_quests_completed, 1, "counted on its bundle");
assert.ok(result.notifications.some(n => n.type == "questClaim"), "claim notification");
const nextStage = (data.Quests[questId].rewards || []).find(r => r.templateId.toLowerCase().startsWith("quest:"));
if (nextStage) {
    const nextId = Object.keys(data.Quests).find(id => data.Quests[id].templateId.toLowerCase() == nextStage.templateId.toLowerCase());
    assert.ok(profile.items[nextId], "next stage granted");
    assert.ok(profile.items[bundleId].attributes.grantedquestinstanceids.includes(nextId), "next stage listed on the bundle");
}
console.log(`ok 3 completed ${data.Quests[questId].templateId}${nextStage ? `, next stage ${nextStage.templateId} granted` : ""}`);

// a partial update on an untouched quest leaves it active
const otherId = Object.keys(data.Quests).find(id => profile.items[id] && id != questId && Object.values(data.Quests[id].objectives || {}).some(n => n > 1));
if (otherId) {
    const [name, n] = Object.entries(data.Quests[otherId].objectives).find(([, n]) => n > 1);
    quests.updateQuestClientObjectives(profile, { advance: [{ statName: name, count: n - 1 }] }, season);
    assert.strictEqual(profile.items[otherId].attributes.quest_state, "Active", "partial progress keeps it active");
    console.log("ok 4 partial progress stays active");
}

// reroll the daily quest once
const dailyId = Object.keys(profile.items).find(id => profile.items[id].templateId.toLowerCase().startsWith("quest:athenadaily"));
const oldTemplate = profile.items[dailyId].templateId;
let reroll = quests.rerollDailyQuest(profile, { questId: dailyId });
assert.ok(!profile.items[dailyId], "old daily removed");
assert.strictEqual(dailies().length, 1, "still one daily");
assert.notStrictEqual(dailies()[0].templateId, oldTemplate, "a different daily");
reroll = quests.rerollDailyQuest(profile, { questId: Object.keys(profile.items).find(id => profile.items[id].templateId.toLowerCase().startsWith("quest:athenadaily")) });
assert.strictEqual(reroll.changes.length, 0, "only one reroll");
console.log("ok 5 daily reroll (once)");

// another season's items go away on a login with a different season
quests.clientQuestLogin(profile, 8);
assert.strictEqual(count("QS07-"), 0, "season 7 items removed for season 8");
console.log("ok 6 old season removed");

console.log("athena quests: all tests passed");
