'use strict';

// Schemas and sample documents shared by the compatibility tests. The same definitions are used to write
// documents with a published version of mongoose-encryption and to read them back with this one, so they must
// not change once fixtures have been generated from them.

const encryptionKey = 'CwBDwGUwoM5YzBmzwWPSI+KjBKvWHaablbrEiDYh43Q=';
const signingKey = 'dLBm74RU4NW3e2i3QSifZDNXIXBd54yr7mZp0LKugVUa1X1UP9qoxoa3xfA7Ea4kdVL+JsPg9boGfREbPCb+kw==';
const secret = 'compat fixtures secret, not for production use';

let counter = 0;

/**
 * Define the compatibility models with a given copy of the plugin.
 * @param {object} mongoose       the mongoose module
 * @param {function} encrypt      the plugin (index.js of some version)
 * @param {string} prefix         collection name prefix, so several versions can share one database
 */
function defineModels(mongoose, encrypt, prefix) {
    const Schema = mongoose.Schema;
    const name = (n) => `${n}_${prefix}_${counter++}`;
    const models = {};

    // every field encrypted (the default), with the common types
    const allSchema = new Schema({
        text: String,
        num: Number,
        bool: Boolean,
        date: Date,
        oid: Schema.Types.ObjectId,
        arr: [String],
        mix: Schema.Types.Mixed,
        buf: Buffer,
        nest: { a: String, b: Number },
        deep: { x: { y: Number } },
        nul: String,
        idx: { type: String, index: true },
    });
    allSchema.plugin(encrypt, { secret, collectionId: 'CompatAll' });
    models.All = mongoose.model(name('All'), allSchema, `${prefix}_all`);

    // a chosen list of fields, keys instead of a secret, and an authenticated cleartext field
    const partialSchema = new Schema({
        secretText: String,
        plain: String,
        nest: { a: String, b: String },
        tags: [String],
    });
    partialSchema.plugin(encrypt, {
        encryptionKey, signingKey, collectionId: 'CompatPartial',
        encryptedFields: ['secretText', 'nest.a', 'tags'],
        additionalAuthenticatedFields: ['plain'],
    });
    models.Partial = mongoose.model(name('Partial'), partialSchema, `${prefix}_partial`);

    // encrypted subdocuments, in an array and single nested, under a parent with encryptedChildren
    const childSchema = new Schema({ secretText: String, label: String });
    childSchema.plugin(encrypt, { encryptionKey, signingKey, encryptedFields: ['secretText'] });
    const parentSchema = new Schema({ name: String, children: [childSchema], only: childSchema });
    parentSchema.plugin(encrypt.encryptedChildren);
    models.Parent = mongoose.model(name('Parent'), parentSchema, `${prefix}_parent`);

    // a whole array of subdocuments encrypted on the parent
    const itemSchema = new Schema({ text: String, n: Number });
    const listSchema = new Schema({ name: String, items: [itemSchema] });
    listSchema.plugin(encrypt, { encryptionKey, signingKey, collectionId: 'CompatList', encryptedFields: ['items'] });
    models.List = mongoose.model(name('List'), listSchema, `${prefix}_list`);

    return models;
}

// Sample documents, by model. Fixed ids so fixtures and expectations line up.
function sampleDocs(mongoose) {
    const oid = (hex) => new mongoose.Types.ObjectId(hex);
    return {
        All: [
            {
                _id: oid('5f0000000000000000000001'),
                text: 'hello', num: 42.5, bool: true, date: new Date('2024-02-29T12:34:56.789Z'),
                oid: oid('5f00000000000000000000aa'), arr: ['a', 'b'], mix: { any: ['thing', 1, { deep: true }] },
                buf: Buffer.from('binary data'), nest: { a: 'A', b: 2 }, deep: { x: { y: 3 } }, nul: null, idx: 'indexed',
            },
            { _id: oid('5f0000000000000000000002'), text: 'only text' },
            { _id: oid('5f0000000000000000000003'), num: 0, bool: false, arr: [], text: '' },
            { _id: oid('5f0000000000000000000004'), text: 'unicode ✓ 日本語 "quotes" \\ backslash', nest: { a: 'only a' } },
        ],
        Partial: [
            { _id: oid('5f0000000000000000000011'), secretText: 's', plain: 'p', nest: { a: 'A', b: 'B' }, tags: ['x', 'y'] },
            { _id: oid('5f0000000000000000000012'), plain: 'just plain' },
        ],
        Parent: [
            {
                _id: oid('5f0000000000000000000021'), name: 'parent',
                children: [
                    { _id: oid('5f0000000000000000000022'), secretText: 'c1', label: 'one' },
                    { _id: oid('5f0000000000000000000023'), secretText: 'c2', label: 'two' },
                ],
                only: { _id: oid('5f0000000000000000000024'), secretText: 'single', label: 'solo' },
            },
            { _id: oid('5f0000000000000000000025'), name: 'no children' },
        ],
        List: [
            {
                _id: oid('5f0000000000000000000031'), name: 'list',
                items: [{ _id: oid('5f0000000000000000000032'), text: 'i1', n: 1 }, { _id: oid('5f0000000000000000000033'), text: 'i2', n: 2 }],
            },
        ],
    };
}

// Which raw paths must never be in cleartext in the database, by model
const encryptedRawPaths = {
    All: ['text', 'num', 'bool', 'date', 'oid', 'arr', 'mix', 'buf', 'nest', 'deep', 'nul'],
    Partial: ['secretText', 'nest.a', 'tags'],
    Parent: ['children.secretText', 'only.secretText'],
    List: ['items'],
};

// A plain, comparable form of a document or raw record: ObjectIds as hex, Dates as ISO strings,
// Buffers and Binary as base64, and __v dropped. Empty arrays are kept.
function normalize(value) {
    if (value === null || value === undefined) return value;
    if (value instanceof Date) return { $date: value.toISOString() };
    if (Buffer.isBuffer(value)) return { $binary: value.toString('base64') };
    if (value._bsontype === 'Binary') {
        const bytes = typeof value.position === 'number' ? value.buffer.subarray(0, value.position) : value.buffer;
        return { $binary: Buffer.from(bytes).toString('base64') };
    }
    if (value._bsontype === 'ObjectID' || value._bsontype === 'ObjectId') return { $oid: value.toHexString() };
    if (typeof value.toObject === 'function' && !Array.isArray(value)) return normalize(value.toObject({ depopulate: true, virtuals: false, getters: false }));
    if (Array.isArray(value)) return Array.from(value, normalize);
    if (typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) {
            if (key === '__v') continue;
            const v = normalize(value[key]);
            if (v !== undefined) out[key] = v;
        }
        return out;
    }
    return value;
}

// The inverse of normalize, for loading fixtures into the database
function denormalize(mongoose, value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map((v) => denormalize(mongoose, v));
    if ('$oid' in value) return new mongoose.Types.ObjectId(value.$oid);
    if ('$date' in value) return new Date(value.$date);
    if ('$binary' in value) return Buffer.from(value.$binary, 'base64');
    const out = {};
    for (const key of Object.keys(value)) out[key] = denormalize(mongoose, value[key]);
    return out;
}

// The comparable form of a document as the app sees it, without plugin fields
function appView(doc) {
    const obj = normalize(doc);
    const strip = (o) => {
        if (Array.isArray(o)) return o.map(strip);
        if (o && typeof o === 'object' && !('$oid' in o) && !('$date' in o) && !('$binary' in o)) {
            const out = {};
            for (const k of Object.keys(o)) {
                if (k === '_ct' || k === '_ac') continue;
                out[k] = strip(o[k]);
            }
            return out;
        }
        return o;
    };
    return strip(obj);
}

module.exports = { defineModels, sampleDocs, encryptedRawPaths, normalize, denormalize, appView };
