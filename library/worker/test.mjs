// The library's API, end to end, against `wrangler dev` on 127.0.0.1:8787
// (DEV_FAKE_GOOGLE=1 in .dev.vars, so sign-ins are plain JSON):
//
//   wrangler d1 migrations apply stagerig-library --local
//   wrangler dev --var DEV_FAKE_MAIL:1 --var DEV_LATEST:9.9.9 --var DEV_LATEST_VSTENV:0.1.300
//               --var DIGEST_TO:keeper@example.org --var 'DEV_VSTENV_FIXES:...' (see "fixes.json" below)
//                                  (in another terminal; the variables are for the email sign-in checks and the
//                                   update checks, which then ask GitHub nothing; "does not work" needs 0.1.300)
//   node test.mjs
//
// Admin checks need the test admin in the local database first:
//   wrangler d1 execute stagerig-library --local --command "INSERT OR IGNORE INTO admins VALUES ('admin-1')"

const BASE = process.env.LIBRARY_URL || 'http://127.0.0.1:8787';
let passed = 0, failed = 0;
const ok = (cond, what) => { if (cond) { ++passed; console.log ('  ok  ', what); } else { ++failed; console.log ('  FAIL', what); } };

async function call (method, path, { body, token, raw = false } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const r = await fetch (BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify (body) });
  if (raw) return r;
  let data = null;
  try { data = await r.json(); } catch {}
  return { status: r.status, data };
}

async function signIn (sub, name) {
  const r = await call ('POST', '/v1/session', { body: { googleIdToken: JSON.stringify ({ sub, name }) } });
  return r.data;
}

const soundFile = JSON.stringify ({ stagerigSound: 1, name: 'Test Pad', kind: 'Synths', program: { name: 'Test Pad', slots: [], effects: [], mappings: [] } });
const stamp = Date.now() % 1000000;

// --- sign-in --------------------------------------------------------------------
const alice = await signIn ('alice-' + stamp, 'Alice Brown');
ok (alice.token && alice.uid === 'alice-' + stamp && alice.name === 'Alice B.' && alice.admin === false && alice.banned === false, 'a sign-in gives a session, the uid and a short name');
const bob = await signIn ('bob-' + stamp, 'Bob');
ok (bob.name === 'Bob', 'a one-word name stays as it is');
let r = await call ('POST', '/v1/session', { body: { googleIdToken: 'not.a.token' } });
ok (r.status === 400, 'a token that is not Google\'s is refused');
r = await call ('POST', '/v1/session', { body: { googleCode: 'abc', codeVerifier: 'v', redirectUri: 'https://evil.example/' } });
ok (r.status === 400 && /the app/.test (r.data.error), 'a sign-in code from anywhere but a loopback page is refused');
r = await call ('POST', '/v1/session', { body: { googleCode: 'abc', codeVerifier: 'v', redirectUri: 'http://127.0.0.1:43123' } });
ok (r.status === 400 || r.status === 401, 'a StageRig sign-in code is tried with Google (or refused when the desktop client is not set up here)');
r = await call ('GET', '/v1/me', { token: alice.token + 'x' });
ok (r.status === 401, 'a tampered session is refused');
r = await call ('GET', '/v1/me', { token: alice.token });
ok (r.status === 200 && r.data.uid === alice.uid, '/me says who you are');

// --- sharing ----------------------------------------------------------------------
r = await call ('POST', '/v1/sounds', { body: { name: 'X', kind: 'Synths', file: soundFile } });
ok (r.status === 401, 'sharing needs a sign-in');
const entry = { name: 'Test Pad ' + stamp, kind: 'Synths', about: 'A slow pad', stagerigVersion: '0.1.108',
                plugins: [{ name: 'Surge XT', format: 'LV2', maker: 'Surge Synth Team', id: 'https://surge-synthesizer.github.io/lv2/surge-xt' },
                          { name: 'Old one', format: 'LV2', maker: 'Nobody' }], file: soundFile };
r = await call ('POST', '/v1/sounds', { token: alice.token, body: entry });
ok (r.status === 201 && /^[A-Za-z0-9]{20}$/.test (r.data.id || ''), 'a signed-in share gets an id');
const id = r.data.id;
r = await call ('POST', '/v1/sounds', { token: alice.token, body: { ...entry, kind: 'Noise' } });
ok (r.status === 400, 'a kind outside the twelve is refused');
r = await call ('POST', '/v1/sounds', { token: alice.token, body: { ...entry, name: '' } });
ok (r.status === 400, 'a sound needs a name');
r = await call ('POST', '/v1/sounds', { token: alice.token, body: { ...entry, file: '{"nope":1}' } });
ok (r.status === 400, 'a file that is not a StageRig sound is refused');
r = await call ('POST', '/v1/sounds', { token: alice.token, body: { ...entry, file: soundFile + ' '.repeat (1100000) } });
ok (r.status === 413, 'a file over 1 MB is refused');
r = await call ('POST', '/v1/sounds', { token: alice.token, body: { ...entry, plugins: 'Surge' } });
ok (r.status === 400, 'plugins must be a list');
r = await call ('POST', '/v1/sounds', { token: alice.token, body: { ...entry, name: 'Felt and Grand', plugins: [
  { name: 'Felt Piano', format: 'SFZ', maker: 'Sampled instrument', id: 'Quiet Felt/Close/Felt Piano.dspreset', library: 'Quiet Felt', source: 'https://example.org/quiet-felt' },
  { name: 'Grand Piano', format: 'SFZ', maker: 'Sampled instrument', id: 'StageRig Pianos/Grand Piano.sfz', library: 'StageRig Pianos', source: 'javascript:alert(1)' },
  { name: 'Old', format: 'SFZ', source: 'https://example.org/a b' }] } });
{
  const made = r.data && r.data.id;
  const w = made && (await call ('GET', '/v1/sounds')).data.sounds.find ((x) => x.id === made);
  ok (r.status === 201 && w && w.plugins[0].library === 'Quiet Felt' && w.plugins[0].source === 'https://example.org/quiet-felt', 'a sampled instrument says its library and where to get it');
  ok (w && w.plugins[1].library === 'StageRig Pianos' && w.plugins[1].source === undefined && w.plugins[2].source === undefined && w.plugins[2].library === undefined, 'only a web address is kept as a source');
  if (made) await call ('DELETE', `/v1/sounds/${made}`, { token: alice.token });
}
// An address is opened on a player's computer, and older StageRigs handed it to a shell: nothing a shell reads is let in.
// And no home folder is kept: not in a plugin's id, not anywhere in the file.
{
  const homeFile = JSON.stringify ({ stagerigSound: 1, name: 'Test Pad', kind: 'Synths', program: { name: 'Test Pad',
    slots: [{ soundfont: '/home/alice/Music/Grand.sf2', soundFile: 'C:\\Users\\alice\\Pad.nksf', midiEffects: [{ plugin: '/home/alice/.clap/Arp.clap|org.arp' }],
              note: 'see https://example.org/home/page' }], effects: [], mappings: [] } });
  r = await call ('POST', '/v1/sounds', { token: alice.token, body: { ...entry, name: 'Shell and home', file: homeFile, plugins: [
    { name: 'A', format: 'SFZ', library: 'A', source: 'https://example.org/$(touch /tmp/x)' },
    { name: 'B', format: 'SFZ', library: 'B', source: 'https://example.org/`id`' },
    { name: 'C', format: 'SFZ', library: 'C', source: "https://example.org/a';b|c" },
    { name: 'D', format: 'SFZ', library: 'D', source: 'https://example.org/get?pack=1&v=2#top' },
    { name: 'E', format: 'CLAP', id: '/home/alice/.clap/Arp.clap|org.arp' }] } });
  const made = r.data && r.data.id;
  const w = made && (await call ('GET', '/v1/sounds')).data.sounds.find ((x) => x.id === made);
  ok (r.status === 201 && w && w.plugins[0].source === undefined && w.plugins[1].source === undefined && w.plugins[2].source === undefined, 'an address with $( ), backticks, quotes, ; or | is not kept');
  ok (w && w.plugins[3].source === 'https://example.org/get?pack=1&v=2#top', 'an ordinary address with a query is kept');
  ok (w && w.plugins[4].id === '~/.clap/Arp.clap|org.arp', 'a home folder in a plugin\'s id is taken out');
  const got = made ? await (await call ('GET', `/v1/sounds/${made}/file`, { raw: true })).text() : '';
  ok (got && !got.includes ('alice') && got.includes ('~/Music/Grand.sf2') && got.includes ('https://example.org/home/page'), 'a home folder in the file is taken out, a web address with /home/ in it is not touched');
  if (made) await call ('DELETE', `/v1/sounds/${made}`, { token: alice.token });
}
r = await call ('POST', '/v1/sounds', { token: alice.token, body: { ...entry, plugins: [{ name: 'Kontakt 8', format: 'VST3', maker: 'Native Instruments', id: 'Kontakt 8.vst3', bridged: true, stableId: 'vst3:5653544b6f6e74' }, { name: 'Calf', bridged: 'yes' }] } });
{
  const l = await call ('GET', '/v1/sounds');
  const w = l.data.sounds.find ((x) => x.id === r.data.id);
  ok (r.status === 201 && w && w.plugins[0].bridged === true && w.plugins[1].bridged === undefined, 'a Windows plugin is listed as bridged; anything but true is not');
  ok (w && w.plugins[0].stableId === 'vst3:5653544b6f6e74' && w.plugins[1].stableId === undefined, 'a plugin\'s stable id travels as sent');
  await call ('DELETE', `/v1/sounds/${r.data.id}`, { token: alice.token });
}

// --- listing and the file ---------------------------------------------------------
r = await call ('GET', '/v1/sounds');
let s = r.data.sounds.find ((x) => x.id === id);
ok (r.status === 200 && s && r.data.sounds[0].id === id, 'anyone lists it, newest first');
ok (s && s.name === entry.name && s.kind === 'Synths' && s.about === 'A slow pad' && s.uploaderName === 'Alice B.' && s.licence === 'CC0-1.0'
    && s.size === Buffer.byteLength (soundFile) && s.downloads === 0 && s.stars === 0 && s.hidden === undefined && s.starred === undefined && s.uploaderUid === undefined
    && s.plugins.length === 2 && s.plugins[0].id.startsWith ('https://') && s.plugins[1].id === undefined && typeof s.createdAt === 'string', 'the entry says what was shared');
r = await call ('GET', '/v1/sounds', { token: alice.token });
s = r.data.sounds.find ((x) => x.id === id);
ok (s && s.mine === true && s.starred === false, 'signed in, it says mine and starred');
let f = await call ('GET', `/v1/sounds/${id}/file`, { raw: true });
const got = await f.text();
ok (f.status === 200 && got === soundFile && (f.headers.get ('Content-Disposition') || '').includes ('.stagerig-sound') && f.headers.get ('Content-Type').startsWith ('application/json'), 'the file comes back as it went, as an attachment');
r = await call ('GET', '/v1/sounds');
ok (r.data.sounds.find ((x) => x.id === id).downloads === 1, 'a fetch counts one download');
f = await call ('GET', '/v1/sounds/nothere00000000000000/file', { raw: true });
ok (f.status === 404, 'a missing sound is 404');

// --- stars and reports -------------------------------------------------------------
r = await call ('PUT', `/v1/sounds/${id}/star`, { token: bob.token });
ok (r.status === 200 && r.data.stars === 1 && r.data.starred === true, 'a star counts');
r = await call ('PUT', `/v1/sounds/${id}/star`, { token: bob.token });
ok (r.status === 200 && r.data.stars === 1, 'starring twice counts once');
r = await call ('GET', '/v1/sounds', { token: bob.token });
ok (r.data.sounds.find ((x) => x.id === id).starred === true, 'the lister sees their star');
r = await call ('DELETE', `/v1/sounds/${id}/star`, { token: bob.token });
ok (r.status === 200 && r.data.stars === 0, 'an un-star uncounts');
r = await call ('PUT', `/v1/sounds/${id}/star`);
ok (r.status === 401, 'starring needs a sign-in');
r = await call ('POST', `/v1/sounds/${id}/report`, { token: bob.token, body: { reason: 'testing' } });
ok (r.status === 201, 'a signed-in report is taken');
r = await call ('POST', `/v1/sounds/${id}/report`, { token: bob.token, body: { reason: '' } });
ok (r.status === 400, 'a report needs a reason');
r = await call ('POST', `/v1/sounds/${id}/report`, { body: { reason: 'x' } });
ok (r.status === 401, 'a report needs a sign-in');

// --- notes on a sound ----------------------------------------------------------------
{
  const carol = await signIn ('carol-' + stamp, 'Carol Dee');
  r = await call ('GET', `/v1/sounds/${id}/notes`);
  ok (r.status === 200 && r.data.notes.length === 0 && r.data.canReply === false, 'a sound starts with no notes, and anyone may read them');
  r = await call ('POST', `/v1/sounds/${id}/notes`, { body: { text: 'hello' } });
  ok (r.status === 401, 'writing a note needs a sign-in');
  r = await call ('POST', `/v1/sounds/${id}/notes`, { token: bob.token, body: { text: '   ' } });
  ok (r.status === 400, 'a note needs words');
  r = await call ('POST', `/v1/sounds/${id}/notes`, { token: bob.token, body: { text: 'x'.repeat (501) } });
  ok (r.status === 400, 'a note is 500 letters at most');
  r = await call ('POST', `/v1/sounds/${id}/notes`, { token: bob.token, body: { text: '  Lovely with the mod wheel up.\nA bit loud. ' } });
  ok (r.status === 201 && r.data.id && r.data.text === 'Lovely with the mod wheel up. A bit loud.' && r.data.name === 'Bob', 'a signed-in note is kept, on one line');
  const noteId = r.data.id;
  r = await call ('POST', `/v1/sounds/${id}/notes`, { token: carol.token, body: { text: 'I disagree', replyTo: noteId } });
  ok (r.status === 403, 'only the sharer answers a note');
  r = await call ('POST', `/v1/sounds/${id}/notes`, { token: alice.token, body: { text: 'Thanks: turned down in the next version.', replyTo: noteId } });
  ok (r.status === 201, 'the sharer answers');
  const replyId = r.data.id;
  r = await call ('POST', `/v1/sounds/${id}/notes`, { token: alice.token, body: { text: 'And again', replyTo: noteId } });
  ok (r.status === 409, 'a note has one answer');
  r = await call ('POST', `/v1/sounds/${id}/notes`, { token: alice.token, body: { text: 'To an answer', replyTo: replyId } });
  ok (r.status === 404, 'an answer is not answered');
  r = await call ('POST', `/v1/sounds/${id}/notes`, { token: carol.token, body: { text: 'Second note' } });
  const carolNote = r.data.id;
  r = await call ('GET', `/v1/sounds/${id}/notes`, { token: bob.token });
  ok (r.status === 200 && r.data.notes.length === 2 && r.data.notes[0].id === noteId && r.data.notes[0].mine === true && r.data.notes[0].bySharer === false
      && r.data.notes[0].reply && r.data.notes[0].reply.bySharer === true && r.data.notes[0].reply.mine === false && r.data.notes[1].mine === false
      && r.data.notes[0].uid === undefined && r.data.canReply === false, 'notes come oldest first, each with its answer, and say which are yours');
  r = await call ('GET', `/v1/sounds/${id}/notes`, { token: alice.token });
  ok (r.data.canReply === true, 'the sharer is told they may answer');
  r = await call ('GET', '/v1/sounds');
  ok (r.data.sounds.find ((x) => x.id === id).notes === 3, 'the sound says how many notes it has');
  r = await call ('DELETE', `/v1/notes/${noteId}`, { token: carol.token });
  ok (r.status === 403, 'only its writer removes a note');
  r = await call ('POST', `/v1/notes/${carolNote}/report`, { token: bob.token, body: { reason: 'rude' } });
  ok (r.status === 201, 'a note can be reported');
  r = await call ('POST', `/v1/notes/${carolNote}/report`, { body: { reason: 'rude' } });
  ok (r.status === 401, 'reporting a note needs a sign-in');
  const keeper = await signIn ('admin-1', 'Keeper');
  if (keeper.admin) {
    r = await call ('GET', '/v1/admin/reports', { token: keeper.token });
    const rep = r.data.reports.find ((x) => x.noteId === carolNote);
    ok (rep && rep.noteText === 'Second note' && rep.noteUid === carol.uid && rep.soundId === id, 'the keepers see the reported note, its words and who wrote it');
    r = await call ('GET', `/v1/sounds/${id}/notes`, { token: keeper.token });
    ok (r.data.notes[1].uid === carol.uid, 'a keeper sees who wrote each note');
    r = await call ('PUT', `/v1/admin/banned/${carol.uid}`, { token: keeper.token, body: { reason: 'test' } });
    r = await call ('GET', `/v1/sounds/${id}/notes`);
    const listed = await call ('GET', '/v1/sounds');
    ok (r.data.notes.length === 1 && listed.data.sounds.find ((x) => x.id === id).notes === 2, 'a banned account\'s notes are not shown or counted');
    r = await call ('POST', `/v1/sounds/${id}/notes`, { token: carol.token, body: { text: 'Still here' } });
    ok (r.status === 403, 'a banned account cannot write notes');
    await call ('DELETE', `/v1/admin/banned/${carol.uid}`, { token: keeper.token });
    r = await call ('DELETE', `/v1/notes/${carolNote}`, { token: keeper.token });
    ok (r.status === 200, 'a keeper removes any note');
  }
  else await call ('DELETE', `/v1/notes/${carolNote}`, { token: carol.token });
  r = await call ('DELETE', `/v1/notes/${noteId}`, { token: bob.token });
  ok (r.status === 200, 'its writer removes a note');
  r = await call ('GET', `/v1/sounds/${id}/notes`);
  const after = await call ('GET', '/v1/sounds');
  ok (r.data.notes.length === 0 && after.data.sounds.find ((x) => x.id === id).notes === 0, 'and its answer goes with it');
  r = await call ('GET', '/v1/sounds/nosuchsound/notes');
  ok (r.status === 404, 'no notes for a sound that is not there');
}

// --- editing -----------------------------------------------------------------------
r = await call ('PATCH', `/v1/sounds/${id}`, { token: alice.token, body: { name: 'Renamed ' + stamp, about: 'Better words' } });
ok (r.status === 200, 'the owner renames it');
r = await call ('GET', '/v1/sounds');
ok (r.data.sounds.find ((x) => x.id === id).name === 'Renamed ' + stamp, 'the new name is listed');
r = await call ('PATCH', `/v1/sounds/${id}`, { token: bob.token, body: { name: 'Stolen' } });
ok (r.status === 403, 'someone else cannot rename it');
r = await call ('PATCH', `/v1/sounds/${id}`, { token: alice.token, body: { hidden: true } });
ok (r.status === 403, 'the owner cannot hide their own sound');
r = await call ('DELETE', `/v1/sounds/${id}`, { token: bob.token });
ok (r.status === 403, 'someone else cannot remove it');

// --- replacing: a newer version of the same sound ------------------------------------
const soundFile2 = JSON.stringify ({ stagerigSound: 1, name: 'Test Pad 2', kind: 'Pianos & Keys', program: { name: 'Test Pad 2', slots: [], effects: [], mappings: [] } });
const entry2 = { name: 'Test Pad v2 ' + stamp, kind: 'Pianos & Keys', about: 'Now with a piano', stagerigVersion: '0.1.110',
                 plugins: [{ name: 'Dexed', format: 'VST3', maker: 'Digital Suburban', id: 'Dexed.vst3' }], file: soundFile2 };
r = await call ('PUT', `/v1/sounds/${id}`, { token: bob.token, body: entry2 });
ok (r.status === 403, 'someone else cannot replace it');
r = await call ('PUT', `/v1/sounds/${id}`, { body: entry2 });
ok (r.status === 401, 'replacing needs a sign-in');
r = await call ('PUT', `/v1/sounds/${id}`, { token: alice.token, body: { ...entry2, file: '{"nope":1}' } });
ok (r.status === 400, 'a replacement that is not a StageRig sound is refused');
r = await call ('PUT', `/v1/sounds/nothere00000000000000`, { token: alice.token, body: entry2 });
ok (r.status === 404, 'replacing a sound that is not there is 404');
r = await call ('PUT', `/v1/sounds/${id}/star`, { token: bob.token });
r = await call ('PUT', `/v1/sounds/${id}`, { token: alice.token, body: entry2 });
ok (r.status === 200, 'the sharer replaces it');
r = await call ('GET', '/v1/sounds', { token: alice.token });
s = r.data.sounds.find ((x) => x.id === id);
ok (s && s.name === entry2.name && s.kind === 'Pianos & Keys' && s.about === 'Now with a piano' && s.size === Buffer.byteLength (soundFile2)
    && s.stagerigVersion === '0.1.110' && s.plugins.length === 1 && s.plugins[0].id === 'Dexed.vst3' && typeof s.updatedAt === 'string', 'the entry now says what replaced it');
ok (s && s.stars === 1 && s.downloads === 1 && s.mine === true && r.data.sounds[0].id === id, 'its stars, downloads, sharer and place stay');
f = await call ('GET', `/v1/sounds/${id}/file`, { raw: true });
ok (f.status === 200 && await f.text() === soundFile2, 'the file is the new one');
r = await call ('DELETE', `/v1/sounds/${id}/star`, { token: bob.token });

// Sets of effects: shared beside the sounds, told apart by the file itself
const fxFile = JSON.stringify ({ stagerigEffects: 1, name: 'Bright', kind: 'EQ and tone', effects: [{ plugin: { name: 'Calf Equalizer 5 Band' } }], mappings: [], panel: [] });
const fxEntry = { name: 'Bright ' + stamp, kind: 'EQ and tone', about: 'Two knobs', stagerigVersion: '0.1.149', plugins: [{ name: 'Calf Equalizer 5 Band', format: 'LV2' }], file: fxFile };
r = await call ('POST', '/v1/sounds', { token: alice.token, body: fxEntry });
ok (r.status === 201 && r.data.id, 'a set of effects is shared');
const fxId = r.data.id;
r = await call ('POST', '/v1/sounds', { token: alice.token, body: { ...fxEntry, kind: 'Synths' } });
ok (r.status === 400, 'a set of effects takes a kind of effects, not of sound');
r = await call ('POST', '/v1/sounds', { token: alice.token, body: { ...fxEntry, file: JSON.stringify ({ stagerigEffects: 1, effects: [] }) } });
ok (r.status === 400, 'a set of no effects is refused');
r = await call ('GET', '/v1/sounds');
ok (!r.data.sounds.some ((x) => x.id === fxId) && r.data.sounds.every ((x) => x.what === 'sound'), 'the plain list is sounds alone, as an older StageRig expects');
r = await call ('GET', '/v1/sounds?what=effects');
ok (r.data.sounds.some ((x) => x.id === fxId && x.what === 'effects') && r.data.sounds.every ((x) => x.what === 'effects'), 'what=effects lists the sets of effects alone');
r = await call ('GET', '/v1/sounds?what=all');
ok (r.data.sounds.some ((x) => x.what === 'effects') && r.data.sounds.some ((x) => x.what === 'sound'), 'what=all lists both');
f = await call ('GET', `/v1/sounds/${fxId}/file`, { raw: true });
ok (f.status === 200 && /\.stagerig-effects"/.test (f.headers.get ('Content-Disposition') || '') && (await f.text()) === fxFile, 'its file comes back as a .stagerig-effects');
r = await call ('PUT', `/v1/sounds/${fxId}`, { token: alice.token, body: entry });
ok (r.status === 400, 'a sound cannot take the place of a set of effects');
r = await call ('PATCH', `/v1/sounds/${fxId}`, { token: alice.token, body: { kind: 'Dynamics' } });
ok (r.status === 200, 'its kind changes to another kind of effects');
r = await call ('PATCH', `/v1/sounds/${fxId}`, { token: alice.token, body: { kind: 'Organs' } });
ok (r.status === 400, 'and not to a kind of sound');
r = await call ('DELETE', `/v1/sounds/${fxId}`, { token: alice.token });
ok (r.status === 200, 'its sharer removes it');

// --- songs: listed apart, their charts files of their own ------------------------------
const songFile = JSON.stringify ({ stagerigSong: 1, name: 'Test Song', main: 0,
  keyboards: [{ name: 'Upper', start: 0, sounds: [{ name: 'Marimba', slots: [] }, { name: 'Flute', slots: [] }] }, { name: 'Lower', start: 0, sounds: [{ name: 'Rhodes', slots: [] }] }],
  song: { name: 'Test Song', tempoBpm: 125, key: 2, keyMode: 0, markers: [{ name: 'Intro' }, { name: 'Solo' }], charts: [{ file: 'Chords.cho' }, { file: 'Über (1).pdf', title: 'Piano' }, { file: 'Never sent.pdf' }] } });
const songEntry = { name: 'Test Song ' + stamp, artist: 'The Testers', kind: 'Pop', about: 'Two keyboards', plugins: [{ name: 'Surge XT', format: 'LV2' }], file: songFile };
const chart = (token, sid, name, body, title = '') => fetch (`${BASE}/v1/sounds/${sid}/charts?name=${encodeURIComponent (name)}&title=${encodeURIComponent (title)}`,
  { method: 'POST', headers: token ? { Authorization: 'Bearer ' + token } : {}, body }).then (async (q) => ({ status: q.status, data: await q.json() }));
r = await call ('POST', '/v1/sounds', { token: alice.token, body: songEntry });
ok (r.status === 201 && r.data.id, 'a song is shared');
const songId = r.data.id;
r = await call ('POST', '/v1/sounds', { token: alice.token, body: { ...songEntry, kind: 'Organs' } });
ok (r.status === 400, 'a song takes a kind of song');
r = await call ('POST', '/v1/sounds', { token: alice.token, body: { ...songEntry, file: JSON.stringify ({ stagerigSong: 1, song: {}, keyboards: [] }) } });
ok (r.status === 400, 'a song no keyboard plays is refused');
for (const what of ['', '?what=all', '?what=effects']) {
  r = await call ('GET', '/v1/sounds' + what);
  ok (!r.data.sounds.some ((x) => x.what === 'song'), `older clients are not shown songs (${what || 'the plain list'})`);
}
ok ((await call ('GET', '/v1/sounds?what=everything')).data.sounds.some ((x) => x.id === songId), 'what=everything has songs too');
const songNow = async (token) => (await call ('GET', '/v1/sounds?what=song', { token })).data.sounds.find ((x) => x.id === songId);
s = await songNow();
ok (s && s.artist === 'The Testers' && s.song.tempo === 125 && s.song.key === 2 && s.song.parts.join() === 'Intro,Solo'
    && s.song.keyboards.length === 2 && s.song.keyboards[0].sounds.join() === 'Marimba,Flute' && s.charts.length === 0, 'the list says its artist, tempo, key, parts and sounds');
ok ((await chart (null, songId, 'Chords.cho', 'C F G')).status === 401, 'a chart needs a sign-in');
ok ((await chart (bob.token, songId, 'Chords.cho', 'C F G')).status === 403, 'only its sharer adds a chart');
for (const bad of ['', '../x.pdf', 'a/b.pdf', '.hidden.pdf', 'page.html', 'x.svg', 'noext'])
  ok ((await chart (alice.token, songId, bad, 'x')).status === 400, `a chart named "${bad}" is refused`);
ok ((await chart (alice.token, songId, 'Empty.pdf', '')).status === 400, 'an empty chart is refused');
ok ((await chart (alice.token, songId, 'Big.pdf', new Uint8Array (10 * 1024 * 1024 + 1))).status === 413, 'a chart over 10 MB is refused');
ok ((await chart (alice.token, id, 'Chords.cho', 'x')).status === 404, 'a sound takes no chart');
r = await chart (alice.token, songId, 'Chords.cho', 'C F G');
ok (r.status === 201 && r.data.size === 5, 'a chart is added');
const pdf = new Uint8Array ([0x25, 0x50, 0x44, 0x46, 0, 255, 1, 128]);
r = await chart (alice.token, songId, 'Über (1).pdf', pdf, 'Piano');
ok (r.status === 201, 'and a second');
r = await chart (alice.token, songId, 'Chords.cho', 'C F G7');
s = await songNow();
ok (s.charts.length === 2 && s.charts.some ((c) => c.name === 'Chords.cho' && c.size === 6), 'one of the same name takes the place of the one before');
const pdfId = s.charts.find ((c) => c.title === 'Piano').id, choId = s.charts.find ((c) => c.name === 'Chords.cho').id;
f = await call ('GET', `/v1/sounds/${songId}/charts/${pdfId}`, { raw: true });
ok (f.headers.get ('Content-Type') === 'application/pdf' && f.headers.get ('X-Content-Type-Options') === 'nosniff' && Buffer.from (await f.arrayBuffer()).equals (Buffer.from (pdf)), 'a chart comes back byte for byte, with no sign-in');
f = await (await call ('GET', `/v1/sounds/${songId}/file`, { raw: true })).json();
ok (f.song.charts.map ((c) => c.file).join() === 'Chords.cho,Über (1).pdf', 'the song names the charts the library has, and not one never sent');
ok ((await call ('DELETE', `/v1/sounds/${songId}/charts/${pdfId}`, { token: bob.token })).status === 403, 'someone else cannot take a chart down');
ok ((await call ('DELETE', `/v1/sounds/${songId}/charts/${pdfId}`, { token: alice.token })).status === 200, 'its sharer can');
ok ((await call ('GET', `/v1/sounds/${songId}/charts/${pdfId}`, { raw: true })).status === 404 && (await songNow()).charts.length === 1, 'the chart is gone and the song stays');
{
  const keeper = await signIn ('admin-1', 'Admin');
  if (keeper.admin) {
    ok ((await call ('DELETE', `/v1/sounds/${songId}/charts/${choId}`, { token: keeper.token })).status === 200, 'an admin can take a chart down');
    await chart (alice.token, songId, 'Chords.cho', 'C F G7');
    const c = (await songNow()).charts[0];
    await call ('PATCH', `/v1/sounds/${songId}`, { token: keeper.token, body: { hidden: true } });
    ok ((await call ('GET', `/v1/sounds/${songId}/charts/${c.id}`, { raw: true })).status === 404, 'a hidden song\'s charts are not served');
    await call ('PATCH', `/v1/sounds/${songId}`, { token: keeper.token, body: { hidden: false } });
  }
}
r = await call ('PATCH', `/v1/sounds/${songId}`, { token: alice.token, body: { artist: 'Others', kind: 'Rock' } });
s = await songNow();
ok (r.status === 200 && s.artist === 'Others' && s.kind === 'Rock', 'its artist and kind change');
r = await call ('PUT', `/v1/sounds/${songId}`, { token: alice.token, body: { ...songEntry, file: songFile.replace ('125', '99') } });
s = await songNow();
ok (r.status === 200 && s.song.tempo === 99 && s.charts.length === 0, 'a newer version starts with no charts: its own follow');
ok ((await call ('PUT', `/v1/sounds/${songId}`, { token: alice.token, body: entry })).status === 400, 'a sound cannot take the place of a song');
ok ((await call ('DELETE', `/v1/sounds/${songId}`, { token: alice.token })).status === 200 && !(await songNow()), 'its sharer removes it');

// --- recipes (vstenv) ------------------------------------------------------------------
const recipe = { kind: 'programs', name: 'Kontakt 8.exe', settings: { rendering: 'wine', wm_away: 'auto' }, why: 'blank window', version: '8.1',
                 env: { gpu: 'AMD', session: 'wayland / KDE', vstenv: '0.1.175', secret: 'no' } };
r = await call ('POST', '/v1/recipes', { body: recipe });
ok (r.status === 401, 'sharing a recipe needs a sign-in');
r = await call ('POST', '/v1/recipes', { token: alice.token, body: recipe });
ok (r.status === 201 && /^[A-Za-z0-9]{20}$/.test (r.data.id || '') && r.data.same === false && r.data.helped === 1 && r.data.failed === 0, 'a signed-in share is in at once, with the sharer\'s own vote');
const rid = r.data.id;
r = await call ('POST', '/v1/recipes', { token: alice.token, body: { ...recipe, kind: 'games' } });
ok (r.status === 400, 'a kind outside programs, plugins and installs is refused');
r = await call ('POST', '/v1/recipes', { token: alice.token, body: { ...recipe, settings: { rendering: 'auto' } } });
ok (r.status === 400, 'a recipe that sets nothing is refused');
r = await call ('POST', '/v1/recipes', { token: alice.token, body: { ...recipe, settings: { 'rm -rf': 'x' } } });
ok (r.status === 400, 'a knob that is not a word is refused');
r = await call ('POST', '/v1/recipes', { token: alice.token, body: { ...recipe, name: '/home/x/Kontakt.exe' } });
ok (r.status === 400, 'a name with a path is refused');
r = await call ('POST', '/v1/recipes', { token: bob.token, body: { ...recipe, settings: { wm_away: 'auto', rendering: 'wine' }, why: 'same thing' } });
ok (r.status === 200 && r.data.id === rid && r.data.same === true && r.data.helped === 2, 'the same recipe from someone else counts as a vote that it helped, not a copy');
r = await call ('GET', '/v1/recipes', { token: bob.token });
let c = r.data.recipes.find ((x) => x.id === rid);
ok (r.status === 200 && c && c.settings.rendering === 'wine' && c.settings.wm_away === undefined && c.why === 'blank window' && c.version === '8.1'
    && c.env.gpu === 'AMD' && c.env.secret === undefined && c.uploaderName === 'Alice B.' && c.helped === 2 && c.failed === 0 && c.mine === false && c.vote === 'helped'
    && c.hidden === undefined, 'the listing says what was shared, cleaned, with the lister\'s vote');
r = await call ('GET', '/v1/recipes/table', { raw: true });
let table = await r.json();
ok (r.status === 200 && table.programs['Kontakt 8.exe'] && table.programs['Kontakt 8.exe'].rendering === 'wine' && table.programs['Kontakt 8.exe'].id === rid
    && table.programs['Kontakt 8.exe'].helped === 2 && table.programs['Kontakt 8.exe'].why === 'blank window' && table.plugins && table.installs
    && (r.headers.get ('Cache-Control') || '').includes ('max-age'), 'the table has it in vstenv\'s shape, from the moment it was shared');
const bob2 = await signIn ('bob2-' + stamp, 'Bobby Two');
r = await call ('PUT', `/v1/recipes/${rid}/vote`, { token: bob2.token, body: { helped: false, env: { gpu: 'NVIDIA' } } });
ok (r.status === 200 && r.data.helped === 2 && r.data.failed === 1, 'a vote that it did not help counts');
r = await call ('PUT', `/v1/recipes/${rid}/vote`, { token: bob2.token, body: { helped: 'yes' } });
ok (r.status === 400, 'a vote says true or false');
r = await call ('DELETE', `/v1/recipes/${rid}/vote`, { token: bob2.token });
ok (r.status === 200 && r.data.failed === 0, 'a vote taken back uncounts');
// A rival recipe for the same program: the table keeps the one that helped more
r = await call ('POST', '/v1/recipes', { token: bob.token, body: { ...recipe, settings: { rendering: 'gdi' }, why: 'controls vanish' } });
const rid2 = r.data.id;
r = await call ('GET', '/v1/recipes/table', { raw: true }); table = await r.json();
ok (table.programs['Kontakt 8.exe'].id === rid, 'of two recipes for one program the table keeps the more helped');
r = await call ('PUT', `/v1/recipes/${rid}/vote`, { token: bob2.token, body: { helped: false } });
r = await call ('PUT', `/v1/recipes/${rid}/vote`, { token: alice.token, body: { helped: false } });
r = await call ('PUT', `/v1/recipes/${rid}/vote`, { token: bob.token, body: { helped: false } });
r = await call ('GET', '/v1/recipes/table', { raw: true }); table = await r.json();
ok (table.programs['Kontakt 8.exe'].id === rid2, 'a recipe whose failures outweigh its successes leaves the table');
r = await call ('PATCH', `/v1/recipes/${rid}`, { token: bob.token, body: { why: 'stolen' } });
ok (r.status === 403, 'someone else cannot change a recipe');
r = await call ('PATCH', `/v1/recipes/${rid}`, { token: alice.token, body: { why: 'window stays blank' } });
ok (r.status === 200, 'the sharer changes the sentence');
r = await call ('POST', `/v1/recipes/${rid}/report`, { token: bob.token, body: { reason: 'nonsense' } });
ok (r.status === 201, 'a recipe can be reported');
r = await call ('DELETE', `/v1/recipes/${rid}`, { token: bob.token });
ok (r.status === 403, 'someone else cannot remove a recipe');

// --- admins ---------------------------------------------------------------------------
const admin = await signIn ('admin-1', 'Keeper');
r = await call ('GET', '/v1/admin/reports', { token: bob.token });
ok (r.status === 403, 'a player cannot read the reports');
if (admin.admin) {
  r = await call ('GET', '/v1/admin/reports', { token: admin.token });
  const rep = r.data.reports.find ((x) => x.soundId === id);
  ok (r.status === 200 && rep && rep.reason === 'testing' && rep.soundName.startsWith ('Test Pad v2'), 'an admin reads the reports, with the sound\'s name');
  // A recipe built into VST Environment: marked by an admin, gone from the page once that version is out
  r = await call ('PATCH', `/v1/recipes/${rid2}`, { token: bob.token, body: { absorbedIn: '0.0.1' } });
  ok (r.status === 403, 'only an admin marks a recipe as built in');
  r = await call ('PATCH', `/v1/recipes/${rid2}`, { token: admin.token, body: { absorbedIn: 'soon' } });
  ok (r.status === 400, 'built in names a version');
  r = await call ('PATCH', `/v1/recipes/${rid2}`, { token: admin.token, body: { absorbedIn: 'v0.0.1' } });
  ok (r.status === 200, 'an admin marks a recipe as built into a version');
  r = await call ('GET', '/v1/recipes');
  c = r.data.recipes.find ((x) => x.id === rid2);
  ok (c && c.absorbedIn === '0.0.1' && c.absorbed === true, 'a recipe built into a version that is out says so (latest.json must answer)');
  r = await call ('GET', '/v1/recipes/table', { raw: true }); table = await r.json();
  ok (table.programs['Kontakt 8.exe'].absorbed_in === '0.0.1', 'the table carries the version, so the app skips it once it has that version');
  r = await call ('PATCH', `/v1/recipes/${rid2}`, { token: admin.token, body: { absorbedIn: '999.0' } });
  r = await call ('GET', '/v1/recipes');
  c = r.data.recipes.find ((x) => x.id === rid2);
  ok (c && c.absorbedIn === '999.0' && c.absorbed === false, 'built into a version not out yet: still shown');
  r = await call ('PATCH', `/v1/recipes/${rid2}`, { token: admin.token, body: { absorbedIn: '' } });
  r = await call ('GET', '/v1/recipes');
  ok (r.data.recipes.find ((x) => x.id === rid2)?.absorbedIn === undefined, 'and the mark can be taken off');

  r = await call ('PATCH', `/v1/sounds/${id}`, { token: admin.token, body: { hidden: true } });
  ok (r.status === 200, 'an admin hides a sound');
  r = await call ('GET', '/v1/sounds');
  ok (!r.data.sounds.find ((x) => x.id === id), 'a hidden sound is listed to nobody');
  f = await call ('GET', `/v1/sounds/${id}/file`, { raw: true });
  ok (f.status === 404, 'nor fetched');
  r = await call ('GET', '/v1/sounds', { token: admin.token });
  ok (r.data.sounds.find ((x) => x.id === id)?.hidden === true, 'but to an admin, marked hidden');
  ok (r.data.sounds.find ((x) => x.id === id)?.uploaderUid === alice.uid, 'and with the sharer\'s uid, to ban from');
  r = await call ('PATCH', `/v1/sounds/${id}`, { token: admin.token, body: { hidden: false } });
  ok (r.status === 200, 'and shown again');
  r = await call ('DELETE', `/v1/admin/reports/${rep.id}`, { token: admin.token });
  ok (r.status === 200, 'a report is dismissed');
  r = await call ('GET', '/v1/admin/reports', { token: admin.token });
  const rrep = r.data.reports.find ((x) => x.recipeId === rid);
  ok (rrep && rrep.recipeName === 'Kontakt 8.exe' && rrep.reason === 'nonsense', 'a recipe\'s report is listed with the recipe\'s name');
  r = await call ('PATCH', `/v1/recipes/${rid}`, { token: admin.token, body: { hidden: true } });
  ok (r.status === 200, 'an admin hides a recipe');
  r = await call ('GET', '/v1/recipes');
  ok (!r.data.recipes.find ((x) => x.id === rid), 'a hidden recipe is listed to nobody');
  r = await call ('GET', '/v1/recipes', { token: admin.token });
  ok (r.data.recipes.find ((x) => x.id === rid)?.hidden === true && r.data.recipes.find ((x) => x.id === rid)?.uploaderUid === alice.uid, 'but to an admin, marked, with the sharer\'s uid');
  r = await call ('DELETE', `/v1/recipes/${rid}`, { token: admin.token });
  ok (r.status === 200, 'an admin removes a recipe');
  r = await call ('DELETE', `/v1/recipes/${rid2}`, { token: bob.token });
  ok (r.status === 200, 'the sharer removes their own');
  r = await call ('PUT', `/v1/admin/banned/${bob.uid}`, { token: admin.token, body: { reason: 'spam' } });
  ok (r.status === 200, 'an admin bans a player');
  r = await call ('POST', '/v1/sounds', { token: bob.token, body: entry });
  ok (r.status === 403, 'a banned player cannot share');
  r = await call ('GET', '/v1/admin/banned', { token: admin.token });
  ok (r.data.banned.some ((b) => b.uid === bob.uid && b.reason === 'spam'), 'the banned list says so');
  r = await call ('DELETE', `/v1/admin/banned/${bob.uid}`, { token: admin.token });
  ok (r.status === 200, 'and unbans');
  r = await call ('PUT', `/v1/admin/banned/admin-1`, { token: admin.token, body: {} });
  ok (r.status === 400, 'an admin cannot ban themselves');
}
else console.log ('  (admin checks skipped: admin-1 is not in the admins table)');

// --- removing -----------------------------------------------------------------------
r = await call ('DELETE', `/v1/sounds/${id}`, { token: alice.token });
ok (r.status === 200, 'the owner removes it');
r = await call ('GET', '/v1/sounds');
ok (!r.data.sounds.find ((x) => x.id === id), 'and it is gone');
f = await call ('GET', `/v1/sounds/${id}/file`, { raw: true });
ok (f.status === 404, 'file and all');

// --- signing in with a code sent by email --------------------------------------------
// Needs DEV_FAKE_MAIL=1 (wrangler dev --var DEV_FAKE_MAIL:1, or .dev.vars): the code then comes back in the answer.
r = await call ('GET', '/v1/signin');
ok (r.status === 200 && r.data.google === true && typeof r.data.email === 'boolean', 'the library says which sign-ins it offers');
if (r.data.email) {
  const address = `Carol.${stamp}@Example.org`;
  r = await call ('POST', '/v1/session/email', { body: { email: 'not an address' } });
  ok (r.status === 400, 'something that is not an address is refused');
  r = await call ('POST', '/v1/session/email', { body: { email: address, name: 'Carol Diaz' } });
  ok (r.status === 202 && r.data.request && r.data.minutes === 15, 'asking for a code gives a request to keep');
  if (r.data.devCode) {
    const first = r.data;
    const wrong = first.devCode === '000000' ? '111111' : '000000';
    r = await call ('POST', '/v1/session', { body: { emailRequest: first.request, emailCode: wrong } });
    ok (r.status === 401, 'a wrong code is refused');
    r = await call ('POST', '/v1/session', { body: { emailRequest: first.request, emailCode: ` ${first.devCode.slice (0, 3)} ${first.devCode.slice (3)} ` } });
    const carol = r.data;
    ok (r.status === 200 && carol.token && /^e[A-Za-z0-9_-]{31}$/.test (carol.uid) && carol.name === 'Carol D.' && !JSON.stringify (carol).toLowerCase().includes ('example.org'),
        'the right code signs in: a session, a uid that is not the address, the name as first name and initial');
    r = await call ('GET', '/v1/me', { token: carol.token });
    ok (r.status === 200 && r.data.uid === carol.uid, 'and the session is one like any other');
    r = await call ('POST', '/v1/session', { body: { emailRequest: first.request, emailCode: first.devCode } });
    ok (r.status === 401, 'a code works once');
    r = await call ('POST', '/v1/session/email', { body: { email: address.toLowerCase(), name: 'Someone Else' } });
    const again = await call ('POST', '/v1/session', { body: { emailRequest: r.data.request, emailCode: r.data.devCode } });
    ok (again.data.uid === carol.uid && again.data.name === 'Carol D.', 'the same address, however it is capitalised, is the same player and keeps their name');
    r = await call ('POST', '/v1/session/email', { body: { email: `tries.${stamp}@example.org` } });
    const tries = r.data;
    for (let i = 0; i < 5; ++i) await call ('POST', '/v1/session', { body: { emailRequest: tries.request, emailCode: tries.devCode === '999999' ? '111111' : '999999' } });
    r = await call ('POST', '/v1/session', { body: { emailRequest: tries.request, emailCode: tries.devCode } });
    ok (r.status === 401, 'five wrong codes spend the request, even for the right one after');
    r = await call ('POST', '/v1/session', { body: { emailRequest: tries.request.slice (0, -1) + 'x', emailCode: '123456' } });
    ok (r.status === 401, 'a request that never was is refused');
    const many = `many.${stamp}@example.org`;
    let last;
    for (let i = 0; i < 4; ++i) last = await call ('POST', '/v1/session/email', { body: { email: many } });
    ok (last.status === 429 && last.data.error, 'a fourth code for one address within the quarter hour is refused');
    r = await call ('POST', '/v1/recipes', { token: carol.token, body: { kind: 'plugins', name: `Mail ${stamp}.vst3`, settings: { hide_wine: 'on' } } });
    ok (r.status === 201, 'a player signed in by email shares like anyone');
    await call ('DELETE', `/v1/recipes/${r.data.id}`, { token: carol.token });
  }
  else console.log ('  (the code checks need DEV_FAKE_MAIL=1: skipped)');
}
else console.log ('  (signing in by email is not set up here: skipped)');

// --- StageRig's update check and the count of players ----------------------------------
{
  const machine = (stamp.toString (16) + '0'.repeat (32)).slice (0, 32);
  r = await call ('GET', `/v1/latest?v=0.1.114&id=${machine}&os=linux&distro=ubuntu`);
  ok (r.status === 200 && /^[0-9]/.test (r.data.version || '') && /^https:\/\/github\.com\//.test (r.data.url || ''), 'the update check answers with the newest version and where to get it');
  await call ('GET', `/v1/latest?v=0.1.115&id=${machine}&os=linux&distro=ubuntu&packs=pianos,orchestra,Bad!,pianos`);
  r = await call ('GET', '/v1/latest?v=0.1.114&id=not-a-number&distro=x');
  ok (r.status === 200 && r.data.version, 'a check that is not what StageRig sends is answered, and not counted');
  r = await call ('GET', '/v1/latest');
  ok (r.status === 200 && r.data.version, 'and so is one that sends nothing');
  r = await call ('GET', '/v1/admin/players', { token: bob.token });
  ok (r.status === 403, 'only admins see how many play');
  const admin = await signIn ('admin-1', 'Keeper');
  if (admin.admin) {
    r = await call ('GET', '/v1/admin/players', { token: admin.token });
    const ubuntu = r.data.distros?.find ((d) => d.name === 'ubuntu');
    ok (r.status === 200 && r.data.today >= 1 && r.data.month >= r.data.today && ubuntu && ubuntu.n >= 1, 'an admin sees the players, today and over the month, by distribution');
    ok (r.data.versions?.some ((v) => v.name === '0.1.115') && !r.data.versions?.some ((v) => v.name === 'x'), 'a computer checking twice in a day counts once, at its newest version');
    const pack = (name) => r.data.packs?.by?.find ((p) => p.name === name)?.n || 0;
    ok (r.data.packs?.told >= 1 && pack ('pianos') >= 1 && pack ('orchestra') >= 1 && !pack ('Bad!'), 'the packs a computer has are counted, once each, and nothing that is not a pack id');
  }

  // VST Environment's count: the same table, apart by app
  r = await call ('GET', `/v1/checkin?app=vstenv&v=0.1.202&id=${machine}&distro=fedora`);
  ok (r.status === 200 && r.data.counted === true, 'VST Environment checks in');
  if (r.data.version) ok (/^[0-9]/.test (r.data.version) && /^https:\/\/github\.com\/dguedry\/vstenv\//.test (r.data.url || ''), 'and is told its newest version and where it is');
  else console.log ('  (VST Environment\'s latest.json is not published yet: the newest version is not checked)');
  r = await call ('GET', `/v1/checkin?app=vstenv&v=0.1.202&id=nope&distro=fedora`);
  ok (r.status === 200 && r.data.counted === false, 'a VST Environment check-in that is not what it sends is answered, and not counted');
  r = await call ('GET', `/v1/checkin?app=stagerig&v=0.1.202&id=${machine}&distro=fedora`);
  ok (r.status === 400, 'StageRig counts only through its update check');
  r = await call ('GET', `/v1/checkin?app=other&v=1&id=${machine}`);
  ok (r.status === 400, 'an unknown app is refused');
  if (admin.admin) {
    r = await call ('GET', '/v1/admin/players?app=vstenv', { token: admin.token });
    ok (r.status === 200 && r.data.app === 'vstenv' && r.data.today >= 1 && r.data.distros?.some ((d) => d.name === 'fedora')
        && !r.data.distros?.some ((d) => d.name === 'ubuntu'), 'an admin sees VST Environment\'s installs apart from StageRig\'s');
    r = await call ('GET', '/v1/admin/players', { token: admin.token });
    ok (r.status === 200 && r.data.app === 'stagerig' && !r.data.distros?.some ((d) => d.name === 'fedora'), 'StageRig\'s count leaves VST Environment out');
  }

  // StageRig OS's count: the same table again, and it cannot rate plugins
  r = await call ('GET', `/v1/checkin?app=stagerig-os&v=0.4.7&id=${machine}&distro=debian`);
  ok (r.status === 200 && r.data.counted === true, 'StageRig OS checks in');
  ok (/^[0-9]/.test (r.data.version || '') && /^https:\/\/github\.com\/dguedry\/stagerig-os\//.test (r.data.url || ''), 'and is told its newest version and where it is');
  r = await call ('POST', '/v1/ratings', { body: { app: 'stagerig-os', id: machine, v: '0.4.7', format: 'VST3', name: 'Test Synth', stars: 5 } });
  ok (r.status === 400, 'StageRig OS does not rate plugins');
  if (admin.admin) {
    r = await call ('GET', '/v1/admin/players?app=stagerig-os', { token: admin.token });
    ok (r.status === 200 && r.data.app === 'stagerig-os' && r.data.today >= 1 && r.data.distros?.some ((d) => d.name === 'debian')
        && !r.data.distros?.some ((d) => d.name === 'fedora'), 'an admin sees StageRig OS\'s installs apart from the others');
    r = await call ('GET', '/v1/admin/players?app=vstenv', { token: admin.token });
    ok (r.status === 200 && !r.data.distros?.some ((d) => d.name === 'debian'), 'VST Environment\'s count leaves StageRig OS out');
  }

  // VST Environment's compatibility report
  const plugin = 'Test Synth ' + stamp;
  const report = (id, status, extra = []) => call ('POST', '/v1/compat', { body: { id, v: '0.1.203', distro: 'fedora',
    plugins: [{ name: plugin, format: 'VST3', vendor: 'Test Maker', version: '1.2.3', status }, ...extra] } });
  const stranger = (stamp.toString (16) + 'f'.repeat (32)).slice (0, 32).replace (/^./, 'e');
  r = await report (stranger, 'loads');
  ok (r.status === 403, 'a computer that never checked in cannot report');
  r = await report (machine, 'loads', [{ name: 'Bell\u0007 Tree', format: 'VST3', status: 'loads' }, { name: 'C:\\Users\\me\\x.dll', format: 'VST2', status: 'loads' }, { name: 'X', format: 'AU', status: 'loads' }, { name: 'Store ' + stamp, format: 'App', vendor: 'Test Maker', status: 'opens' }, { name: 'Fails ' + stamp, format: 'VST3', status: 'fails' }, { name: 'Wrong ' + stamp, format: 'App', status: 'loads' }, { name: 'Wrong ' + stamp, format: 'VST3', status: 'opens' },
                                       { name: plugin, format: 'VST3', status: 'fails' }, { name: 'Y', format: 'VST2', status: 'maybe' }]);
  ok (r.status === 200 && r.data.kept === 4, 'a report keeps its plugins and apps; a path, an unknown format or status and a repeat are dropped');
  r = await report (machine, 'fails');
  ok (r.status === 200 && r.data.already === true, 'a second report within minutes changes nothing');
  r = await call ('GET', '/v1/compat');
  ok (r.status === 200 && r.data.min === 1 && r.data.plugins.some ((p) => p.name === plugin), 'the public list shows a plugin one computer reports');
  ok (!r.data.plugins.some ((p) => p.name === 'Fails ' + stamp), 'a plugin that only failed, on one computer, waits for a second');
  r = await call ('POST', '/v1/compat', { body: { id: machine, v: 'x', plugins: [] } });
  ok (r.status === 400, 'a report that is not what VST Environment sends is refused');
  if (admin.admin) {
    r = await call ('GET', '/v1/admin/compat', { token: admin.token });
    const mine = r.data.plugins?.find ((p) => p.name === plugin);
    ok (r.status === 200 && mine && mine.installs === 1 && mine.loads === 1 && mine.vendor === 'Test Maker' && mine.version === '1.2.3',
        'an admin sees every reported plugin, with its maker and version');
    ok (r.data.plugins?.some ((p) => p.name === 'Bell Tree') && !r.data.plugins?.some ((p) => /Users/.test (p.name)), 'a control character is cleaned from a name, and a path is never kept');
    ok (r.data.plugins?.some ((p) => p.name === 'Store ' + stamp && p.format === 'App' && p.loads === 1)
        && !r.data.plugins?.some ((p) => p.name === 'Wrong ' + stamp), 'a store app that opens counts as working; an app cannot load, nor a plugin open');
    r = await call ('GET', '/v1/admin/compat', { token: bob.token });
    ok (r.status === 403, 'only admins see the unfiltered report');
  }

  // What people say, with no sign-in
  const vote = (id, body) => call ('POST', '/v1/compat/vote', { body: { id, v: '0.1.300', distro: 'fedora', format: 'VST3', name: plugin, ...body } });
  r = await vote (stranger, { verdict: 'works' });
  ok (r.status === 403, 'a computer that never checked in cannot vote');
  r = await vote (machine, { verdict: 'maybe' });
  ok (r.status === 400, 'a vote is works, broken or none');
  r = await vote (machine, { verdict: 'broken', problem: 'bored' });
  ok (r.status === 400, 'a problem comes from the list');
  r = await vote (machine, { verdict: 'broken', problem: 'crash', v: '0.1.206' });
  ok (r.status === 409 && /0\.1\.300 is out\. Update first/.test (r.data.error || ''), '"does not work" from an older version: update first');
  r = await vote (machine, { verdict: 'works', v: '0.1.206' });
  ok (r.status === 200, '"works" from an older version still counts');
  r = await vote (machine, { verdict: 'broken', problem: 'other', note: 'Crackles at C:\\Users\\me 64 samples' });
  ok (r.status === 200, 'a computer says a plugin is broken, in its own words');
  r = await vote (machine, { verdict: 'works', name: plugin.toUpperCase() });
  ok (r.status === 200, 'and changes its mind (the name in any case)');
  const other = (stamp.toString (16) + 'c'.repeat (32)).slice (0, 32);
  await call ('GET', `/v1/checkin?app=vstenv&v=0.1.206&id=${other}&distro=arch`);
  r = await vote (other, { verdict: 'broken', problem: 'licence', vendor: 'Test Maker', version: '1.2.4' });
  ok (r.status === 200, 'another computer says the licence fails, without having shared a report');
  r = await call ('GET', '/v1/compat');
  ok (r.status === 200 && r.data.plugins.some ((p) => p.name.toLowerCase() === plugin.toLowerCase()), 'it stays on the public list with a second computer');
  if (admin.admin) {
    r = await call ('GET', '/v1/admin/compat', { token: admin.token });
    const mine = r.data.plugins?.find ((p) => p.name.toLowerCase() === plugin.toLowerCase() && p.format === 'VST3');
    ok (mine && mine.computers === 2 && mine.installs === 1 && mine.works === 1 && mine.broken === 1 && mine.problems.licence === 1,
        'one vote per computer: the changed vote replaces the first, and a computer that reports and votes counts once');
    ok (mine && mine.version === '1.2.4' && mine.notes.length === 0, 'the newest version is shown; a note goes with "something else" only, and only while that is the vote');
  }
  r = await vote (other, { verdict: 'none' });
  ok (r.status === 200, 'a vote can be taken back');
  r = await call ('POST', '/v1/compat/vote', { body: { id: other, v: '0.1.206', distro: 'arch', format: 'VST3', name: 'C:\\x\\y.vst3', verdict: 'works' } });
  ok (r.status === 400, 'a path is not a plugin name');

  // Stars for a plugin, from either app, no sign-in
  const rate = (app, id, body) => call ('POST', '/v1/ratings', { body: { app, id, v: '0.1.210', format: 'VST3', name: plugin, ...body } });
  r = await rate ('vstenv', stranger, { stars: 4 });
  ok (r.status === 403, 'a computer that never checked in cannot rate');
  r = await rate ('vstenv', machine, { stars: 6 });
  ok (r.status === 400, 'stars are 1 to 5');
  r = await rate ('vstenv', machine, { stars: 4, format: 'AU' });
  ok (r.status === 400, 'a format StageRig or VST Environment plays');
  r = await rate ('vstenv', machine, { stars: 5 });
  ok (r.status === 200 && r.data.ratings === 1 && r.data.stars === 5, 'a computer rates a plugin and hears the average back');
  r = await rate ('vstenv', machine, { stars: 3, name: plugin.toUpperCase() });
  ok (r.status === 200 && r.data.ratings === 1 && r.data.stars === 3, 'and changes it: one rating per computer, the name in any case');
  r = await rate ('vstenv', other, { stars: 4, vendor: 'Test Maker' });
  ok (r.status === 200 && r.data.ratings === 2 && r.data.stars === 3.5, 'another computer: the average of the two');
  const rig = (stamp.toString (16) + 'd'.repeat (32)).slice (0, 32);
  r = await rate ('stagerig', rig, { stars: 2 });
  ok (r.status === 403, 'StageRig too: only once it has checked in');
  await call ('GET', `/v1/latest?v=0.1.210&id=${rig}&distro=ubuntu`);
  r = await rate ('stagerig', rig, { stars: 2 });
  ok (r.status === 200 && r.data.ratings === 3 && r.data.stars === 3, 'a StageRig computer rates the same plugin, counted with the rest');
  r = await call ('GET', '/v1/ratings');
  const rated = r.data?.ratings?.find ((x) => x.name.toLowerCase() === plugin.toLowerCase() && x.format === 'VST3');
  ok (r.status === 200 && rated && rated.stars === 3 && rated.ratings === 3 && rated.vendor === 'Test Maker', 'everyone reads the averages');
  ok (!JSON.stringify (r.data).includes (machine) && !JSON.stringify (r.data).includes (rig), 'and never who gave them');
  r = await call ('GET', '/v1/compat');
  const listed = r.data.plugins.find ((x) => x.name.toLowerCase() === plugin.toLowerCase() && x.format === 'VST3');
  ok (!listed || (listed.stars === 3 && listed.ratings === 3), 'the Works page has the stars beside the votes');
  r = await call ('GET', '/v1/admin/ratings');
  ok (r.status === 401 || r.status === 403, 'only admins see the ratings in detail');
  if (admin.admin) {
    r = await call ('GET', '/v1/admin/ratings', { token: admin.token });
    const row = r.data.plugins?.find ((x) => x.name.toLowerCase() === plugin.toLowerCase() && x.format === 'VST3');
    ok (r.status === 200 && row && row.ratings === 3 && row.stagerig === 1 && row.vstenv === 2 && r.data.spread.length === 5
        && r.data.recent.some ((x) => x.name.toLowerCase() === plugin.toLowerCase()), 'an admin sees every rated plugin, by app, and the newest ratings');
    ok (!JSON.stringify (r.data).includes (machine) && !('install' in (r.data.recent[0] || {})), 'and no computer behind any of them');
  }
  r = await rate ('stagerig', rig, { stars: 0 });
  ok (r.status === 200 && r.data.ratings === 2 && r.data.stars === 3.5, 'a rating can be taken back');
  await rate ('vstenv', machine, { stars: 0 });
  await rate ('vstenv', other, { stars: 0 });
  if (admin.admin) {
    await vote (machine, { verdict: 'broken', problem: 'other', note: 'Crackles at C:\\Users\\me 64 samples' });
    r = await call ('GET', '/v1/admin/compat', { token: admin.token });
    const mine = r.data.plugins?.find ((p) => p.name.toLowerCase() === plugin.toLowerCase() && p.format === 'VST3');
    ok (mine && mine.notes.length === 1 && !/[\\/]/.test (mine.notes[0]) && mine.broken === 1 && mine.works === 0, 'admins read the sentence, with no path in it');
    r = await call ('GET', '/v1/compat');
    ok (!JSON.stringify (r.data).includes ('Crackles'), 'the public list never has the sentences');
  }

  // fixes.json (wrangler dev --var 'DEV_VSTENV_FIXES:{"fixes":[{"names":["Fix Test Synth"],"status":"fixed","fixed_in":"0.1.300","note":"n","issue":7},{"names":["Known Test Synth"],"formats":["VST2"],"status":"known","note":"k"}]}')
  if (admin.admin) {
    // an answer from before the fix (sent when that version was the newest; older ones are refused now)
    await call ('POST', '/v1/compat/vote', { body: { id: machine, v: '0.1.300', distro: 'fedora', format: 'VST3', name: 'Fix Test Synth', verdict: 'broken', problem: 'display' } });
    const { execSync } = await import ('node:child_process');
    execSync ("npx wrangler d1 execute stagerig-library --local --command \"UPDATE compat_votes SET appVersion = '0.1.206' WHERE name = 'Fix Test Synth' AND problem = 'display'\"", { stdio: 'ignore' });
    await call ('POST', '/v1/compat/vote', { body: { id: other, v: '0.1.300', distro: 'arch', format: 'VST3', name: 'Fix Test Synth', verdict: 'broken', problem: 'crash' } });
    await call ('POST', '/v1/compat/vote', { body: { id: other, v: '0.1.300', distro: 'arch', format: 'VST2', name: 'Known Test Synth', verdict: 'works' } });
    r = await call ('GET', '/v1/admin/compat', { token: admin.token });
    const fixed = r.data.plugins?.find ((p) => p.name === 'Fix Test Synth'), known = r.data.plugins?.find ((p) => p.name === 'Known Test Synth');
    if (!fixed?.fix) console.log ('  (skipped: start wrangler dev with DEV_VSTENV_FIXES for the fixes checks)');
    else {
      ok (fixed.fix.status === 'fixed' && fixed.fix.version === '0.1.300' && fixed.fix.note === 'n' && fixed.fix.issue === 7, 'a plugin carries its fix from fixes.json');
      ok (fixed.brokenBefore >= 1 && fixed.broken >= 1 && fixed.problems.crash >= 1 && !fixed.problems.display,
          '"does not work" from before the fix counts apart; from the fixed version it still counts');
      ok (known?.fix?.status === 'known' && known.fix.note === 'k', 'a known problem is shown for its format');
      const saidOf = async () => (await call ('GET', '/v1/admin/compat/said', { token: admin.token })).data;
      let said = await saidOf();
      const mine = (d) => d.said.filter ((x) => x.name === 'Fix Test Synth');
      ok (mine (said).some ((x) => x.fix?.state === 'unconfirmed' && x.fix.version === '0.1.300') && mine (said).some ((x) => x.fix?.state === 'again'),
          'an admin sees which answers predate a fix, and which were given on the fixed version');
      await call ('POST', '/v1/compat/vote', { body: { id: other, v: '0.1.300', distro: 'arch', format: 'VST3', name: 'Fix Test Synth', verdict: 'works' } });
      said = await saidOf();
      ok (!mine (said).some ((x) => x.fix?.state === 'unconfirmed') && said.confirmed >= 1, 'once someone on the fixed version says it works, the older answers leave the list');
      await call ('POST', '/v1/compat/vote', { body: { id: other, v: '0.1.300', distro: 'arch', format: 'VST3', name: 'Fix Test Synth', verdict: 'broken', problem: 'crash' } });
    }
  }

  // PowerShell scripts the app did not understand
  {
    const send = (id, scripts) => call ('POST', '/v1/scripts', { body: { id, v: '0.1.272', distro: 'fedora', scripts } });
    const text = 'Get-Service x' + stamp + '\n\tSet-Service y\u0007';
    r = await send (machine, [{ app: 'Vendor Hub.exe', text, count: 3 }, { app: 'C:\\x\\y.exe', text: 'z'.repeat (9000) }, { app: 'a.exe' }]);
    ok (r.status === 200 && r.data.kept === 2, 'scripts are kept; one without text is not');
    await send (machine, [{ app: 'Vendor Hub.exe', text, count: 4 }]);
    r = await send (other, [{ app: 'vendor hub.exe', text, count: 1 }]);
    ok (r.status === 200, 'another computer sends the same one');
    r = await send ('f'.repeat (32), [{ app: 'a.exe', text: 'x' }]);
    ok (r.status === 403, 'a computer that never checked in cannot send');
    r = await send (machine, []);
    ok (r.status === 400, 'an empty list is refused');
    r = await call ('GET', '/v1/admin/scripts');
    ok (r.status === 401 || r.status === 403, 'the scripts are not public');
    if (admin.admin) {
      r = await call ('GET', '/v1/admin/scripts', { token: admin.token });
      const s = r.data.scripts?.find ((x) => x.text.includes ('x' + stamp));
      ok (s && s.computers === 2 && s.runs === 5 && s.text.includes ('\n\tSet') && !s.text.includes ('\u0007') && !('install' in s), 'an admin reads each once, with how many computers sent it');
      ok (r.data.scripts.every ((x) => x.text.length <= 8000 && !x.app.includes ('\\')), 'a long one is cut and a path is not a name');
    }
  }

  // The log with a "crashes" answer
  {
    const say = (body) => call ('POST', '/v1/compat/vote', { body: { id: machine, v: '0.1.300', distro: 'fedora', format: 'VST3', name: 'Log Test Synth', verdict: 'broken', ...body } });
    r = await say ({ verdict: 'works', log: 'must not be kept' });
    ok (r.status === 200 && !r.data.logged, 'a log is never kept with "works"');
    r = await say ({ problem: 'other', note: 'never opens', log: 'kept' });
    ok (r.status === 200 && r.data.logged === true, 'a log may come with any "does not work" answer');
    r = await say ({ problem: 'crash', log: 'x'.repeat (70000) + ' the end\u0007' });
    ok (r.status === 200 && r.data.logged === true, 'a log sent with "crashes" is kept');
    r = await call ('GET', '/v1/admin/compat/logs');
    ok (r.status === 401 || r.status === 403, 'the logs are not public');
    if (admin.admin) {
      r = await call ('GET', '/v1/admin/compat/logs', { token: admin.token });
      ok (r.data.plugins?.some ((p) => p.name === 'Log Test Synth' && p.logs >= 1), 'an admin sees which plugins have logs');
      r = await call ('GET', '/v1/admin/compat/logs?format=VST3&name=log%20test%20synth', { token: admin.token });
      const got = r.data.logs?.[0]?.log || '';
      ok (got.length === 64000 && got.endsWith (' the end '), 'and reads one: its end, with control characters taken out');
      r = await call ('GET', '/v1/admin/compat/said');
      ok (r.status === 401 || r.status === 403, 'what people said is not public');
      r = await call ('GET', '/v1/admin/compat/said', { token: admin.token });
      const line = r.data.said?.find ((x) => x.name === 'Log Test Synth');
      ok (line && line.problem === 'crash' && line.log === true && !('install' in line) && !('email' in line), 'an admin reads each "does not work" answer, with no computer id or address');
      await say ({ problem: 'crash' });
      r = await call ('GET', '/v1/admin/compat/logs?format=VST3&name=Log%20Test%20Synth', { token: admin.token });
      ok (r.data.logs?.length === 0, 'answering again without the log forgets it');
    }
  }

  // The log the app sends on its own
  {
    const send = (body, id = machine) => call ('POST', '/v1/compat/log', { body: { id, v: '0.1.300', distro: 'fedora', format: 'App', name: 'Auto Test ' + stamp, what: 'closed without opening a window', log: 'first', ...body } });
    r = await send ({}); ok (r.status === 200, 'an automatic log is taken');
    r = await send ({ log: 'x'.repeat (70000) + ' the end\u0007' }); ok (r.status === 200, 'a second one replaces it');
    r = await send ({ log: ' ' }); ok (r.status === 400, 'an empty one is refused');
    r = await send ({ v: '0.1.276' }); ok (r.status === 400 && /Update first/.test (r.data.error || ''), 'not from an older version: it is updated first');
    r = await send ({ name: 'C:\\x\\y.exe' }); ok (r.status === 400, 'a path is not a name');
    r = await send ({}, 'f'.repeat (32)); ok (r.status === 403, 'a computer that never checked in is refused');
    r = await call ('GET', '/v1/compat');
    ok (!r.data.plugins.some ((x) => x.name === 'Auto Test ' + stamp), 'it is not on the public list');
    r = await call ('GET', '/v1/admin/autologs'); ok (r.status === 401 || r.status === 403, 'the automatic logs are not public');
    if (admin.admin) {
      r = await call ('GET', '/v1/admin/autologs', { token: admin.token });
      const line = r.data.items?.find ((x) => x.name === 'Auto Test ' + stamp);
      ok (line && line.computers === 1 && line.what === 'closed without opening a window' && !('install' in line), 'an admin sees what failed, with no computer id');
      r = await call ('GET', '/v1/admin/autologs?format=APP&name=' + encodeURIComponent ('auto test ' + stamp), { token: admin.token });
      ok (r.data.logs?.length === 1 && r.data.logs[0].log.length === 64000 && r.data.logs[0].log.endsWith (' the end '), 'and reads the newest, its end');
      r = await call ('GET', '/v1/admin/compat/said', { token: admin.token });
      ok (!r.data.said.some ((x) => x.name === 'Auto Test ' + stamp), 'it is not an answer');
    }
  }

  // A question about a report, asked by an admin and answered in the app
  {
    const written = (r) => (r.data.questions || []).filter ((q) => !q.fix);      // not the library's own "does it work now?"
    const name = 'Ask Test Synth ' + stamp, mine = { id: machine, v: '0.1.300' };
    const say = (extra) => call ('POST', '/v1/compat/vote', { body: { ...mine, distro: 'fedora', format: 'VST3', name, verdict: 'broken', problem: 'licence', note: 'It says: not activated', ...extra } });
    await say ({});
    r = await call ('POST', '/v1/admin/questions', { body: { from: 'said', ref: 1, format: 'VST3', name, question: 'x' } });
    ok (r.status === 401 || r.status === 403, 'only an admin asks');
    r = await call ('GET', '/v1/admin/questions'); ok (r.status === 401 || r.status === 403, 'the questions are not public');
    r = await call ('POST', '/v1/questions', { body: { id: 'f'.repeat (32), v: '0.1.300' } }); ok (r.status === 403, 'a computer that never checked in gets none');
    r = await call ('POST', '/v1/questions', { body: { id: 'x', v: '0.1.300' } }); ok (r.status === 400, 'nor does something that is not the app');
    if (admin.admin) {
      const line = async () => (await call ('GET', '/v1/admin/compat/said', { token: admin.token })).data.said.find ((x) => x.name === name);
      let x = await line();
      ok (x && x.note === 'It says: not activated' && x.asked === false, 'what they saw is kept for every kind of problem');
      const ask = (extra) => call ('POST', '/v1/admin/questions', { token: admin.token, body: { from: 'said', ref: x.ref, format: 'VST3', name, question: 'What does the message say?\r\nThe whole text helps.', ...extra } });
      r = await ask ({ question: '  ' }); ok (r.status === 400, 'an empty question is refused');
      r = await ask ({ name: 'Another' }); ok (r.status === 404, 'the row and the name must agree');
      r = await ask ({ from: 'admins' }); ok (r.status === 400, 'only about a report');
      r = await ask ({}); const qid = r.data.id; ok (r.status === 201 && /^[0-9a-f]{20}$/.test (qid || ''), 'an admin asks about a report');
      ok ((await line()).asked === true, 'and the report says so');
      r = await call ('GET', '/v1/admin/questions', { token: admin.token });
      let q = r.data.questions?.find ((y) => y.id === qid);
      ok (q && q.state === 'waiting' && !q.fetched && !('install' in q), 'it waits, with no computer id');
      r = await call ('POST', '/v1/questions', { body: mine });
      q = r.data.questions?.find ((y) => y.id === qid);
      ok (q && q.format === 'VST3' && q.name === name && q.question === 'What does the message say?\nThe whole text helps.', 'the app that reported it gets it');
      const other = 'b'.repeat (24) + String (stamp).padStart (8, '0');
      await call ('GET', '/v1/checkin?app=vstenv&v=0.1.300&distro=fedora&id=' + other);
      r = await call ('POST', '/v1/questions', { body: { ...mine, id: other } });
      ok (r.status === 200 && r.data.questions.length === 0, 'another computer does not');
      const answer = (extra, i = qid) => call ('POST', '/v1/questions/' + i, { body: { ...mine, answer: 'Error 28\nenable the adapters', ...extra } });
      r = await answer ({ id: other }); ok (r.status === 404, 'nor can it answer');
      r = await answer ({ answer: ' ' }); ok (r.status === 400, 'an empty answer is refused');
      r = await answer ({}); ok (r.status === 200, 'the answer goes back');
      r = await answer ({}); ok (r.status === 404, 'once');
      r = await call ('POST', '/v1/questions', { body: mine }); ok (!r.data.questions.some ((y) => y.id === qid), 'and it is not asked again');
      r = await call ('GET', '/v1/admin/questions', { token: admin.token });
      q = r.data.questions?.find ((y) => y.id === qid);
      ok (q && q.state === 'answered' && q.answer === 'Error 28\nenable the adapters' && q.fetched, 'the admin reads the answer');
      const second = (await ask ({})).data.id;
      r = await answer ({ declined: true, answer: 'ignored' }, second); ok (r.status === 200, 'a person may say no');
      r = await call ('GET', '/v1/admin/questions', { token: admin.token });
      ok (r.data.questions.find ((y) => y.id === second)?.answer === '', 'and then nothing they typed is kept');
      await ask ({}); await ask ({}); await ask ({}); r = await ask ({}); ok (r.status === 409, 'not more than three at a time');
      await say ({ verdict: 'works' });
      r = await call ('POST', '/v1/questions', { body: mine }); ok (written (r).length === 0, 'saying it works now drops what was still waiting');
      r = await call ('GET', '/v1/admin/autologs', { token: admin.token });
      const auto = r.data.items?.find ((y) => y.name === 'Auto Test ' + stamp);
      r = await call ('POST', '/v1/admin/questions', { token: admin.token, body: { from: 'auto', ref: auto?.ref, format: 'APP', name: auto?.name, question: 'What did you click?' } });
      ok (r.status === 201, 'a log the app sent can be asked about too');
      const third = r.data.id;
      r = await call ('POST', '/v1/questions', { body: mine }); ok (written (r)[0]?.format === 'App', 'with the app\'s own word for a program');
      await call ('DELETE', '/v1/admin/questions/' + third, { token: admin.token });
      r = await call ('POST', '/v1/questions', { body: mine }); ok (written (r).length === 0, 'an admin can take a question back');
    }
  }

  // "A fix is out: does it work now?", asked by itself (needs DEV_VSTENV_FIXES with Fix Test Synth fixed in 0.1.300, and --local d1)
  {
    const { execSync } = await import ('node:child_process');
    const sql = (q) => { try { execSync (`npx wrangler d1 execute stagerig-library --local --command "${q}"`, { stdio: 'ignore' }); return true; } catch { return false; } };
    const me = { id: 'd'.repeat (24) + String (stamp).padStart (8, '0'), v: '0.1.300' }, fix = 'Fix Test Synth';
    await call ('GET', '/v1/checkin?app=vstenv&v=0.1.300&distro=fedora&id=' + me.id);
    const say = (name) => call ('POST', '/v1/compat/vote', { body: { ...me, distro: 'fedora', format: 'VST3', name, verdict: 'broken', problem: 'crash', note: 'old note ' + stamp } });
    const mine = async (v = me.v) => (await call ('POST', '/v1/questions', { body: { ...me, v } })).data.questions || [];
    await say (fix);
    ok ((await mine()).length === 0, 'a report made with the fix in place is not asked about');
    const older = sql (`UPDATE compat_votes SET appVersion = '0.1.290' WHERE note = 'old note ${stamp}'`);
    let qs = older ? await mine ('0.1.299') : [];
    ok (qs.length === 0, 'nor is a computer that does not have the fix yet');
    if (older) qs = await mine();
    if (!older || (!qs.length && !(await call ('GET', '/v1/compat')).data.plugins?.some ((x) => x.name === fix && x.fix))) console.log ('  (skipped: start wrangler dev with DEV_VSTENV_FIXES for the questions about fixes)');
    else {
      ok (qs.length === 1 && qs[0].fix === '0.1.300' && qs[0].name === fix && qs[0].question.includes ('Does it work now?'), 'one that now has the fix is asked whether it works');
      ok ((await mine()).length === 1, 'once');
      const reply = (extra, q = qs[0]) => call ('POST', '/v1/questions/' + q.id, { body: { ...me, distro: 'fedora', ...extra } });
      r = await reply ({ works: false, answer: 'Still black ' + stamp, log: 'fresh log ' + stamp }); ok (r.status === 200, 'no is an answer');
      const admins = async (path) => (await call ('GET', path, { token: admin.token })).data;
      if (admin.admin) {
        const line = (await admins ('/v1/admin/compat/said')).said.find ((x) => x.note === 'Still black ' + stamp);
        ok (line && line.appVersion === '0.1.300' && line.problem === 'crash' && line.fix?.state === 'again', 'and the report says the fix did not hold');
        ok ((await admins ('/v1/admin/compat/logs?format=VST3&name=' + encodeURIComponent (fix))).logs.some ((l) => l.log.includes ('fresh log ' + stamp)), 'with a new log');
      }
      ok ((await mine()).length === 0, 'the same fix is not asked about twice');
      sql (`DELETE FROM compat_questions WHERE answer = 'Still black ${stamp}'`); sql (`UPDATE compat_votes SET appVersion = '0.1.290' WHERE note = 'Still black ${stamp}'`);
      qs = await mine(); r = qs[0] ? await reply ({ works: true }) : r;
      ok (qs.length === 1 && r.status === 200, 'yes needs no words');
      if (admin.admin) {
        ok (!(await admins ('/v1/admin/compat/said')).said.some ((x) => x.note === 'Still black ' + stamp), 'and the report is off the list');
        ok ((await admins ('/v1/admin/questions')).questions.some ((q) => q.works === 'yes' && q.fix === '0.1.300'), 'the admin sees the yes');
      }
      // the daily mail (DEV_FAKE_MAIL and DIGEST_TO)
      const day = 86400000, noon = (n) => new Date (Math.floor (Date.now() / day) * day + n * day + 12.5 * 3600000).toISOString();
      const digest = async (n, morning = false) => (await call ('POST', '/v1/dev/digest', { body: { at: morning ? noon (n).replace ('T12', 'T06') : noon (n) } }));
      sql ("DELETE FROM library_state WHERE key = 'digest_until'");
      let d = await digest (1, true);
      if (d.status === 404 || d.data.why === 'no mail is set up') console.log ('  (skipped: start wrangler dev with DEV_FAKE_MAIL and DIGEST_TO for the daily mail)');
      else {
        ok (d.data.sent === false, 'no daily mail in the night');
        d = (await digest (1)).data;
        ok (d.sent && d.text.includes (`${fix} (VST3): works now`) && d.text.includes ('Said not to work') && !d.text.includes (me.id), 'the daily mail says what came in, and nothing about whose it is');
        ok ((await digest (1)).data.why === 'sent today', 'one a day');
        ok ((await digest (9)).data.why === 'nothing new', 'and none when nothing is new');
        sql ("DELETE FROM library_state WHERE key = 'digest_until'");
      }
      await call ('POST', '/v1/compat/vote', { body: { ...me, distro: 'fedora', format: 'VST3', name: fix, verdict: 'none' } });      // the next run counts votes for it
    }
  }

  // "Email me when it's fixed" (needs DEV_FAKE_MAIL, and DEV_VSTENV_FIXES as above with --var DEV_LATEST_VSTENV:0.1.300)
  {
    const broken = (name, extra) => call ('POST', '/v1/compat/vote', { body: { id: machine, v: '0.1.300', distro: 'fedora', format: 'VST3', name, verdict: 'broken', problem: 'crash', ...extra } });
    r = await broken ('Notify Test Synth', { email: 'not an address' });
    ok (r.status === 400, 'an address that is not one is refused');
    r = await broken ('Notify Test Synth', { email: 'Someone@Example.org' });
    ok (r.status === 200 && r.data.notify === true, 'an address beside "does not work" is kept');
    r = await call ('POST', '/v1/compat/vote', { body: { id: machine, v: '0.1.206', distro: 'fedora', format: 'VST3', name: 'Notify Test Synth 2', verdict: 'works', email: 'someone@example.org' } });
    ok (r.status === 200 && r.data.notify === false, 'an address beside "works" is not kept');
    r = await broken ('Fix Test Synth', { email: 'someone@example.org' });
    ok (r.status === 200 && r.data.notify === true, 'asking about a plugin that already has a fix is kept too');
    let run = await call ('POST', '/v1/dev/notify-fixed');
    if (run.status === 404) console.log ('  (skipped: start wrangler dev with DEV_FAKE_MAIL for the fix-mail checks)');
    else {
      ok (run.data.sent.length === 0 && run.data.kept >= 2, 'no mail for a plugin with no fix, nor for the fix that was already known when they asked');
      let forgot = false;
      try {
        const { execSync } = await import ('node:child_process');
        execSync ("npx wrangler d1 execute stagerig-library --local --command \"UPDATE compat_notify SET known_fix = '' WHERE name = 'Fix Test Synth'\"", { stdio: 'ignore' });
        forgot = true;
      } catch {}
      if (!forgot) console.log ('  (skipped: could not edit the local database for the sent-mail check)');
      else {
        run = await call ('POST', '/v1/dev/notify-fixed');
        const sent = run.data.sent.find ((m) => m.name === 'Fix Test Synth');
        if (!sent) console.log ('  (skipped: start wrangler dev with DEV_VSTENV_FIXES and DEV_LATEST_VSTENV:0.1.300 for the sent-mail check)');
        else {
          ok (sent.version === '0.1.300' && run.data.sent.length === 1, 'a fix newer than what was known is mailed, once, for that plugin only');
          run = await call ('POST', '/v1/dev/notify-fixed');
          ok (run.data.sent.length === 0, 'and the address is gone after the mail');
        }
      }
      await broken ('Notify Test Synth', {});
      run = await call ('POST', '/v1/dev/notify-fixed');
      ok (run.data.kept === 0, 'answering again without an address forgets it');
    }
  }
}

// --- the rest ----------------------------------------------------------------------
r = await call ('GET', '/v1/nothing');
ok (r.status === 404 && r.data.error, 'an unknown call is 404 with a sentence');
const pre = await fetch (BASE + '/v1/sounds', { method: 'OPTIONS', headers: { Origin: 'https://stagerig.org' } });
ok (pre.status === 204 && pre.headers.get ('Access-Control-Allow-Origin') === 'https://stagerig.org', 'the page\'s origin is allowed');
const other = await fetch (BASE + '/v1/sounds', { headers: { Origin: 'https://evil.example' } });
ok (!other.headers.get ('Access-Control-Allow-Origin'), 'other origins are not');

console.log (`${passed} passed, ${failed} failed`);
process.exit (failed ? 1 : 0);
