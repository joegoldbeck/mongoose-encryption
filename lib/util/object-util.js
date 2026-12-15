'use strict';
var _ = require('underscore');
var mpath = require('mpath');


/**
 * Sets the value of a field.
 *
 * @param      {Object}  obj     The object
 * @param      {string}  field   The path to a field. Can include dots (.)
 * @param      {*}       val     The value to set the field
 * @return     {Object}  The modified object
 */
var setFieldValue = function(obj, field, val) {
    // using mpath.set() for this would be nice
    // but it does not create new objects as it traverses the path
    var parts = field.split('.');
    var partsLen = parts.length;
    var partRef = obj || {};
    var i, part;

    for (i = 0; i < partsLen; i++) {
        part = parts[i];

        if (i === partsLen - 1) {
            partRef[part] = val;
        } else {
            // Only create the parent when it is missing. Assigning an existing parent back to
            // itself makes Mongoose recast a single nested subdocument into a new one (#132).
            if (!partRef[part]) {
                partRef[part] = {};
            }
            partRef = partRef[part];
        }
    }

    return obj;
};

/**
 * Clears the value of a field without creating any missing parent along the way (#66).
 *
 * @param      {Object}  obj     The object
 * @param      {string}  field   The path to a field. Can include dots (.)
 * @param      {boolean} [deleteKey=false]  Delete the key instead of setting it to undefined. Only for plain
 *                                          objects: raw data, or the value of a Mixed path, so it isn't stored as null
 * @return     {Object}  The modified object
 */
var clearFieldValue = function(obj, field, deleteKey) {
    var parts = field.split('.');
    var partRef = obj;
    for (var i = 0; i < parts.length - 1; i++) {
        if (!partRef || typeof partRef !== 'object') {
            return obj;
        }
        partRef = partRef[parts[i]];
    }
    if (partRef && typeof partRef === 'object') {
        var key = parts[parts.length - 1];
        if (deleteKey) {
            delete partRef[key];
        } else {
            partRef[key] = undefined;
        }
    }
    return obj;
};

/**
 * Pick a subset of fields from an object
 *
 * @param      {Object}   obj      The object
 * @param      {string[]} fields   The fields to pick. Can include dots (.)
 * @param      {Object}   [options]  The options
 * @param      {boolean}  [options.excludeUndefinedValues=false]  Whether undefined values should be included in returned object.
 * @return     {Object}   An object containing only those fields that have been picked
 */
var pick = function(obj, fields, options) {
    var result = {};
    var val;
    var options = options || {};
    _.defaults(options, {
        excludeUndefinedValues: false
    });

    fields.forEach(function(field) {
        val = mpath.get(field, obj);

        if (!options.excludeUndefinedValues || val !== undefined) {
            setFieldValue(result, field, val);
        }
    });

    return result;
};

/**
 * Determines if embedded document.
 *
 * @param      {Model}    doc     The Mongoose document
 * @return     {boolean}  True if embedded document, False otherwise.
 */
var isEmbeddedDocument = function (doc) {
    return doc.constructor.name === 'EmbeddedDocument' || doc.constructor.name === 'SingleNested';
};

/**
 * Runs fn, then unmarks any path that fn marked modified on the document
 *
 * @param      {Model}     doc     The Mongoose document
 * @param      {Function}  fn      The function to run
 */
var preserveModifiedState = function(doc, fn) {
    if (!_.isFunction(doc.modifiedPaths) || !_.isFunction(doc.unmarkModified)) {
        return fn();
    }
    var modifiedBefore = doc.modifiedPaths();
    fn();
    _.difference(doc.modifiedPaths(), modifiedBefore).forEach(function(path) {
        doc.unmarkModified(path);
    });
};

module.exports = {
    preserveModifiedState: preserveModifiedState,
    setFieldValue: setFieldValue,
    clearFieldValue: clearFieldValue,
    pick: pick,
    isEmbeddedDocument: isEmbeddedDocument
};
