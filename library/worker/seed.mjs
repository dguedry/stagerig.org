// Puts a few sounds, a star, a report and a ban into the Worker running at
// 127.0.0.1:8787 (`wrangler dev`, DEV_FAKE_GOOGLE=1), through the API as a
// player would, to try library.html?dev against (../README.md):
//
//   node seed.mjs                        a handful of made-up sounds
//   node seed.mjs *.stagerig-sound       real sound files too, shared by Alice
//
// The report and the hidden sound need the test admin in the local database:
//   wrangler d1 execute stagerig-library --local --command "INSERT OR IGNORE INTO admins VALUES ('admin-1')"
// Without it the sounds still go in, and the admin steps are skipped.
// Running it twice shares everything twice: the library has no "already there".

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const BASE = process.env.LIBRARY_URL || 'http://127.0.0.1:8787';

async function call (method, path, { body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const r = await fetch (BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify (body) });
  const data = await r.json().catch (() => ({}));
  if (!r.ok) throw new Error (`${method} ${path}: ${data.error || r.status}`);
  return data;
}

async function signIn (sub, name) {
  return call ('POST', '/v1/session', { body: { googleIdToken: JSON.stringify ({ sub, name }) } });
}

// A JUCE <PLUGIN> element, as StageRig writes one into a sound file.
const pluginXml = (name, format, maker, file = '') =>
  `<?xml version="1.0" encoding="UTF-8"?> <PLUGIN name="${name}" format="${format}" category="Instrument" manufacturer="${maker}" version="1" file="${file}" uniqueId="0" isInstrument="1"/>`;

// What the page sends as the plugin list: name, format, maker and the id
// (the file attribute; for an SFZ only its basename). Stand-ins (orElse) are
// left out. A regex does here what DOMParser does on the page.
function pluginsIn (program) {
  const out = [];
  const attr = (xml, name) => { const m = new RegExp (`\\s${name}="([^"]*)"`).exec (xml); return m ? m[1] : ''; };
  const take = (entry) => {
    if (!entry || typeof entry.plugin !== 'string' || !entry.plugin.includes ('<PLUGIN')) return;
    const p = { name: attr (entry.plugin, 'name'), format: attr (entry.plugin, 'format'), maker: attr (entry.plugin, 'manufacturer') };
    if (!p.name) return;
    let id = attr (entry.plugin, 'file');
    if (p.format === 'SFZ') id = id.split ('/').pop();
    if (id) p.id = id;
    if (!out.some ((q) => q.name === p.name && q.format === p.format && q.maker === p.maker)) out.push (p);
  };
  for (const slot of program.slots || []) { take (slot); (slot.effects || []).forEach (take); (slot.midiEffects || []).forEach (take); }
  (program.effects || []).forEach (take);
  return out;
}

// Made-up sounds: who shares them, and the file's contents.
const samples = [
  { by: 'alice', name: 'Warm Pad', kind: 'Synths', about: 'A slow pad for ballads, with a long room on it.',
    program: { slots: [{ plugin: pluginXml ('Surge XT', 'LV2', 'Surge Synth Team', 'https://surge-synthesizer.github.io/lv2/surge-xt'), effects: [] }],
               effects: [{ plugin: pluginXml ('Dragonfly Hall Reverb', 'LV2', 'Michael Willis', 'urn:dragonfly:hall'),
                           orElse: [{ plugin: pluginXml ('Calf Reverb', 'LV2', 'Calf Studio Gear', 'http://calf.sourceforge.net/plugins/Reverb') }] }] } },
  { by: 'carol', name: 'Gospel B3', kind: 'Organs', about: 'Full drawbars, fast Leslie, a little drive.',
    program: { slots: [{ plugin: pluginXml ('setBfree', 'LV2', 'Robin Gareus', 'http://gareus.org/oss/lv2/b_synth'), effects: [] }], effects: [] } },
  { by: 'alice', name: 'Rhodes with Bass Split', kind: 'Pianos & Keys', about: 'Electric bass below middle C, the Rhodes above.',
    program: { slots: [{ plugin: pluginXml ('Electric Bass', 'SFZ', 'Sampled instrument', '../Basses/Programs/Electric Bass.sfz'), effects: [] },
                       { plugin: pluginXml ('Rhodes Electric Piano', 'SFZ', 'Sampled instrument', '../jRhodes3d/Rhodes Electric Piano.sfz'), effects: [] }], effects: [] } },
  { by: 'dave', name: 'Brass Stabs', kind: 'Brass', about: '',
    program: { slots: [{ kind: 'gm', program: 61 }], effects: [] } },
  { by: 'dave', name: 'Something Hidden', kind: 'Other', about: 'An admin hid this one; only admins see it.', hide: true,
    program: { slots: [], effects: [] } },
];

// Real files from the command line, shared by Alice.
const fromFiles = process.argv.slice (2).map ((path) => {
  const text = readFileSync (path, 'utf8');
  const sound = JSON.parse (text);
  return { by: 'alice', name: sound.name || basename (path, '.stagerig-sound'), kind: sound.kind || 'Other', about: sound.about || '',
           program: sound.program, text };
});

const players = {
  alice: await signIn ('alice-1', 'Alice Brown'),
  carol: await signIn ('carol-1', 'Carol Davis'),
  dave:  await signIn ('dave-1', 'Dave Evans'),
  bob:   await signIn ('bob-1', 'Bob Carter'),
};
const admin = await signIn ('admin-1', 'Keeper');

const shared = [];
for (const s of [...samples, ...fromFiles]) {
  const file = s.text || JSON.stringify ({ stagerigSound: 1, name: s.name, kind: s.kind, ...(s.about ? { about: s.about } : {}), program: s.program });
  const { id } = await call ('POST', '/v1/sounds', { token: players[s.by].token,
    body: { name: s.name, kind: s.kind, about: s.about, plugins: pluginsIn (s.program), stagerigVersion: '0.1.108', file } });
  shared.push ({ ...s, id });
  console.log (`  ${id}  ${s.name}  (${Buffer.byteLength (file)} bytes, by ${players[s.by].name})`);
}

// Two stars on the first one, a report on the second.
await call ('PUT', `/v1/sounds/${shared[0].id}/star`, { token: players.carol.token });
await call ('PUT', `/v1/sounds/${shared[0].id}/star`, { token: players.dave.token });
await call ('POST', `/v1/sounds/${shared[1].id}/report`, { token: players.carol.token, body: { reason: 'I think this is a factory preset, not her own.' } });

if (admin.admin) {
  for (const s of shared.filter ((x) => x.hide)) await call ('PATCH', `/v1/sounds/${s.id}`, { token: admin.token, body: { hidden: true } });
  await call ('PUT', '/v1/admin/banned/bob-1', { token: admin.token, body: { reason: 'Shared sounds that were not his.' } });
  console.log ('  hid the hidden one and banned bob-1 (as admin-1)');
}
else console.log ('  (admin-1 is not in the admins table: nothing hidden, nobody banned)');

console.log (`Seeded ${shared.length} sounds. Open library.html?dev from a local web server; sign in as alice-1 to see "mine", as admin-1 for the admin panel.`);
