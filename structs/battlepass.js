// Buying the battle pass, the battle bundle (pass + 25 tiers) and single tiers from the "BRSeasonN" storefront (responses/catalog.json,
// offers from LawinServer v1). Those offers have no item grants: what they give is the season's tier rewards
// (responses/Athena/BattlePass/SeasonN.json, freeRewards / paidRewards, index 0 = tier 1). Ported from v1's PurchaseCatalogEntry.
//
// Given per tier, for the tiers a purchase reaches:
//   Athena* cosmetics -> athena profile (skipped when already owned)
//   Currency:Mtx*     -> the V-Bucks the account pays with (common_core)
//   HomebaseBannerIcon -> common_core
//   Token:athenaseasonxpboost / friendxpboost -> the athena match XP boost stats
// Challenge schedules, account resources and style tokens in the reward lists are not given here (the season's challenges come from
// ClientQuestLogin, see structs/athenaQuests.js).
//
// The pass and the bundle are refused once bought (the store also hides them then: their "DenyOnFulfillment" requirement is the
// fulfillment id recorded in common_core's in_app_purchases).

const functions = require("./functions.js");

const MAX_TIER = 100;

function seasonOf(storefrontName) {
    const match = /^BRSeason(\d+)$/.exec(String(storefrontName || ""));
    return match ? Number(match[1]) : null;
}

function passData(season) {
    try {
        return require(`../responses/Athena/BattlePass/Season${season}.json`);
    } catch {
        return null;
    }
}

// is this a battle pass storefront offer? -> { season, pass, kind: "pass" | "bundle" | "tier" } or null
function identify(findOfferId) {
    if (!findOfferId) return null;

    const season = seasonOf(findOfferId.name);
    const pass = season && passData(season);
    if (!pass) return null;

    const offerId = findOfferId.offerId.offerId;
    const kind = offerId == pass.battlePassOfferId ? "pass" : offerId == pass.battleBundleOfferId ? "bundle" : offerId == pass.tierOfferId ? "tier" : null;

    return kind ? { season, pass, kind } : null;
}

function mtxItemKey(common) {
    const platform = String(common.stats.attributes.current_mtx_platform || "").toLowerCase();

    return Object.keys(common.items).find(key => {
        const item = common.items[key];
        if (!item.templateId.toLowerCase().startsWith("currency:mtx")) return false;

        const itemPlatform = String((item.attributes && item.attributes.platform) || "").toLowerCase();
        return itemPlatform == platform || itemPlatform == "shared";
    });
}

// one reward; returns the loot entry (or null)
function grantReward(templateId, quantity, common, athena, commonChanges, athenaChanges) {
    const lower = templateId.toLowerCase();

    if (lower.startsWith("athena")) {
        const owned = Object.keys(athena.items).find(key => athena.items[key].templateId.toLowerCase() == lower);
        if (owned) return null;

        const itemId = functions.MakeID();
        athena.items[itemId] = { templateId, attributes: { max_level_bonus: 0, level: 1, item_seen: false, xp: 0, variants: [], favorite: false }, quantity: 1 };
        athenaChanges.push({ changeType: "itemAdded", itemId, item: athena.items[itemId] });
        return { itemType: templateId, itemGuid: itemId, itemProfile: "athena", quantity: 1 };
    }

    if (lower.startsWith("currency:mtx")) {
        const key = mtxItemKey(common);
        if (!key) return null;

        common.items[key].quantity += quantity;
        commonChanges.push({ changeType: "itemQuantityChanged", itemId: key, quantity: common.items[key].quantity });
        return { itemType: templateId, itemGuid: key, itemProfile: "common_core", quantity };
    }

    if (lower.startsWith("homebasebannericon:")) {
        if (Object.values(common.items).some(item => item.templateId.toLowerCase() == lower)) return null;

        const itemId = functions.MakeID();
        common.items[itemId] = { templateId, attributes: { item_seen: false }, quantity: 1 };
        commonChanges.push({ changeType: "itemAdded", itemId, item: common.items[itemId] });
        return { itemType: templateId, itemGuid: itemId, itemProfile: "common_core", quantity: 1 };
    }

    const boosts = { "token:athenaseasonxpboost": "season_match_boost", "token:athenaseasonfriendxpboost": "season_friend_match_boost" };

    if (boosts[lower]) {
        const stat = boosts[lower];
        athena.stats.attributes[stat] = (athena.stats.attributes[stat] || 0) + quantity;
        athenaChanges.push({ changeType: "statModified", name: stat, value: athena.stats.attributes[stat] });
    }

    return null;
}

// tiers fromTier+1 .. toTier (1-based); free rewards always, paid ones only with the pass
function grantTiers(pass, fromTier, toTier, withPaid, common, athena, commonChanges, athenaChanges) {
    const loot = [];

    for (let tier = fromTier + 1; tier <= toTier; tier++) {
        const lists = [pass.freeRewards[tier - 1] || {}];
        if (withPaid) lists.push(pass.paidRewards[tier - 1] || {});

        for (const rewards of lists) {
            for (const [templateId, quantity] of Object.entries(rewards)) {
                const entry = grantReward(templateId, quantity, common, athena, commonChanges, athenaChanges);
                if (entry) loot.push(entry);
            }
        }
    }

    return loot;
}

// the cosmetics of tiers 1..toTier (free and, with the pass, paid) the account does not have; nothing that can be counted twice
function grantMissingCosmetics(pass, toTier, withPaid, common, athena, commonChanges, athenaChanges) {
    const loot = [];

    for (let tier = 1; tier <= toTier; tier++) {
        const lists = [pass.freeRewards[tier - 1] || {}];
        if (withPaid) lists.push(pass.paidRewards[tier - 1] || {});

        for (const rewards of lists) {
            for (const templateId of Object.keys(rewards)) {
                if (!templateId.toLowerCase().startsWith("athena")) continue;

                const entry = grantReward(templateId, 1, common, athena, commonChanges, athenaChanges);
                if (entry) loot.push(entry);
            }
        }
    }

    return loot;
}

function fulfillmentIds(offer) {
    return (offer.requirements || []).filter(r => r.requirementType == "DenyOnFulfillment").map(r => r.requiredId);
}

// Does the purchase. Returns { error: { code, message } } or { commonChanges, athenaChanges, loot, price }. Nothing is changed on error.
function purchase(info, offer, quantity, common, athena) {
    const attributes = athena.stats.attributes;
    const oldTier = Math.max(1, Number(attributes.book_level) || 1);
    const owned = !!attributes.book_purchased;
    const tiers = info.kind == "tier" ? Math.max(1, Math.floor(quantity)) : (info.kind == "bundle" ? 25 : 0);
    const newTier = Math.min(MAX_TIER, oldTier + tiers);
    const price = (offer.prices[0].finalPrice || 0) * (info.kind == "tier" ? Math.max(1, Math.floor(quantity)) : 1);

    if (info.kind != "tier" && owned) return { error: { code: "errors.com.epicgames.offer.already_owned", message: "You already have the battle pass." } };
    if (info.kind == "tier" && oldTier >= MAX_TIER) return { error: { code: "errors.com.epicgames.offer.already_owned", message: "You are already at the highest tier." } };

    const key = mtxItemKey(common);
    const balance = key ? common.items[key].quantity : 0;

    if (price > 0 && balance < price) return { error: { code: "errors.com.epicgames.currency.mtx.insufficient", message: `You can not afford this item (${price}), you only have ${balance}.` } };

    const commonChanges = [];
    const athenaChanges = [];

    if (price > 0) {
        common.items[key].quantity -= price;
        commonChanges.push({ changeType: "itemQuantityChanged", itemId: key, quantity: common.items[key].quantity });
    }

    const withPaid = owned || info.kind != "tier";
    let loot = [];

    if (info.kind != "tier") {
        attributes.book_purchased = true;
        athenaChanges.push({ changeType: "statModified", name: "book_purchased", value: true });

        // the paid rewards of the tiers already reached (and any cosmetic of them that is missing)
        loot = loot.concat(grantMissingCosmetics(info.pass, oldTier, true, common, athena, commonChanges, athenaChanges));

        for (let tier = 1; tier <= oldTier; tier++) {
            for (const [templateId, count] of Object.entries(info.pass.paidRewards[tier - 1] || {})) {
                if (templateId.toLowerCase().startsWith("athena")) continue; // done above
                const entry = grantReward(templateId, count, common, athena, commonChanges, athenaChanges);
                if (entry) loot.push(entry);
            }
        }

        // the pass and the bundle can be bought once: the store hides them after this
        const purchases = common.stats.attributes.in_app_purchases || (common.stats.attributes.in_app_purchases = {});
        const counts = purchases.fulfillmentCounts || (purchases.fulfillmentCounts = {});
        for (const id of fulfillmentIds(offer)) counts[id] = (counts[id] || 0) + 1;
        commonChanges.push({ changeType: "statModified", name: "in_app_purchases", value: purchases });
    }

    if (newTier > oldTier) {
        attributes.book_level = newTier;
        athenaChanges.push({ changeType: "statModified", name: "book_level", value: newTier });
        loot = loot.concat(grantTiers(info.pass, oldTier, newTier, withPaid, common, athena, commonChanges, athenaChanges));
    }

    return { commonChanges, athenaChanges, loot, price };
}

module.exports = { identify, purchase, passData, fulfillmentIds, grantTiers, MAX_TIER };
