// Battle Royale challenge progress from the game server's "stat facts" (Reboot questStats.h, sent with the match reports as
// { event: "stats", stats: [{ accountId, type, amount, target: [tags], source: [tags] }] }).
//
// A fact counts for an objective when the objective's stat row (the game's AthenaObjectiveStatTable, extracted to
// responses/Athena/questObjectives7.json) has the same type and every tag the row asks for is among the fact's tags: a fact tag counts
// for a row tag when it is the same tag or below it ("Weapon.Melee.Impact.Pickaxe" satisfies "Weapon.Melee"), ignoring case (the game's
// rows spell "weapon.ranged.smg" and "Weapon.Ranged.SMG"). The rows' context tags (Athena.Playlist, ...) are not checked.
// Conditions made of tag tests ("Source.Tags HasTag Athena.Location.POI.TiltedTowers || Target.Tags HasTag ...", joined with || and &&)
// are evaluated; rows with other conditions ("Athena.Kills >= 1": match totals) never match yet.
//
// Quests that must be done in a single match (bAthenaMustCompleteInSingleMatch) start again from 0 in every new match.

const athenaQuests = require("./athenaQuests.js");

let table = null;

function data() {
    if (!table) table = require("../responses/Athena/questObjectives7.json");
    return table;
}

function rowTags(text) {
    return String(text || "").split(",").map(tag => tag.trim()).filter(Boolean);
}

function hasTag(factTags, wanted) {
    const lower = String(wanted).toLowerCase();
    return factTags.some(tag => tag == lower || tag.startsWith(lower + "."));
}

// "Source.Tags HasTag X || Target.Tags HasTag Y && ..." -> true/false; null when it is not made of tag tests only
function conditionHolds(condition, target, source) {
    const evaluateTerm = term => {
        const match = /^\s*(Source|Target)\.Tags\s+HasTag\s+([A-Za-z0-9_.]+)\s*$/i.exec(term);
        if (!match) return null;
        return hasTag(match[1].toLowerCase() == "source" ? source : target, match[2]);
    };

    let any = false;

    for (const alternative of String(condition).split("||")) {
        let all = true;

        for (const term of alternative.split("&&")) {
            const value = evaluateTerm(term);
            if (value === null) return null;
            all = all && value;
        }

        any = any || all;
    }

    return any;
}

function rowMatches(row, fact) {
    if (!row || row.type != fact.type) return false;

    const target = (fact.target || []).map(tag => String(tag).toLowerCase());
    const source = (fact.source || []).map(tag => String(tag).toLowerCase());

    if (!rowTags(row.targetTags).every(tag => hasTag(target, tag)) || !rowTags(row.sourceTags).every(tag => hasTag(source, tag))) return false;

    return !row.condition || conditionHolds(row.condition, target, source) === true;
}

// the stat rows a fact counts for
function matchingStats(fact) {
    const stats = data().stats;
    return new Set(Object.keys(stats).filter(name => rowMatches(stats[name], fact)));
}

// Adds one fact to the athena profile's active quests; returns { changes, notifications, progressed: [templateId, ...],
// moved: [{ quest: templateId, objective: backendName, count: the new total }] }
function applyFact(profile, season, fact, matchId, common, commonChanges) {
    const changes = [];
    const notifications = [];
    const progressed = [];
    const moved = [];
    const stats = matchingStats(fact);

    if (!stats.size) return { changes, notifications, progressed, moved };

    const amount = Math.max(0, Math.round(Number(fact.amount) || 0));
    if (!amount) return { changes, notifications, progressed, moved };

    for (const [itemId, item] of Object.entries(profile.items)) {
        if (!item.templateId.toLowerCase().startsWith("quest:")) continue;
        if (String(item.attributes.quest_state).toLowerCase() != "active") continue;

        const quest = athenaQuests.gameQuest(item.templateId);
        if (!quest) continue;

        const objectives = quest.objectives.filter(o => stats.has(o.stat) || (o.altStats || []).some(s => stats.has(s)));
        if (!objectives.length) continue;

        // a single-match quest starts again in every match
        if (quest.singleMatch && matchId && item.attributes.single_match_id != matchId) {
            for (const objective of quest.objectives)
                if (item.attributes[`completion_${objective.backendName}`]) athenaQuests.setAttr(profile, changes, itemId, `completion_${objective.backendName}`, 0);

            athenaQuests.setAttr(profile, changes, itemId, "single_match_id", matchId);
        }

        for (const objective of objectives) {
            const name = `completion_${objective.backendName}`;
            const now = Number(item.attributes[name]) || 0;
            const next = Math.min(objective.count, now + amount);

            if (next != now) {
                athenaQuests.setAttr(profile, changes, itemId, name, next);
                moved.push({ quest: item.templateId, objective: objective.backendName, count: next });
            }
        }

        progressed.push(item.templateId);

        const targets = athenaQuests.objectiveTargets(profile, itemId, season);

        if (targets && Object.entries(targets).every(([objective, count]) => (Number(item.attributes[`completion_${objective}`]) || 0) >= count))
            athenaQuests.completeQuest(profile, changes, itemId, season, notifications, common, commonChanges);
    }

    return { changes, notifications, progressed, moved };
}

// a "stats" match report: the facts grouped by account, each account's athena profile updated once. Returns what moved, for the game
// server to show in the match: [{ accountId, quest, objective, count }], each objective once with its latest total.
async function applyReport(body, season = 7) {
    const Profile = require("../model/profiles.js");
    const log = require("./log.js");
    const byAccount = new Map();
    const progress = new Map();

    for (const fact of (body && Array.isArray(body.stats) ? body.stats : [])) {
        if (!fact || typeof fact.accountId != "string" || !/^[0-9a-f]{32}$/i.test(fact.accountId) || typeof fact.type != "string") continue;
        if (!byAccount.has(fact.accountId)) byAccount.set(fact.accountId, []);
        byAccount.get(fact.accountId).push(fact);
    }

    for (const [accountId, facts] of byAccount) {
        const profiles = await Profile.findOne({ accountId });
        const profile = profiles && profiles.profiles.athena;
        if (!profile) continue;

        let changed = 0;
        const progressed = new Set();
        const latest = new Map();
        const common = profiles.profiles.common_core;
        const commonChanges = [];

        for (const fact of facts) {
            const result = applyFact(profile, season, fact, String(body.matchId || ""), common, commonChanges);
            changed += result.changes.length;
            result.progressed.forEach(templateId => progressed.add(templateId));
            result.moved.forEach(entry => latest.set(`${entry.quest} ${entry.objective}`, { accountId, ...entry }));
        }

        if (!changed) continue;

        profile.rvn += 1;
        profile.commandRevision += 1;
        profile.updated = new Date().toISOString();

        const set = { "profiles.athena": profile };

        // challenge battle stars can reach tiers whose rewards include V-Bucks / banner icons in common_core
        if (commonChanges.length && common) {
            common.rvn += 1;
            common.commandRevision += 1;
            common.updated = new Date().toISOString();
            set["profiles.common_core"] = common;
        }

        await profiles.updateOne({ $set: set });
        latest.forEach((entry, key) => progress.set(`${accountId} ${key}`, entry)); // only what is really saved
        log.backend(`Challenges: ${facts.length} fact(s) for ${accountId} moved ${[...progressed].join(", ")}`);
    }

    return [...progress.values()];
}

module.exports = { applyFact, applyReport, matchingStats, rowMatches, conditionHolds };
