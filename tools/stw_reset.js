// Puts the Save the World profiles of an account (or of every account) back to the template.
//   node tools/stw_reset.js [accountId]
const mongoose = require("mongoose");
const fs = require("fs");
const config = JSON.parse(fs.readFileSync(require("path").join(__dirname, "..", "Config", "config.json"), "utf8"));
const { reset } = require("../structs/stw/profiles.js");

mongoose.connect(config.mongodb.database).then(async () => {
    console.log(`reset ${await reset(process.argv[2])} account(s)`);
    process.exit(0);
});
