const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const Profile = require("../../model/profiles.js");
const log = require("../log.js");

// The Save the World profiles. They are built by tools/stw_templates.js into Config/STW (Lawin V1's data, filtered for the 7.20 paks).
// Accounts get them at signup (structs/profile.js) and the accounts that exist already get them here, when the profile is still
// the empty stub the backend used to create (a single Token:lawinserver item).
const STW_PROFILES = ["campaign", "theater0", "outpost0", "metadata", "collection_book_people0", "collection_book_schematics0", "common_public"];
const DIR = path.join(__dirname, "..", "..", "Config", "STW");

const templates = {};

function template(profileId, accountId) {
    if (!templates[profileId]) {
        const file = path.join(DIR, profileId + ".json");
        if (!fs.existsSync(file)) return null;
        templates[profileId] = fs.readFileSync(file, "utf8");
    }

    const profile = JSON.parse(templates[profileId]);
    const now = new Date().toISOString();

    profile.accountId = accountId;
    profile.profileId = profileId;
    profile.created = now;
    profile.updated = now;

    return profile;
}

// A Save the World profile as a brand new player has it: the complete template stripped to what the client needs to start (the cosmetic
// lockers, the selected hero loadout with its commander at level 1, the edit tool and the building pieces) plus the HomebaseOnboarding
// quest with nothing done, so the frontend runs the whole onboarding: tutorial zone, satellite movie, naming the homebase.
// The zone server reports the won tutorial (routes/stwserver.js zone-complete).
const TutorialSchematics = [
    "Schematic:SID_Assault_Auto_C_Ore_T00",
    "Schematic:SID_Assault_SemiAuto_C_Ore_T00",
    "Schematic:SID_Pistol_SemiAuto_C_Ore_T00",
    "Schematic:SID_Edged_Sword_Medium_C_Ore_T00",
    "Schematic:SID_Floor_Health_C_T00"
];

const StarterBackpack = 50;

function schematicItem(templateId) {
    return {
        templateId,
        attributes: {
            legacy_alterations: [], max_level_bonus: 0, level: 1, refund_legacy_item: false, item_seen: false,
            alterations: ["", "", "", "", "", ""], xp: 0, refundable: false, alteration_base_rarities: [], favorite: false
        },
        quantity: 1
    };
}

// gives the tutorial schematics, the starter backpack and the tier 1 commander to accounts that were reset before fresh() had them; returns the account ids that changed
async function addTutorialSchematics(accountIds) {
    const changed = [];
    for (const accountId of accountIds) {
        const doc = await Profile.findOne({ accountId }).lean();
        const campaign = doc && doc.profiles && doc.profiles.campaign;
        if (!campaign) continue;

        const missing = TutorialSchematics.filter(id => !campaign.items[id]);
        const backpack = Object.entries(campaign.items).find(([, item]) => /^Token:worldinventorybonus$/i.test(item.templateId));
        const needsBackpack = !backpack || !(backpack[1].quantity > 0);
        const loadoutEntry = Object.entries(campaign.items).find(([, item]) => /^CampaignHeroLoadout:/i.test(item.templateId) && item.attributes && item.attributes.crew_members);
        const commander = loadoutEntry && loadoutEntry[1].attributes.crew_members.commanderslot;
        const heroKey = commander && (campaign.items[commander] ? commander : campaign.items[commander.replace(/^Hero:/, "")] ? commander.replace(/^Hero:/, "") : null);
        const needsTierOne = heroKey && starterHeroId(campaign.items[heroKey].templateId).toLowerCase() != campaign.items[heroKey].templateId.toLowerCase();
        if (!missing.length && !needsBackpack && !needsTierOne) continue;

        const set = {};
        for (const id of missing) set[`profiles.campaign.items.${id}`] = schematicItem(id);
        if (needsBackpack) {
            const id = backpack ? backpack[0] : "Token:worldinventorybonus";
            set[`profiles.campaign.items.${id}`] = { templateId: "Token:worldinventorybonus", attributes: { max_level_bonus: 0, level: 1, item_seen: false, xp: 0, favorite: false }, quantity: StarterBackpack };
        }
        const unset = {};
        if (needsTierOne) {
            const hero = tierOneHero(campaign.items[heroKey]);
            const newKey = heroKey.startsWith("Hero:") ? hero.templateId : hero.templateId.replace(/^Hero:/, "");
            unset[`profiles.campaign.items.${heroKey}`] = "";
            set[`profiles.campaign.items.${newKey}`] = hero;
            set[`profiles.campaign.items.${loadoutEntry[0]}.attributes.crew_members.commanderslot`] = commander.startsWith("Hero:") ? hero.templateId : newKey;
        }
        set["profiles.campaign.rvn"] = (campaign.rvn || 0) + 1;
        set["profiles.campaign.commandRevision"] = (campaign.commandRevision || 0) + 1;
        await Profile.updateOne({ accountId }, Object.keys(unset).length ? { $set: set, $unset: unset } : { $set: set });
        changed.push(accountId);
    }
    return changed;
}

// A new player's commander is their starter hero: the template's is evolved (e.g. HID_Commando_GrenadeGun_SR_T05, Ramirez in the military outfit
// with a helmet), so it goes back to tier 1. The rarity matters too: the game builds the hero from its own specialization's parts, and only
// the uncommon and rare GrenadeGun heroes wear her base body F_Med_Soldier_01 (tank top); SR is F_Med_Soldier_TV01 and VR is F_Med_Soldier_CV02
// (read from the 7.30 paks, 2026-11-07). So Ramirez becomes the uncommon one, the starter. The saved outfit/backbling variants belong to the
// evolved hero, so they go too and the hero shows its own default parts.
function starterHeroId(templateId) {
    const tierOne = templateId.replace(/_T0[2-5]$/i, "_T01");
    return /^Hero:HID_Commando_GrenadeGun_/i.test(tierOne) ? tierOne.replace(/_(C|R|VR|SR)_T01$/i, "_UC_T01") : tierOne;
}

function tierOneHero(hero) {
    const templateId = starterHeroId(hero.templateId);
    const attributes = { ...hero.attributes, level: 1, xp: 0, squad_id: "", squad_slot_idx: 0, item_seen: true };
    delete attributes.outfitvariants;
    delete attributes.backblingvariants;
    return { ...hero, templateId, attributes };
}

function fresh(profileId, accountId) {
    const profile = template(profileId, accountId);
    if (!profile) return null;

    const items = profile.items || {};
    const keep = {};

    if (profileId == "campaign") {
        const a = profile.stats.attributes;
        const loadout = items[a.selected_hero_loadout];

        for (const [id, item] of Object.entries(items)) {
            if (item.templateId.startsWith("CosmeticLocker:")) keep[id] = item;
        }

        if (loadout) {
            const commander = loadout.attributes.crew_members.commanderslot;
            for (const slot in loadout.attributes.crew_members) if (slot != "commanderslot") loadout.attributes.crew_members[slot] = "";
            loadout.attributes.gadgets = (loadout.attributes.gadgets || []).map(g => ({ ...g, gadget: "" }));
            keep[a.selected_hero_loadout] = loadout;

            const heroId = commander && (items[commander] ? commander : items[commander.replace(/^Hero:/, "")] ? commander.replace(/^Hero:/, "") : null);
            if (heroId) {
                const hero = tierOneHero(items[heroId]);
                const newId = heroId.startsWith("Hero:") ? hero.templateId : hero.templateId.replace(/^Hero:/, "");
                loadout.attributes.crew_members.commanderslot = commander.startsWith("Hero:") ? hero.templateId : newId;
                keep[newId] = hero;
            }
        }

        const onboarding = Object.entries(items).find(([, item]) => /^Quest:homebaseonboarding$/i.test(item.templateId));
        if (onboarding) {
            const [id, quest] = onboarding;
            quest.attributes.quest_state = "Active";
            quest.attributes.item_seen = false;
            quest.attributes.last_state_change_time = new Date().toISOString();
            for (const key of Object.keys(quest.attributes)) if (key.startsWith("completion_")) quest.attributes[key] = 0;
            keep[id] = quest;
        }

        // The tutorial's own schematics (tier T00, only made for the onboarding Zone). Its crafting step ("craft a rifle") lists what the
        // player's campaign profile holds, and the mission's in-zone grants of these never reach the profile here, so a new player starts
        // with them (without them the crafting screen was empty, 2026-11-07).
        for (const id of TutorialSchematics) keep[id] = schematicItem(id);

        // The backpack size is this token's quantity (the template's 10000 is the "complete" profile); with no token the backpack showed
        // 0 slots, red "6/0", and crafting was greyed out (2026-11-07). A new player gets a starter backpack; storage
        // (Token:accountinventorybonus) unlocks later in the game.
        for (const [id, item] of Object.entries(items)) {
            if (/^Token:worldinventorybonus$/i.test(item.templateId)) keep[id] = { ...item, quantity: StarterBackpack };
        }

        Object.assign(a, {
            level: 1, xp: 0, xp_overflow: 0, xp_lost: 0, matches_played: 0, legacy_research_points_spent: 0, rewards_claimed_post_max_level: 0,
            research_levels: { technology: 0, fortitude: 0, offense: 0, resistance: 0 },
            node_costs: {}, gameplay_stats: [], mission_alert_redemption_record: { claimData: [] },
            quest_manager: { dailyLoginInterval: "", dailyQuestRerolls: 1 },
            daily_rewards: { nextDefaultReward: 0, totalDaysLoggedIn: 0, lastClaimDate: "0001-01-01T00:00:00.000Z", additionalSchedules: {} },
            client_settings: { pinnedQuestInstances: [] }, unslot_mtx_spend: 0, inventory_limit_bonus: 0
        });
        if (a.event_currency) a.event_currency = { ...a.event_currency, cf: 0 };
    } else if (profileId == "theater0") {
        for (const [id, item] of Object.entries(items)) {
            if (/^Weapon:(edittool|buildingitemdata_)/i.test(item.templateId)) keep[id] = item;
        }

        const a = profile.stats.attributes;
        if (a.player_loadout) a.player_loadout = { ...a.player_loadout, bPlayerIsNew: true, pinnedSchematicInstances: [], zonesCompleted: 0 };
        Object.assign(a, { past_lifetime_zones_completed: 0, last_zones_completed: 0 });
    } else if (profileId == "collection_book_people0" || profileId == "collection_book_schematics0") {
        for (const [id, item] of Object.entries(items)) keep[id] = { ...item, attributes: { ...item.attributes, sectionStates: [] } };
    } else if (profileId == "common_public") {
        profile.stats.attributes.homebase_name = "";
    }
    // metadata (the storm shields) and outpost0 start empty

    if (profile.items) profile.items = keep;
    return profile;
}

function isStub(profile) {
    if (!profile || !profile.items) return true;

    const ids = Object.keys(profile.items);
    return ids.length == 1 && profile.items[ids[0]].templateId == "Token:lawinserver";
}

// For a new account: put fresh STW profiles (a new player's, see fresh) over the stubs createProfiles made.
function overlay(profiles, accountId) {
    for (const profileId of STW_PROFILES) {
        const profile = fresh(profileId, accountId);
        if (profile) profiles[profileId] = profile;
    }

    return profiles;
}

async function ensureAll() {
    let upgraded = 0;

    for await (const doc of Profile.find()) {
        const updates = {};

        for (const profileId of STW_PROFILES) {
            if (!isStub(doc.profiles[profileId])) continue;

            const profile = fresh(profileId, doc.accountId);
            if (!profile) continue;

            // keep the revision moving forward so the client does not ignore the new content
            const old = doc.profiles[profileId];
            if (old) {
                profile.rvn = (old.rvn || 0) + 1;
                profile.commandRevision = (old.commandRevision || 0) + 1;
            }

            updates[`profiles.${profileId}`] = profile;
        }

        if (Object.keys(updates).length == 0) continue;

        await doc.updateOne({ $set: updates });
        upgraded++;
    }

    if (upgraded > 0) log.backend(`Added the Save the World profiles to ${upgraded} existing account(s).`);
}

// Replaces the STW profiles (the progress of the account is lost): mode "fresh" = a new player's (fresh), "complete" = the full template
// (everything unlocked and the onboarding done; the account page's "auto-complete STW profile"). accountId undefined = every account.
async function reset(accountId, mode = "complete") {
    let count = 0;

    for await (const doc of Profile.find(accountId ? { accountId } : {})) {
        const updates = {};

        for (const profileId of STW_PROFILES) {
            const profile = mode == "fresh" ? fresh(profileId, doc.accountId) : template(profileId, doc.accountId);
            if (!profile) continue;

            const old = doc.profiles[profileId];
            profile.rvn = ((old && old.rvn) || 0) + 1;
            profile.commandRevision = ((old && old.commandRevision) || 0) + 1;
            updates[`profiles.${profileId}`] = profile;
        }

        await doc.updateOne({ $set: updates });
        count++;
    }

    return count;
}

// The account page saves the STW profiles before it replaces them (reset / auto-complete), so "restore" can put them back. One snapshot per
// account (the latest), as a file in backups/stw/<accountId>.json next to the backend.
const SNAPSHOTS = path.join(__dirname, "..", "..", "backups", "stw");

function snapshotFile(accountId) {
    if (!/^[0-9a-f]{32}$/i.test(accountId)) throw new Error("bad account id");
    return path.join(SNAPSHOTS, accountId + ".json");
}

async function snapshot(accountId, reason) {
    const doc = await Profile.findOne({ accountId }).lean();
    if (!doc) return false;

    const profiles = {};
    for (const profileId of STW_PROFILES) if (doc.profiles[profileId]) profiles[profileId] = doc.profiles[profileId];

    fs.mkdirSync(SNAPSHOTS, { recursive: true });
    fs.writeFileSync(snapshotFile(accountId), JSON.stringify({ saved: new Date().toISOString(), reason, profiles }));
    return true;
}

// when the snapshot was taken and why, or null
function snapshotInfo(accountId) {
    try {
        const { saved, reason } = JSON.parse(fs.readFileSync(snapshotFile(accountId), "utf8"));
        return { saved, reason };
    } catch {
        return null;
    }
}

// Puts the snapshot back. The current profiles become the new snapshot, so a restore can itself be undone. false when there is none.
async function restore(accountId) {
    let saved;
    try { saved = JSON.parse(fs.readFileSync(snapshotFile(accountId), "utf8")); } catch { return false; }

    const doc = await Profile.findOne({ accountId });
    if (!doc) return false;

    await snapshot(accountId, "before restore");

    const updates = {};
    for (const [profileId, profile] of Object.entries(saved.profiles)) {
        const old = doc.profiles[profileId];
        // the client only takes a profile whose revision moved forward
        profile.rvn = Math.max(profile.rvn || 0, (old && old.rvn) || 0) + 1;
        profile.commandRevision = Math.max(profile.commandRevision || 0, (old && old.commandRevision) || 0) + 1;
        profile.updated = new Date().toISOString();
        updates[`profiles.${profileId}`] = profile;
    }

    await doc.updateOne({ $set: updates });
    return true;
}

// The won tutorial zone (reported by the zone server): marks "complete zone" of each account's HomebaseOnboarding quest, so its frontend
// goes on to the satellite movie and naming the homebase. Returns the account ids whose quest changed.
async function completeOnboardingZone(accountIds) {
    const changed = [];

    for (const accountId of accountIds) {
        const doc = await Profile.findOne({ accountId });
        const campaign = doc && doc.profiles.campaign;
        if (!campaign) continue;

        const entry = Object.entries(campaign.items).find(([, item]) => /^Quest:homebaseonboarding$/i.test(item.templateId));
        if (!entry || entry[1].attributes.completion_hbonboarding_completezone >= 1) continue;

        await doc.updateOne({ $set: {
            [`profiles.campaign.items.${entry[0]}.attributes.completion_hbonboarding_completezone`]: 1,
            "profiles.campaign.rvn": (campaign.rvn || 0) + 1,
            "profiles.campaign.commandRevision": (campaign.commandRevision || 0) + 1,
            "profiles.campaign.updated": new Date().toISOString()
        } });
        changed.push(accountId);
    }

    return changed;
}

// ---- the backpack (theater0): what a player carries from one mission to the next
// A real Zone server saved the player's world inventory to theater0 when they left; the 7.30 Zone server here (Reboot, ZoneSearch.cpp) never
// asks the backend for theater0 either, so it does both through these: it reads the backpack when a player joins and gives the items, and
// saves it every minute and at the end of the zone. Only what a player picks up or crafts is the backpack: the building pieces and the edit
// tool are given to every player anyway (they stay as they are in theater0), the pickaxe and gadgets come from the hero loadout.
// Every saved item keeps the asset path of its definition (attributes.reboot_path), which is what the server loads it from.
const BACKPACK_TYPES = ["weapon", "trap", "ammo", "worlditem", "ingredient"];

function isBackpackItem(item) {
    const templateId = String(item.templateId || "").toLowerCase();
    const [type, name = ""] = templateId.split(":");
    if (!BACKPACK_TYPES.includes(type)) return false;
    return !(type == "weapon" && (name.startsWith("buildingitemdata") || name == "edittool"));
}

async function getBackpack(accountId) {
    const doc = await Profile.findOne({ accountId }, { "profiles.theater0.items": 1 }).lean();
    const items = (doc && doc.profiles && doc.profiles.theater0 && doc.profiles.theater0.items) || {};
    return Object.values(items).filter(item => isBackpackItem(item) && item.attributes && item.attributes.reboot_path).map(item => ({
        templateId: item.templateId,
        path: item.attributes.reboot_path,
        count: item.quantity || 1,
        loadedAmmo: item.attributes.loadedAmmo || 0,
        level: item.attributes.level || 1,
        durability: item.attributes.durability === undefined ? 1 : item.attributes.durability
    }));
}

// replaces the backpack items of theater0 with the given ones; returns how many were saved, or null without a theater0
async function saveBackpack(accountId, items) {
    const doc = await Profile.findOne({ accountId }, { "profiles.theater0": 1 }).lean();
    const theater = doc && doc.profiles && doc.profiles.theater0;
    if (!theater) return null;

    const kept = Object.fromEntries(Object.entries(theater.items || {}).filter(([, item]) => !isBackpackItem(item)));
    let saved = 0;
    for (const item of items) {
        if (typeof item.templateId != "string" || typeof item.path != "string" || !item.path.startsWith("/")) continue;
        kept[crypto.randomUUID()] = {
            templateId: item.templateId,
            attributes: {
                clipSizeScale: 0, loadedAmmo: Number(item.loadedAmmo) || 0, inventory_overflow_date: false, level: Number(item.level) || 1, alterationDefinitions: [],
                baseClipSize: 0, durability: Number.isFinite(Number(item.durability)) ? Number(item.durability) : 1, itemSource: "", item_seen: true, reboot_path: item.path
            },
            quantity: Math.max(1, Number(item.count) || 1)
        };
        saved++;
    }

    await Profile.updateOne({ accountId }, { $set: {
        "profiles.theater0.items": kept,
        "profiles.theater0.rvn": (theater.rvn || 0) + 1,
        "profiles.theater0.commandRevision": (theater.commandRevision || 0) + 1,
        "profiles.theater0.updated": new Date().toISOString()
    } });
    return saved;
}

module.exports = {
    STW_PROFILES,
    getBackpack,
    saveBackpack,
    isBackpackItem,
    reset,
    fresh,
    snapshot,
    snapshotInfo,
    restore,
    completeOnboardingZone,
    addTutorialSchematics,
    overlay,
    ensureAll,
    isStub
};
