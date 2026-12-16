'use strict';

// Writes the sample documents with a published version of mongoose-encryption and records what is stored in
// the database and what that version reads back. test/compat.coffee then checks that this version reads the
// same values from those stored documents and keeps them through re-saves.
//
// Usage (from the repository root, with that version installed under an alias):
//   npm install --no-save mongoose@6 old-encryption@npm:mongoose-encryption@2.1.2
//   MONGODB_URI=mongodb://localhost/compat-fixtures node test/compat/generate-fixtures.cjs old-encryption 2.1.2-mongoose6

const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const { defineModels, sampleDocs, normalize, appView } = require('./models.cjs');

async function main() {
    const [libName, label] = process.argv.slice(2);
    if (!libName || !label) throw new Error('usage: generate-fixtures.cjs <module> <label>');
    const encrypt = require(libName);
    const libVersion = require(`${libName}/package.json`).version;

    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost/compat-fixtures');
    await mongoose.connection.dropDatabase();

    const models = defineModels(mongoose, encrypt, 'gen');
    const samples = sampleDocs(mongoose);
    const out = { mongooseEncryption: libVersion, mongoose: mongoose.version, models: {} };

    for (const [modelName, docs] of Object.entries(samples)) {
        const Model = models[modelName];
        for (const doc of docs) {
            await new Model(doc).save();
        }
        const ids = docs.map((d) => d._id);
        const raw = [];
        const view = [];
        for (const id of ids) {
            raw.push(normalize(await Model.collection.findOne({ _id: id })));
            view.push(appView(await Model.findById(id)));
        }
        out.models[modelName] = { raw, view };
    }

    const file = path.join(__dirname, 'fixtures', `${label}.json`);
    fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
    console.log('wrote', file);
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
}

main().catch((err) => { console.error(err); process.exit(1); });
