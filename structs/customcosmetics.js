const Profile = require("../model/profiles.js");
const log = require("./log.js");
const modpaks = require("./modpaks.js");

// Cosmetics that only exist in a client side mod pak (they are not part of the game's own paks). They have "_Mod_" in their ID.
// Every account gets all of them when the game asks for its athena profile (grant(), used in routes/mcp.js). Which ones exist comes from
// the installed mod paks (structs/modpaks.js), so a new pak needs no change here and no restart.
// removeAll() takes every modded cosmetic out of one account (account page), the next login gives the installed ones back.

// Always granted too, for cosmetics that are not in a mod pak on this machine (for example only in a mobile pak).
const items = [
    "AthenaCharacter:cid_mod_001_athena_commando_f",
    "AthenaBackpack:bid_mod_900_ado"
];

const isMod = value => /^athena[a-z]*:.*_mod_/i.test(String(value || ""));

// every modded cosmetic that can be granted, in lower case
const known = () => new Set([...items, ...modpaks.scan().templateIds].map(id => id.toLowerCase()));

// gives the profile the modded cosmetics it does not have yet, returns the new items (item id -> item)
function grant(profile) {
    const owned = new Set(Object.values(profile.items).map(item => String(item.templateId).toLowerCase()));
    const granted = {};

    for (const templateId of [...items, ...modpaks.scan().templateIds]) {
        if (owned.has(templateId.toLowerCase())) continue;

        owned.add(templateId.toLowerCase());
        granted[templateId] = { templateId, attributes: { item_seen: false, variants: [] }, quantity: 1 };
    }

    Object.assign(profile.items, granted);

    return granted;
}

// grant() for a profiles document from the database: only the new items and the revision are written
async function grantAndSave(profiles) {
    const profile = profiles.profiles.athena;
    const granted = grant(profile);
    if (!Object.keys(granted).length) return;

    profile.rvn += 1;
    profile.commandRevision += 1;
    profile.updated = new Date().toISOString();

    const set = {
        "profiles.athena.rvn": profile.rvn,
        "profiles.athena.commandRevision": profile.commandRevision,
        "profiles.athena.updated": profile.updated
    };
    for (const [itemId, item] of Object.entries(granted)) set[`profiles.athena.items.${itemId}`] = item;

    await profiles.updateOne({ $set: set });
}

// what an emptied slot goes back to (the game has no "nothing" for these two)
const slotDefaults = { Pickaxe: "AthenaPickaxe:defaultpickaxe", Glider: "AthenaGlider:defaultglider" };
const favoriteDefaults = { favorite_pickaxe: "AthenaPickaxe:defaultpickaxe", favorite_glider: "AthenaGlider:defaultglider" };

// removes the cosmetics that match, and un-equips them everywhere (an equipped skin that is gone would only show the default Recruit)
// returns the number of items removed (or 1 when only an equipped reference was cleared)
function clean(profile, matches) {
    let changed = 0;

    for (const key of Object.keys(profile.items)) {
        if (!matches(profile.items[key].templateId)) continue;

        delete profile.items[key];
        changed++;
    }

    const attributes = profile.stats.attributes;

    for (const [name, value] of Object.entries(attributes)) {
        if (!name.startsWith("favorite_")) continue;

        if (Array.isArray(value)) {
            if (!value.some(matches)) continue;
            attributes[name] = value.map(entry => matches(entry) ? "" : entry);
        } else {
            if (!matches(value)) continue;
            attributes[name] = favoriteDefaults[name] || "";
        }

        changed++;
    }

    for (const loadoutId of attributes.loadouts || []) {
        const data = profile.items[loadoutId] && profile.items[loadoutId].attributes.locker_slots_data;

        for (const [slotName, slot] of Object.entries((data && data.slots) || {})) {
            (slot.items || []).forEach((entry, index) => {
                if (!matches(entry)) return;

                slot.items[index] = slotDefaults[slotName] || "";
                if (slot.activeVariants) slot.activeVariants[index] = null;
                changed++;
            });
        }
    }

    return changed;
}

// At startup: takes out modded outfits and back bling that do not exist any more (for example a variant that was dropped from its pak).
// Other kinds stay. Returns true when the profile changed.
const isCleanable = value => /^(athenacharacter:cid_mod_|athenabackpack:bid_mod_)/i.test(String(value || ""));

function sync(profile, knownIds = known()) {
    return clean(profile, value => isCleanable(value) && !knownIds.has(String(value).toLowerCase())) > 0;
}

async function syncAll() {
    // a drive that is not mounted or a pak that cannot be read would make installed cosmetics look dropped
    if (!modpaks.scan().complete) return log.backend("Not all mod paks could be read, so no retired custom cosmetics were removed.");

    const knownIds = known();
    let updated = 0;

    for await (const profiles of Profile.find()) {
        const profile = profiles.profiles.athena;
        if (!profile || !profile.items) continue;
        if (!sync(profile, knownIds)) continue;

        profile.rvn += 1;
        profile.commandRevision += 1;
        profile.updated = new Date().toISOString();

        await profiles.updateOne({ $set: { "profiles.athena": profile } });
        updated++;
    }

    if (updated > 0) log.backend(`Removed retired custom cosmetics from ${updated} account(s).`);
}

// takes every modded cosmetic out of the account, returns how many were owned (null when the account has no athena profile)
async function removeAll(accountId) {
    const profiles = await Profile.findOne({ accountId });
    if (!profiles || !profiles.profiles.athena) return null;

    const profile = profiles.profiles.athena;
    const owned = countOwned(profile);

    if (clean(profile, isMod) > 0) {
        profile.rvn += 1;
        profile.commandRevision += 1;
        profile.updated = new Date().toISOString();

        await profiles.updateOne({ $set: { "profiles.athena": profile } });
    }

    return owned;
}

const countOwned = profile => Object.values(profile.items || {}).filter(item => isMod(item.templateId)).length;

async function getOwned(accountId) {
    const profiles = await Profile.findOne({ accountId }).lean();
    if (!profiles || !profiles.profiles.athena) return 0;

    return countOwned(profiles.profiles.athena);
}

module.exports = { items, isMod, grant, grantAndSave, sync, syncAll, removeAll, getOwned };
