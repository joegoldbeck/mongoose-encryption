# Regression tests for issues fixed in 2.3.0. Each describe block names the GitHub issue it covers.
# The connection is opened by encrypt.coffee, which mocha loads first.

mongoose = require 'mongoose'
sinon = require 'sinon'
chai = require 'chai'
semver = require 'semver'
assert = chai.assert

encrypt = require '../index.js'

encryptionKey = 'CwBDwGUwoM5YzBmzwWPSI+KjBKvWHaablbrEiDYh43Q='
signingKey = 'dLBm74RU4NW3e2i3QSifZDNXIXBd54yr7mZp0LKugVUa1X1UP9qoxoa3xfA7Ea4kdVL+JsPg9boGfREbPCb+kw=='
keys = { encryptionKey, signingKey }

mongooseMajor = semver.major(mongoose.version)

# Build a model over a shared collection, so a test can read the same documents with different plugin options,
# the way an app does after its options change between deploys.
modelCounter = 0
makeModel = (collection, schemaDef, pluginOptions, schemaOptions = {}) ->
  schema = mongoose.Schema schemaDef, schemaOptions
  schema.plugin encrypt, Object.assign({}, keys, { collectionId: collection }, pluginOptions)
  mongoose.model "#{collection}_v#{modelCounter++}", schema, collection

rawFind = (Model, id) -> Model.collection.findOne({ _id: id })

describe 'changing encryptedFields keeps existing data (#83, #77, #68)', ->
  collection = 'change_fields_83'
  schemaDef =
    title: String
    content: String
    nest:
      a: String
      b: String

  afterEach -> mongoose.connection.collection(collection).deleteMany({})

  it 'a field removed from encryptedFields is still readable after find', ->
    Before = makeModel collection, schemaDef, encryptedFields: ['title', 'content']
    After = makeModel collection, schemaDef, encryptedFields: ['title']
    doc = await Before.create title: 'T', content: 'C'
    found = await After.findById doc._id
    assert.equal found.title, 'T'
    assert.equal found.content, 'C'

  it 'a field removed from encryptedFields survives a re-save and is stored in cleartext', ->
    Before = makeModel collection, schemaDef, encryptedFields: ['title', 'content']
    After = makeModel collection, schemaDef, encryptedFields: ['title']
    doc = await Before.create title: 'T', content: 'C'

    found = await After.findById doc._id
    found.title = 'T2'
    await found.save()

    raw = await rawFind After, doc._id
    assert.equal raw.content, 'C', 'content should now be stored in cleartext'
    assert.notProperty raw, 'title', 'title is still encrypted'

    again = await After.findById doc._id
    assert.equal again.title, 'T2'
    assert.equal again.content, 'C'

    # and switching back to the old options encrypts it again without losing it
    back = await Before.findById doc._id
    assert.equal back.content, 'C'
    await back.save()
    raw = await rawFind Before, doc._id
    assert.notProperty raw, 'content'
    final = await Before.findById doc._id
    assert.equal final.title, 'T2'
    assert.equal final.content, 'C'

  it 'a find-and-save with no changes keeps every field (the documented migration pass)', ->
    Before = makeModel collection, schemaDef, encryptedFields: ['title', 'content']
    After = makeModel collection, schemaDef, encryptedFields: ['title']
    doc = await Before.create title: 'T', content: 'C'
    for d in await After.find({})
      await d.save()
    raw = await rawFind After, doc._id
    assert.equal raw.content, 'C'
    found = await After.findById doc._id
    assert.equal found.title, 'T'
    assert.equal found.content, 'C'

  it 'a change to a field that was removed from encryptedFields is kept', ->
    Before = makeModel collection, schemaDef, encryptedFields: ['title', 'content']
    After = makeModel collection, schemaDef, encryptedFields: ['title']
    doc = await Before.create title: 'T', content: 'C'
    found = await After.findById doc._id
    found.content = 'C2'
    await found.save()
    again = await After.findById doc._id
    assert.equal again.content, 'C2'
    assert.equal again.title, 'T'

  it 'encryptedFields: [] decrypts a collection with a find-and-save pass', ->
    Before = makeModel collection, schemaDef, {} # default: encrypt every field
    Decrypting = makeModel collection, schemaDef, encryptedFields: []
    doc = await Before.create title: 'T', content: 'C', nest: { a: 'A', b: 'B' }

    found = await Decrypting.findById doc._id
    assert.equal found.title, 'T'
    assert.equal found.content, 'C'
    assert.equal found.nest.a, 'A'
    assert.equal found.nest.b, 'B'

    for d in await Decrypting.find({})
      await d.save()

    raw = await rawFind Decrypting, doc._id
    assert.equal raw.title, 'T'
    assert.equal raw.content, 'C'
    assert.deepEqual raw.nest, { a: 'A', b: 'B' }

    # once every document is in cleartext, a model without the plugin reads them all
    Plain = mongoose.model "#{collection}_plain_#{modelCounter++}", mongoose.Schema(schemaDef), collection
    plain = await Plain.findById doc._id
    assert.equal plain.title, 'T'
    assert.equal plain.nest.b, 'B'

  it 'a nested field removed from encryptedFields is kept', ->
    Before = makeModel collection, schemaDef, encryptedFields: ['nest.a', 'nest.b']
    After = makeModel collection, schemaDef, encryptedFields: ['nest.a']
    doc = await Before.create title: 'T', nest: { a: 'A', b: 'B' }
    found = await After.findById doc._id
    assert.equal found.nest.a, 'A'
    assert.equal found.nest.b, 'B'
    await found.save()
    raw = await rawFind After, doc._id
    assert.equal raw.nest.b, 'B'
    assert.notProperty raw.nest, 'a'
    again = await After.findById doc._id
    assert.equal again.nest.a, 'A'
    assert.equal again.nest.b, 'B'

  it 'a field excluded from encryption after the fact is kept (default field list)', ->
    Before = makeModel collection, schemaDef, {}
    After = makeModel collection, schemaDef, excludeFromEncryption: ['content']
    doc = await Before.create title: 'T', content: 'C'
    found = await After.findById doc._id
    assert.equal found.content, 'C'
    await found.save()
    raw = await rawFind After, doc._id
    assert.equal raw.content, 'C'
    assert.notProperty raw, 'title'

  it 'a field added to encryptedFields keeps its cleartext value until it is encrypted (#68)', ->
    Before = makeModel collection, schemaDef, encryptedFields: ['title']
    After = makeModel collection, schemaDef, encryptedFields: ['title', 'content']
    doc = await Before.create title: 'T', content: 'C'

    found = await After.findById doc._id
    assert.equal found.title, 'T'
    assert.equal found.content, 'C'
    await found.save()

    raw = await rawFind After, doc._id
    assert.notProperty raw, 'content', 'content should now be encrypted'
    again = await After.findById doc._id
    assert.equal again.content, 'C'
    assert.equal again.title, 'T'

  it 'a field added to encryptedFields is not lost if the document is saved after a find', ->
    Before = makeModel collection, schemaDef, encryptedFields: ['title']
    After = makeModel collection, schemaDef, encryptedFields: ['title', 'content']
    doc = await Before.create title: 'T', content: 'C'
    found = await After.findById doc._id
    found.title = 'T2'
    await found.save()
    again = await After.findById doc._id
    assert.equal again.content, 'C'
    assert.equal again.title, 'T2'

  it 'a field inside a Mixed path added to encryptedFields is encrypted and kept', ->
    mixedDef = { title: String, mix: mongoose.Schema.Types.Mixed }
    Before = makeModel collection, mixedDef, encryptedFields: ['title']
    After = makeModel collection, mixedDef, encryptedFields: ['title', 'mix.k1']
    doc = await Before.create title: 'T', mix: { k1: 'one', k2: 'two' }
    found = await After.findById doc._id
    assert.deepEqual found.mix, { k1: 'one', k2: 'two' }
    await found.save()
    raw = await rawFind After, doc._id
    assert.deepEqual raw.mix, { k2: 'two' }, 'mix.k1 must not stay in cleartext'
    again = await After.findById doc._id
    assert.deepEqual again.mix, { k1: 'one', k2: 'two' }

  it 'an encrypted field inside a Mixed path is not stored as null, and survives being decrypted later', ->
    mixedDef = { title: String, mix: mongoose.Schema.Types.Mixed }
    Encrypted = makeModel collection, mixedDef, encryptedFields: ['mix.k2']
    Decrypted = makeModel collection, mixedDef, encryptedFields: []
    doc = await Encrypted.create title: 'T', mix: { k1: 'one', k2: 'two' }
    found = await Encrypted.findById doc._id
    found.title = 'T2'
    await found.save()
    raw = await rawFind Encrypted, doc._id
    assert.deepEqual raw.mix, { k1: 'one' }
    again = await Decrypted.findById doc._id
    assert.deepEqual again.mix, { k1: 'one', k2: 'two' }
    await again.save()
    raw = await rawFind Decrypted, doc._id
    assert.deepEqual raw.mix, { k1: 'one', k2: 'two' }

  it 'a subdocument encrypted whole after some of its fields were encrypted keeps every field', ->
    SubSchema = mongoose.Schema({ p: String, q: String }, { _id: false })
    subDef = { title: String, sub: SubSchema }
    Before = makeModel collection, subDef, encryptedFields: ['sub.p']
    After = makeModel collection, subDef, encryptedFields: ['sub']
    doc = await Before.create title: 'T', sub: { p: 'P', q: 'Q' }
    found = await After.findById doc._id
    assert.equal found.sub.p, 'P'
    assert.equal found.sub.q, 'Q'
    await found.save()
    raw = await rawFind After, doc._id
    assert.notProperty raw, 'sub'
    again = await After.findById doc._id
    assert.equal again.sub.p, 'P'
    assert.equal again.sub.q, 'Q'

  it 'the encrypted value wins over a cleartext value written around the plugin, as before', ->
    Model = makeModel collection, schemaDef, encryptedFields: ['title', 'content']
    doc = await Model.create title: 'T', content: 'C'
    await Model.collection.updateOne { _id: doc._id }, { $set: { content: 'written directly' } }
    found = await Model.findById doc._id
    assert.equal found.content, 'C'

  it 'a cleartext value planted in an unset encrypted field is ignored (tamper protection)', ->
    Model = makeModel collection, schemaDef, encryptedFields: ['title', 'content']
    doc = await Model.create title: 'T'
    await Model.collection.updateOne { _id: doc._id }, { $set: { content: 'planted' } }
    found = await Model.findById doc._id
    assert.equal found.title, 'T'
    assert.isUndefined found.content
    await found.save()
    raw = await rawFind Model, doc._id
    assert.notProperty raw, 'content', 'the planted value is dropped on save'
    again = await Model.findById doc._id
    assert.isUndefined again.content

  it 'a planted cleartext value is ignored in a nested field too, without creating its parent', ->
    Model = makeModel collection, schemaDef, encryptedFields: ['title', 'nest.a']
    doc = await Model.create title: 'T'
    await Model.collection.updateOne { _id: doc._id }, { $set: { 'nest.a': 'planted' } }
    found = await Model.findById doc._id
    assert.isUndefined found.nest?.a

  it 'a field that is no longer in the schema is not written back in cleartext', ->
    Before = makeModel collection, schemaDef, {}
    After = makeModel collection, { title: String }, {}
    doc = await Before.create title: 'T', content: 'secret'
    found = await After.findById doc._id
    assert.equal found.title, 'T'
    await found.save()
    raw = await rawFind After, doc._id
    assert.notProperty raw, 'content', 'a field dropped from the schema must not leak into cleartext'

  it 'documents still authenticate after the field list changes', ->
    Before = makeModel collection, schemaDef, encryptedFields: ['title', 'content']
    After = makeModel collection, schemaDef, encryptedFields: ['title']
    doc = await Before.create title: 'T', content: 'C'
    found = await After.findById doc._id
    await found.save()
    await After.findById doc._id # throws if authentication fails
    await Before.findById doc._id

describe 'changing encryptedFields inside a single nested subdocument (#83)', ->
  collection = 'change_fields_single_nested_83'
  SettingsSchema = mongoose.Schema
    apiKey: String
    label: String
  schemaDef =
    name: String
    settings: SettingsSchema

  afterEach -> mongoose.connection.collection(collection).deleteMany({})

  it 'keeps a subdocument field removed from encryptedFields', ->
    Before = makeModel collection, schemaDef, encryptedFields: ['settings.apiKey', 'settings.label']
    After = makeModel collection, schemaDef, encryptedFields: ['settings.apiKey']
    doc = await Before.create name: 'n', settings: { apiKey: 'K', label: 'L' }
    found = await After.findById doc._id
    assert.equal found.settings.apiKey, 'K'
    assert.equal found.settings.label, 'L'
    await found.save()
    raw = await rawFind After, doc._id
    assert.equal raw.settings.label, 'L'
    assert.notProperty raw.settings, 'apiKey'
    again = await After.findById doc._id
    assert.equal again.settings.apiKey, 'K'
    assert.equal again.settings.label, 'L'

describe 'encrypted array of subdocuments can be updated (#105)', ->
  collection = 'subdoc_array_105'
  ChildSchema = mongoose.Schema text: String

  afterEach -> mongoose.connection.collection(collection).deleteMany({})

  it 'saves a change to a subdocument inside an encrypted array', ->
    Model = makeModel collection, { name: String, children: [ChildSchema] }, encryptedFields: ['children']
    doc = await Model.create name: 'p', children: [{ text: 'one' }, { text: 'two' }]
    found = await Model.findById doc._id
    found.children[0].text = 'changed'
    await found.save()
    again = await Model.findById doc._id
    assert.equal again.children[0].text, 'changed'
    assert.equal again.children[1].text, 'two'
    raw = await rawFind Model, doc._id
    assert.notProperty raw, 'children'

  it 'saves a push to an encrypted array', ->
    Model = makeModel collection, { name: String, children: [ChildSchema] }, encryptedFields: ['children']
    doc = await Model.create name: 'p', children: [{ text: 'one' }]
    found = await Model.findById doc._id
    found.children.push { text: 'two' }
    await found.save()
    again = await Model.findById doc._id
    assert.deepEqual (c.text for c in again.children), ['one', 'two']

describe 'single nested encrypted subdocument is decrypted after save (#97)', ->
  collection = 'single_nested_97'

  afterEach -> mongoose.connection.collection(collection).deleteMany({})

  it 'decrypts the child after the parent is saved', ->
    ChildSchema = mongoose.Schema secret: String, label: String
    ChildSchema.plugin encrypt, Object.assign({}, keys, encryptedFields: ['secret'])
    ParentSchema = mongoose.Schema name: String, child: ChildSchema
    ParentSchema.plugin encrypt.encryptedChildren
    Parent = mongoose.model "#{collection}_#{modelCounter++}", ParentSchema, collection

    doc = new Parent name: 'p', child: { secret: 'S', label: 'L' }
    await doc.save()
    assert.equal doc.child.secret, 'S'
    assert.equal doc.child.label, 'L'

    raw = await rawFind Parent, doc._id
    assert.notProperty raw.child, 'secret'
    found = await Parent.findById doc._id
    assert.equal found.child.secret, 'S'

describe 'immutable encrypted field after save (#95)', ->
  collection = 'immutable_95'

  afterEach -> mongoose.connection.collection(collection).deleteMany({})

  it 'is decrypted after save', ->
    # Mongoose 5 has no way to overwrite an immutable path, so the field is only available after a find there
    return @skip() if mongooseMajor < 6
    Model = makeModel collection, { code: { type: String, immutable: true }, other: String }, {}
    doc = new Model code: 'X', other: 'O'
    await doc.save()
    assert.equal doc.code, 'X'
    assert.equal doc.other, 'O'

    doc.other = 'O2'
    await doc.save()
    assert.equal doc.code, 'X'

    found = await Model.findById doc._id
    assert.equal found.code, 'X'
    found.other = 'O3'
    await found.save()
    assert.equal found.code, 'X'
    again = await Model.findById doc._id
    assert.equal again.code, 'X'
    assert.equal again.other, 'O3'

describe 'unset nested encrypted field does not create its parent (#66)', ->
  collection = 'empty_parent_66'
  SubSchema = mongoose.Schema field2: String

  afterEach -> mongoose.connection.collection(collection).deleteMany({})

  it 'does not store an empty parent subdocument', ->
    Model = makeModel collection, { name: String, field1: SubSchema }, encryptedFields: ['field1.field2']
    doc = await Model.create name: 'n'
    raw = await rawFind Model, doc._id
    assert.notProperty raw, 'field1'
    found = await Model.findById doc._id
    assert.notOk found.field1

  it 'does not store an empty parent object for a nested path', ->
    Model = makeModel collection, { name: String, field1: { field2: String } }, encryptedFields: ['field1.field2']
    doc = await Model.create name: 'n'
    raw = await rawFind Model, doc._id
    assert.notOk raw.field1 && Object.keys(raw.field1).length, 'no non-empty field1 should be stored'

  it 'still encrypts the field when the parent exists', ->
    Model = makeModel collection, { name: String, field1: SubSchema }, encryptedFields: ['field1.field2']
    doc = await Model.create name: 'n', field1: { field2: 'v' }
    raw = await rawFind Model, doc._id
    assert.notProperty raw.field1, 'field2'
    found = await Model.findById doc._id
    assert.equal found.field1.field2, 'v'

describe 'post-save decrypt does not mark fields modified (#100)', ->
  collection = 'modified_100'

  afterEach -> mongoose.connection.collection(collection).deleteMany({})

  it 'leaves no modified paths after save', ->
    Model = makeModel collection, { a: String, b: String }, encryptedFields: ['a']
    doc = await Model.create a: 'A', b: 'B'
    assert.deepEqual doc.modifiedPaths(), []
    assert.isFalse doc.isModified('a')
    assert.equal doc.a, 'A'

  it 'still saves a later change after the post-save decrypt', ->
    Model = makeModel collection, { a: String, b: String }, encryptedFields: ['a']
    doc = await Model.create a: 'A', b: 'B'
    doc.a = 'A2'
    await doc.save()
    found = await Model.findById doc._id
    assert.equal found.a, 'A2'
    assert.equal found.b, 'B'
    # and a save with no change keeps the data
    await found.save()
    again = await Model.findById doc._id
    assert.equal again.a, 'A2'

  it 'decryptSync() on its own still marks fields modified', ->
    Model = makeModel collection, { a: String, b: String }, encryptedFields: ['a']
    doc = new Model a: 'A', b: 'B'
    await doc.encrypt()
    doc.decryptSync()
    assert.isTrue doc.isModified('a')

describe 'configuration warnings (#123, #118)', ->
  beforeEach -> @warn = sinon.stub console, 'warn'
  afterEach -> @warn.restore()

  it 'warns when encryptedFields goes through an array of subdocuments', ->
    schema = mongoose.Schema
      phoneNumbers: [{ number: String, location: String }]
    schema.plugin encrypt, Object.assign({}, keys, collectionId: 'w1', encryptedFields: ['phoneNumbers.number'])
    assert.isTrue @warn.calledOnce
    assert.include @warn.firstCall.args[0], 'phoneNumbers.number'

  it 'warns when encryptedFields goes through an array of primitives', ->
    schema = mongoose.Schema tags: [String]
    schema.plugin encrypt, Object.assign({}, keys, collectionId: 'w2', encryptedFields: ['tags.0'])
    assert.isTrue @warn.calledOnce

  it 'does not warn for a nested path, a single nested path or a whole array', ->
    Sub = mongoose.Schema x: String
    schema = mongoose.Schema
      nest: { a: String }
      single: Sub
      list: [Sub]
      mix: mongoose.Schema.Types.Mixed
    schema.plugin encrypt, Object.assign({}, keys, collectionId: 'w3', encryptedFields: ['nest.a', 'single.x', 'list', 'mix.y'])
    assert.isFalse @warn.called

  it 'warns when excludeFromEncryption names a path that is not a schema field', ->
    Sub = mongoose.Schema x: String, y: String
    schema = mongoose.Schema
      name: String
      single: Sub
    schema.plugin encrypt, Object.assign({}, keys, collectionId: 'w4', excludeFromEncryption: ['single.x'])
    assert.isTrue @warn.calledOnce
    assert.include @warn.firstCall.args[0], 'single.x'

  it 'does not warn for excluded top-level or nested schema paths', ->
    schema = mongoose.Schema
      name: String
      nest: { a: String, b: String }
    schema.plugin encrypt, Object.assign({}, keys, collectionId: 'w5', excludeFromEncryption: ['name', 'nest.a'])
    assert.isFalse @warn.called

describe 'documented field list behaviour (#98, #115)', ->
  collection = 'documented_98_115'
  afterEach -> mongoose.connection.collection(collection).deleteMany({})

  it 'encrypts discriminator fields named in encryptedFields on the base schema', ->
    baseSchema = mongoose.Schema { name: String }, { discriminatorKey: 'kind' }
    baseSchema.plugin encrypt, Object.assign({}, keys, collectionId: 'Doc98', encryptedFields: ['name', 'secret'])
    Base = mongoose.model "#{collection}_base_#{modelCounter++}", baseSchema, collection
    Special = Base.discriminator "#{collection}_special_#{modelCounter++}", mongoose.Schema({ secret: String })
    doc = await Special.create name: 'n', secret: 's'
    raw = await rawFind Base, doc._id
    assert.notProperty raw, 'secret'
    assert.notProperty raw, 'name'
    found = await Base.findById doc._id
    assert.equal found.secret, 's'
    assert.equal found.name, 'n'

  it 'encrypts a field outside the schema of a strict: false schema when it is named in encryptedFields', ->
    Model = makeModel collection, { name: String }, { encryptedFields: ['name', 'extra'] }, { strict: false }
    doc = new Model name: 'n', extra: 'e'
    await doc.save()
    raw = await rawFind Model, doc._id
    assert.notProperty raw, 'extra'
    found = await Model.findById doc._id
    assert.equal found.get('extra'), 'e'

describe 'saving a document loaded without _ct', ->
  collection = 'partial_load_leak'
  schemaDef = { name: String, ssn: String, nest: { a: String, b: String } }
  beforeEach -> @warn = sinon.stub console, 'warn'
  afterEach ->
    @warn.restore()
    mongoose.connection.collection(collection).deleteMany({})

  it 'warns about a change to an encrypted field, which is stored in cleartext', ->
    Model = makeModel collection, schemaDef, encryptedFields: ['ssn', 'nest.a']
    doc = await Model.create name: 'n', ssn: '111', nest: { a: 'A', b: 'B' }
    partial = await Model.findById(doc._id).select('name')
    partial.ssn = '222'
    await partial.save()
    assert.isTrue @warn.calledOnce
    assert.include @warn.firstCall.args[0], 'ssn'
    assert.include @warn.firstCall.args[0], 'CLEARTEXT'

  it 'warns when the parent of an encrypted field is replaced', ->
    Model = makeModel collection, schemaDef, encryptedFields: ['ssn', 'nest.a']
    doc = await Model.create name: 'n', ssn: '111', nest: { a: 'A', b: 'B' }
    partial = await Model.findById(doc._id).select('name nest')
    partial.nest = { a: 'X', b: 'Y' }
    await partial.save()
    assert.isTrue @warn.calledOnce
    assert.include @warn.firstCall.args[0], 'nest'

  it 'does not warn about a change to an unencrypted field, and keeps the encrypted ones', ->
    Model = makeModel collection, schemaDef, encryptedFields: ['ssn', 'nest.a']
    doc = await Model.create name: 'n', ssn: '111', nest: { a: 'A', b: 'B' }
    partial = await Model.findById(doc._id).select('name nest.b')
    partial.name = 'm'
    partial.nest.b = 'C'
    await partial.save()
    assert.isFalse @warn.called
    found = await Model.findById doc._id
    assert.equal found.name, 'm'
    assert.equal found.nest.b, 'C'
    assert.equal found.ssn, '111'
    assert.equal found.nest.a, 'A'

  it 'does not warn when _ct and _ac are selected, and encrypts the change', ->
    Model = makeModel collection, schemaDef, encryptedFields: ['ssn']
    doc = await Model.create name: 'n', ssn: '111'
    partial = await Model.findById(doc._id).select('name _ct _ac')
    partial.ssn = '222'
    await partial.save()
    assert.isFalse @warn.called
    raw = await rawFind Model, doc._id
    assert.notProperty raw, 'ssn'
    found = await Model.findById doc._id
    assert.equal found.ssn, '222'
