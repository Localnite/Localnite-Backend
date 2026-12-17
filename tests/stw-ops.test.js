// Runs the Save the World operations against the templates, without a database or a client.   node tests/stw-ops.test.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { Session } = require("../structs/stw/session.js");
const ops = require("../structs/stw/ops.js");
const stwProfiles = require("../structs/stw/profiles.js");

function account() {
    const profiles = {};
    for (const id of stwProfiles.STW_PROFILES) profiles[id] = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "Config", "STW", id + ".json"), "utf8"));
    profiles.common_core = { rvn: 1, commandRevision: 1, items: {}, stats: { attributes: {} } };
    return { profiles };
}

function run(acc, name, body, profileId = "campaign", query = {}) {
    const s = new Session(acc, profileId, { body, query: { profileId, rvn: -1, ...query }, headers: {} });
    s.profile(profileId);
    ops[name](s, body);
    return s.finish();
}

const acc = account();
const campaign = acc.profiles.campaign;
const ids = prefix => Object.keys(campaign.items).filter(id => campaign.items[id].templateId.startsWith(prefix));

// homebase
let r = run(acc, "SetHomebaseName", { homebaseName: "Base" }, "common_public");
assert.equal(acc.profiles.common_public.stats.attributes.homebase_name, "Base");
assert.equal(r.response.profileChanges[0].changeType, "fullProfileUpdate");   // rvn -1 asks for everything

// the homebase onboarding quest completes with its last objective (the frontend waits on "Saving homebase data" until it does)
{
    const questId = ids("Quest:").find(id => /^Quest:homebaseonboarding$/i.test(campaign.items[id].templateId));
    const saved = JSON.stringify(campaign.items[questId]);
    for (const id of ids("Quest:")) if (campaign.items[id].templateId.toLowerCase() == "quest:outpostquest_t1_l1") delete campaign.items[id]; // a fresh account has not got it yet
    Object.assign(campaign.items[questId].attributes, { quest_state: "Active", completion_hbonboarding_completezone: 1, completion_hbonboarding_watchsatellitecine: 0, completion_hbonboarding_namehomebase: 0 });
    run(acc, "UpdateQuestClientObjectives", { advance: [{ statName: "hbonboarding_watchsatellitecine", count: 1, timestampOffset: 0 }] });
    assert.equal(campaign.items[questId].attributes.quest_state, "Active");
    run(acc, "UpdateQuestClientObjectives", { advance: [{ statName: "hbonboarding_namehomebase", count: 1, timestampOffset: 0 }] });
    assert.equal(campaign.items[questId].attributes.quest_state, "Claimed");

    // its rewards include the next quest, Homebase Storm Shield Defense 1, with that quest's objectives at 0
    const ssd1 = ids("Quest:").find(id => campaign.items[id].templateId.toLowerCase() == "quest:outpostquest_t1_l1");
    assert(ssd1, "SSD 1 granted");
    assert.equal(campaign.items[ssd1].attributes.quest_state, "Active");
    assert.equal(campaign.items[ssd1].attributes.completion_complete_outpost_1, 0);
    campaign.items[questId] = JSON.parse(saved);
}

// loadouts
const loadout = ids("CampaignHeroLoadout:")[0];
const heroes = ids("Hero:");
run(acc, "AssignHeroToLoadout", { loadoutId: loadout, slotName: "FollowerSlot1", heroId: heroes[1] });
assert.equal(campaign.items[loadout].attributes.crew_members.followerslot1, heroes[1]);
run(acc, "AssignHeroToLoadout", { loadoutId: loadout, slotName: "CommanderSlot", heroId: heroes[1] });
assert.equal(campaign.items[loadout].attributes.crew_members.followerslot1, "");   // moved, not duplicated
run(acc, "SetActiveHeroLoadout", { selectedLoadout: loadout });
assert.equal(campaign.stats.attributes.selected_hero_loadout, loadout);
assert.throws(() => run(acc, "AssignHeroToLoadout", { loadoutId: "nope", slotName: "CommanderSlot", heroId: "x" }), /not found/);

// squads
const worker = ids("Worker:")[0];
run(acc, "AssignWorkerToSquad", { characterId: worker, squadId: "squad_attribute_medicine_emtsquad", slotIndex: 0 });
assert.equal(campaign.items[worker].attributes.squad_slot_idx, 0);
run(acc, "UnassignAllSquads", { squadIds: ["squad_attribute_medicine_emtsquad"] });
assert.equal(campaign.items[worker].attributes.squad_id, "");

// upgrades and transforms
const schematic = ids("Schematic:SID_Assault")[0];
campaign.items[schematic].attributes.level = 1;
run(acc, "UpgradeItem", { targetItemId: schematic });
assert.equal(campaign.items[schematic].attributes.level, 2);
r = run(acc, "ConvertItem", { targetItemId: schematic, conversionIndex: 0 }, "campaign", { rvn: campaign.rvn });
assert(!campaign.items[schematic]);
assert.equal(r.response.notifications[0].type, "conversionResult");

// quests
run(acc, "ClientQuestLogin", {});
assert(ids("Quest:Daily").length >= 1, "daily quests are given");
const quest = ids("Quest:").find(id => campaign.items[id].attributes.quest_state == "Active");
if (quest) { r = run(acc, "ClaimQuestReward", { questId: quest, selectedRewardIndex: -1 }); assert.equal(campaign.items[quest].attributes.quest_state, "Claimed"); }

// revisions only move for profiles that changed
const before = acc.profiles.theater0.rvn;
run(acc, "SetItemFavoriteStatus", { targetItemId: worker, bFavorite: true });
assert.equal(acc.profiles.theater0.rvn, before);

// a world map that parses
const world = require("../structs/stw/world.js").getWorld({ headers: {} }, 7);
assert(world.theaters.length >= 5 && world.missions.length >= 5 && typeof world.theaters[0].displayName == "string");

console.log("stw ops: ok");
