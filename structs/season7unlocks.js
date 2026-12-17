const Profile = require("../model/profiles.js");

// Season 7 (Chapter 1) progression on the account page: put the season level back to the start, and take out what a player of the season
// had to earn rather than buy: the battle pass rewards (free and paid tiers, responses/Athena/BattlePass/Season7.json) and the cosmetics
// Season 7 challenges give (the rewards of the Season07 quests in responses/Athena/quests.json: weekly, Snowfall, 14 Days of Fortnite,
// Festivus, ...). New accounts get every cosmetic and a bought battle pass at level 100 (Config/DefaultProfiles/athena.json).
// Other seasons' battle pass items and shop cosmetics stay.

let unlockables = null;

function season7Unlockables() {
    if (unlockables) return unlockables;

    unlockables = new Set();
    const pass = require("../responses/Athena/BattlePass/Season7.json");

    for (const tier of [...pass.paidRewards, ...pass.freeRewards]) {
        for (const templateId of Object.keys(tier)) {
            if (/^athena/i.test(templateId)) unlockables.add(templateId.toLowerCase());
        }
    }

    const season = require("../responses/Athena/quests.json").Season07 || {};

    for (const quest of Object.values(season.Quests || {})) {
        for (const reward of quest.rewards || []) {
            if (/^athena/i.test(reward.templateId)) unlockables.add(reward.templateId.toLowerCase());
        }
    }

    return unlockables;
}

const isUnlockable = value => typeof value == "string" && season7Unlockables().has(value.toLowerCase());

// what an emptied slot goes back to (the game has no "nothing" for these two)
const slotDefaults = { Pickaxe: "AthenaPickaxe:defaultpickaxe", Glider: "AthenaGlider:defaultglider" };
const favoriteDefaults = { favorite_pickaxe: "AthenaPickaxe:defaultpickaxe", favorite_glider: "AthenaGlider:defaultglider" };

// takes the unlockables out of an athena profile, un-equips them everywhere, and marks the battle pass as not bought; returns how many
// items were removed
function removeFromProfile(profile) {
    let removed = 0;

    for (const itemId of Object.keys(profile.items)) {
        if (!isUnlockable(profile.items[itemId].templateId)) continue;

        delete profile.items[itemId];
        removed++;
    }

    const attributes = profile.stats.attributes;

    for (const [name, value] of Object.entries(attributes)) {
        if (!name.startsWith("favorite_")) continue;

        if (Array.isArray(value)) attributes[name] = value.map(entry => isUnlockable(entry) ? "" : entry);
        else if (isUnlockable(value)) attributes[name] = favoriteDefaults[name] || "";
    }

    for (const loadoutId of attributes.loadouts || []) {
        const slots = profile.items[loadoutId] && profile.items[loadoutId].attributes.locker_slots_data && profile.items[loadoutId].attributes.locker_slots_data.slots;
        if (!slots) continue;

        for (const [slotName, slot] of Object.entries(slots)) {
            (slot.items || []).forEach((entry, index) => {
                if (!isUnlockable(entry)) return;

                slot.items[index] = slotDefaults[slotName] || "";
                if (slot.activeVariants) slot.activeVariants[index] = null;
            });
        }
    }

    attributes.book_purchased = false;
    attributes.purchased_bp_offers = [];

    return removed;
}

// the store hides the pass and the bundle once their fulfillment is recorded (structs/battlepass.js): forget it so they can be bought again
function forgetPassPurchase(common) {
    const counts = common && common.stats.attributes.in_app_purchases && common.stats.attributes.in_app_purchases.fulfillmentCounts;
    if (!counts) return;

    const storefront = (require("../responses/catalog.json").storefronts || []).find(s => s.name == "BRSeason7");

    for (const entry of (storefront && storefront.catalogEntries) || []) {
        for (const id of require("./battlepass.js").fulfillmentIds(entry)) delete counts[id];
    }
}

function resetLevelOfProfile(profile) {
    const attributes = profile.stats.attributes;

    attributes.level = 1;
    attributes.xp = 0;
    attributes.book_level = 1;
    attributes.book_xp = 0;
}

async function change(accountId, edit, editCommon) {
    const profiles = await Profile.findOne({ accountId });
    if (!profiles || !profiles.profiles.athena) return null;

    const profile = profiles.profiles.athena;
    const result = edit(profile);
    const set = { "profiles.athena": profile };

    profile.rvn += 1;
    profile.commandRevision += 1;
    profile.updated = new Date().toISOString();

    const common = profiles.profiles.common_core;

    if (editCommon && common) {
        editCommon(common);
        common.rvn += 1;
        common.commandRevision += 1;
        common.updated = new Date().toISOString();
        set["profiles.common_core"] = common;
    }

    await profiles.updateOne({ $set: set });
    return result;
}

// null when the account has no athena profile
const removeUnlockables = accountId => change(accountId, removeFromProfile, forgetPassPurchase);
const resetLevel = accountId => change(accountId, profile => (resetLevelOfProfile(profile), 1));

async function getStatus(accountId) {
    const profiles = await Profile.findOne({ accountId }).lean();
    if (!profiles || !profiles.profiles.athena) return null;

    const profile = profiles.profiles.athena;
    const attributes = profile.stats.attributes;

    return {
        level: attributes.level,
        tier: attributes.book_level,
        battlePass: !!attributes.book_purchased,
        unlockables: Object.values(profile.items).filter(item => isUnlockable(item.templateId)).length
    };
}

module.exports = { removeUnlockables, resetLevel, getStatus, removeFromProfile, resetLevelOfProfile, season7Unlockables, forgetPassPurchase };
