// Checks firestore.rules and storage.rules against the running emulator.
//
//   cd library && npm install
//   firebase emulators:exec --project demo-stagerig "node test-rules.mjs"
//
// Every line of SCHEMA.md's "Rules in one sentence each" has a check here.

import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, collection, getDoc, getDocs, query, where, setDoc, addDoc, updateDoc, deleteDoc,
         serverTimestamp, increment, setLogLevel } from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';

setLogLevel('error');       // the SDK warns about every denied write; the asserts say enough

const PROJECT = 'demo-stagerig';
const BUCKET = `gs://${PROJECT}.appspot.com`;

// `firebase emulators:exec` says where the emulators are; run by hand, the
// ports are firebase.json's.
function hostPort(env, port) {
  const [h, p] = (process.env[env] || `127.0.0.1:${port}`).split(':');
  return { host: h, port: Number(p) };
}

const testEnv = await initializeTestEnvironment({
  projectId: PROJECT,
  firestore: { rules: readFileSync(new URL('firestore.rules', import.meta.url), 'utf8'), ...hostPort('FIRESTORE_EMULATOR_HOST', 8080) },
  storage: { rules: readFileSync(new URL('storage.rules', import.meta.url), 'utf8'), ...hostPort('FIREBASE_STORAGE_EMULATOR_HOST', 9199) },
});

// ---- helpers ------------------------------------------------------------

let passed = 0, failed = 0;
async function check(what, promise) {
  try {
    await promise;
    passed += 1;
    console.log(`  ok   ${what}`);
  } catch (e) {
    failed += 1;
    console.log(`  FAIL ${what}\n       ${String(e.message || e).split('\n')[0]}`);
  }
}

const KINDS = ['Pianos & Keys', 'Organs', 'Guitars', 'Bass', 'Strings', 'Woodwinds',
               'Brass', 'Mallets & Bells', 'Drums & Percussion', 'Synths', 'Voices', 'Other'];

// A valid new sound for document `id`, by `uid`.
function sound(id, uid, extra = {}) {
  return {
    name: 'Warm Pad',
    kind: 'Synths',
    about: 'A slow pad for ballads.',
    plugins: [{ name: 'Surge XT', format: 'LV2', maker: 'Surge Synth Team' },
              { name: 'Calf Reverb', format: 'LV2', maker: 'Calf Studio Gear' }],
    file: `sounds/${id}.stagerig-sound`,
    size: 4200,
    uploaderUid: uid,
    uploaderName: 'Alice B.',
    licence: 'CC0-1.0',
    stagerigVersion: '0.1.108',
    createdAt: serverTimestamp(),
    downloads: 0,
    stars: 0,
    hidden: false,
    ...extra,
  };
}

// Seed, with the rules out of the way: an admin, a banned user, a public
// sound by alice and a hidden one.
await testEnv.clearFirestore();
await testEnv.clearStorage();
await testEnv.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  await setDoc(doc(db, 'admins/admin'), {});
  await setDoc(doc(db, 'banned/bob'), { reason: 'Shared sounds that were not his.' });
  await setDoc(doc(db, 'sounds/public1'), sound('public1', 'alice'));
  await setDoc(doc(db, 'sounds/hidden1'), sound('hidden1', 'alice', { name: 'Hidden One', hidden: true }));
  await setDoc(doc(db, 'sounds/mine1'), sound('mine1', 'carol', { name: 'Carol Keys', uploaderName: 'Carol D.' }));
  await setDoc(doc(db, 'reports/r1'), { target: 'sounds/public1', uid: 'carol', reason: 'Seed report', createdAt: new Date() });
});

const anon = testEnv.unauthenticatedContext();
const alice = testEnv.authenticatedContext('alice');     // owner of public1 and hidden1
const carol = testEnv.authenticatedContext('carol');     // owner of mine1, not an admin
const bob = testEnv.authenticatedContext('bob');         // banned
const admin = testEnv.authenticatedContext('admin');

const fs = (ctx) => ctx.firestore();
const st = (ctx) => ctx.storage(BUCKET);

// ---- sounds: read ----------------------------------------------------------

console.log('sounds: read');
await check('anyone reads a sound that is not hidden',
  assertSucceeds(getDoc(doc(fs(anon), 'sounds/public1'))));
await check('anyone lists the sounds that are not hidden',
  assertSucceeds(getDocs(query(collection(fs(anon), 'sounds'), where('hidden', '==', false)))));
await check('nobody but an admin reads a hidden sound',
  assertFails(getDoc(doc(fs(anon), 'sounds/hidden1'))));
await check('the owner cannot read their own hidden sound either',
  assertFails(getDoc(doc(fs(alice), 'sounds/hidden1'))));
await check('a list without the hidden filter is refused',
  assertFails(getDocs(collection(fs(anon), 'sounds'))));
await check('an admin reads a hidden sound',
  assertSucceeds(getDoc(doc(fs(admin), 'sounds/hidden1'))));
await check('an admin lists every sound',
  assertSucceeds(getDocs(collection(fs(admin), 'sounds'))));

// ---- sounds: create ----------------------------------------------------------

console.log('sounds: create');
await check('anonymous cannot share a sound',
  assertFails(setDoc(doc(fs(anon), 'sounds/new-anon'), sound('new-anon', 'nobody'))));
await check('signed in, with every field right, shares a sound',
  assertSucceeds(setDoc(doc(fs(alice), 'sounds/new1'), sound('new1', 'alice'))));
await check('a sound with no `about` and no `stagerigVersion` is fine',
  assertSucceeds(setDoc(doc(fs(alice), 'sounds/new2'),
    (() => { const s = sound('new2', 'alice'); delete s.about; delete s.stagerigVersion; return s; })())));
await check('every one of the twelve kinds is accepted',
  (async () => {
    for (const [i, kind] of KINDS.entries())
      await assertSucceeds(setDoc(doc(fs(alice), `sounds/kind${i}`), sound(`kind${i}`, 'alice', { kind })));
  })());
await check('a kind outside the twelve is refused',
  assertFails(setDoc(doc(fs(alice), 'sounds/bad-kind'), sound('bad-kind', 'alice', { kind: 'Pads' }))));
await check('an empty name is refused',
  assertFails(setDoc(doc(fs(alice), 'sounds/bad-name'), sound('bad-name', 'alice', { name: '' }))));
await check('a name over 60 characters is refused',
  assertFails(setDoc(doc(fs(alice), 'sounds/long-name'), sound('long-name', 'alice', { name: 'x'.repeat(61) }))));
await check('an about over 300 characters is refused',
  assertFails(setDoc(doc(fs(alice), 'sounds/long-about'), sound('long-about', 'alice', { about: 'x'.repeat(301) }))));
await check('plugins that are not a list of {name, format, maker} are refused',
  assertFails(setDoc(doc(fs(alice), 'sounds/bad-plugins'), sound('bad-plugins', 'alice', { plugins: ['Surge XT'] }))));
await check('a plugin entry with a stray key is refused',
  assertFails(setDoc(doc(fs(alice), 'sounds/bad-plugin-key'), sound('bad-plugin-key', 'alice',
    { plugins: [{ name: 'Surge XT', format: 'LV2', maker: 'Surge', version: '1.3' }] }))));
await check('a plugin entry with a missing key is refused',
  assertFails(setDoc(doc(fs(alice), 'sounds/bad-plugin-missing'), sound('bad-plugin-missing', 'alice',
    { plugins: [{ name: 'Surge XT', format: 'LV2' }] }))));
await check('a plugin may carry its id',
  assertSucceeds(setDoc(doc(fs(alice), 'sounds/plugin-id'), sound('plugin-id', 'alice',
    { plugins: [{ name: 'Surge XT', format: 'LV2', maker: 'Surge', id: 'https://surge-synthesizer.github.io/lv2/surge-xt' }] }))));
await check('a plugin id that is not a string is refused',
  assertFails(setDoc(doc(fs(alice), 'sounds/plugin-bad-id'), sound('plugin-bad-id', 'alice',
    { plugins: [{ name: 'Surge XT', format: 'LV2', maker: 'Surge', id: 7 }] }))));
await check('an empty plugins list is fine (a sound of built-in instruments)',
  assertSucceeds(setDoc(doc(fs(alice), 'sounds/no-plugins'), sound('no-plugins', 'alice', { plugins: [] }))));
await check('a licence other than CC0-1.0 is refused',
  assertFails(setDoc(doc(fs(alice), 'sounds/bad-licence'), sound('bad-licence', 'alice', { licence: 'MIT' }))));
await check('uploaderUid must be the signed-in user',
  assertFails(setDoc(doc(fs(alice), 'sounds/wrong-uid'), sound('wrong-uid', 'carol'))));
await check('a sound created hidden is refused',
  assertFails(setDoc(doc(fs(alice), 'sounds/pre-hidden'), sound('pre-hidden', 'alice', { hidden: true }))));
await check('downloads must start at 0',
  assertFails(setDoc(doc(fs(alice), 'sounds/pre-downloads'), sound('pre-downloads', 'alice', { downloads: 50 }))));
await check('stars must start at 0',
  assertFails(setDoc(doc(fs(alice), 'sounds/pre-stars'), sound('pre-stars', 'alice', { stars: 5 }))));
await check('createdAt must be the server time',
  assertFails(setDoc(doc(fs(alice), 'sounds/old-date'), sound('old-date', 'alice', { createdAt: new Date(2020, 0, 1) }))));
await check('the file path must be sounds/{id}.stagerig-sound',
  assertFails(setDoc(doc(fs(alice), 'sounds/wrong-file'), sound('wrong-file', 'alice', { file: 'sounds/other.stagerig-sound' }))));
await check('a size over 1 MB is refused',
  assertFails(setDoc(doc(fs(alice), 'sounds/too-big'), sound('too-big', 'alice', { size: 2 * 1024 * 1024 }))));
await check('an extra field is refused',
  assertFails(setDoc(doc(fs(alice), 'sounds/extra-field'), sound('extra-field', 'alice', { price: 5 }))));
await check('a banned user cannot share a sound',
  assertFails(setDoc(doc(fs(bob), 'sounds/banned-new'), sound('banned-new', 'bob'))));

// ---- sounds: update ----------------------------------------------------------

console.log('sounds: update');
await check('anonymous counts one download',
  assertSucceeds(updateDoc(doc(fs(anon), 'sounds/public1'), { downloads: increment(1) })));
await check('a signed-in user counts one download',
  assertSucceeds(updateDoc(doc(fs(carol), 'sounds/public1'), { downloads: increment(1) })));
await check('counting two at once is refused',
  assertFails(updateDoc(doc(fs(anon), 'sounds/public1'), { downloads: increment(2) })));
await check('setting downloads straight to a number is refused (unless it is old + 1)',
  assertFails(updateDoc(doc(fs(anon), 'sounds/public1'), { downloads: 1000 })));
await check('counting a download and changing something else together is refused',
  assertFails(updateDoc(doc(fs(anon), 'sounds/public1'), { downloads: increment(1), name: 'Hacked' })));
await check('anonymous cannot change stars',
  assertFails(updateDoc(doc(fs(anon), 'sounds/public1'), { stars: increment(1) })));
await check('the owner changes the name',
  assertSucceeds(updateDoc(doc(fs(alice), 'sounds/public1'), { name: 'Warmer Pad' })));
await check('the owner changes kind and about together',
  assertSucceeds(updateDoc(doc(fs(alice), 'sounds/public1'), { kind: 'Other', about: 'Now in Other.' })));
await check('the owner cannot set a kind outside the twelve',
  assertFails(updateDoc(doc(fs(alice), 'sounds/public1'), { kind: 'Pads' })));
await check('the owner cannot change the licence',
  assertFails(updateDoc(doc(fs(alice), 'sounds/public1'), { licence: 'MIT' })));
await check('the owner cannot hand the sound to someone else',
  assertFails(updateDoc(doc(fs(alice), 'sounds/public1'), { uploaderUid: 'carol' })));
await check('the owner cannot hide or show their own sound',
  assertFails(updateDoc(doc(fs(alice), 'sounds/public1'), { hidden: true })));
await check('someone else cannot change the name',
  assertFails(updateDoc(doc(fs(carol), 'sounds/public1'), { name: 'Not Mine' })));
await check('anonymous cannot change the name',
  assertFails(updateDoc(doc(fs(anon), 'sounds/public1'), { name: 'Not Mine' })));
await check('an admin hides a sound',
  assertSucceeds(updateDoc(doc(fs(admin), 'sounds/public1'), { hidden: true })));
await check('an admin shows it again',
  assertSucceeds(updateDoc(doc(fs(admin), 'sounds/public1'), { hidden: false })));
await check('an admin cannot change the name of someone else\'s sound',
  assertFails(updateDoc(doc(fs(admin), 'sounds/public1'), { name: 'Admin Renamed' })));
await check('a signed-in non-admin cannot hide a sound',
  assertFails(updateDoc(doc(fs(carol), 'sounds/public1'), { hidden: true })));

// ---- sounds: delete ----------------------------------------------------------

console.log('sounds: delete');
await check('someone else cannot delete a sound',
  assertFails(deleteDoc(doc(fs(carol), 'sounds/new1'))));
await check('anonymous cannot delete a sound',
  assertFails(deleteDoc(doc(fs(anon), 'sounds/new1'))));
await check('the owner deletes their sound',
  assertSucceeds(deleteDoc(doc(fs(alice), 'sounds/new1'))));
await check('an admin deletes a sound',
  assertSucceeds(deleteDoc(doc(fs(admin), 'sounds/new2'))));

// ---- reports -------------------------------------------------------------------

console.log('reports');
await check('a signed-in user reports a sound',
  assertSucceeds(addDoc(collection(fs(carol), 'reports'),
    { target: 'sounds/public1', uid: 'carol', reason: 'This is not a CC0 sound.', createdAt: serverTimestamp() })));
await check('anonymous cannot report',
  assertFails(addDoc(collection(fs(anon), 'reports'),
    { target: 'sounds/public1', uid: 'nobody', reason: 'x', createdAt: serverTimestamp() })));
await check('a report with an empty reason is refused',
  assertFails(addDoc(collection(fs(carol), 'reports'),
    { target: 'sounds/public1', uid: 'carol', reason: '', createdAt: serverTimestamp() })));
await check('a report in someone else\'s name is refused',
  assertFails(addDoc(collection(fs(carol), 'reports'),
    { target: 'sounds/public1', uid: 'alice', reason: 'x', createdAt: serverTimestamp() })));
await check('a report of something that is not a sound is refused',
  assertFails(addDoc(collection(fs(carol), 'reports'),
    { target: 'users/alice', uid: 'carol', reason: 'x', createdAt: serverTimestamp() })));
await check('a non-admin cannot read the reports',
  assertFails(getDocs(collection(fs(carol), 'reports'))));
await check('an admin reads the reports',
  assertSucceeds(getDocs(collection(fs(admin), 'reports'))));
await check('an admin deletes a report',
  assertSucceeds(deleteDoc(doc(fs(admin), 'reports/r1'))));

// ---- admins ----------------------------------------------------------------------

console.log('admins');
await check('an admin reads their own admin doc',
  assertSucceeds(getDoc(doc(fs(admin), 'admins/admin'))));
await check('a user reads their own (absent) admin doc, to learn they are not one',
  assertSucceeds(getDoc(doc(fs(carol), 'admins/carol'))));
await check('nobody reads someone else\'s admin doc',
  assertFails(getDoc(doc(fs(carol), 'admins/admin'))));
await check('nobody makes themselves an admin',
  assertFails(setDoc(doc(fs(carol), 'admins/carol'), {})));
await check('not even an admin makes an admin from a client',
  assertFails(setDoc(doc(fs(admin), 'admins/carol'), {})));

// ---- banned ---------------------------------------------------------------------

console.log('banned');
await check('an admin bans a user',
  assertSucceeds(setDoc(doc(fs(admin), 'banned/carol'), { reason: 'Test ban' })));
await check('a non-admin cannot ban',
  assertFails(setDoc(doc(fs(alice), 'banned/carol'), { reason: 'Grudge' })));
await check('a banned user reads why',
  assertSucceeds(getDoc(doc(fs(carol), 'banned/carol'))));
await check('a user cannot read someone else\'s ban',
  assertFails(getDoc(doc(fs(alice), 'banned/bob'))));
await check('an admin lists the banned',
  assertSucceeds(getDocs(collection(fs(admin), 'banned'))));
await check('a banned user cannot unban themselves',
  assertFails(deleteDoc(doc(fs(carol), 'banned/carol'))));
await check('an admin unbans',
  assertSucceeds(deleteDoc(doc(fs(admin), 'banned/carol'))));

// ---- storage ---------------------------------------------------------------------

console.log('storage');
const json = (bytes) => new Blob([bytes], { type: 'application/json' });
const small = JSON.stringify({ stagerigSound: 1, name: 'Warm Pad', kind: 'Synths', program: { slots: [] } });

await check('a signed-in user uploads a small JSON sound file',
  assertSucceeds(uploadBytes(ref(st(alice), 'sounds/public1.stagerig-sound'), json(small), { contentType: 'application/json' })));
await check('anyone downloads it',
  assertSucceeds(getDownloadURL(ref(st(anon), 'sounds/public1.stagerig-sound'))));
await check('anonymous cannot upload',
  assertFails(uploadBytes(ref(st(anon), 'sounds/anon.stagerig-sound'), json(small), { contentType: 'application/json' })));
await check('a banned user cannot upload',
  assertFails(uploadBytes(ref(st(bob), 'sounds/bob.stagerig-sound'), json(small), { contentType: 'application/json' })));
await check('a file that is not JSON is refused',
  assertFails(uploadBytes(ref(st(alice), 'sounds/text.stagerig-sound'), new Blob(['hi'], { type: 'text/plain' }), { contentType: 'text/plain' })));
await check('a file of 1 MB or more is refused',
  assertFails(uploadBytes(ref(st(alice), 'sounds/big.stagerig-sound'), json('x'.repeat(1024 * 1024)), { contentType: 'application/json' })));
await check('a file with another extension is refused',
  assertFails(uploadBytes(ref(st(alice), 'sounds/public1.json'), json(small), { contentType: 'application/json' })));
await check('a file outside sounds/ is refused',
  assertFails(uploadBytes(ref(st(alice), 'other/public1.stagerig-sound'), json(small), { contentType: 'application/json' })));
await check('the uploader cannot delete the file (rules cannot see who owns the document)',
  assertFails(deleteObject(ref(st(alice), 'sounds/public1.stagerig-sound'))));
await check('an admin deletes a file',
  assertSucceeds(deleteObject(ref(st(admin), 'sounds/public1.stagerig-sound'))));

// ---- done ---------------------------------------------------------------------------

await testEnv.cleanup();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
