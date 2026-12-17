// node tests/battlepass.test.js
// Buying the Season 7 battle pass, the bundle and tiers (structs/battlepass.js) with the real catalog offers, on copies of the default
// profiles stripped of the Season 7 unlockables (structs/season7unlocks.js). Nothing here touches the database.
const assert = require("assert");
const functions = require("../structs/functions.js");
const battlepass = require("../structs/battlepass.js");
const s7 = require("../structs/season7unlocks.js");

const fresh = () => {
    const common = JSON.parse(JSON.stringify(require("../Config/DefaultProfiles/common_core.json")));
    const athena = JSON.parse(JSON.stringify(require("../Config/DefaultProfiles/athena.json")));
    s7.removeFromProfile(athena);
    s7.resetLevelOfProfile(athena);
    return { common, athena };
};
const vbucks = common => common.items[Object.keys(common.items).find(k => common.items[k].templateId.toLowerCase().startsWith("currency:mtx") && ["shared", String(common.stats.attributes.current_mtx_platform).toLowerCase()].includes(String(common.items[k].attributes.platform).toLowerCase()))];
const has = (athena, templateId) => Object.values(athena.items).some(i => i.templateId.toLowerCase() == templateId.toLowerCase());

const pass = battlepass.passData(7);
const offer = id => functions.getOfferID(id);

// the catalog has the offers and they are recognised
const passOffer = offer(pass.battlePassOfferId), bundleOffer = offer(pass.battleBundleOfferId), tierOffer = offer(pass.tierOfferId);
assert.ok(passOffer && bundleOffer && tierOffer, "BRSeason7 offers in the catalog");
assert.deepStrictEqual([battlepass.identify(passOffer).kind, battlepass.identify(bundleOffer).kind, battlepass.identify(tierOffer).kind], ["pass", "bundle", "tier"]);
assert.strictEqual(battlepass.identify(offer(Object.values(require("../responses/catalog.json").storefronts[0].catalogEntries)[0]?.offerId)), null, "shop offers are not battle pass offers");
console.log("ok 1 offers found");

// the pass at tier 1
let { common, athena } = fresh();
vbucks(common).quantity = 5000;
let result = battlepass.purchase(battlepass.identify(passOffer), passOffer.offerId, 1, common, athena);
assert.ok(!result.error, JSON.stringify(result.error));
assert.strictEqual(vbucks(common).quantity, 5000 - 950, "950 V-Bucks taken");
assert.strictEqual(athena.stats.attributes.book_purchased, true, "pass bought");
assert.ok(has(athena, "AthenaCharacter:cid_287_athena_commando_m_arcticsniper") && has(athena, "AthenaCharacter:cid_286_athena_commando_f_neoncat"), "tier 1 skins");
assert.ok(!has(athena, "AthenaCharacter:cid_288_athena_commando_m_iceking"), "tier 100 skin not yet");
const fulfilled = common.stats.attributes.in_app_purchases.fulfillmentCounts;
assert.ok(Object.values(fulfilled).some(n => n >= 1), "fulfillment recorded");
console.log(`ok 2 pass bought: ${result.loot.length} rewards, ${vbucks(common).quantity} V-Bucks left`);

// not twice
result = battlepass.purchase(battlepass.identify(passOffer), passOffer.offerId, 1, common, athena);
assert.strictEqual(result.error.code, "errors.com.epicgames.offer.already_owned");
result = battlepass.purchase(battlepass.identify(bundleOffer), bundleOffer.offerId, 1, common, athena);
assert.strictEqual(result.error.code, "errors.com.epicgames.offer.already_owned", "no bundle once the pass is owned");
console.log("ok 3 pass and bundle refused once owned");

// five tiers
const before = vbucks(common).quantity;
result = battlepass.purchase(battlepass.identify(tierOffer), tierOffer.offerId, 5, common, athena);
assert.ok(!result.error);
assert.strictEqual(athena.stats.attributes.book_level, 6, "tier 6");
let tierVbucks = 0;
for (let tier = 2; tier <= 6; tier++)
    for (const [templateId, n] of Object.entries({ ...pass.freeRewards[tier - 1], ...pass.paidRewards[tier - 1] }))
        if (/^currency:mtx/i.test(templateId)) tierVbucks += n;
assert.strictEqual(vbucks(common).quantity, before - 750 + tierVbucks, "5 x 150 taken, plus the V-Bucks those tiers give");
for (let tier = 2; tier <= 6; tier++)
    for (const templateId of Object.keys({ ...pass.freeRewards[tier - 1], ...pass.paidRewards[tier - 1] }).filter(t => /^athena/i.test(t)))
        assert.ok(has(athena, templateId), `tier ${tier}: ${templateId}`);
console.log(`ok 4 five tiers: tier 6, ${result.loot.length} rewards`);

// not enough V-Bucks: nothing changes
vbucks(common).quantity = 100;
const snapshot = JSON.stringify([common, athena]);
result = battlepass.purchase(battlepass.identify(tierOffer), tierOffer.offerId, 1, common, athena);
assert.strictEqual(result.error.code, "errors.com.epicgames.currency.mtx.insufficient");
assert.strictEqual(JSON.stringify([common, athena]), snapshot, "nothing changed");
console.log("ok 5 refused without enough V-Bucks");

// the bundle from scratch: pass + 25 tiers
({ common, athena } = fresh());
vbucks(common).quantity = 2800;
result = battlepass.purchase(battlepass.identify(bundleOffer), bundleOffer.offerId, 1, common, athena);
assert.ok(!result.error);
assert.strictEqual(athena.stats.attributes.book_level, 26);
assert.strictEqual(vbucks(common).quantity >= 0, true);
console.log(`ok 6 bundle: tier 26, ${result.loot.length} rewards, ${vbucks(common).quantity} V-Bucks left (tier rewards include V-Bucks)`);

// the account page's removal makes the pass buyable again
s7.removeFromProfile(athena);
s7.forgetPassPurchase(common);
assert.ok(!Object.values(common.stats.attributes.in_app_purchases.fulfillmentCounts).some(n => n >= 1), "fulfillment forgotten");
assert.strictEqual(athena.stats.attributes.book_purchased, false);
console.log("ok 7 removal makes the pass buyable again");

console.log("battle pass: all tests passed");
