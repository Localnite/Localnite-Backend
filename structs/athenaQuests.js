// Battle Royale challenges (test): daily quests and the season's challenge bundles, ported from LawinServer v1 (structure/mcp.js,
// ClientQuestLogin / UpdateQuestClientObjectives / FortRerollDailyQuest) to this backend's per-account profiles.
//
// The quest list is v1's responses/Athena/quests.json (made by PRO100KatYT): "Daily" (the daily quest pool) and "SeasonNN" with the season's
// ChallengeBundleSchedules, ChallengeBundles and Quests (each quest: templateId, its bundle, objectives {name: count} and rewards). Item ids
// are the list's own ("QS07-..."), so a quest is the same item from one login to the next.
//
// Differences from v1: a login only adds what the profile does not have yet (v1 re-added every season item on every login, which reset all
// progress), and a quest whose objectives are all done is completed here with its rewards (the next quest of a staged challenge, cosmetics).
// Battle stars (AccountResource:athenabattlestar) are the season's battle-pass tiers: completing a challenge that
// rewards them raises book_level and grants the pass rewards of the tiers reached (structs/battlepass.js). Seasonal
// battle pass XP (AccountResource:athenaseasonalbp) goes to book_xp. Other account resources and tokens still wait.
//
// Every function changes the athena profile object it is given and returns the profile changes for the response; the caller saves it.

const functions = require("./functions.js");
const battlepass = require("./battlepass.js");

let questData = null;

function quests() {
    if (!questData) questData = require("../responses/Athena/quests.json");
    return questData;
}

function seasonQuests(season) {
    const key = `Season${season < 10 ? `0${season}` : season}`;
    return quests()[key] || null;
}

function seasonPrefix(season) {
    return `QS${season < 10 ? `0${season}` : season}-`;
}

function questAttributes(extra = {}) {
    const now = new Date().toISOString();

    return {
        creation_time: now,
        level: -1,
        item_seen: false,
        sent_new_notification: false,
        xp_reward_scalar: 1,
        quest_state: "Active",
        last_state_change_time: now,
        max_level_bonus: 0,
        xp: 0,
        favorite: false,
        ...extra
    };
}

function addItem(profile, changes, itemId, item) {
    profile.items[itemId] = item;
    changes.push({ changeType: "itemAdded", itemId, item });
}

function setAttr(profile, changes, itemId, name, value) {
    profile.items[itemId].attributes[name] = value;
    changes.push({ changeType: "itemAttrChanged", itemId, attributeName: name, attributeValue: value });
}

function questManager(profile) {
    const attributes = profile.stats.attributes;

    if (!attributes.quest_manager) attributes.quest_manager = { dailyLoginInterval: "0001-01-01T00:00:00.000Z", dailyQuestRerolls: 1 };
    return attributes.quest_manager;
}

function isDaily(item) {
    return item.templateId.toLowerCase().startsWith("quest:athenadaily");
}

function addDaily(profile, changes, quest) {
    const attributes = questAttributes();

    for (const objective of objectiveNames(quest.templateId, quest.objectives || [])) attributes[`completion_${objective}`] = 0;

    const itemId = functions.MakeID();
    addItem(profile, changes, itemId, { templateId: quest.templateId, attributes, quantity: 1 });
    return itemId;
}

// one season quest by its list id; its bundle lists it among the granted quests
function grantSeasonQuest(profile, changes, season, questId) {
    const data = seasonQuests(season);
    const quest = data && data.Quests[questId];

    if (!quest || profile.items[questId]) return;

    const attributes = questAttributes({ item_seen: true, sent_new_notification: true, challenge_bundle_id: quest.challenge_bundle_id || "" });

    // the objective names the client looks for: the game's own quest definition when there is one (v1's list has some wrong, e.g. its
    // Risky Reels / Wailing Woods visit is Snobby Shores / Pleasant Park in the game)
    for (const objective of objectiveNames(quest.templateId, Object.keys(quest.objectives || {}))) attributes[`completion_${objective}`] = 0;

    addItem(profile, changes, questId, { templateId: quest.templateId, attributes, quantity: 1 });

    const bundle = profile.items[quest.challenge_bundle_id];

    if (bundle) {
        const granted = bundle.attributes.grantedquestinstanceids || [];

        if (!granted.includes(questId)) {
            setAttr(profile, changes, quest.challenge_bundle_id, "grantedquestinstanceids", [...granted, questId]);
            setAttr(profile, changes, quest.challenge_bundle_id, "num_granted_bundle_quests", granted.length + 1);
        }
    }
}

// ClientQuestLogin: up to three daily quests (one new one a day), and the season's schedules, bundles and first-stage quests
function clientQuestLogin(profile, season) {
    const changes = [];
    const data = quests();
    const manager = questManager(profile);
    const today = new Date().toISOString().split("T")[0];

    // the daily quests
    const dailies = Object.values(profile.items).filter(isDaily).length;

    if (dailies < 3 && !String(manager.dailyLoginInterval || "").startsWith(today) && data.Daily && data.Daily.length) {
        const owned = new Set(Object.values(profile.items).map(item => item.templateId.toLowerCase()));
        const pool = data.Daily.filter(quest => !owned.has(quest.templateId.toLowerCase()));

        if (pool.length) {
            addDaily(profile, changes, pool[Math.floor(Math.random() * pool.length)]);

            manager.dailyLoginInterval = new Date().toISOString();
            if (manager.dailyQuestRerolls <= 0) manager.dailyQuestRerolls = 1;
            changes.push({ changeType: "statModified", name: "quest_manager", value: manager });
        }
    }

    // another season's challenges go
    const prefix = seasonPrefix(season);

    for (const itemId of Object.keys(profile.items)) {
        if (/^QS\d\d-/.test(itemId) && !itemId.startsWith(prefix)) {
            delete profile.items[itemId];
            changes.push({ changeType: "itemRemoved", itemId });
        }
    }

    // quests handed out before the game's objective names were used: give them the names the client looks for (progress stays)
    for (const [itemId, item] of Object.entries(profile.items)) {
        if (!item.templateId.toLowerCase().startsWith("quest:")) continue;

        for (const name of objectiveNames(item.templateId, [])) {
            if (item.attributes[`completion_${name}`] === undefined) setAttr(profile, changes, itemId, `completion_${name}`, 0);
        }
    }

    // this season's: only what is missing, so progress stays
    const seasonData = seasonQuests(season);

    if (seasonData) {
        for (const [scheduleId, schedule] of Object.entries(seasonData.ChallengeBundleSchedules || {})) {
            if (profile.items[scheduleId]) continue;

            addItem(profile, changes, scheduleId, {
                templateId: schedule.templateId,
                attributes: { unlock_epoch: new Date().toISOString(), max_level_bonus: 0, level: 1, item_seen: true, xp: 0, favorite: false, granted_bundles: schedule.granted_bundles },
                quantity: 1
            });
        }

        for (const [bundleId, bundle] of Object.entries(seasonData.ChallengeBundles || {})) {
            if (!profile.items[bundleId]) {
                addItem(profile, changes, bundleId, {
                    templateId: bundle.templateId,
                    attributes: {
                        has_unlock_by_completion: false, num_quests_completed: 0, level: 0, grantedquestinstanceids: [], item_seen: true,
                        max_allowed_bundle_level: 0, num_granted_bundle_quests: 0, max_level_bonus: 0,
                        challenge_bundle_schedule_id: bundle.challenge_bundle_schedule_id, num_progress_quests_completed: 0, xp: 0, favorite: false
                    },
                    quantity: 1
                });
            }

            for (const questId of bundle.grantedquestinstanceids || []) grantSeasonQuest(profile, changes, season, questId);
        }
    }

    return changes;
}

function objectiveNames(templateId, fallback) {
    const game = gameQuest(templateId);
    return game ? game.objectives.map(objective => objective.backendName) : fallback.map(name => String(name).toLowerCase());
}

// the game's own quest objectives (responses/Athena/questObjectives7.json, from the 7.30 quest assets: backend name, count, stat row)
let gameObjectives = null;

function gameQuest(templateId) {
    if (!gameObjectives) {
        try { gameObjectives = require("../responses/Athena/questObjectives7.json").quests; } catch { gameObjectives = {}; }
    }

    return gameObjectives[String(templateId).toLowerCase()] || null;
}

// what an objective has to reach: the game's quest definition first (v1's list has some counts wrong, e.g. headshot damage 250 instead
// of 500), then the season list; the daily list only names the objectives (their counts are unknown)
function objectiveTargets(profile, itemId, season) {
    const item = profile.items[itemId];
    const game = item && gameQuest(item.templateId);

    if (game) {
        const targets = {};
        for (const objective of game.objectives) targets[objective.backendName] = objective.count;
        return targets;
    }

    const seasonData = seasonQuests(season);
    const quest = seasonData && seasonData.Quests[itemId];

    if (!quest || !quest.objectives) return null;

    const targets = {};
    for (const [name, count] of Object.entries(quest.objectives)) targets[name.toLowerCase()] = count;
    return targets;
}

// a quest whose objectives are all done: claimed, counted on its bundle, and its rewards given (the next stage of a staged challenge,
// cosmetics the profile does not have yet)
function completeQuest(profile, changes, itemId, season, notifications, common, commonChanges) {
    setAttr(profile, changes, itemId, "quest_state", "Claimed");
    setAttr(profile, changes, itemId, "last_state_change_time", new Date().toISOString());

    const seasonData = seasonQuests(season);
    const quest = seasonData && seasonData.Quests[itemId];

    if (!quest) return;

    const bundle = profile.items[quest.challenge_bundle_id];

    if (bundle) {
        setAttr(profile, changes, quest.challenge_bundle_id, "num_quests_completed", (bundle.attributes.num_quests_completed || 0) + 1);
        setAttr(profile, changes, quest.challenge_bundle_id, "num_progress_quests_completed", (bundle.attributes.num_progress_quests_completed || 0) + 1);
    }

    const loot = [];

    for (const reward of quest.rewards || []) {
        const templateId = reward.templateId;

        if (templateId.toLowerCase().startsWith("quest:")) {
            const next = Object.keys(seasonData.Quests).find(id => seasonData.Quests[id].templateId.toLowerCase() == templateId.toLowerCase());
            if (next) grantSeasonQuest(profile, changes, season, next);
        } else if (/^accountresource:athenabattlestar$/i.test(templateId)) {
            // Season 7 battle stars are battle pass tiers. Raise book_level by the reward's quantity (one star
            // per tier, capped at the season's highest tier) and hand out the rewards of the tiers reached, the
            // same way structs/battlepass.js does for a tier purchase.
            const stars = Math.max(0, Math.floor(Number(reward.quantity) || 0));
            if (!stars) continue;

            const attributes = profile.stats.attributes;
            const oldTier = Math.max(1, Number(attributes.book_level) || 1);
            const newTier = Math.min(battlepass.MAX_TIER, oldTier + stars);

            attributes.battlestars = (Number(attributes.battlestars) || 0) + stars;
            attributes.battlestars_season_total = (Number(attributes.battlestars_season_total) || 0) + stars;
            changes.push({ changeType: "statModified", name: "battlestars", value: attributes.battlestars });
            changes.push({ changeType: "statModified", name: "battlestars_season_total", value: attributes.battlestars_season_total });

            if (newTier > oldTier) {
                attributes.book_level = newTier;
                changes.push({ changeType: "statModified", name: "book_level", value: newTier });

                const pass = battlepass.passData(season);
                if (pass) {
                    const withPaid = !!attributes.book_purchased;
                    loot.push(...battlepass.grantTiers(pass, oldTier, newTier, withPaid, common || {}, profile, commonChanges || [], changes));
                }
            }
        } else if (/^accountresource:athenaseasonalbp$/i.test(templateId)) {
            // battle pass XP from daily/season challenges; the list's quantities are the XP amounts
            const xp = Math.max(0, Math.floor(Number(reward.quantity) || 0));
            if (xp) {
                const stats = profile.stats.attributes;
                stats.book_xp = (Number(stats.book_xp) || 0) + xp;
                changes.push({ changeType: "statModified", name: "book_xp", value: stats.book_xp });
            }
        } else if (/^athena[a-z]*:/i.test(templateId)) {
            const owned = Object.values(profile.items).some(item => item.templateId.toLowerCase() == templateId.toLowerCase());

            if (!owned) {
                const rewardId = templateId;
                addItem(profile, changes, rewardId, { templateId, attributes: { max_level_bonus: 0, level: 1, item_seen: false, xp: 0, variants: [], favorite: false }, quantity: 1 });
                loot.push({ itemType: templateId, itemGuid: rewardId, itemProfile: "athena", quantity: reward.quantity || 1 });
            }
        }
    }

    notifications.push({ type: "questClaim", primary: true, questId: quest.templateId, loot: { items: loot } });
}

// UpdateQuestClientObjectives: { advance: [{ statName, count, timestampOffset }] } sets each objective's count on the active quests that have it
function updateQuestClientObjectives(profile, body, season, common, commonChanges) {
    const changes = [];
    const notifications = [];

    for (const step of (body && body.advance) || []) {
        if (!step || !step.statName) continue;

        const name = `completion_${String(step.statName).toLowerCase()}`;

        for (const [itemId, item] of Object.entries(profile.items)) {
            if (!item.templateId.toLowerCase().startsWith("quest:") || item.attributes[name] === undefined) continue;
            if (String(item.attributes.quest_state).toLowerCase() == "claimed") continue;

            setAttr(profile, changes, itemId, name, step.count);

            const targets = objectiveTargets(profile, itemId, season);

            if (targets && Object.entries(targets).every(([objective, count]) => (item.attributes[`completion_${objective}`] || 0) >= count))
                completeQuest(profile, changes, itemId, season, notifications, common, commonChanges);
        }
    }

    return { changes, notifications };
}

// FortRerollDailyQuest: { questId } swaps a daily quest for another one (one reroll a day)
function rerollDailyQuest(profile, body) {
    const changes = [];
    const notifications = [];
    const manager = questManager(profile);
    const quest = body && profile.items[body.questId];

    if (!quest || !isDaily(quest) || manager.dailyQuestRerolls < 1) return { changes, notifications };

    const owned = new Set(Object.values(profile.items).map(item => item.templateId.toLowerCase()));
    const pool = (quests().Daily || []).filter(q => !owned.has(q.templateId.toLowerCase()));

    if (!pool.length) return { changes, notifications };

    delete profile.items[body.questId];
    changes.push({ changeType: "itemRemoved", itemId: body.questId });

    const next = pool[Math.floor(Math.random() * pool.length)];
    addDaily(profile, changes, next);

    manager.dailyQuestRerolls -= 1;
    changes.push({ changeType: "statModified", name: "quest_manager", value: manager });
    notifications.push({ type: "dailyQuestReroll", primary: true, newQuestId: next.templateId });

    return { changes, notifications };
}

module.exports = { clientQuestLogin, updateQuestClientObjectives, rerollDailyQuest, seasonQuests, objectiveTargets, completeQuest, gameQuest, setAttr };
