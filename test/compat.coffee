# Compatibility with documents written by published versions (data safety for upgrades and downgrades).
#
# The fixtures in test/compat/fixtures hold documents as stored by earlier versions, and what those versions
# read back (see test/compat/generate-fixtures.cjs). This version must read the same values and keep them
# through re-saves.
#
# When a published version is installed under the alias "old-encryption"
# (npm install --no-save old-encryption@npm:mongoose-encryption@2.2.0), documents are also written by this
# version and read back by that one, and the other way round, so a rollback after upgrading is safe too.

fs = require 'fs'
path = require 'path'
mongoose = require 'mongoose'
chai = require 'chai'
assert = chai.assert

encrypt = require '../index.js'
{ defineModels, sampleDocs, encryptedRawPaths, normalize, denormalize, appView } = require './compat/models.cjs'

fixtureDir = path.join __dirname, 'compat', 'fixtures'
fixtureFiles = (f for f in fs.readdirSync(fixtureDir) when f.endsWith('.json')).sort()

# assert a dotted path is absent from a raw record, looking inside arrays
assertNotStored = (raw, dottedPath, message) ->
  check = (obj, parts) ->
    return if obj is null or obj is undefined
    if Array.isArray obj
      check(item, parts) for item in obj
      return
    [head, rest...] = parts
    if rest.length is 0
      return if obj[head] is null or isEmptyObject obj[head]
      assert.notProperty obj, head, "#{message}: #{JSON.stringify(obj[head])}"
    else
      check obj[head], rest
  check raw, dottedPath.split('.')

# A null, or an object whose fields are all null or empty objects, reveals nothing. 2.1.2 can leave one behind for a nested
# path when it saves (an empty object on Mongoose 6, nulls on Mongoose 5).
isEmptyObject = (val) -> val? and typeof val is 'object' and not Array.isArray(val) and not Buffer.isBuffer(val) and
  val._bsontype is undefined and not (val instanceof Date) and Object.values(val).every((v) -> v is null or isEmptyObject(v))

clone = (obj) -> JSON.parse JSON.stringify obj

# the same change applied to a document and to its expected view
changes =
  All:
    apply: (doc) -> doc.text = 'changed'; doc.nest.b = 99
    expect: (view) -> view.text = 'changed'; view.nest ?= {}; view.nest.b = 99
  Partial:
    apply: (doc) -> doc.plain = 'changed plain'; doc.secretText = 'changed secret'
    expect: (view) -> view.plain = 'changed plain'; view.secretText = 'changed secret'
  Parent:
    apply: (doc) ->
      doc.name = 'changed'
      doc.children[0].secretText = 'changed child' if doc.children.length
      doc.only.label = 'changed label' if doc.only
    expect: (view) ->
      view.name = 'changed'
      view.children[0].secretText = 'changed child' if view.children.length
      view.only.label = 'changed label' if view.only
  List:
    apply: (doc) -> doc.items[0].text = 'changed item' if doc.items.length
    expect: (view) -> view.items[0].text = 'changed item' if view.items.length

dropCollections = (models) ->
  for name, Model of models
    await Model.collection.deleteMany {}

for fixtureFile in fixtureFiles
  do (fixtureFile) ->
    fixture = JSON.parse fs.readFileSync(path.join(fixtureDir, fixtureFile), 'utf8')

    describe "documents written by mongoose-encryption #{fixture.mongooseEncryption} (Mongoose #{fixture.mongoose})", ->
      before ->
        @models = defineModels mongoose, encrypt, "fx_#{fixtureFile.replace(/\W/g, '_')}"

      beforeEach ->
        await dropCollections @models
        for modelName, { raw } of fixture.models
          await @models[modelName].collection.insertMany denormalize(mongoose, clone(raw))

      after -> dropCollections @models

      for modelName of fixture.models
        do (modelName) ->
          it "#{modelName}: reads the same values", ->
            Model = @models[modelName]
            for expected in fixture.models[modelName].view
              doc = await Model.findById expected._id.$oid
              assert.deepEqual appView(doc), expected

          it "#{modelName}: keeps every value through a save with no changes", ->
            Model = @models[modelName]
            for expected in fixture.models[modelName].view
              doc = await Model.findById expected._id.$oid
              await doc.save()
              assert.deepEqual appView(doc), expected, 'after save'
              raw = await Model.collection.findOne _id: doc._id
              assertNotStored raw, p, "#{p} is stored in cleartext" for p in encryptedRawPaths[modelName]
              again = await Model.findById doc._id
              assert.deepEqual appView(again), expected, 'after reading again'

          it "#{modelName}: keeps every value through a save with changes", ->
            Model = @models[modelName]
            for original in fixture.models[modelName].view
              expected = clone original
              changes[modelName].expect expected
              doc = await Model.findById original._id.$oid
              changes[modelName].apply doc
              await doc.save()
              raw = await Model.collection.findOne _id: doc._id
              assertNotStored raw, p, "#{p} is stored in cleartext" for p in encryptedRawPaths[modelName]
              again = await Model.findById doc._id
              assert.deepEqual appView(again), expected

      it 'still detects tampering (ciphertext swapped between documents)', ->
        Model = @models.All
        [first, second] = fixture.models.All.raw
        await Model.collection.updateOne { _id: denormalize(mongoose, first._id) }, { $set: { _ct: denormalize(mongoose, second._ct) } }
        try
          await Model.findById first._id.$oid
        catch err
          assert.include err.message, 'Authentication failed'
          return
        assert.fail 'expected authentication to fail'

oldEncrypt = null
try
  oldEncrypt = require 'old-encryption'
  oldVersion = require('old-encryption/package.json').version
catch
  oldEncrypt = null

if oldEncrypt
  describe "round trips with mongoose-encryption #{oldVersion}", ->
    before ->
      @current = defineModels mongoose, encrypt, 'rt'
      @old = defineModels mongoose, oldEncrypt, 'rt'

    beforeEach -> dropCollections @current
    after -> dropCollections @current

    roundTrip = (writer, reader, writerName, readerName) ->
      it "documents written by #{writerName} are read, saved and changed by #{readerName}, then read by #{writerName}", ->
        samples = sampleDocs mongoose
        for modelName, docs of samples
          W = @[writer][modelName]
          R = @[reader][modelName]
          for sample in docs
            await new W(sample).save()
            written = appView(await W.findById sample._id)

            readBack = await R.findById sample._id
            assert.deepEqual appView(readBack), written, "#{modelName} #{sample._id}: #{readerName} reads what #{writerName} wrote"

            await readBack.save()
            assert.deepEqual appView(await W.findById sample._id), written, "#{modelName} #{sample._id}: unchanged after a #{readerName} save"

            # versions before 2.3.0 can't save a change inside an encrypted array of subdocuments on Mongoose 6+ (#105)
            continue if reader is 'old' and modelName is 'List'

            expected = clone written
            changes[modelName].expect expected
            doc = await R.findById sample._id
            changes[modelName].apply doc
            await doc.save()
            assert.deepEqual appView(await W.findById sample._id), expected, "#{modelName} #{sample._id}: #{writerName} reads the change saved by #{readerName}"
            raw = await W.collection.findOne _id: sample._id
            assertNotStored raw, p, "#{p} is stored in cleartext" for p in encryptedRawPaths[modelName]

    roundTrip 'current', 'old', 'this version', oldVersion
    roundTrip 'old', 'current', oldVersion, 'this version'
