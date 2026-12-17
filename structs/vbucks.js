const Profile = require("../model/profiles.js");
const functions = require("./functions.js");

// the V-Bucks live in Currency:MtxPurchased of common_core (profile0 on builds before 3.5)
const profileIds = ["common_core", "profile0"];

function findVbucksKey(profile) {
    if (!profile || !profile.items) return undefined;

    return Object.keys(profile.items).find(key => profile.items[key].templateId.toLowerCase() == "currency:mtxpurchased");
}

async function getVbucks(accountId) {
    const profiles = await Profile.findOne({ accountId }).lean();
    if (!profiles) return null;

    const profile = profiles.profiles["common_core"];
    const key = findVbucksKey(profile);

    return key ? profile.items[key].quantity : null;
}

// change is { add: amount } (negative removes, never below 0) or { set: amount }, returns the new balance or null when the account has no V-Bucks item
async function changeVbucks(accountId, change) {
    const profiles = await Profile.findOne({ accountId });
    if (!profiles) return null;

    const updates = {};
    let balance = null;

    for (const profileId of profileIds) {
        const profile = profiles.profiles[profileId];
        const key = findVbucksKey(profile);
        if (!key) continue;

        const item = profile.items[key];
        item.quantity = Math.max(0, change.set !== undefined ? change.set : item.quantity + change.add);

        profile.rvn += 1;
        profile.commandRevision += 1;
        profile.updated = new Date().toISOString();

        updates[`profiles.${profileId}`] = profile;
        if (profileId == "common_core" || balance === null) balance = item.quantity;
    }

    if (Object.keys(updates).length == 0) return null;

    await profiles.updateOne({ $set: updates });
    notifyProfileChanged(accountId);

    return balance;
}

// the game refreshes common_core on its own when it gets the gift message
function notifyProfileChanged(accountId) {
    global.giftReceived = global.giftReceived || {};
    global.giftReceived[accountId] = true;

    functions.sendXmppMessageToId({ type: "com.epicgames.gift.received", payload: {}, timestamp: new Date().toISOString() }, accountId);
}

module.exports = {
    getVbucks,
    changeVbucks,
    notifyProfileChanged
};
