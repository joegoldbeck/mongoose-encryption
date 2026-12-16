'use strict';

var crypto = require('crypto');
var _ = require('underscore');
var mongoose = require('mongoose');
var stableStringify = require('json-stable-stringify');
var dotty = require('dotty');
var mpath = require('mpath');
var semver = require('semver');

var objectUtil = require('../util/object-util.js');
var cryptoUtil = require('../util/crypto-util.js');
var decryptEmbeddedDocs = require('../util/decryptEmbeddedDocs.js');

var pick = objectUtil.pick;
var setFieldValue = objectUtil.setFieldValue;
var clearFieldValue = objectUtil.clearFieldValue;
var preserveModifiedState = objectUtil.preserveModifiedState;
var isEmbeddedDocument = objectUtil.isEmbeddedDocument;
var drop256 = cryptoUtil.drop256;
var deriveKey = cryptoUtil.deriveKey;

/**  Plugin Constants */

var VERSION = 'a';

var ENCRYPTION_ALGORITHM = 'aes-256-cbc';
var IV_LENGTH = 16;
var AAC_LENGTH = 32;
var VERSION_LENGTH = 1;
var VERSION_BUF = Buffer.from(VERSION);

// Key of the field list fingerprint stored inside the encrypted JSON. Mongoose paths cannot start
// with '$', so it can never collide with a field, and earlier versions ignore it when decrypting.
var FIELDS_TAG_KEY = '$f';

// Documents loaded from the database, mapped to the paths their next save must write even though the
// document looks unchanged: fields that came out of the ciphertext but are no longer encrypted, so they get
// written in cleartext instead of dropped (#83), and cleartext values found in encrypted fields that the
// ciphertext says were unset, so they get removed from the database.
var pathsToWriteOnSave = new WeakMap();


if(semver.lt(mongoose.version, '5.0.0')){
    throw new Error('Mongoose version 5.0.0 or greater is required');
}

/**
 * Run `fn(done)` in "dual mode": if the caller supplied a callback, use it (legacy API);
 * otherwise return a Promise. Lets the same instance methods serve Mongoose 5-8 callers
 * that pass callbacks and Mongoose 9 middleware that must return promises.
 */
var callbackOrPromise = function(fn, cb) {
    if (typeof cb === 'function') {
        return fn(cb);
    }
    return new Promise(function(resolve, reject) {
        fn(function(err) {
            if (err) {
                return reject(err);
            }
            resolve();
        });
    });
};

/**
 * Mongoose encryption plugin
 * @module mongoose-encryption
 *
 *
 * @param      {Object}     schema   The schema
 * @param      {Object}     options  Plugin options
 * @param      {string}     [options.secret]  A secret string which will be used to generate an encryption key and a signing key
 * @param      {string}     [options.encryptionKey]  A secret string which will be used to generate an encryption key
 * @param      {string}     [options.signingKey]  A secret string which will be used to generate a signing key
 * @param      {string[]}   [options.encryptedFields]  A list of fields to encrypt. Default is to encrypt all fields.
 * @param      {string[]}   [options.excludeFromEncryption]  A list of fields to not encrypt
 * @param      {string[]}   [options.additionalAuthenticatedFields]  A list of fields to authenticate even if they aren't encrypted
 * @param      {boolean}    [options.requireAuthenticationCode=true]  Whether documents without an authentication code are valid
 * @param      {boolean}    [options.decryptPostSave=true]  Whether to automatically decrypt documents in the application after saving them (faster if false)
 * @param      {string}     [options.collectionId]  If you update the Model name of the schema, this should be set to its original name
 * @return     {undefined}
 */

var mongooseEncryption = function(schema, options) {
    var encryptedFields, excludedFields, authenticatedFields, encryptionKey, signingKey, path;

    _.defaults(options, {
        middleware: true, // allow for skipping middleware with false
        requireAuthenticationCode: true, // allow for no authentication code on docs (not recommended),
        decryptPostSave: true, // allow for skipping the decryption after save for improved performance
        _suppressDuplicatePluginError: false // used for testing only

    });

    /** Encryption Keys */

    if (options.secret) {
        if (options.encryptionKey || options.signingKey) {
            throw new Error('if options.secret is used, then options.encryptionKey and options.signingKey must not be included');
        } else {
            encryptionKey = drop256(deriveKey(options.secret, 'enc'));
            signingKey = deriveKey(options.secret, 'sig');
        }
    } else {
        if (!options.encryptionKey || !options.signingKey) {
            throw new Error('must provide either options.secret or both options.encryptionKey and options.signingKey');
        } else {
            encryptionKey = Buffer.from(options.encryptionKey, 'base64');
            if (encryptionKey.length !== 32) {
                throw new Error('options.encryptionKey must be a a 32 byte base64 string');
            }
            signingKey = Buffer.from(options.signingKey, 'base64');
            if (signingKey.length !== 64) {
                throw new Error('options.signingKey must be a a 64 byte base64 string');
            }
        }
    }


    /** Deprecated options */

    if (options.fields) {
        options.encryptedFields = options.fields;
        console.warn('options.fields has been deprecated. please use options.encryptedFields');
    }
    if (options.exclude) {
        options.excludeFromEncryption = options.exclude;
        console.warn('options.fields has been deprecated. please use options.excludeFromEncryption');
    }


    /** Encryption Options */

    if (options.encryptedFields) {
        encryptedFields = _.difference(options.encryptedFields, ['_ct']);
    } else {
        excludedFields = _.union(['_id', '_ct'], options.excludeFromEncryption);
        encryptedFields = _.chain(schema.paths)
            .filter(function(pathDetails) { // exclude indexed fields
                return !pathDetails._index
            })
            .pluck('path') // get path name
            .difference(excludedFields) // exclude excluded fields
            .uniq()
            .value();
    }


    /** Configuration checks (#123, #118). These will become errors in 3.0. */

    var isArrayPath = function(path) {
        var schemaType = schema.path(path);
        return !!schemaType && (schemaType.instance === 'Array' || schemaType.$isMongooseArray || schemaType.$isMongooseDocumentArray);
    };

    if (options.encryptedFields) {
        encryptedFields.forEach(function(field) {
            var parts = field.split('.');
            for (var i = 1; i < parts.length; i++) {
                var prefix = parts.slice(0, i).join('.');
                if (isArrayPath(prefix)) {
                    console.warn('mongoose-encryption: encryptedFields entry "' + field + '" is inside the array "' + prefix + '". ' +
                        'Fields inside arrays cannot be encrypted this way, so "' + field + '" is NOT encrypted. ' +
                        'Encrypt the whole array ("' + prefix + '"), or add the plugin to the subdocument schema. ' +
                        'This will be an error in mongoose-encryption 3.0.');
                    return;
                }
            }
        });
    } else if (options.excludeFromEncryption) {
        options.excludeFromEncryption.forEach(function(field) {
            if (!schema.paths[field]) {
                console.warn('mongoose-encryption: excludeFromEncryption entry "' + field + '" is not a path in the schema, so it has no effect ' +
                    'and that data is still encrypted. Only top-level fields and fields of nested objects can be excluded; ' +
                    'to choose fields inside a subdocument, use encryptedFields or add the plugin to the subdocument schema. ' +
                    'This will be an error in mongoose-encryption 3.0.');
            }
        });
    }

    // A fingerprint of the field list, stored in the ciphertext. When it matches on decrypt, a listed field that is
    // missing from the ciphertext was unset when encrypted, so any cleartext value for it was not written by this
    // plugin and is ignored. When it doesn't match (the list changed, or the document predates 2.3.0), a cleartext
    // value for a newly listed field is kept so it can be encrypted on the next save (#68).
    var fieldsTag = crypto.createHash('sha256').update(JSON.stringify(encryptedFields.slice().sort())).digest('base64').slice(0, 12);
    var encryptedFieldSet = {};
    encryptedFields.forEach(function(field) { encryptedFieldSet[field] = true; });


    // the Mixed path that contains `path`, if there is one
    var mixedRoot = function(path) {
        var parts = path.split('.');
        for (var i = 1; i < parts.length; i++) {
            var prefix = parts.slice(0, i).join('.');
            var schemaType = schema.path(prefix);
            if (schemaType && schemaType.instance === 'Mixed') {
                return prefix;
            }
        }
        return null;
    };

    // Mark a path modified so it gets written on save. A path inside a Mixed is written by writing the whole Mixed
    // value, because marking the inner path makes Mongoose 5 write null for a cleared value instead of unsetting it.
    var markPathModified = function(doc, path) {
        doc.markModified(mixedRoot(path) || path);
    };


    /** Authentication Options */

    var baselineAuthenticateFields = ['_id', '_ct'];

    if (options.additionalAuthenticatedFields) {
        authenticatedFields = _.union(options.additionalAuthenticatedFields, baselineAuthenticateFields);
    } else {
        authenticatedFields = baselineAuthenticateFields;
    }




    /** Augment Schema */

    if (!schema.paths._ct) { // ciphertext
        schema.add({
            _ct: {
                type: Buffer
            }
        });
    }
    if (!schema.paths._ac) { // authentication code
        schema.add({
            _ac: {
                type: Buffer
            }
        });
    }



    /** Authentication Functions */

    var computeAC = function(doc, fields, version, modelName) {
        // HMAC-SHA512-drop-256
        var hmac = crypto.createHmac('sha512', signingKey);

        if (!(fields instanceof Array)){
            throw new Error('fields must be an array');
        }
        if (fields.indexOf('_id') === -1) {
            throw new Error('_id must be in array of fields to authenticate');
        }
        if (fields.indexOf('_ac') !== -1) {
            throw new Error('_ac cannot be in array of fields to authenticate');
        }

        var collectionId = options.collectionId || modelName || doc.constructor.modelName;

        if (!collectionId) {
            throw new Error('For authentication, each collection must have a unique id. This is normally the model name when there is one, but can be overridden or added by options.collectionId');
        }

        // convert to regular object if possible in order to convert to the eventual mongo form which may be different than mongoose form
        // and only pick fields that will be authenticated
        var objectToAuthenticate = pick((doc.toObject ? doc.toObject() : doc), fields);
        var stringToAuthenticate = stableStringify(objectToAuthenticate);
        hmac.update(collectionId);
        hmac.update(version);
        hmac.update(stringToAuthenticate);
        hmac.update(JSON.stringify(fields));
        var fullAuthenticationBuffer = Buffer.from(hmac.digest());
        return drop256(fullAuthenticationBuffer);
    };

    /** Functions To Check If Authenticated Fields Were Selected By Query */

    var authenticationFieldsToCheck = _.chain(authenticatedFields).union(['_ac']).without('_id').value(); // _id is implicitly selected

    var authenticatedFieldsIsSelected = function(doc){
        return _.map(authenticationFieldsToCheck, function(field) {
            return doc.isSelected(field);
        });
    };

    var allAuthenticationFieldsSelected = function(doc){
        var isSelected = authenticatedFieldsIsSelected(doc);
        if (_.uniq(isSelected).length === 1){
            return isSelected[0];
        } else {
            return false;
        }
    };

    var noAuthenticationFieldsSelected = function(doc){
        var isSelected = authenticatedFieldsIsSelected(doc);
        if (_.uniq(isSelected).length === 1){
            return isSelected[0] === false;
        } else {
            return false;
        }
    };

    /** Ensure plugin only added once per schema */
    if(schema.statics._mongooseEncryptionInstalled){
        if(!options._suppressDuplicatePluginError){
            throw new Error(
                'Mongoose encryption plugin can only be added once per schema.\n\n' +
                'If you are running migrations, please remove encryption middleware first. ' +
                'Migrations should be run in a script where `encrypt.migrations` is added to the schema, '+
                'however the standard `encrypt` middleware should not be present at the same time. '
            );
        }

    } else {
        schema.statics._mongooseEncryptionInstalled = true;
    }

    /** Middleware */

    if (options.middleware) { // defaults to true
        schema.pre('init', function(data) {
            var err = null;
            try { // this hook must be synchronous for embedded docs, so everything is synchronous for code simplicity
                if (!isEmbeddedDocument(this)){ // don't authenticate embedded docs because there's no way to handle the error appropriately
                    if (allAuthenticationFieldsSelected(this)) {
                        this.authenticateSync.call(data, this.constructor.modelName);
                    } else {
                        if (!noAuthenticationFieldsSelected(this)){
                            throw new Error("Authentication failed: Only some authenticated fields were selected by the query. Either all or none of the authenticated fields (" + authenticationFieldsToCheck + ") should be selected for proper authentication.");
                        }
                    }
                }
                if (this.isSelected('_ct')){
                    var pathsToWrite = this.decryptSync.call(data);
                    if (pathsToWrite && pathsToWrite.length) {
                        pathsToWriteOnSave.set(this, pathsToWrite);
                    }
                }
            } catch (e) {
                err = e;
            }

            if (isEmbeddedDocument(this)) {
                if (err) {
                    console.error(err);
                    throw err; // note: this won't actually get thrown until save, because errors in subdoc init fns are CastErrors and aren't thrown by validate()
                }
                return this;
            } else {
                if (err) throw err;
            }
        });

        // Mongoose 9 no longer passes `next` to pre middleware; a hook must return a promise.
        // Async hooks without `next` have worked since Mongoose 5, so this is compatible with 5-9.
        schema.pre('save', async function() {
            var that = this;
            var markAuthenticatedFieldsModified = function() {
                _.forEach(authenticatedFields, function(authenticatedField){
                    that.markModified(authenticatedField);
                });
            };

            var pathsToWrite = pathsToWriteOnSave.get(this);
            if (pathsToWrite) {
                pathsToWrite.forEach(function(field) {
                    markPathModified(that, field);
                });
            }

            if (!this.isNew && !this.isSelected('_ct') && !isEmbeddedDocument(this)) {
                // Without the ciphertext, a change to an encrypted field can't be encrypted, so it is written to the
                // database in cleartext while reads keep returning the old value from _ct
                // directly modified paths, so a change to an unencrypted field doesn't count for its parent path
                var modifiedPaths = _.isFunction(this.directModifiedPaths) ? this.directModifiedPaths() : this.modifiedPaths();
                var changedEncryptedField = _.find(modifiedPaths, function(modifiedPath) {
                    return _.some(encryptedFields, function(field) {
                        return modifiedPath === field || modifiedPath.indexOf(field + '.') === 0 || field.indexOf(modifiedPath + '.') === 0;
                    });
                });
                if (changedEncryptedField !== undefined) {
                    console.warn('mongoose-encryption: saving a change to the encrypted field "' + changedEncryptedField + '" of a document ' +
                        'that was loaded without _ct. The change is stored in CLEARTEXT, and reads keep returning the old value. ' +
                        'Include _ct and _ac in the query projection before changing encrypted fields. ' +
                        'This will be an error in mongoose-encryption 3.0.');
                }
            }

            if (this.isNew || this.isSelected('_ct')) {
                await that.encrypt();
                if ((that.isNew || allAuthenticationFieldsSelected(that)) && !isEmbeddedDocument(that)) {
                    markAuthenticatedFieldsModified();
                    await that.sign();
                }
            } else if (allAuthenticationFieldsSelected(this) && !isEmbeddedDocument(this)) { // _ct is not selected but all authenticated fields are. cannot get hit in current version.
                markAuthenticatedFieldsModified();
                await that.sign();
            }
        });


        if (options.decryptPostSave) { // true by default
            schema.post('save', function(doc) {
                pathsToWriteOnSave.delete(doc);
                if (isEmbeddedDocument(doc)) {
                    return doc;
                }

                // the database already holds what was saved, so restoring the cleartext must not mark anything modified (#100)
                preserveModifiedState(doc, function() {
                    if (_.isFunction(doc.decryptSync)) {
                        doc.decryptSync();
                    }
                    decryptEmbeddedDocs(doc);
                });

                return doc;
            });
        } else {
            schema.post('save', function(doc) {
                pathsToWriteOnSave.delete(doc);
            });
        }
    }



    /** Encryption Instance Methods */

    schema.methods.encrypt = function(cb) {
        var that = this;
        return callbackOrPromise(function(done) {
            that._encryptWithCallback(done);
        }, cb);
    };

    schema.methods._encryptWithCallback = function(cb) {
        var that = this;

        if(this._ct){
            return cb(new Error('Encrypt failed: document already contains ciphertext'));
        }

        // generate random iv
        crypto.randomBytes(IV_LENGTH, function(err, iv) {
            var cipher, jsonToEncrypt, objectToEncrypt;
            if (err) {
                return cb(err);
            }
            cipher = crypto.createCipheriv(ENCRYPTION_ALGORITHM, encryptionKey, iv);
            objectToEncrypt = pick(that, encryptedFields, {excludeUndefinedValues: true});
            objectToEncrypt[FIELDS_TAG_KEY] = fieldsTag;

            jsonToEncrypt = JSON.stringify(objectToEncrypt);

            cipher.write(jsonToEncrypt);
            cipher.end();

            var chunk, chunks = [];
            while ((chunk = cipher.read()) !== null) {
                chunks.push(chunk);
            }
            var encrypted = Buffer.concat(chunks);

            // add ciphertext to document
            that._ct = Buffer.concat([VERSION_BUF, iv, Buffer.from(encrypted, 'utf8')]);

            // remove encrypted fields from cleartext
            encryptedFields.forEach(function(field){
                // Changes inside the field would otherwise be sent as well, alongside the $unset of the
                // field itself, and MongoDB rejects that update as a conflict (#105)
                if (_.isFunction(that.modifiedPaths) && _.isFunction(that.unmarkModified)) {
                    var prefix = field + '.';
                    that.modifiedPaths().forEach(function(modifiedPath) {
                        if (modifiedPath.indexOf(prefix) === 0) {
                            that.unmarkModified(modifiedPath);
                        }
                    });
                }
                var hadValue = mpath.get(field, that) !== undefined;
                clearFieldValue(that, field, !!mixedRoot(field)); // without creating missing parents (#66)
                // A field inside a Mixed path is cleared in place, which Mongoose doesn't notice, so the cleartext
                // would stay in the database alongside the ciphertext
                if (hadValue && mixedRoot(field) && _.isFunction(that.markModified)) {
                    markPathModified(that, field);
                }
            });

            cb(null);
        });
    };

    schema.methods.decrypt = function(cb) { // callback optional; returns a promise when omitted. Synchronous under the hood (see decryptSync)
        var that = this;
        return callbackOrPromise(function(done) {
            try {
                schema.methods.decryptSync.call(that);
            } catch(e){
                return done(e);
            }
            done();
        }, cb);
    };

    // Returns the paths whose cleartext in the database is out of date after decrypting (see pathsToWriteOnSave)
    schema.methods.decryptSync = function() {
        return decryptInto(this);
    };

    var isPlainObject = function(val) {
        return _.isObject(val) && !_.isArray(val) && !_.isFunction(val) && !isBufferJSON(val);
    };

    //JSON.parse returns {type: "Buffer", data: Buffer} for Buffers
    //https://nodejs.org/api/buffer.html#buffer_buf_tojson
    var isBufferJSON = function(val) {
        return _.isObject(val) && val.type === 'Buffer' && _.isArray(val.data);
    };

    var hasEncryptedFieldBelow = function(path) {
        var prefix = path + '.';
        return _.some(encryptedFields, function(field) { return field.indexOf(prefix) === 0; });
    };

    // whether a path that is no longer encrypted can still be stored in cleartext. A path that was dropped from the
    // schema is left out, as before, so data the app no longer declares is never written out in cleartext.
    var isStorablePath = function(path) {
        if (schema.options && schema.options.strict === false) {
            return true;
        }
        if (schema.pathType(path) !== 'adhocOrUndefined') {
            return true;
        }
        return !!mixedRoot(path);
    };

    // A null or an empty array in cleartext next to a value in the ciphertext is left over from an earlier save (older
    // versions and Mongoose 5 could write nulls, and Mongoose adds empty arrays), so the ciphertext value is used.
    var isUnset = function(val) {
        return val === undefined || val === null || (_.isArray(val) && val.length === 0);
    };

    var isObjectLike = function(val) {
        return !!val && typeof val === 'object' && !_.isArray(val) && !Buffer.isBuffer(val) && !_.isDate(val) && !val._bsontype;
    };

    // The values held in the decrypted object, as {path, listedField} entries, where listedField is the listed
    // field the value belongs to (or null for a field that is no longer encrypted).
    //
    // An object is split into its fields when it is a nested path or holds a listed field. It is also split when the
    // target already has an object there (such as a subdocument with some fields in cleartext), so restoring it
    // never replaces data in the target. A listed field is only restored whole when `whole` is set, which is when
    // the ciphertext was written with the current field list and so holds everything the field contains.
    var collectDecryptedValues = function(obj, prefix, listedField, whole, target, entries) {
        _.keys(obj).forEach(function(key) {
            if (!prefix && key === FIELDS_TAG_KEY) {
                return;
            }
            var path = prefix ? prefix + '.' + key : key;
            var val = obj[key];
            var listed = listedField || (encryptedFieldSet[path] ? path : null);
            if (encryptedFieldSet[path] && whole) {
                entries.push({ path: path, listedField: path });
            } else if (isPlainObject(val) && (schema.pathType(path) === 'nested' || hasEncryptedFieldBelow(path) || isObjectLike(mpath.get(path, target)))) {
                collectDecryptedValues(val, path, listed, whole, target, entries);
            } else {
                entries.push({ path: path, listedField: listed });
            }
        });
        return entries;
    };

    var isDocument = function(obj) {
        return _.isFunction(obj.set) && !!obj.$__;
    };

    var isImmutablePath = function(path) {
        var schemaType = schema.path(path);
        return !!schemaType && (schemaType.$immutable === true || !!(schemaType.options && schemaType.options.immutable === true));
    };

    var restoreValue = function(target, path, val) {
        if (isBufferJSON(val)) {
            val = val.data;
        }
        // a saved document ignores assignments to an immutable path, which left the field undefined after save (#95)
        if (isDocument(target) && isImmutablePath(path)) {
            target.set(path, val, undefined, { overwriteImmutable: true });
            return;
        }
        setFieldValue(target, path, val);
    };

    /**
     * Decrypt the ciphertext of `target` (a document, or the raw data in the init hook) into its fields.
     * Returns the paths whose stored cleartext no longer matches: fields that came out of the ciphertext but are
     * no longer in the encrypted field list, and listed fields whose stray cleartext value was cleared.
     */
    var decryptInto = function(target) {
        var ct, ctWithIV, decipher, iv, idString, decryptedObject, decryptedObjectJSON;
        var pathsToWrite = [];
        if (!target._ct) {
            return pathsToWrite;
        }
        ctWithIV = target._ct.hasOwnProperty('buffer') ? target._ct.buffer : target._ct;
        iv = ctWithIV.slice(VERSION_LENGTH, VERSION_LENGTH + IV_LENGTH);
        ct = ctWithIV.slice(VERSION_LENGTH + IV_LENGTH, ctWithIV.length);

        decipher = crypto.createDecipheriv(ENCRYPTION_ALGORITHM, encryptionKey, iv);
        try {
            decryptedObjectJSON = decipher.update(ct, undefined, 'utf8') + decipher.final('utf8');
            decryptedObject = JSON.parse(decryptedObjectJSON);
        } catch (err) {
            if (target._id) {
                idString = target._id.toString();
            } else {
                idString = 'unknown';
            }
            throw new Error('Error parsing JSON during decrypt of ' + idString + ': ' + err);
        }

        // the ciphertext was written with the current field list (see fieldsTag)
        var writtenWithCurrentFields = decryptedObject[FIELDS_TAG_KEY] === fieldsTag;

        // Every value in the ciphertext is restored, including fields that have since been removed from the
        // encrypted field list, so changing the list never loses data (#83, #77)
        var listedFieldsFound = {};
        collectDecryptedValues(decryptedObject, '', null, writtenWithCurrentFields, target, []).forEach(function(entry) {
            var path = entry.path;
            var val = mpath.get(path, decryptedObject);
            if (val === undefined) {
                return;
            }
            if (entry.listedField) { // the ciphertext is authoritative for encrypted fields, as before
                listedFieldsFound[entry.listedField] = true;
                restoreValue(target, path, val);
            } else if (isStorablePath(path) && isUnset(mpath.get(path, target))) { // never overwrite a cleartext value
                pathsToWrite.push(path);
                restoreValue(target, path, val);
            }
        });

        // A listed field that is missing from the ciphertext was unset when the document was encrypted with the
        // current field list, so a cleartext value for it did not come from this plugin. If the list has changed
        // since (or the document predates the fingerprint), the field may have been added to the list after the
        // value was written, so the cleartext value is kept and gets encrypted on the next save (#68)
        // A null is cleared either way: versions before 2.3.0 could leave nulls in cleartext for unset encrypted
        // fields, and they read as unset.
        encryptedFields.forEach(function(field) {
            var cleartextVal = mpath.get(field, target);
            if (!listedFieldsFound[field] && cleartextVal !== undefined && (writtenWithCurrentFields || cleartextVal === null)) {
                pathsToWrite.push(field);
                clearFieldValue(target, field, !isDocument(target) || !!mixedRoot(field));
            }
        });

        target._ct = undefined;
        target._ac = undefined;
        return pathsToWrite;
    };



    /** Authentication Instance Methods */

    schema.methods.sign = function(cb) { // callback optional; returns a promise when omitted
        var that = this;
        return callbackOrPromise(function(done) {
            try {
                var basicAC = computeAC(that, authenticatedFields, VERSION);
                var authenticatedFieldsBuf = Buffer.from(JSON.stringify(authenticatedFields));
                that._ac = Buffer.concat([VERSION_BUF, basicAC, authenticatedFieldsBuf]);
            } catch(e) {
                return done(e);
            }
            done();
        }, cb);
    };

    schema.methods.authenticate = function(cb) { // callback optional; returns a promise when omitted. Synchronous under the hood (see authenticateSync)
        var that = this;
        return callbackOrPromise(function(done) {
            try {
                schema.methods.authenticateSync.call(that);
            } catch(e){
                return done(e);
            }
            done();
        }, cb);
    };

    schema.methods.authenticateSync = function() {
        if (!this._ac) {
            if (options.requireAuthenticationCode) {
                throw new Error('Authentication code missing');
            } else {
                return null;
            }
        }
        var acBuf = this._ac.hasOwnProperty('buffer') ? this._ac.buffer : this._ac;
        if (acBuf.length < VERSION_LENGTH + AAC_LENGTH + 2) {
            throw new Error('_ac is too short and has likely been cut off or modified');
        }
        var versionUsed = acBuf.slice(0, VERSION_LENGTH).toString();
        var basicAC = acBuf.slice(VERSION_LENGTH, VERSION_LENGTH + AAC_LENGTH);
        var authenticatedFieldsUsed = JSON.parse(acBuf.slice(VERSION_LENGTH + AAC_LENGTH, acBuf.length).toString());

        var expectedHMAC = computeAC(this, authenticatedFieldsUsed, versionUsed, arguments[0]); // pass in modelName as argument in init hook

        var authentic = cryptoUtil.timingSafeEqual(basicAC, expectedHMAC);
        if (!authentic){
            throw new Error('Authentication failed');
        }
    };
};


module.exports = mongooseEncryption;

// Exports For Tests //
module.exports.AAC_LENGTH = AAC_LENGTH;
module.exports.VERSION_LENGTH = VERSION_LENGTH;
