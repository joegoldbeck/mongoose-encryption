# Randomized check that no data is lost while the encryption options change between deploys.
#
# A seeded sequence of steps switches between field lists (including the default list, excluded fields and an
# empty list), creates documents, changes and unsets fields, and re-saves documents. After every step each
# document must read back exactly as last written, and every field the current options encrypt must be absent
# from the stored record of a document saved in that step.

mongoose = require 'mongoose'
chai = require 'chai'
assert = chai.assert
encrypt = require '../index.js'

keys =
  encryptionKey: 'CwBDwGUwoM5YzBmzwWPSI+KjBKvWHaablbrEiDYh43Q='
  signingKey: 'dLBm74RU4NW3e2i3QSifZDNXIXBd54yr7mZp0LKugVUa1X1UP9qoxoa3xfA7Ea4kdVL+JsPg9boGfREbPCb+kw=='

collection = 'config_changes_fuzz'

SubSchema = mongoose.Schema({ p: String, q: String }, { _id: false })
ItemSchema = mongoose.Schema({ t: String }, { _id: false })
schemaDef = ->
  a: String
  b: String
  c: String
  n: Number
  nest: { x: String, y: String }
  arr: [String]
  sub: SubSchema
  mix: mongoose.Schema.Types.Mixed
  list: [ItemSchema]

leafFields = ['a', 'b', 'c', 'n', 'nest.x', 'nest.y', 'arr', 'sub.p', 'sub.q', 'mix.k1', 'mix.k2', 'list']
# paths the default field list sees as one field each
defaultFields = ['a', 'b', 'c', 'n', 'nest.x', 'nest.y', 'arr', 'sub', 'mix', 'list']

# mulberry32: small seeded PRNG so a failure can be replayed
makeRandom = (seed) ->
  ->
    seed = (seed + 0x6D2B79F5) | 0
    t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    ((t ^ (t >>> 14)) >>> 0) / 4294967296

modelCounter = 0
makeModel = (pluginOptions) ->
  schema = mongoose.Schema schemaDef()
  schema.plugin encrypt, Object.assign({}, keys, { collectionId: 'ConfigChanges' }, pluginOptions)
  mongoose.model "ConfigChanges_#{modelCounter++}", schema, collection

# the plugin options for a step, and the raw paths they encrypt
randomOptions = (random) ->
  kind = random()
  if kind < 0.15
    return [{}, defaultFields] # default: every field
  if kind < 0.3
    excluded = (f for f in defaultFields when random() < 0.4)
    return [{ excludeFromEncryption: excluded }, (f for f in defaultFields when f not in excluded)]
  if kind < 0.4
    return [{ encryptedFields: [] }, []]
  fields = (f for f in leafFields when random() < 0.5)
  fields = ['nest'].concat(f for f in fields when f.indexOf('nest.') isnt 0) if random() < 0.2
  fields = ['sub'].concat(f for f in fields when f.indexOf('sub.') isnt 0) if random() < 0.2
  fields = ['mix'].concat(f for f in fields when f.indexOf('mix.') isnt 0) if random() < 0.2
  [{ encryptedFields: fields }, fields]

randomValue = (random, field) ->
  switch field
    when 'n' then Math.floor(random() * 1000) - 500
    when 'arr' then ("v#{Math.floor(random() * 100)}" for i in [0...Math.floor(random() * 3)])
    when 'list' then ({ t: "t#{Math.floor(random() * 100)}" } for i in [0...Math.floor(random() * 3)])
    else (if random() < 0.1 then '' else "#{field}-#{Math.floor(random() * 1e6)}")

getPath = (obj, path) ->
  for part in path.split('.')
    return undefined unless obj?
    obj = obj[part]
  obj

# what the app sees for the fields under test
view = (doc) ->
  out = {}
  for field in leafFields
    val = doc.get field
    val = Array.from(val) if val? and field is 'arr'
    val = ({ t: item.t } for item in val) if val? and field is 'list'
    out[field] = val if val? and not (field in ['arr', 'list'] and val.length is 0)
  out

assertNotStored = (raw, fields, label) ->
  for field in fields
    val = getPath raw, field
    hasData = val? and not (typeof val is 'object' and not Array.isArray(val) and Object.keys(val).length is 0)
    assert.isFalse hasData, "#{label}: #{field} is stored in cleartext: #{JSON.stringify(val)}"

runSequence = (seed, steps) ->
  random = makeRandom seed
  truth = {}  # id -> expected view
  for step in [1..steps]
    [options, encryptedRaw] = randomOptions random
    Model = makeModel options
    label = "seed #{seed} step #{step} #{JSON.stringify(options)}"
    savedIds = []
    action = random()
    ids = Object.keys truth

    if action < 0.25 or ids.length is 0
      values = {}
      values[f] = randomValue(random, f) for f in leafFields when random() < 0.6
      doc = new Model()
      doc.set f, v for f, v of values
      await doc.save()
      truth[doc._id.toString()] = view(doc)
      savedIds.push doc._id.toString()
    else if action < 0.6
      id = ids[Math.floor(random() * ids.length)]
      doc = await Model.findById id
      assert.deepEqual view(doc), truth[id], "#{label}: read before change"
      for f in leafFields when random() < 0.3
        if random() < 0.3 then doc.set(f, undefined) else doc.set(f, randomValue(random, f))
      await doc.save()
      truth[id] = view(doc)
      savedIds.push id
    else
      for doc in await Model.find({})
        await doc.save()
        savedIds.push doc._id.toString()

    for id, expected of truth
      found = await Model.findById id
      assert.deepEqual view(found), expected, "#{label}: #{id}"
    for id in savedIds
      raw = await Model.collection.findOne { _id: new mongoose.Types.ObjectId(id) }
      assertNotStored raw, encryptedRaw, "#{label}: #{id}"

describe 'changing encryption options between deploys never loses data (randomized)', ->
  @timeout 60000
  beforeEach -> mongoose.connection.collection(collection).deleteMany({})
  after -> mongoose.connection.collection(collection).deleteMany({})

  # CONFIG_CHANGES_SEEDS=500 runs a longer search locally
  seedCount = parseInt(process.env.CONFIG_CHANGES_SEEDS or '8', 10)
  for seed in [1..seedCount]
    do (seed) ->
      it "seed #{seed}", -> runSequence seed, 40
