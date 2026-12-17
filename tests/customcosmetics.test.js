// node tests/customcosmetics.test.js
// Modded cosmetics: finding them in mod paks (structs/modpaks.js) and granting them (structs/customcosmetics.js), with made up paks in a
// temporary folder and a copy of the default athena profile. Nothing here touches the database.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const modpaks = require("../structs/modpaks.js");

// ---- which names count
const cosmetics = "FortniteGame/Content/Athena/Items/Cosmetics";
assert.strictEqual(modpaks.toTemplateId(`${cosmetics}/LoadingScreens/LSID_Mod_HatsuneMiku.uasset`), "AthenaLoadingScreen:lsid_mod_hatsunemiku");
assert.strictEqual(modpaks.toTemplateId(`${cosmetics}/Characters/cid_mod_001_x.uasset`), "AthenaCharacter:cid_mod_001_x", "any case");
assert.strictEqual(modpaks.toTemplateId(`${cosmetics}/Dances/Emoji/Emoji_Mod_A.uasset`), "AthenaDance:emoji_mod_a", "subfolder");
for (const name of ["LSID_Modern", "LSID_ModSunset", "LSID_Mod", "LSID_AMod_B", "Mod_LSID"]) {
    assert.strictEqual(modpaks.toTemplateId(`${cosmetics}/LoadingScreens/${name}.uasset`), null, name);
}
assert.strictEqual(modpaks.toTemplateId(`${cosmetics}/LoadingScreens/LSID_Mod_A.uexp`), null, "only the .uasset");
assert.strictEqual(modpaks.toTemplateId(`${cosmetics}/Unknown/X_Mod_A.uasset`), null, "unknown kind");
assert.strictEqual(modpaks.toTemplateId("FortniteGame/Content/UI/Mods/T_LS_Mod_A.uasset"), null, "textures are not cosmetics");

// ---- reading paks
function string(text, wide = false) {
    const data = Buffer.from(text + "\0", wide ? "utf16le" : "latin1"), length = Buffer.alloc(4);
    length.writeInt32LE(wide ? -data.length / 2 : data.length);
    return Buffer.concat([length, data]);
}

function makePak(mount, files, { encrypted = 0 } = {}) {
    const parts = [string(mount), Buffer.alloc(4)];
    parts[1].writeInt32LE(files.length);

    for (const { name, blocks = 0, wide } of files) {
        const entry = Buffer.alloc(28 + 20 + (blocks ? 4 + blocks * 16 : 0) + 5, 1);
        entry.writeInt32LE(blocks ? 1 : 0, 24);
        if (blocks) entry.writeInt32LE(blocks, 48);
        parts.push(string(name, wide), entry);
    }

    const index = Buffer.concat(parts), footer = Buffer.alloc(61), data = Buffer.from("file data");
    footer[16] = encrypted;
    footer.writeUInt32LE(0x5A6F12E1, 17);
    footer.writeUInt32LE(7, 21);
    footer.writeBigInt64LE(BigInt(data.length), 25);
    footer.writeBigInt64LE(BigInt(index.length), 33);
    return Buffer.concat([data, index, footer]);
}

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "modpaks-"));
const put = (name, data) => fs.writeFileSync(path.join(folder, name), data);

try {
    put("z_mod_a.pak", makePak("../../../", [
        { name: `${cosmetics}/Characters/CID_Mod_A.uasset`, blocks: 3 },
        { name: "FortniteGame/AssetRegistry.bin" },
        { name: `${cosmetics}/Backpacks/BID_Mod_B.uasset`, wide: true }
    ]));
    put("z_mod_b.pak", makePak("../../../FortniteGame/Content/", [{ name: "Athena/Items/Cosmetics/LoadingScreens/LSID_Mod_C.uasset" }]));
    put("pakchunk0-WindowsClient.pak", makePak("../../../", [{ name: `${cosmetics}/Characters/CID_Mod_Official.uasset` }]));

    const found = ["AthenaBackpack:bid_mod_b", "AthenaCharacter:cid_mod_a", "AthenaLoadingScreen:lsid_mod_c"];
    let result = modpaks.scanFolders([folder]);
    assert.deepStrictEqual([...result.templateIds].sort(), found, "compressed and UTF-16 entries, other mount points, no game paks");
    assert.strictEqual(result.complete, true);

    // anything unreadable is never taken for "not installed"
    assert.strictEqual(modpaks.scanFolders([folder, path.join(folder, "missing")]).complete, false, "missing folder");
    assert.strictEqual(modpaks.scanFolders([]).complete, false, "no folders");

    const whole = makePak("../../../", [{ name: `${cosmetics}/Gliders/Glider_Mod_D.uasset` }]);
    for (const [what, data] of Object.entries({
        empty: Buffer.alloc(0), garbage: Buffer.alloc(500, 7), "half copied": whole.subarray(0, whole.length - 30),
        encrypted: makePak("../../../", [], { encrypted: 1 })
    })) {
        put("z_mod_d.pak", data);
        result = modpaks.scanFolders([folder]);
        assert.strictEqual(result.complete, false, what);
        assert.deepStrictEqual([...result.templateIds].sort(), found, `${what}: the other paks still work`);
    }

    put("z_mod_d.pak", whole);
    result = modpaks.scanFolders([folder]);
    assert.ok(result.complete && result.templateIds.includes("AthenaGlider:glider_mod_d"), "read again once the copy is finished");

    fs.unlinkSync(path.join(folder, "z_mod_d.pak"));
    assert.deepStrictEqual([...modpaks.scanFolders([folder]).templateIds].sort(), found, "removed pak");
} finally {
    fs.rmSync(folder, { recursive: true });
}

// ---- granting (from here on the scan result is made up)
let scanned = { templateIds: ["AthenaLoadingScreen:lsid_mod_test", "AthenaPickaxe:pickaxe_mod_test"], complete: true };
modpaks.scan = () => scanned;
const custom = require("../structs/customcosmetics.js");
const Profile = require("../model/profiles.js");

const freshProfile = () => JSON.parse(JSON.stringify(require("../Config/DefaultProfiles/athena.json")));
const has = (profile, id) => Object.values(profile.items).some(item => item.templateId.toLowerCase() == id.toLowerCase());
const all = [...custom.items, ...scanned.templateIds];

assert.ok(!Object.values(freshProfile().items).some(item => custom.isMod(item.templateId)), "no official cosmetic counts as modded");

let profile = freshProfile();
const before = Object.keys(profile.items).length;
// bought in the shop before: another item id and another case, must not be given twice
profile.items["some-uuid"] = { templateId: "AthenaCharacter:CID_Mod_001_Athena_Commando_F", attributes: {}, quantity: 1 };
assert.strictEqual(Object.keys(custom.grant(profile)).length, all.length - 1);
assert.strictEqual(Object.keys(profile.items).length, before + all.length);
assert.ok(all.every(id => has(profile, id)));
assert.deepStrictEqual(custom.grant(profile), {}, "nothing left the second time");

(async () => {
    // only the new items and the revision are written, with paths mongoose keeps
    profile = freshProfile();
    const { rvn, commandRevision } = profile;
    const updates = [];
    const document = { profiles: { athena: profile }, updateOne: async update => updates.push(update) };

    await custom.grantAndSave(document);
    await custom.grantAndSave(document);
    assert.strictEqual(updates.length, 1, "no write when there is nothing new");
    assert.deepStrictEqual([profile.rvn, profile.commandRevision], [rvn + 1, commandRevision + 1]);

    const keys = all.map(id => `profiles.athena.items.${id}`);
    assert.deepStrictEqual(Object.keys(updates[0].$set).sort(), [...keys, ...["rvn", "commandRevision", "updated"].map(k => `profiles.athena.${k}`)].sort());
    const query = Profile.updateOne({}, updates[0]);
    const cast = query._castUpdate(query.getUpdate(), false);
    assert.ok(keys.every(key => cast.$set[key].templateId), "mongoose does not drop the new items");

    // ---- startup clean up
    const add = id => profile.items[id] = { templateId: id, attributes: {}, quantity: 1 };
    add("AthenaCharacter:cid_mod_dropped");
    add("AthenaLoadingScreen:lsid_mod_dropped");
    assert.strictEqual(custom.sync(profile), true);
    assert.ok(!has(profile, "AthenaCharacter:cid_mod_dropped"), "dropped outfit removed");
    assert.ok(has(profile, "AthenaLoadingScreen:lsid_mod_dropped"), "other kinds stay");
    assert.ok(all.every(id => has(profile, id)), "known cosmetics stay");

    // with an incomplete scan the database is not even looked at
    scanned = { templateIds: [], complete: false };
    const find = Profile.find;
    Profile.find = () => assert.fail("must not clean after an incomplete scan");
    await custom.syncAll();
    Profile.find = find;

    // ---- account page: remove and un-equip everything modded, and nothing else
    const attributes = profile.stats.attributes;
    const slots = profile.items[attributes.loadouts[0]].attributes.locker_slots_data.slots;
    attributes.favorite_loadingscreen = "AthenaLoadingScreen:lsid_mod_test";
    attributes.favorite_pickaxe = "AthenaPickaxe:pickaxe_mod_test";
    attributes.favorite_character = "AthenaCharacter:cid_001_athena_commando_f_default";
    slots.LoadingScreen.items = ["AthenaLoadingScreen:lsid_mod_test"];
    slots.Pickaxe.items = ["AthenaPickaxe:pickaxe_mod_test"];
    slots.Character.items = ["AthenaCharacter:cid_001_athena_commando_f_default"];

    const findOne = Profile.findOne;
    Profile.findOne = async () => ({ profiles: { athena: profile }, updateOne: async () => {} });
    assert.strictEqual(await custom.removeAll("test"), all.length + 1);
    Profile.findOne = findOne;

    assert.strictEqual(Object.keys(profile.items).length, before, "only modded cosmetics removed");
    assert.deepStrictEqual([attributes.favorite_loadingscreen, attributes.favorite_pickaxe], ["", "AthenaPickaxe:defaultpickaxe"]);
    assert.deepStrictEqual([slots.LoadingScreen.items, slots.Pickaxe.items], [[""], ["AthenaPickaxe:defaultpickaxe"]]);
    assert.deepStrictEqual(slots.Character.items, ["AthenaCharacter:cid_001_athena_commando_f_default"]);
    assert.strictEqual(attributes.favorite_character, "AthenaCharacter:cid_001_athena_commando_f_default");

    console.log("custom cosmetics: all tests passed");
})().catch(err => { console.error(err); process.exit(1); });
