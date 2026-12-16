# Release Notes

## v3.0.0
Unreleased

Breaking changes. Upgrade to 2.3.0 first and fix any warnings it logs; then 3.0.0 behaves the same for your data.
- Require Mongoose 7 or later. Use mongoose-encryption 2.x with Mongoose 5 or 6. Documents written on Mongoose 5 or 6 by any earlier version are read without changes
- Saving a document loaded without `_ct` that changes an encrypted field now rejects with an error, instead of storing the change in cleartext (a warning in 2.3.0)
- An `encryptedFields` entry that goes through an array #123, or an `excludeFromEncryption` entry that is not a schema path #118, now throws when the plugin is added, instead of leaving the data unencrypted or encrypted against the setting (warnings in 2.3.0)
- Tests: documents written by 2.3.0 on Mongoose 7 and 9 are read and re-saved without loss; round trips with 2.3.0 and 2.2.0 check that downgrading is safe

## v2.3.0
2026-12-16
- Fix: changing which fields are encrypted no longer loses data. A field removed from `encryptedFields` (or newly excluded) used to read as `undefined` and be erased on the next save, and `encryptedFields: []` erased every encrypted field. Every field found in `_ct` is now restored, and a field that is no longer encrypted is written in cleartext on the next save #83 #77 (builds on #110 and on #116, thanks @jenyatra)
- Fix: a field added to `encryptedFields` keeps its existing cleartext value, which is encrypted on the next save #68. To keep tamper detection for unset fields, `_ct` now also holds a short fingerprint of the encrypted field list; versions before 2.3.0 ignore it
- Fix: saving a change inside an encrypted array of subdocuments failed on Mongoose 6 to 8 with "Updating the path ... would create a conflict" #105 (thanks @yelworc for the report and #119)
- Fix: a single nested encrypted subdocument is decrypted after save #97
- Fix: an `immutable` encrypted field is decrypted after save (Mongoose 6 and later) #95
- Fix: encrypting `field1.field2` no longer creates an empty `field1` when it is missing #66
- Fix: decrypting after save no longer marks fields as modified #100
- Fix: a field inside a Mixed path that is added to `encryptedFields` is removed from cleartext on save
- Fix: a cleartext value in an encrypted field that `_ct` says is unset (for example one written around the plugin) is removed from the database on the next save, instead of staying there unread
- Warn when an `encryptedFields` entry goes through an array, which encrypts nothing #123, or an `excludeFromEncryption` entry is not a schema path, which excludes nothing #118 (thanks @jenyatra for #118). These become errors in 3.0
- Warn when a document loaded without `_ct` is saved with a change to an encrypted field. The plugin can't encrypt the change, so it is stored in cleartext, and reads keep returning the old value. This becomes an error in 3.0
- Docs: "Changing Options" now says to upgrade before changing the encrypted fields, and how to apply a change to every document or decrypt a collection #77. Note that dot notation doesn't reach into arrays #123
- Tests: documents written by 2.0.0, 2.1.2 and 2.2.0 are read and re-saved without loss; round trips with 2.2.0 and 2.1.2 check that downgrading is safe; a randomized test changes the options between saves and checks nothing is lost or left in cleartext. CI runs these on every push and weekly

## v2.2.0
2026-12-15
- Mongoose 7, 8 and 9 support. The `pre('save')` hook no longer relies on the `next()` callback that Mongoose 9 removed #130 #131 (thanks @BrandonCopley)
- `encrypt`, `decrypt`, `sign` and `authenticate` return a Promise when called without a callback. The callback form is unchanged
- Migration statics (`migrateToA`, `migrateSubDocsToA`, `signAll`) work on Mongoose 7 and later, and return a Promise when called without a callback #128
- Fix: loading the plugin threw on Node 25 and later, because `buffer-equal-constant-time` relied on the removed `SlowBuffer`. Authentication codes are now compared with `crypto.timingSafeEqual`
- Fix: an encrypted field inside a single nested subdocument no longer makes Mongoose recast the whole subdocument on every save #132 (thanks @mycarrysun)
- Replace the deprecated `Buffer()` constructor #129
- Dependencies: remove `async` and `buffer-equal-constant-time`; update `semver` to 7, `mpath` to 0.9, `underscore` to 1.13.8 and `json-stable-stringify` to 1.3. `npm audit` reports no vulnerabilities in runtime dependencies
- Require Node 22 or later (`engines`). Node 20 is end-of-life
- The npm package now contains only the library, types, README, LICENSE and CHANGELOG (no tests or CI config)
- CI moved from Travis to GitHub Actions, testing Mongoose 5 to 9 on Node 22, 24 and 26. Releases are published from GitHub Actions with npm provenance

## v2.1.2
2021-11-16
- Supported encrypted subdocuments in Mongoose 6 #102
- Add CI testing for Mongoose 6

## v2.1.1
2021-09-10
- Bump mpath dependency #101

## v2.1.0
2021-04-03
- Support for large documents under Node v15
- Add CI testing for latest stable Node version
- Remove support for Node v4 & v6

## v2.0.3
2020-11-29
- Add TypeScript type declarations

## v2.0.2
2019-2-10
- Upgrade mpath dependency #84

## v.2.0.1
2018-7-30
- Upgrade dependencies

## v.2.0.0
2018-7-30
- Support Mongoose 5 #70 #71 #75 #79
- Drop support for Mongoose 3 & 4

## v.1.5.0
2017-3-18
- Support `SingleNested` document as of mongoose 4.8.0 #50

## v.1.4.0
2016-12-5
- Throw error when plugin added twice, or migrations added alongside standard plugin. #42
- Move underscore to dependencies #46

## v.1.3.2
2016-10-24
- Move mpath to dependencies #44

# v.1.3.1
2016-5-24
- Allow wider range of underscore versions

## v.1.3.0
2015-12-13
- Add support for addressing nested fields in options using dot notation

## v.1.2.3
2015-11-29
- Change Mongoose to peer dependency
- Check for compatibility with Node and Mongoose versions

## v.1.2.2
2015-11-4
- Fix buffer handling for Node 4.x compatibility

## v.1.2.1
2015-8-31
- Fix authentication when adding or removing a child from a subcollection

## v.1.2.0
2015-08-16
- Update tests to be Mongoose 4.x compatible
- Fix decryption of buffers to be Node 0.12.x compatible
- Cleaner documents after `.authenticate` and `.save`

## v 1.1.0
2015-05-13
- Force "transactions" across authenticated fields

## v 1.0.1
2015-03-16
- Change repo location
- Update readme
- No code changes

## v 1.0.0
2015-03-03
- API declared stable
- No code changes

## v 0.13.0
2015-02-21
- Add `decryptPostSave` option
- Implement basic support for nested schemas

## v 0.12.0
2015-02-14
- Add authentication
	- Provides defense against attackers with write access
	- Add `signingKey` option
	- Add `secret` option
    - Rename `key` -> `encryptionKey`
    - Rename `fields` -> `encryptedFields`
    - Rename `exclude` -> `excludeFromEncryption`
	- Add `additionalAuthenticatedFields` option
- Prepend version number to ciphertext and authentication code to allow for version detection
	- Makes any future migrations safer and potentially allows them to be done in stages
	- Requires migration to upgrade from previous versions
		- If you have encrypted subdocuments, first run the class method `migrateSubDocsToA()` on the parent collection
        - Then run the class method `migrateToA()` on any encrypted collections (that are not themselves subdocuments)
