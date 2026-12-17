const Profile = require("../model/profiles.js");

// An empty favorite character is what a new account has: the game shows the default Recruit for it.

function getSkin(profile) {
    const skin = profile && profile.stats && profile.stats.attributes.favorite_character;

    return skin ? String(skin) : "";
}

async function getCurrentSkin(accountId) {
    const profiles = await Profile.findOne({ accountId }).lean();
    if (!profiles || !profiles.profiles.athena) return null;

    return getSkin(profiles.profiles.athena);
}

// puts the default Recruit back in every loadout, returns false when the account has no athena profile
async function resetSkin(accountId) {
    const profiles = await Profile.findOne({ accountId });
    if (!profiles || !profiles.profiles.athena) return false;

    const profile = profiles.profiles.athena;

    profile.stats.attributes.favorite_character = "";

    for (const loadoutId of profile.stats.attributes.loadouts || []) {
        const slot = profile.items[loadoutId] && profile.items[loadoutId].attributes.locker_slots_data.slots.Character;
        if (!slot) continue;

        slot.items = [""];
        slot.activeVariants = [null];
    }

    profile.rvn += 1;
    profile.commandRevision += 1;
    profile.updated = new Date().toISOString();

    await profiles.updateOne({ $set: { "profiles.athena": profile } });

    return true;
}

module.exports = {
    getCurrentSkin,
    resetSkin
};
