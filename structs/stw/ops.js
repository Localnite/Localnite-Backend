const fs = require("fs");
const path = require("path");
const functions = require("../functions.js");
const { StwError } = require("./session.js");

// The Save the World MCP operations of the 7.20 client. Each one is (session, body) => void and changes profiles through the session;
// the session builds the response. Costs are not charged: like Lawin V1 this is a private server where everything is unlocked, so the
// operations apply the result (level up, evolve, claim ...) and skip the resource bookkeeping.
const ops = {};
const data = name => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "responses", "Campaign", name + ".json"), "utf8"));

const MAX_LEVEL = 50;

const need = (body, ...fields) => {
    const missing = fields.filter(field => body[field] === undefined || body[field] === null);
    if (missing.length > 0) throw new StwError("errors.com.epicgames.validation.validation_failed", `Validation Failed. [${missing.join(", ")}] field(s) is missing.`, 1040, 400, missing);
};

// where an item of a template goes when it is granted (everything not listed lives in campaign)
function profileOf(templateId) {
    const type = templateId.split(":")[0].toLowerCase();

    if (["weapon", "trap", "ammo", "ingredient", "worlditem"].includes(type)) return "theater0";
    if (["homebasebannericon", "homebasebannercolor"].includes(type)) return "common_core";
    return "campaign";
}

// ---------------------------------------------------------------------------------------------------------------- homebase
ops.SetHomebaseBanner = (s, body) => {
    need(body, "homebaseBannerIconId", "homebaseBannerColorId");
    s.stat("common_public", "banner_icon", body.homebaseBannerIconId);
    s.stat("common_public", "banner_color", body.homebaseBannerColorId);
};

ops.SetHomebaseName = (s, body) => {
    need(body, "homebaseName");
    s.stat("common_public", "homebase_name", body.homebaseName);
};

// ---------------------------------------------------------------------------------------------------------------- hero loadouts
const SLOTS = ["commanderslot", "followerslot1", "followerslot2", "followerslot3", "followerslot4", "followerslot5"];

ops.SetActiveHeroLoadout = (s, body) => {
    need(body, "selectedLoadout");
    s.item("campaign", body.selectedLoadout);
    s.stat("campaign", "selected_hero_loadout", body.selectedLoadout);
};

ops.AssignHeroToLoadout = (s, body) => {
    need(body, "loadoutId", "slotName");
    const slot = String(body.slotName).toLowerCase();
    if (!SLOTS.includes(slot)) throw new StwError("errors.com.epicgames.validation.validation_failed", `Validation Failed. 'slotName' is not valid.`, 1040, 400, ["slotName"]);

    const loadout = s.item("campaign", body.loadoutId);
    const crew = { ...loadout.attributes.crew_members };
    const heroId = body.heroId || "";

    // a hero sits in one slot only
    for (const other of SLOTS) if (heroId && crew[other] && crew[other].toLowerCase() == heroId.toLowerCase()) crew[other] = "";
    crew[slot] = heroId;

    s.attr("campaign", body.loadoutId, "crew_members", crew);
};

ops.ClearHeroLoadout = (s, body) => {
    need(body, "loadoutId");
    const loadout = s.item("campaign", body.loadoutId);
    const crew = { ...loadout.attributes.crew_members };

    for (const slot of SLOTS) if (slot != "commanderslot") crew[slot] = "";

    s.attr("campaign", body.loadoutId, "team_perk", "");
    s.attr("campaign", body.loadoutId, "crew_members", crew);
    s.attr("campaign", body.loadoutId, "gadgets", [{ gadget: "", slot_index: 0 }, { gadget: "", slot_index: 1 }]);
};

ops.AssignGadgetToLoadout = (s, body) => {
    need(body, "loadoutId", "slotIndex");
    const loadout = s.item("campaign", body.loadoutId);
    const gadgets = (loadout.attributes.gadgets || [{ gadget: "", slot_index: 0 }, { gadget: "", slot_index: 1 }]).map(g => ({ ...g }));
    const gadgetId = body.gadgetId || "";

    for (const g of gadgets) if (gadgetId && g.gadget.toLowerCase() == gadgetId.toLowerCase()) g.gadget = "";
    if (gadgets[body.slotIndex]) gadgets[body.slotIndex].gadget = gadgetId;

    s.attr("campaign", body.loadoutId, "gadgets", gadgets);
};

ops.AssignTeamPerkToLoadout = (s, body) => {
    need(body, "loadoutId");
    s.attr("campaign", body.loadoutId, "team_perk", body.teamPerkId || "");
};

ops.SetHeroCosmeticVariants = (s, body) => {
    need(body, "heroItem");
    if (body.outfitVariants) s.attr("campaign", body.heroItem, "outfitvariants", body.outfitVariants);
    if (body.backblingVariants) s.attr("campaign", body.heroItem, "backblingvariants", body.backblingVariants);
};

// ---------------------------------------------------------------------------------------------------------------- survivor squads
function assign(s, characterId, squadId, slotIndex) {
    const profile = s.main;

    // whoever sits there leaves
    for (const [id, item] of Object.entries(profile.items)) {
        const a = item.attributes;
        if (id == characterId || !a || a.squad_id === undefined || a.squad_id === "") continue;
        if (a.squad_id.toLowerCase() == squadId.toLowerCase() && a.squad_slot_idx == slotIndex) {
            s.attr(s.mainId, id, "squad_id", "");
            s.attr(s.mainId, id, "squad_slot_idx", -1);
        }
    }

    s.attr(s.mainId, characterId, "squad_id", squadId || "");
    s.attr(s.mainId, characterId, "squad_slot_idx", slotIndex ?? -1);
}

ops.AssignWorkerToSquad = (s, body) => {
    need(body, "characterId");
    assign(s, body.characterId, body.squadId || "", body.slotIndex);
};

ops.AssignWorkerToSquadBatch = (s, body) => {
    need(body, "characterIds", "squadIds", "slotIndices");
    body.characterIds.forEach((id, i) => assign(s, id, body.squadIds[i], body.slotIndices[i]));
};

ops.UnassignAllSquads = (s, body) => {
    const squads = new Set((body.squadIds || []).map(id => id.toLowerCase()));

    for (const [id, item] of Object.entries(s.main.items)) {
        const a = item.attributes;
        if (!a || !a.squad_id || (squads.size > 0 && !squads.has(a.squad_id.toLowerCase()))) continue;
        s.attr(s.mainId, id, "squad_id", "");
        s.attr(s.mainId, id, "squad_slot_idx", -1);
    }
};

// ---------------------------------------------------------------------------------------------------------------- upgrading
ops.UpgradeItem = (s, body) => {
    need(body, "targetItemId");
    const item = s.item(s.mainId, body.targetItemId);
    const level = Math.min(MAX_LEVEL, body.desiredLevel || (item.attributes.level || 1) + 1);

    s.attr(s.mainId, body.targetItemId, "level", level);
};

ops.UpgradeItemBulk = ops.UpgradeItem;
ops.UpgradeSlottedItem = ops.UpgradeItem;

// Evolve: T01 -> T02 ... (ore) or the crystal version of a schematic.
function evolve(templateId, conversionIndex) {
    let next = templateId.replace(/t0([1-4])/i, (m, n) => `T0${Number(n) + 1}`);
    if (conversionIndex == 1) next = next.replace(/ore/i, "Crystal");
    return next;
}

ops.ConvertItem = (s, body) => {
    need(body, "targetItemId");
    const item = s.item(s.mainId, body.targetItemId);
    const templateId = evolve(item.templateId, body.conversionIndex);

    const itemId = s.addItem(s.mainId, templateId, item.attributes, 1);
    s.removeItem(s.mainId, body.targetItemId);

    s.notify({ type: "conversionResult", primary: true, itemsGranted: [{ itemType: templateId, itemGuid: itemId, itemProfile: s.mainId, attributes: { level: item.attributes.level, alterations: item.attributes.alterations || [] }, quantity: 1 }] });
};

ops.ConvertSlottedItem = ops.ConvertItem;

ops.RecycleItemBatch = (s, body) => {
    need(body, "targetItemIds");
    for (const id of body.targetItemIds) {
        s.item(s.mainId, id);
        s.removeItem(s.mainId, id);
    }
};

ops.RespecAlteration = (s, body) => {
    need(body, "targetItemId", "alterationSlot");
    const alterations = [...s.item(s.mainId, body.targetItemId).attributes.alterations || []];
    alterations[body.alterationSlot] = "";
    s.attr(s.mainId, body.targetItemId, "alterations", alterations);
};

ops.UpgradeAlteration = ops.RespecAlteration;

// ---------------------------------------------------------------------------------------------------------------- collection book
ops.SlotItemInCollectionBook = (s, body) => {
    need(body, "itemId");
    const item = s.item(s.mainId, body.itemId);
    const bookId = item.templateId.toLowerCase().startsWith("schematic:") ? "collection_book_schematics0" : "collection_book_people0";

    // the book holds a copy of the item, the item itself goes away
    s.addItem(bookId, item.templateId, { ...item.attributes, item_seen: true }, 1);
    s.removeItem(s.mainId, body.itemId);
};

ops.UnslotItemFromCollectionBook = (s, body) => {
    need(body, "itemId");
    for (const bookId of ["collection_book_people0", "collection_book_schematics0"]) {
        const profile = s.profile(bookId);
        const item = profile.items[body.itemId];
        if (!item) continue;

        s.addItem("campaign", item.templateId, item.attributes, 1);
        s.removeItem(bookId, body.itemId);
        return;
    }
};

ops.ClaimCollectionBookRewards = () => { };

// ---------------------------------------------------------------------------------------------------------------- quests
ops.SetPinnedQuests = (s, body) => {
    need(body, "pinnedQuestIds");
    s.stat(s.mainId, "client_settings", { ...(s.main.stats.attributes.client_settings || {}), pinnedQuestIds: body.pinnedQuestIds });
};

ops.MarkNewQuestNotificationSent = (s, body) => {
    for (const id of body.itemIds || []) {
        if (s.main.items[id]) s.attr(s.mainId, id, "sent_new_notification", true);
    }
};

ops.SetPartyAssistQuest = (s, body) => {
    s.stat(s.mainId, "party_assist_quest", body.questToPinAsPartyAssist || "");
};

// The game's own quest definitions, exported from the 7.30 paks: each quest's objectives (backend name and count, from its
// FortQuestItemDefinition) and its rewards (the QuestRewards data table). The real MCP completed a quest by itself once its last objective
// was done and granted the rewards, and the next quests of a chain are rewards too: the onboarding quest grants Homebase Storm Shield
// Defense 1 (Quest:outpostquest_t1_l1) and the quests after it. Without this the frontend stayed on "Saving homebase data" and SSD 1 said
// the quest was missing (2026-11-07).
let questDefinitions = null;
function questDefinition(templateId) {
    if (!questDefinitions) questDefinitions = data("questDefinitions");
    return questDefinitions[templateId.toLowerCase()];
}

// A new quest, Active, with every objective of its definition at 0. A quest the profile already has is not given twice.
function grantQuest(s, templateId) {
    const existing = s.find("campaign", templateId);
    if (existing) return null;

    const now = new Date().toISOString();
    const attributes = { level: -1, item_seen: false, sent_new_notification: false, quest_state: "Active", creation_time: now, last_state_change_time: now, xp_reward_scalar: 1, challenge_bundle_id: "", challenge_linked_quest_given: "", challenge_linked_quest_parent: "", quest_pool: "" };
    for (const objective of (questDefinition(templateId) || {}).objectives || []) attributes[`completion_${objective.name}`] = 0;

    const itemId = s.addItem("campaign", templateId, attributes, 1);
    return { itemType: templateId, itemGuid: itemId, itemProfile: "campaign", quantity: 1 };
}

function grantReward(s, templateId, quantity) {
    if (templateId.toLowerCase().startsWith("quest:")) return grantQuest(s, templateId);

    const target = profileOf(templateId);
    const attributes = target == "theater0" ? { level: 1, item_seen: false } : {};
    return s.grant(target, templateId, quantity, attributes);
}

// Claims a quest: its rewards (the fixed ones and the chosen selectable one), then the objectives of other quests that wait for this one
// ("questcomplete_<quest>", e.g. HomebaseOnboardingGrantSchematics waits for SSD 1).
function completeQuest(s, questId, selectedRewardIndex = -1) {
    const quest = s.item("campaign", questId);
    const rewards = (questDefinition(quest.templateId) || {}).rewards || [];
    const selectable = rewards.filter(reward => reward.selectable);
    const chosen = [...rewards.filter(reward => !reward.selectable), ...(selectable[selectedRewardIndex] ? [selectable[selectedRewardIndex]] : [])];

    s.attr("campaign", questId, "quest_state", "Claimed");
    s.attr("campaign", questId, "last_state_change_time", new Date().toISOString());

    const loot = chosen.map(reward => grantReward(s, reward.templateId, reward.quantity)).filter(Boolean);
    s.notify({ type: "questClaim", primary: true, questId: quest.templateId, loot: { items: loot } });

    advanceObjective(s, `questcomplete_${quest.templateId.split(":")[1].toLowerCase()}`, 1);
}

// Sets an objective's count on the quest that has it; the quest completes when every objective reached its count. A quest with selectable
// rewards waits as Completed for the client's ClaimQuestReward with the choice.
function advanceObjective(s, objective, count) {
    const name = `completion_${String(objective).toLowerCase()}`;
    const entry = Object.entries(s.profile("campaign").items).find(([, item]) => item.templateId.startsWith("Quest:") && item.attributes[name] !== undefined && item.attributes.quest_state == "Active");
    if (!entry) return;

    const [questId, quest] = entry;
    s.attr("campaign", questId, name, count);

    const objectives = (questDefinition(quest.templateId) || {}).objectives;
    if (!objectives || !objectives.length) return; // unknown quest: its counts are not known, so it never completes by itself
    if (!objectives.every(o => (quest.attributes[`completion_${o.name}`] || 0) >= o.count)) return;

    if (((questDefinition(quest.templateId) || {}).rewards || []).some(reward => reward.selectable)) {
        s.attr("campaign", questId, "quest_state", "Completed");
        s.attr("campaign", questId, "last_state_change_time", new Date().toISOString());
    } else {
        completeQuest(s, questId);
    }
}

ops.UpdateQuestClientObjectives = (s, body) => {
    need(body, "advance");
    for (const step of body.advance) advanceObjective(s, step.statName, step.count);
};

ops.FortRerollDailyQuest = (s, body) => {
    need(body, "questId");
    const quest = s.item(s.mainId, body.questId);
    const daily = data("quests").Daily.filter(q => !s.find(s.mainId, q.templateId));
    const next = daily[Math.floor(Math.random() * daily.length)];

    s.removeItem(s.mainId, body.questId);
    if (next) addDaily(s, next);
    s.stat(s.mainId, "quest_manager", { ...s.main.stats.attributes.quest_manager, dailyQuestRerolls: Math.max(0, (s.main.stats.attributes.quest_manager?.dailyQuestRerolls || 1) - 1) });
};

function addDaily(s, quest) {
    const attributes = { creation_time: new Date().toISOString(), level: -1, item_seen: false, sent_new_notification: false, quest_state: "Active", last_state_change_time: new Date().toISOString(), xp_reward_scalar: 1, challenge_bundle_id: "", quest_pool: "" };
    for (const objective of quest.objectives || []) attributes[`completion_${objective.toLowerCase()}`] = 0;
    return s.addItem(s.mainId, quest.templateId, attributes, 1);
}

ops.ClientQuestLogin = (s) => {
    // campaign only (the BR route handles athena): keep up to three daily quests
    if (s.mainId != "campaign") return;

    const profile = s.main;
    const manager = profile.stats.attributes.quest_manager || (profile.stats.attributes.quest_manager = {});
    const today = new Date().toISOString().split("T")[0];
    const dailies = Object.values(profile.items).filter(item => item.templateId.toLowerCase().startsWith("quest:daily")).length;

    if (dailies >= 3 || (manager.dailyLoginInterval && manager.dailyLoginInterval.startsWith(today))) return;

    const pool = data("quests").Daily.filter(q => !s.find(s.mainId, q.templateId));
    while (pool.length > 0 && Object.values(profile.items).filter(item => item.templateId.toLowerCase().startsWith("quest:daily")).length < 3) {
        addDaily(s, pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    }

    s.stat("campaign", "quest_manager", { ...manager, dailyLoginInterval: new Date().toISOString(), dailyQuestRerolls: manager.dailyQuestRerolls ?? 1 });
};

ops.ClaimQuestReward = (s, body) => {
    need(body, "questId");
    const quest = s.item(s.mainId, body.questId);
    const table = data("rewards").quest[quest.templateId.toLowerCase()];
    const loot = [];

    // the quests the hand-made table does not list are claimed with the game's own rewards
    if (!table && s.mainId == "campaign") return completeQuest(s, body.questId, body.selectedRewardIndex ?? -1);

    if (table) {
        const rewards = body.selectedRewardIndex >= 0 && table.selectableRewards ? table.selectableRewards[body.selectedRewardIndex].rewards : table.rewards;

        for (const reward of rewards || []) {
            const target = profileOf(reward.templateId);
            const attributes = reward.templateId.toLowerCase().startsWith("quest:") ? { quest_state: "Active" } : {};
            if (target == "theater0") Object.assign(attributes, { level: 1, item_seen: false });

            loot.push(s.grant(target, reward.templateId, reward.quantity, attributes));
        }
    }

    s.attr(s.mainId, body.questId, "quest_state", "Claimed");
    s.attr(s.mainId, body.questId, "last_state_change_time", new Date().toISOString());
    s.notify({ type: "questClaim", primary: true, questId: quest.templateId, loot: { items: loot } });
};

// ---------------------------------------------------------------------------------------------------------------- items in general
ops.ClaimLoginReward = (s) => {
    const profile = s.main;
    const rewards = data("dailyRewards");
    const rewardList = Array.isArray(rewards) ? rewards : Object.values(rewards)[0];
    const state = profile.stats.attributes.daily_rewards || { nextDefaultReward: 0, totalDaysLoggedIn: 0, lastClaimDate: "0001-01-01T00:00:00.000Z", additionalSchedules: {} };

    const today = new Date().toISOString().split("T")[0];
    if (state.lastClaimDate.startsWith(today)) return;

    const next = state.nextDefaultReward || 0;
    const reward = Array.isArray(rewardList) ? rewardList[next % rewardList.length] : null;
    const loot = reward ? [s.grant(profileOf(reward.itemType || reward.templateId), reward.itemType || reward.templateId, reward.quantity || 1)] : [];

    s.stat("campaign", "daily_rewards", { ...state, nextDefaultReward: next + 1, totalDaysLoggedIn: (state.totalDaysLoggedIn || 0) + 1, lastClaimDate: new Date().toISOString() });
    s.notify({ type: "daily_rewards", primary: true, daysLoggedIn: (state.totalDaysLoggedIn || 0) + 1, items: loot.map(l => ({ itemType: l.itemType, itemGuid: l.itemGuid, quantity: l.quantity })) });
};

ops.SetItemFavoriteStatus = (s, body) => {
    need(body, "targetItemId");
    s.attr(s.mainId, body.targetItemId, "favorite", !!body.bFavorite);
};

ops.SetItemArchivedStatusBatch = (s, body) => {
    for (const id of body.itemIds || []) if (s.main.items[id]) s.attr(s.mainId, id, "archived", !!body.archived);
};

ops.ClaimMissionAlertRewards = () => { };
ops.ClaimCollectedResources = () => { };
ops.RefreshExpeditions = () => { };
ops.IncrementNamedCounterStat = () => { };
ops.SetMtxPlatform = () => { };
ops.ModifyQuickbar = () => { };

module.exports = ops;
