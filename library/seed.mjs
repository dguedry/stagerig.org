// Puts a few sounds, an admin and a report into the running emulator, to try
// library.html against (library/README.md):
//
//   node seed.mjs                        a handful of made-up sounds
//   node seed.mjs *.stagerig-sound       real sound files, as a player would share them
//
// The emulator's ports come from firebase.json unless FIRESTORE_EMULATOR_HOST
// and FIREBASE_STORAGE_EMULATOR_HOST say otherwise. Rules are bypassed; the
// sign-in emulator's users are made when you sign in on the page, so the
// admin here is whoever signs in with the uid below (the sign-in emulator
// lets you pick any account; use its "Add new account" with that uid, or
// make yourself an admin in the Emulator UI at admins/{your uid}).

import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, serverTimestamp, setLogLevel } from 'firebase/firestore';
import { ref, uploadBytes } from 'firebase/storage';

setLogLevel('error');

const PROJECT = 'demo-stagerig';
const BUCKET = `gs://${PROJECT}.appspot.com`;

function hostPort(env, port) {
  const [h, p] = (process.env[env] || `127.0.0.1:${port}`).split(':');
  return { host: h, port: Number(p) };
}

const testEnv = await initializeTestEnvironment({
  projectId: PROJECT,
  firestore: hostPort('FIRESTORE_EMULATOR_HOST', 8080),
  storage: hostPort('FIREBASE_STORAGE_EMULATOR_HOST', 9199),
});

// A JUCE <PLUGIN> element, as StageRig writes one into a sound file.
const plugin = (name, format, maker) =>
  `<?xml version="1.0" encoding="UTF-8"?> <PLUGIN name="${name}" format="${format}" category="Instrument" manufacturer="${maker}" version="1" file="" uniqueId="0" isInstrument="1"/>`;

// Made-up sounds: {doc fields without file/size/createdAt, file contents}.
const samples = [
  {
    name: 'Warm Pad', kind: 'Synths', about: 'A slow pad for ballads, with a long room on it.',
    uploaderUid: 'alice', uploaderName: 'Alice B.',
    plugins: [{ name: 'Surge XT', format: 'LV2', maker: 'Surge Synth Team' }, { name: 'Dragonfly Hall Reverb', format: 'LV2', maker: 'Michael Willis' }],
    program: { name: 'Warm Pad', slots: [{ plugin: plugin('Surge XT', 'LV2', 'Surge Synth Team'), effects: [] }],
               effects: [{ plugin: plugin('Dragonfly Hall Reverb', 'LV2', 'Michael Willis'), orElse: [{ plugin: plugin('Calf Reverb', 'LV2', 'Calf Studio Gear') }] }] },
  },
  {
    name: 'Gospel B3', kind: 'Organs', about: 'Full drawbars, fast Leslie, a little drive.',
    uploaderUid: 'carol', uploaderName: 'Carol D.',
    plugins: [{ name: 'setBfree', format: 'LV2', maker: 'Robin Gareus' }],
    program: { name: 'Gospel B3', slots: [{ plugin: plugin('setBfree', 'LV2', 'Robin Gareus'), effects: [] }], effects: [] },
  },
  {
    name: 'Rhodes with Bass Split', kind: 'Pianos & Keys', about: 'Electric bass below middle C, the Rhodes above.',
    uploaderUid: 'alice', uploaderName: 'Alice B.',
    plugins: [{ name: 'Electric Bass', format: 'SFZ', maker: 'Sampled instrument' }, { name: 'Rhodes Electric Piano', format: 'SFZ', maker: 'Sampled instrument' }],
    program: { name: 'Rhodes with Bass Split', slots: [{ plugin: plugin('Electric Bass', 'SFZ', 'Sampled instrument'), effects: [] },
                                                        { plugin: plugin('Rhodes Electric Piano', 'SFZ', 'Sampled instrument'), effects: [] }], effects: [] },
  },
  {
    name: 'Brass Stabs', kind: 'Brass', about: '',
    uploaderUid: 'dave', uploaderName: 'Dave E.',
    plugins: [], program: { name: 'Brass Stabs', slots: [{ kind: 'gm', program: 61 }], effects: [] },
  },
  {
    name: 'Something Hidden', kind: 'Other', about: 'An admin hid this one; only admins see it.',
    uploaderUid: 'dave', uploaderName: 'Dave E.', hidden: true,
    plugins: [], program: { name: 'Something Hidden', slots: [], effects: [] },
  },
];

// Real files from the command line, if any.
const fromFiles = process.argv.slice(2).map((path) => {
  const text = readFileSync(path, 'utf8');
  const sound = JSON.parse(text);
  const plugins = [];
  const take = (e) => {
    const m = typeof e?.plugin === 'string' && e.plugin.match(/<PLUGIN\s[^>]*?name="([^"]*)"[^>]*?format="([^"]*)"[^>]*?manufacturer="([^"]*)"/);
    if (m) plugins.push({ name: m[1], format: m[2], maker: m[3] });
  };
  for (const s of sound.program?.slots || []) { take(s); (s.effects || []).forEach(take); (s.midiEffects || []).forEach(take); }
  (sound.program?.effects || []).forEach(take);
  return { name: sound.name || basename(path), kind: sound.kind || 'Other', about: sound.about || '',
           uploaderUid: 'alice', uploaderName: 'Alice B.', plugins, program: sound.program, text, size: statSync(path).size };
});

await testEnv.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  const st = ctx.storage(BUCKET);

  await setDoc(doc(db, 'admins/admin'), {});
  await setDoc(doc(db, 'banned/bob'), { reason: 'Shared sounds that were not his.' });

  let n = 0;
  for (const s of [...samples, ...fromFiles]) {
    n += 1;
    const id = `seed${n}`;
    const text = s.text || JSON.stringify({ stagerigSound: 1, name: s.name, kind: s.kind, ...(s.about ? { about: s.about } : {}), program: s.program });
    const bytes = Buffer.from(text, 'utf8');
    await setDoc(doc(db, 'sounds', id), {
      name: s.name, kind: s.kind, about: s.about, plugins: s.plugins,
      file: `sounds/${id}.stagerig-sound`, size: bytes.length,
      uploaderUid: s.uploaderUid, uploaderName: s.uploaderName,
      licence: 'CC0-1.0', stagerigVersion: '0.1.108',
      createdAt: serverTimestamp(), downloads: n * 7, stars: 0, hidden: !!s.hidden,
    });
    await uploadBytes(ref(st, `sounds/${id}.stagerig-sound`), bytes, { contentType: 'application/json' });
    console.log(`  ${id}  ${s.name}  (${bytes.length} bytes)`);
  }
  await setDoc(doc(db, 'reports/report1'), { target: 'sounds/seed2', uid: 'carol', reason: 'I think this is a factory preset, not her own.', createdAt: serverTimestamp() });
});

await testEnv.cleanup();
console.log('Seeded. Open library.html?emulator from a local web server.');
