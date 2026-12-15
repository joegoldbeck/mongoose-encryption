'use strict';
var crypto = require('crypto');

/**
 * Derives 512 bit key from a string secret
 *
 * @param      {string}  secret  The secret
 * @param      {string}  type    The type of key to generate. Can be any string.
 * @return     {Buffer}  512 bit key
 */
var deriveKey = function (secret, type) {
    var hmac = crypto.createHmac('sha512', secret);
    hmac.update(type);
    return Buffer.from(hmac.digest());
};

/**
 * Utility function: Zeros a buffer for security
 *
 * @param      {Buffer}  buf     The buffer
 */
var clearBuffer = function (buf) {
    for (var i = 0; i < buf.length; i++) {
        buf[i] = 0;
    }
};

/**
 * Drops 256 bits from a 512 bit buffer
 *
 * @param      {Buffer}  buf     A 512 bit buffer
 * @return     {Buffer}  A 256 bit buffer
 */
var drop256 = function (buf) {
    var buf256 = Buffer.alloc(32);
    buf.copy(buf256, 0, 0, 32);

    clearBuffer(buf);
    return buf256;
};

/**
 * Compares two buffers in constant time
 *
 * Returns false, rather than throwing, when either value is not a Buffer or the lengths differ.
 * Buffer lengths here are fixed by the format, so the length check leaks nothing secret.
 *
 * @param      {Buffer}   a       A buffer
 * @param      {Buffer}   b       A buffer
 * @return     {boolean}  True if the buffers hold the same bytes
 */
var timingSafeEqual = function (a, b) {
    if (!Buffer.isBuffer(a) || !Buffer.isBuffer(b) || a.length !== b.length) {
        return false;
    }
    return crypto.timingSafeEqual(a, b);
};

module.exports = {
    deriveKey: deriveKey,
    clearBuffer: clearBuffer,
    drop256: drop256,
    timingSafeEqual: timingSafeEqual
};
