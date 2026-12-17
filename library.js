// The community library page. It talks to the library's Worker over the API
// in library/SCHEMA.md and to nothing else: plain fetch, no framework. The
// one outside script is Google's sign-in button.

import { makeZip, openZip } from './songfile.js?v=1';

// ---- Where the library is -----------------------------------------------------------

// The Worker's address. Opened from localhost or 127.0.0.1, or with ?dev in
// the address, the page talks to `wrangler dev` instead (library/README.md).
const DEV = new URLSearchParams(location.search).has('dev')
  || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
const API = DEV ? 'http://127.0.0.1:8787/v1' : 'https://library.stagerig.org/v1';

// The Google OAuth Web client the sign-in button belongs to (library/README.md,
// "Going live"). Not a secret. While it is still the placeholder the page
// browses and downloads but does not offer a sign-in.
const GOOGLE_CLIENT_ID = '675919577227-urf626t9siet2vsrdh72evqjvfcmog0v.apps.googleusercontent.com';
const GOOGLE_READY = GOOGLE_CLIENT_ID !== 'YOUR_WEB_CLIENT_ID';

// The session, kept in the browser so a player stays signed in between visits.
const SESSION_KEY = 'stagerig-library-session';

// ---- What a sound is --------------------------------------------------------------------

// StageRig's twelve kinds, in its order.
const KINDS = ['Pianos & Keys', 'Organs', 'Guitars', 'Bass', 'Strings', 'Woodwinds',
               'Brass', 'Mallets & Bells', 'Drums & Percussion', 'Synths', 'Voices', 'Other'];
// A set of effects kept as it was set (a .stagerig-effects file) is shared beside the sounds; each entry says its `what`.
const EFFECT_KINDS = ['EQ and tone', 'Dynamics', 'Reverb and delay', 'Chorus and movement', 'Guitar and bass', 'Vocal', 'Other'];
const isEffects = (s) => !!s && s.what === 'effects';
// A song (a .stagerig-song file): its sounds, parts, tempo, key and charts.
const SONG_KINDS = ['Pop', 'Rock', 'Soul and funk', 'Blues', 'Jazz', 'Country and folk', 'Gospel and worship', 'Latin', 'Electronic', 'Classical', 'Stage and screen', 'Other'];
const isSong = (s) => !!s && s.what === 'song';
const whatOf = (s) => isSong(s) ? 'song' : isEffects(s) ? 'effects' : 'sound';
const kindsFor = (what) => what === 'song' ? SONG_KINDS : what === 'effects' ? EFFECT_KINDS : KINDS;
const oneOf = (what) => what === 'song' ? 'song' : what === 'effects' ? 'set of effects' : 'sound';
const EXTENSIONS = { sound: '.stagerig-sound', effects: '.stagerig-effects', song: '.stagerig-song' };
// StageRig's names for a song's key: MidiFx::noteNames and scaleModes
const NOTES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const SCALES = ['major', 'minor', 'harmonic minor', 'Dorian', 'Mixolydian', 'Lydian', 'Phrygian', 'major pentatonic', 'minor pentatonic', 'blues', 'whole tone', 'melodic minor', 'Locrian'];
const MAX_SONG = 4 * 1024 * 1024, MAX_SONG_FILE = 40 * 1024 * 1024;
// What a browser shows by itself; the rest (written music, Guitar Pro tabs) is for StageRig's stand
const opensHere = (name) => /\.(pdf|png|jpe?g|gif|webp|txt|cho|crd|chordpro|chopro)$/i.test(name);

const MAX_FILE = 1024 * 1024;       // a sound is a few KB; a megabyte is a plugin state gone wrong

// ---- State -------------------------------------------------------------------------------

let sounds = [];            // every sound this viewer may see, newest first
let session = null;         // { token, uid, name, admin, banned } or null
let banned = [];            // [{ uid, reason, createdAt }], admins only
let kindFilter = 'All';
let searchText = '';
let editing = null;         // the sound the share form is changing, or null when sharing a new one
let shareFile = null;       // { sound, plugins, text } parsed from the chosen file
let googleButtonDrawn = false;
let emailSignIn = false;    // whether the library offers a code by email (GET /signin)
let emailRequest = null;    // the request a code was mailed for, while the player reads their mail

// VST Environment's recipes share the page: one view or the other.
let view = 'sounds';        // 'sounds' | 'recipes'
let recipes = [];           // every recipe this viewer may see, newest first
let recipeKind = 'All';
let recipeTarget = '';      // the id a link pointed at (#recipe=<id>): shown first, outlined

const isAdmin = () => !!(session && session.admin);
const amBanned = () => !!(session && session.banned);

// ---- The page ----------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

// A small element builder, so nothing a player typed is ever parsed as HTML.
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}

function status(text, isError = false) {
  const s = $('status');
  s.textContent = text;
  s.classList.toggle('error', isError);
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(iso) {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
    : 'just now';
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// A file name a browser will save: the sound's name with the risky characters out.
function fileNameFor(sound) {
  const clean = sound.name.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'sound';
  return `${clean}${EXTENSIONS[whatOf(sound)]}`;
}

// ---- Talking to the library ----------------------------------------------------------------

// One call. Errors come back as { error: "a sentence for the player" }; that
// sentence is what gets thrown, so the page can show it as it is.
async function api(method, path, body) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session) headers['Authorization'] = `Bearer ${session.token}`;
  let r;
  try {
    r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (_) {
    throw new Error('Could not reach the library. Check your connection and try again.');
  }
  let data = null;
  try { data = await r.json(); } catch (_) { /* no body, or not JSON */ }
  if (!r.ok) {
    if (r.status === 401 && session) {
      // The session has run out, or was signed with an older secret: start over.
      setSession(null);
    }
    throw new Error((data && data.error) || `The library answered ${r.status} and said nothing more.`);
  }
  return data;
}

function loadSession() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    return s && typeof s.token === 'string' && s.uid ? s : null;
  } catch (_) {
    return null;
  }
}

function setSession(s) {
  session = s;
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch (_) { /* private windows and blocked storage: the sign-in lasts this visit */ }
  renderAccount();
}

// ---- Loading -------------------------------------------------------------------------------

// Fetches the list again. `message` is what to say once it is back (a thank
// you after a share, for instance); otherwise the status line clears.
async function loadSounds(message = '') {
  const here = () => view === 'sounds';           // the status line belongs to the view that is showing
  if (here()) status('Loading the sounds…');
  try {
    const data = await api('GET', '/sounds?what=everything');
    sounds = (data.sounds || []).slice();
    sounds.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    if (here()) status('');
  } catch (e) {
    sounds = [];
    if (here()) status(e.message, true);
  }
  render();
  if (message && here() && !$('status').classList.contains('error')) status(message);
}

// The reports, the counts and the rest of the admin's work are on admin.html.
// Here an admin only needs the banned list, for the cards' Ban sharer buttons.
async function loadAdminData() {
  if (!isAdmin()) return;
  try { banned = (await api('GET', '/admin/banned')).banned || []; }
  catch (e) { status(e.message, true); }
  render();
}

// ---- Rendering ------------------------------------------------------------------------------

function renderKinds() {
  const bar = $('kinds');
  bar.replaceChildren(...['All', 'Songs', ...KINDS, 'Effects'].map((kind) =>
    el('button', {
      type: 'button', role: 'tab', 'aria-selected': String(kind === kindFilter), text: kind,
      onclick: () => {
        kindFilter = kind;
        history.replaceState(null, '', kind === 'Songs' ? '#songs' : location.pathname + location.search);
        renderKinds(); render();
      },
    })));
}

function matches(sound) {
  // A kind's tab is that kind of sound; Effects is every set of effects (theirs have kinds of their own)
  if (kindFilter === 'Effects') { if (!isEffects(sound)) return false; }
  else if (kindFilter === 'Songs') { if (!isSong(sound)) return false; }
  else if (kindFilter !== 'All' && (isSong(sound) || isEffects(sound) || sound.kind !== kindFilter)) return false;
  if (!searchText) return true;
  const hay = [sound.name, sound.about, sound.uploaderName, sound.kind, isEffects(sound) ? 'effects' : '', isSong(sound) ? 'song' : '', sound.artist,
               ...((sound.song && sound.song.keyboards) || []).flatMap((k) => k.sounds || []),
               ...(sound.plugins || []).flatMap((p) => [p.name, p.maker])]
    .join(' ').toLowerCase();
  return searchText.split(/\s+/).every((word) => hay.includes(word));
}

function render() {
  const list = $('sounds');
  const shown = sounds.filter(matches);
  list.replaceChildren(...shown.map(card));
  if (view !== 'sounds') { renderRecipes(); return; }
  if (!$('status').classList.contains('error')) {
    if (sounds.length === 0) status('Nothing here yet. Sign in to share the first sound.');
    else if (shown.length === 0 && kindFilter === 'Songs' && !searchText) status('No songs yet. Sign in to share the first one.');
    else if (shown.length === 0) status('Nothing matches. Try another word, or another kind.');
    else status(shown.length === sounds.length ? '' : `${shown.length} of ${sounds.length}`);
  }
}

// One thing a sound plays through. A sampled instrument names the library its
// recordings are in (they are never in the sound itself), linked to the page its
// sharer gave for getting it; StageRig Sounds' own packs need no link.
function needOf(p) {
  const title = [p.format, p.maker, p.bridged && 'a Windows plugin: on Linux, through VST Environment (vstenv)'].filter(Boolean).join(', ');
  const library = typeof p.library === 'string' ? p.library.trim() : '';
  if (p.format !== 'SFZ' || !library)
    return el('span', { class: 'one', text: p.bridged ? `${p.name} (Windows)` : p.name, title });
  const pack = /^StageRig /i.test(library);
  const source = !pack && typeof p.source === 'string' && /^https?:\/\//i.test(p.source) ? p.source : '';
  const from = source
    ? el('a', { href: source, target: '_blank', rel: 'noopener noreferrer nofollow', text: library })
    : el('span', { text: pack ? `${library} pack` : library });
  return el('span', { class: 'one', title: pack ? 'A sampled instrument in StageRig Sounds' : 'A sampled instrument: you need this sample library too. Its recordings are not part of the sound.' },
    `${p.name} (from `, from, ')');
}

// What a song is, before any of it is fetched: how it goes, who plays what, its charts.
function songLines(s) {
  const song = s.song || {};
  const facts = [];
  if (song.tempo) facts.push(`${Math.round(song.tempo)} BPM`);
  if (Number.isInteger(song.key)) facts.push(`${NOTES[song.key] || '?'} ${SCALES[song.keyMode || 0] || ''}`.trim());
  const line = (label, ...what) => el('p', { class: 'needs' }, el('span', { class: 'label', text: label }), ...what);
  const ones = (names) => names.map((n) => el('span', { class: 'one', text: n }));
  const charts = s.charts || [];
  return [
    facts.length ? el('p', { class: 'facts' }, ...facts.map((f) => el('span', { text: f }))) : null,
    ...(song.keyboards || []).map((k) => line(k.name, ...ones(k.sounds && k.sounds.length ? k.sounds : ['a sound with no name']))),
    (song.parts || []).length ? line('Parts', ...ones(song.parts)) : null,
    charts.length ? line(charts.length === 1 ? 'Chart' : 'Charts', ...charts.map((c) => el('span', { class: 'one' },
      el('a', { href: `${API}/sounds/${encodeURIComponent(s.id)}/charts/${encodeURIComponent(c.id)}`, target: '_blank', rel: 'noopener',
                text: c.title || c.name, title: opensHere(c.name) ? `${c.name}: opens in a new tab` : `${c.name}: downloads, for StageRig or a music program` }),
      (s.mine || isAdmin()) && el('button', { class: 'linkish', type: 'button', text: 'take down', title: 'Takes this chart out of the library; the song stays', onclick: () => removeChart(s, c) })))) : null,
  ];
}

async function removeChart(s, c) {
  if (!window.confirm(`Take the chart "${c.title || c.name}" out of the library? The song stays, without it.`)) return;
  try {
    await api('DELETE', `/sounds/${encodeURIComponent(s.id)}/charts/${encodeURIComponent(c.id)}`);
    s.charts = s.charts.filter((x) => x.id !== c.id);
    render();
    status('The chart is gone. The song stays.');
  } catch (e) {
    status(e.message, true);
  }
}

function card(s) {
  const plugins = (s.plugins || []).filter((p) => p && p.name);

  const needs = plugins.length
    ? el('p', { class: 'needs' }, el('span', { class: 'label', text: isEffects(s) ? 'Its effects' : 'Plays through' }),
        ...plugins.map(needOf))
    : el('p', { class: 'needs' }, el('span', { class: 'label', text: 'Plays through' }),
        el('span', { class: 'one', text: 'nothing to install: StageRig’s own instruments' }));

  const meta = el('p', { class: 'meta' },
    'Shared by ', el('b', { text: s.uploaderName || 'a player' }),
    ` · ${formatDate(s.createdAt)}${s.updatedAt ? ` · updated ${formatDate(s.updatedAt)}` : ''} · ${formatSize((s.size || 0) + (s.charts || []).reduce((n, c) => n + c.size, 0))} · ${plural(s.downloads || 0, 'download')} · ${plural(s.stars || 0, 'star')}`);

  const starButton = el('button', {
    class: `button quiet small star${s.starred ? ' on' : ''}`, type: 'button',
    'aria-pressed': String(!!s.starred), title: s.starred ? 'Take your star back' : `Star this ${oneOf(whatOf(s))}`,
    text: `${s.starred ? '★' : '☆'} ${s.starred ? 'Starred' : 'Star'}`,
    onclick: (ev) => star(s, !s.starred, ev.currentTarget),
  });

  const actions = el('div', { class: 'sound-actions' },
    el('button', { class: 'button primary small', type: 'button', text: 'Download', onclick: (ev) => download(s, ev.currentTarget) }),
    starButton,
    el('button', { class: 'button quiet small notes-button', type: 'button', 'aria-expanded': String(openNotes.has(s.id)),
                   text: s.notes ? plural(s.notes, 'note') : 'Notes', title: `What players say about this ${oneOf(whatOf(s))}`, onclick: () => toggleNotes(s) }),
    el('button', { class: 'button quiet small', type: 'button', text: 'Report', onclick: () => report(s) }),
    s.mine && el('button', { class: 'button quiet small', type: 'button', text: 'Edit', onclick: () => openShare(s) }),
    (s.mine || isAdmin()) && el('button', { class: 'button quiet small danger', type: 'button', text: 'Remove', onclick: () => remove(s) }),
    isAdmin() && el('button', { class: 'button quiet small', type: 'button', text: s.hidden ? 'Unhide' : 'Hide', onclick: () => setHidden(s, !s.hidden) }),
    isAdmin() && !s.mine && s.uploaderUid && (banned.some((b) => b.uid === s.uploaderUid)
      ? el('button', { class: 'button quiet small', type: 'button', text: 'Unban sharer', onclick: () => unban(s.uploaderUid) })
      : el('button', { class: 'button quiet small danger', type: 'button', text: 'Ban sharer', onclick: () => ban(s.uploaderUid, s.uploaderName || 'this player') })));

  return el('li', { class: `sound${s.hidden ? ' is-hidden' : ''}`, 'data-id': s.id },
    el('div', { class: 'sound-head' }, el('h3', { text: s.name }), el('span', { class: 'pill', text: isEffects(s) ? `Effects: ${s.kind}` : isSong(s) ? `Song: ${s.kind}` : s.kind })),
    isSong(s) && s.artist && el('p', { class: 'artist', text: `by ${s.artist}` }),
    s.hidden && el('span', { class: 'flag', text: 'Hidden: only admins see this' }),
    s.about && el('p', { class: 'about', text: s.about }),
    ...(isSong(s) ? songLines(s) : []),
    needs, meta, actions,
    openNotes.has(s.id) && notesBlock(s));
}

// ---- Notes on a sound --------------------------------------------------------------------------
// Short, plain words under a sound: how it plays, what it wants. Anyone reads
// them; writing needs a sign-in. Whoever shared the sound may answer a note, once.

const openNotes = new Set();          // the sounds whose notes are showing
const notesOf = new Map();            // sound id -> { notes, canReply } once fetched

async function toggleNotes(s) {
  if (openNotes.has(s.id)) { openNotes.delete(s.id); render(); return; }
  openNotes.add(s.id);
  render();
  await fetchNotes(s);
}

async function fetchNotes(s) {
  try {
    const r = await api('GET', `/sounds/${encodeURIComponent(s.id)}/notes`);
    notesOf.set(s.id, r);
    s.notes = r.notes.reduce((n, x) => n + (x.reply ? 2 : 1), 0);
  } catch (e) {
    notesOf.set(s.id, { notes: [], canReply: false, error: e.message });
  }
  render();
}

function noteLine(s, n, isReply) {
  const mayRemove = n.mine || isAdmin();
  return el('div', { class: isReply ? 'note-reply' : 'note-words' },
    el('p', { class: 'note-who' }, el('b', { text: n.name || 'A player' }),
      isReply ? ', who shared it' : (n.bySharer ? ' (who shared it)' : ''), ` · ${formatDate(n.createdAt)}`,
      isAdmin() && n.uid && el('code', { text: ` ${n.uid}` })),
    el('p', { class: 'note-text', text: n.text }),
    el('div', { class: 'note-actions' },
      !isReply && !n.reply && !n.mine && notesOf.get(s.id)?.canReply && el('button', { class: 'linkish', type: 'button', text: 'Answer', onclick: () => writeNote(s, n) }),
      mayRemove && el('button', { class: 'linkish', type: 'button', text: 'Remove', onclick: () => removeNote(s, n) }),
      session && !n.mine && el('button', { class: 'linkish', type: 'button', text: 'Report', onclick: () => reportNote(n) }),
      isAdmin() && n.uid && !n.mine && el('button', { class: 'linkish', type: 'button', text: banned.some((b) => b.uid === n.uid) ? 'Unban writer' : 'Ban writer',
        onclick: () => (banned.some((b) => b.uid === n.uid) ? unban(n.uid) : ban(n.uid, n.name || 'this player')) })));
}

function notesBlock(s) {
  const got = notesOf.get(s.id);
  if (!got) return el('div', { class: 'notes' }, el('p', { class: 'note-empty', text: 'Looking…' }));
  const input = el('input', { type: 'text', maxlength: '500', placeholder: 'Write a note: how it plays, what it wants', 'aria-label': `A note on ${s.name}` });
  const send = () => { const words = input.value.trim(); if (words) writeNote(s, null, words); };
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') send(); });
  return el('div', { class: 'notes' },
    got.error && el('p', { class: 'note-empty', text: got.error }),
    !got.error && !got.notes.length && el('p', { class: 'note-empty', text: 'No notes yet. Played it? Say how it went: what it suits, what it wants.' }),
    ...got.notes.map((n) => el('div', { class: 'note' }, noteLine(s, n, false), n.reply && noteLine(s, n.reply, true))),
    session && !amBanned()
      ? el('div', { class: 'note-write' }, input, el('button', { class: 'button quiet small', type: 'button', text: 'Post', onclick: send }))
      : el('p', { class: 'note-empty', text: session ? 'Notes are turned off for your account.' : 'Sign in to write a note.' }));
}

async function writeNote(s, answering, words) {
  if (answering) {
    const typed = window.prompt(`Your answer to ${answering.name || 'this note'}. It shows under the note, for everyone; one answer to a note.`);
    if (typed === null) return;
    words = typed.trim();
  }
  words = (words || '').slice(0, 500);
  if (!words) return;
  try {
    await api('POST', `/sounds/${encodeURIComponent(s.id)}/notes`, answering ? { text: words, replyTo: answering.id } : { text: words });
    status(answering ? 'Your answer is there for everyone.' : 'Thank you: your note is there for everyone.');
    await fetchNotes(s);
  } catch (e) {
    status(e.message, true);
  }
}

async function removeNote(s, n) {
  if (!window.confirm(n.mine ? 'Remove your note?' : `Remove this note by ${n.name || 'a player'}?`)) return;
  try {
    await api('DELETE', `/notes/${encodeURIComponent(n.id)}`);
    await fetchNotes(s);
    if (isAdmin()) loadAdminData();
  } catch (e) {
    status(e.message, true);
  }
}

async function reportNote(n) {
  const reason = window.prompt('What is wrong with this note? A sentence is enough.');
  if (reason === null) return;
  const text = reason.trim().slice(0, 300);
  if (!text) return;
  try {
    await api('POST', `/notes/${encodeURIComponent(n.id)}/report`, { reason: text });
    status('Thank you. An admin will look at it.');
    if (isAdmin()) loadAdminData();
  } catch (e) {
    status(e.message, true);
  }
}

function renderAccount() {
  const signedIn = !!session;
  $('google-button').hidden = signedIn || !googleButtonDrawn;
  $('dev-sign-in').hidden = signedIn || !DEV;
  $('email-button').hidden = signedIn || !emailSignIn;
  if (signedIn) closeEmail();
  $('soon').hidden = signedIn || DEV || GOOGLE_READY;
  $('who').hidden = !signedIn;
  $('share-button').hidden = !signedIn || amBanned() || view !== 'sounds';
  $('sign-out').hidden = !signedIn;
  if (signedIn) {
    $('who').replaceChildren('Signed in as ', el('b', { text: session.name || 'a player' }),
      isAdmin() ? el('span', {}, ' (', el('a', { href: 'admin.html', text: 'admin page' }), ')') : '', amBanned() ? '. Sharing is turned off for your account.' : '');
  }
}

// ---- Downloading -------------------------------------------------------------------------------

async function download(s, button) {
  button.disabled = true;
  const url = `${API}/sounds/${encodeURIComponent(s.id)}/file`;
  try {
    // Fetch it and hand it to the browser under the sound's name. If the
    // fetch cannot reach the library at all (a browser that blocks it, say),
    // open the address instead: the library names the file too.
    let r = null;
    try { r = await fetch(url); } catch (_) { /* unreachable from here */ }
    if (r && !r.ok) {
      let said = '';
      try { said = (await r.json()).error || ''; } catch (_) { /* not JSON */ }
      throw new Error(said || `The library answered ${r.status}.`);
    }
    if (!r && isSong(s)) throw new Error('Could not reach the library. Check your connection and try again.');
    if (r) {
      const blob = isSong(s) ? await songBlob(s, await r.json()) : await r.blob();
      const a = el('a', { href: URL.createObjectURL(blob), download: fileNameFor(s) });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    } else {
      window.open(url, '_blank', 'noopener');
    }
    s.downloads = (s.downloads || 0) + 1;      // the library counted it; show the count it will show
    render();
  } catch (e) {
    status(e.message, true);
  } finally {
    button.disabled = false;
  }
}

// The song and its charts, put together as the one file StageRig opens.
async function songBlob(s, song) {
  const charts = [];
  for (const c of s.charts || []) {
    const r = await fetch(`${API}/sounds/${encodeURIComponent(s.id)}/charts/${encodeURIComponent(c.id)}`);
    if (r.status === 404) continue;                    // taken down since this page was read
    if (!r.ok) throw new Error(`The chart "${c.title || c.name}" did not come: try again.`);
    charts.push({ name: c.name, bytes: new Uint8Array(await r.arrayBuffer()) });
  }
  song.libraryId = s.id;
  if (song.song && Array.isArray(song.song.charts)) song.song.charts = song.song.charts.filter((c) => charts.some((x) => x.name === c.file));
  return makeZip([{ name: 'song.json', bytes: new TextEncoder().encode(JSON.stringify(song)) },
                  ...charts.map((c) => ({ name: `charts/${c.name}`, bytes: c.bytes }))]);
}

// ---- Stars and reports ---------------------------------------------------------------------------

async function star(s, on, button) {
  if (!session) {
    status('Sign in to star a sound.');
    return;
  }
  button.disabled = true;
  try {
    const r = await api(on ? 'PUT' : 'DELETE', `/sounds/${encodeURIComponent(s.id)}/star`);
    s.stars = r.stars;
    s.starred = r.starred;
    render();
  } catch (e) {
    status(e.message, true);
  }
}

async function report(s) {
  if (!session) {
    status('Sign in to report a sound.');
    return;
  }
  const reason = window.prompt(`What is wrong with "${s.name}"? A sentence is enough: it is not the sharer's own work, it is broken, it is not a sound at all…`);
  if (reason === null) return;
  const text = reason.trim().slice(0, 300);
  if (!text) return;
  try {
    await api('POST', `/sounds/${encodeURIComponent(s.id)}/report`, { reason: text });
    status('Thank you. An admin will look at it.');
    if (isAdmin()) loadAdminData();
  } catch (e) {
    status(e.message, true);
  }
}

// ---- The owner's and the admin's buttons ------------------------------------------------------------

async function remove(s) {
  if (!window.confirm(`Remove "${s.name}" from the library? People who downloaded it keep their copy.`)) return;
  try {
    await api('DELETE', `/sounds/${encodeURIComponent(s.id)}`);
    sounds = sounds.filter((x) => x.id !== s.id);
    render();
    status(`"${s.name}" is gone.`);
  } catch (e) {
    status(e.message, true);
  }
}

async function setHidden(s, hidden) {
  try {
    await api('PATCH', `/sounds/${encodeURIComponent(s.id)}`, { hidden });
    s.hidden = hidden;
    render();
    status(hidden ? `"${s.name}" is hidden: only admins see it now.` : `"${s.name}" is back on the page.`);
  } catch (e) {
    status(e.message, true);
  }
}

async function ban(uid, who) {
  const reason = window.prompt(`Ban ${who} from sharing? Write why, for the record.`);
  if (reason === null) return;
  try {
    await api('PUT', `/admin/banned/${encodeURIComponent(uid)}`, { reason: reason.trim().slice(0, 300) });
    await loadAdminData();
    status(`${uid} can no longer share or write notes. Their notes are hidden; their sounds stay until you hide or remove them.`);
  } catch (e) {
    status(e.message, true);
  }
}

async function unban(uid) {
  try {
    await api('DELETE', `/admin/banned/${encodeURIComponent(uid)}`);
    await loadAdminData();
    status(`${uid} may share again.`);
  } catch (e) {
    status(e.message, true);
  }
}

// ---- Sharing a sound ---------------------------------------------------------------------------------

// Every plugin a program plays through: the instrument in each slot, the
// effects on it, its MIDI plugins, and the effects on the whole program.
// Stand-ins (`orElse`) are left out: they are what to use when the real one
// is missing, not what the sound needs. Each `plugin` is JUCE's <PLUGIN .../>
// element as a string.
// The plugins' paths in a sound are the sharer's computer's (and name them):
// the file's name goes instead, and StageRig finds the plugin by its name.
function stripPaths(program) {
  const strip = (entry) => {
    if (!entry || typeof entry.plugin !== 'string' || !entry.plugin.includes('<PLUGIN')) return entry;
    const xml = new DOMParser().parseFromString(entry.plugin, 'application/xml');
    const node = xml.querySelector('PLUGIN');
    if (!node || xml.querySelector('parsererror')) return entry;
    const id = node.getAttribute('file') || '';
    if (!id.startsWith('/')) return entry;
    node.setAttribute('file', id.split('/').pop());
    return { ...entry, plugin: new XMLSerializer().serializeToString(node) };
  };
  const chain = (effects) => Array.isArray(effects) ? effects.map(strip) : effects;
  const out = { ...program };
  if (Array.isArray(out.slots)) out.slots = out.slots.map((s) => ({ ...strip(s), effects: chain(s && s.effects) }));
  if (Array.isArray(out.effects)) out.effects = chain(out.effects);
  return out;
}

function pluginsIn(program) {
  const out = [];
  const seen = new Set();
  const take = (entry) => {
    if (!entry || typeof entry.plugin !== 'string' || !entry.plugin.includes('<PLUGIN')) return;
    const xml = new DOMParser().parseFromString(entry.plugin, 'application/xml');
    const node = xml.querySelector('PLUGIN');
    if (!node || xml.querySelector('parsererror')) return;
    const p = {
      name: (node.getAttribute('name') || '').slice(0, 120),
      format: (node.getAttribute('format') || '').slice(0, 40),
      maker: (node.getAttribute('manufacturer') || '').slice(0, 120),
    };
    if (!p.name) return;
    // Its identifier, so StageRig can tell whether it has it without a scan:
    // an LV2 URI, or a file's name (never its path, which is the sharer's and
    // names them). A path through yabridge means a Windows plugin, so the
    // library can point a player without it at VST Environment.
    const raw = node.getAttribute('file') || '';
    let id = raw.slice(0, 500);
    if (/\/yabridge\//i.test(raw)) p.bridged = true;
    if (id.startsWith('/')) id = id.split('/').pop();
    if (id) p.id = id;
    // What names the plugin wherever it is installed (StageRig matches on it first)
    const uid = (node.getAttribute('uniqueId') || '').replace(/^0+(?=.)/, '');
    if (p.format === 'VST3' && uid && uid !== '0') p.stableId = `vst3:${uid}`;
    else if (p.format === 'CLAP' && raw.includes('|')) p.stableId = `clap:${raw.split('|').pop()}`;
    else if (p.format === 'LV2' && raw) p.stableId = `lv2:${raw}`;
    const key = `${p.name}\u0000${p.format}\u0000${p.maker}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(p);
  };
  for (const slot of program.slots || []) {
    take(slot);
    for (const e of slot.effects || []) take(e);
    for (const m of slot.midiEffects || []) take(m);
  }
  for (const e of program.effects || []) take(e);
  return out.slice(0, 64);
}

function formError(text) {
  const p = $('form-error');
  p.textContent = text || '';
  p.hidden = !text;
}

function fillKinds(selected, what = 'sound') {
  $('artist-field').hidden = what !== 'song';
  $('licence-words').textContent = what === 'song' ? 'I set this song up, and I place its sounds and settings in the public domain (CC0)' : 'I made this and I place it in the public domain (CC0)';
  $('kind').replaceChildren(...kindsFor(what).map((k) => el('option', { value: k, text: k, selected: k === selected })));
}

function updateCounts() {
  $('name-count').textContent = `${$('name').value.length}/60`;
  $('about-count').textContent = `${$('about').value.length}/300`;
}

// Open the form: for a new sound (s == null) or to change one of mine.
function openShare(s = null) {
  editing = s;
  shareFile = null;
  formError('');
  $('share-panel').hidden = false;
  $('file-label').textContent = s ? 'A newer version of it (optional)' : 'Sound, effects or song file';
  $('charts-field').hidden = true;
  $('artist').value = s ? (s.artist || '') : '';
  $('licence-field').hidden = !!s;          // shown again once a new file is chosen
  $('share-title').textContent = s ? `Change "${s.name}"` : 'Share a sound, a set of effects or a song';
  $('share-help').hidden = !!s;
  $('submit').textContent = s ? 'Save the changes' : 'Share it';
  $('file').value = '';
  $('file-name').textContent = s ? `Keep the file it has, or choose a ${EXTENSIONS[whatOf(s)]} file to put in its place…` : 'Choose a .stagerig-sound, .stagerig-effects or .stagerig-song file…';
  $('name').value = s ? s.name : '';
  $('about').value = s ? (s.about || '') : '';
  $('licence').checked = false;
  fillKinds(s ? s.kind : 'Other', whatOf(s));
  $('plugins-line').textContent = '';
  updateCounts();
  $('share-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  (s ? $('name') : $('file')).focus();
}

function closeShare() {
  $('share-panel').hidden = true;
  editing = null;
  shareFile = null;
}

async function chooseFile(file) {
  shareFile = null;
  $('plugins-line').textContent = '';
  $('licence-field').hidden = !!editing;
  $('charts-field').hidden = true;
  formError('');
  if (!file) return;
  $('file-name').textContent = `${file.name} (${formatSize(file.size)})`;
  if (/\.stagerig-song$/i.test(file.name)) return chooseSong(file);
  if (file.size >= MAX_FILE) {
    formError('That file is over 1 MB. A sound is a few KB; this one carries something that does not belong in it.');
    return;
  }
  let text, sound;
  try {
    text = await file.text();
    sound = JSON.parse(text);
  } catch (_) {
    formError('That is not a StageRig sound file.');
    return;
  }
  const effects = !!sound && typeof sound === 'object' && sound.stagerigEffects >= 1 && Array.isArray(sound.effects) && sound.effects.length > 0;
  if (!effects && (!sound || typeof sound !== 'object' || !(sound.stagerigSound >= 1) || !sound.program || typeof sound.program !== 'object')) {
    formError('That is not a StageRig sound or effects file.');
    return;
  }
  const what = effects ? 'effects' : 'sound';
  if (editing && whatOf(editing) !== what) {
    formError(`That is a ${oneOf(what)}: a ${oneOf(whatOf(editing))} is replaced by a ${oneOf(whatOf(editing))}.`);
    return;
  }
  if (sound.stagerigSound > 1 || sound.stagerigEffects > 1) {
    formError('That sound was saved by a newer StageRig than this page knows. Update the page, or share it from StageRig.');
    return;
  }
  shareFile = { what, sound, text, effects, plugins: pluginsIn(effects ? { effects: sound.effects } : sound.program) };
  $('licence').checked = false;
  $('licence-field').hidden = false;
  if (!editing) {           // a change keeps the listed name, kind and sentence unless they are edited
    $('name').value = String(sound.name || file.name.replace(/\.stagerig-(sound|effects)$/i, '')).slice(0, 60);
    $('about').value = String(sound.about || '').slice(0, 300);
    fillKinds(kindsFor(what).includes(sound.kind) ? sound.kind : 'Other', what);
    updateCounts();
  }
  const names = shareFile.plugins.map((p) => p.name);
  $('plugins-line').replaceChildren(effects ? 'Its effects: ' : 'Plays through: ', el('b', { text: names.length ? names.join(', ') : 'StageRig’s own instruments only' }));
}

// A song file: its song.json, the plugins of every sound in it, and its charts.
async function chooseSong(file) {
  const no = (why) => formError(why);
  if (file.size > MAX_SONG_FILE) return no('That song is too big to share: its charts may be 25 MB together.');
  if (editing && !isSong(editing)) return no(`That is a song: a ${oneOf(whatOf(editing))} is replaced by a ${oneOf(whatOf(editing))}.`);
  let sound;
  const charts = [];
  try {
    const zip = await openZip(file);
    sound = JSON.parse(new TextDecoder().decode(await zip.get('song.json')()));
    for (const c of (sound.song && sound.song.charts) || []) {
      const read = zip.get(`charts/${c.file}`);
      if (read && !charts.some((x) => x.name === c.file)) charts.push({ name: c.file, title: c.title || '', bytes: await read() });
    }
  } catch (_) {
    return no('That is not a StageRig song file.');
  }
  if (!sound || !(sound.stagerigSong >= 1) || !sound.song || !Array.isArray(sound.keyboards)) return no('That is not a StageRig song file.');
  if (sound.stagerigSong > 1) return no('That song was saved by a newer StageRig than this page knows. Share it from StageRig.');
  const plugins = [];
  for (const p of sound.keyboards.flatMap((k) => k.sounds || []).flatMap((p) => pluginsIn(p)))
    if (!plugins.some((x) => x.name === p.name && x.format === p.format)) {
      // A sampled instrument is named by its place in its library: "Library/Folder/Name.sfz"
      if (p.format === 'SFZ' && p.id && p.id.includes('/')) p.library = p.id.split('/')[0].slice(0, 120);
      plugins.push(p);
    }
  shareFile = { what: 'song', sound, charts, plugins: plugins.slice(0, 64) };
  $('licence').checked = false;
  $('licence-field').hidden = false;
  $('charts-field').hidden = !charts.length;
  $('charts').checked = true;
  $('charts-words').textContent = `Share its ${charts.length === 1 ? 'chart' : `${charts.length} charts`} too: ${charts.map((c) => c.title || c.name).join(', ')}`;
  if (!editing) {
    $('name').value = String(sound.name || file.name.replace(/\.stagerig-song$/i, '')).slice(0, 60);
    $('artist').value = String(sound.artist || '').slice(0, 80);
    $('about').value = String(sound.about || '').slice(0, 300);
    fillKinds(SONG_KINDS.includes(sound.kind) ? sound.kind : 'Other', 'song');
    updateCounts();
  }
  $('plugins-line').replaceChildren('Plays through: ', el('b', { text: shareFile.plugins.length ? shareFile.plugins.map((p) => p.name).join(', ') : 'StageRig’s own instruments only' }));
}

// Each chart goes as a file of its own, once the song is in.
async function sendCharts(id, charts) {
  for (const c of charts) {
    let r = null, said = '';
    try {
      r = await fetch(`${API}/sounds/${encodeURIComponent(id)}/charts?name=${encodeURIComponent(c.name)}&title=${encodeURIComponent(c.title)}`,
        { method: 'POST', headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/octet-stream' }, body: c.bytes });
      if (!r.ok) said = (await r.json()).error || '';
    } catch (_) { /* unreachable, or not JSON */ }
    if (!r || !r.ok) throw new Error(`The chart "${c.title || c.name}" did not go. ${said}`.trim());
  }
}

async function submitShare(ev) {
  ev.preventDefault();
  formError('');
  const name = $('name').value.trim();
  const kind = $('kind').value;
  const about = $('about').value.trim();
  if (!name) return formError('Give it a name.');
  if (name.length > 60) return formError('The name is too long: 60 characters at most.');
  const what = shareFile ? shareFile.what : whatOf(editing);
  const artist = $('artist').value.trim().slice(0, 80);
  if (!kindsFor(what).includes(kind)) return formError('Choose a kind.');
  if (about.length > 300) return formError('The sentence is too long: 300 characters at most.');

  const form = $('share-form');
  form.classList.add('busy');
  try {
    let done;
    if (editing && !shareFile) {
      await api('PATCH', `/sounds/${encodeURIComponent(editing.id)}`, { name, kind, about, ...(what === 'song' ? { artist } : {}) });
      Object.assign(editing, { name, kind, about, artist });
      done = `"${name}" is updated.`;
    } else {
      if (!shareFile) return formError('Choose the file first.');
      if (!$('licence').checked) return formError('Tick the box: the library only takes what its makers place in the public domain.');

      // The file carries its own name, kind and sentence: write the edited
      // ones back so the file and the listing agree.
      const song = what === 'song';
      const sound = { ...shareFile.sound, name, kind };
      delete sound.libraryId;
      if (song) sound.artist = artist;
      if (about) sound.about = about; else delete sound.about;
      if (sound.program && typeof sound.program === 'object') sound.program = stripPaths({ ...sound.program, name });
      if (shareFile.effects) sound.effects = stripPaths({ effects: sound.effects }).effects;
      const file = JSON.stringify(sound);
      if (new Blob([file]).size >= (song ? MAX_SONG : MAX_FILE)) return formError(song ? 'The song’s sounds are over 4 MB.' : 'That file is over 1 MB.');

      const entry = { name, kind, about, plugins: shareFile.plugins, file };
      const charts = song && $('charts').checked ? shareFile.charts : [];
      if (song) entry.artist = artist;
      if (typeof sound.stagerigVersion === 'string') entry.stagerigVersion = sound.stagerigVersion.slice(0, 40);
      if (editing) {
        // A newer version in its place: its id, stars and downloads stay
        await api('PUT', `/sounds/${encodeURIComponent(editing.id)}`, entry);
        await sendCharts(editing.id, charts);
        done = `"${name}" is replaced with the new file.`;
      } else {
        const made = await api('POST', '/sounds', entry);
        try { await sendCharts(made.id, charts); }
        catch (e) { await api('DELETE', `/sounds/${encodeURIComponent(made.id)}`).catch(() => {}); throw e; }     // all of it, or none
        done = `"${name}" is in the library. Thank you.`;
      }
    }
    closeShare();
    await loadSounds(done);
  } catch (e) {
    formError(e.message || 'Something went wrong.');
  } finally {
    form.classList.remove('busy');
  }
}

// ---- Recipes (VST Environment) -----------------------------------------------------------------------

// A recipe is knob: value, from VST Environment's fixed menus. These are the
// app's own words for them (its recipes.py); a knob or value the page does not
// know yet is shown as it is.
const RECIPE_KINDS = { programs: 'Program', plugins: 'Plugin', installs: 'Installer' };
const KNOB_LABELS = {
  rendering: 'Direct3D', wm_away: 'Keep the window manager away', browser_software_gl: 'Software rendering for its browser window',
  desktop_menu_colors: 'Desktop theme colours in menus', hide_wine: 'Hide Wine', winver: 'Windows version it sees',
  dpi_aware: 'High-resolution screen support', audio_helpers: 'Priority for its audio helper threads',
  force_dnd: 'Fix dropping files onto the plugin', silent: 'Install without its windows', disable_dll: 'Wine component switched off',
  as_program: 'Kept as a program, not run as a setup',
};
const VALUE_LABELS = {
  on: 'On', off: 'Off', dxvk: 'DXVK', wine: 'Wine’s Direct3D', gdi: 'No Direct3D 11',
  win7: 'Windows 7', win8: 'Windows 8', win10: 'Windows 10', win11: 'Windows 11',
};
// Where VST Environment offers a recipe of each kind. Nothing is applied until the person presses Use it.
const RECIPE_HOWTO = {
  programs: 'To use it: in VST Environment, on the Programs page, press the Troubleshoot button (⚙) beside this program, then Use it under “From other players”.',
  plugins: 'To use it: in VST Environment, on the Plugins page, press the Troubleshoot button (⚙) beside this plugin, then Use it under “From other players”.',
  installs: 'To use it: install this same file from VST Environment’s Install tab. If its setup does not finish, the app offers this recipe first.',
};
const ENV_LABELS = { gpu: 'Graphics', session: 'Desktop', distribution: 'Linux', wine: 'Wine', dxvk: 'DXVK', vstenv: 'VST Environment' };

function settingsList(settings) {
  return el('ul', { class: 'settings' }, ...Object.entries(settings || {}).map(([k, v]) =>
    el('li', {}, el('span', { class: 'knob', text: KNOB_LABELS[k] || k }), el('span', { class: 'value', text: VALUE_LABELS[v] || v }))));
}

function envLine(env) {
  return Object.entries(ENV_LABELS).filter(([k]) => env && env[k]).map(([k, label]) => `${label}: ${env[k]}`).join(' · ');
}

async function loadRecipes(message = '') {
  if (view === 'recipes') status('Loading the recipes…');
  try {
    const data = await api('GET', '/recipes');
    recipes = (data.recipes || []).slice();
    if (view === 'recipes') status('');
  } catch (e) {
    recipes = [];
    if (view === 'recipes') status(e.message, true);
  }
  renderRecipes();
  if (message && view === 'recipes' && !$('status').classList.contains('error')) status(message);
}

function renderRecipeKinds() {
  $('recipe-kinds').replaceChildren(...['All', ...Object.keys(RECIPE_KINDS)].map((kind) =>
    el('button', {
      type: 'button', role: 'tab', 'aria-selected': String(kind === recipeKind), text: kind === 'All' ? 'All' : `${RECIPE_KINDS[kind]}s`,
      onclick: () => { recipeKind = kind; renderRecipeKinds(); renderRecipes(); },
    })));
}

// A recipe built into a VST Environment version that is out is no longer needed:
// off the page for everyone but admins (the app still offers it on older versions).
const recipeShown = (r) => !r.absorbed || isAdmin();

function recipeMatches(r) {
  if (!recipeShown(r)) return false;
  if (recipeKind !== 'All' && r.kind !== recipeKind) return false;
  if (!searchText) return true;
  const hay = [r.name, r.why, r.version, r.uploaderName, RECIPE_KINDS[r.kind],
               ...Object.entries(r.settings || {}).flatMap(([k, v]) => [KNOB_LABELS[k] || k, VALUE_LABELS[v] || v])]
    .join(' ').toLowerCase();
  return searchText.split(/\s+/).every((word) => hay.includes(word));
}

// Most stars first (what worked for the most people), the one a link pointed at before all.
function recipeOrder(a, b) {
  if (recipeTarget && (a.id === recipeTarget) !== (b.id === recipeTarget)) return a.id === recipeTarget ? -1 : 1;
  return (b.helped - b.failed) - (a.helped - a.failed) || String(b.createdAt).localeCompare(String(a.createdAt));
}

function renderRecipes() {
  if (view !== 'recipes') return;
  const shown = recipes.filter(recipeMatches).sort(recipeOrder);
  $('recipes').replaceChildren(...shown.map(recipeCard));
  if (!$('status').classList.contains('error')) {
    const all = recipes.filter(recipeShown).length;
    if (all === 0) status('No recipes yet. They come from VST Environment: Troubleshoot, then Share this recipe…');
    else if (shown.length === 0) status('No recipe matches. Try another word, or another kind.');
    else status(shown.length === all ? '' : `${plural(shown.length, 'recipe')} of ${all}`);
  }
}

function recipeCard(r) {
  const starred = r.vote === 'helped';
  const saidNo = r.vote === 'failed';
  const tally = el('p', { class: 'tally' },
    el('span', { class: 'stars', text: `★ ${r.helped || 0}` }),
    ` ${r.helped === 1 ? 'person says' : 'people say'} it worked`,
    r.failed ? el('span', { class: 'failed', text: ` · ${r.failed} say${r.failed === 1 ? 's' : ''} it did not` }) : null);

  const env = envLine(r.env);
  const meta = el('p', { class: 'meta' },
    'Shared by ', el('b', { text: r.uploaderName || 'someone' }),
    ` · ${formatDate(r.createdAt)}${r.version ? ` · version ${r.version}` : ''}${env ? ` · worked on ${env}` : ''}`);

  const actions = el('div', { class: 'sound-actions' },
    el('button', {
      class: `button quiet small star${starred ? ' on' : ''}`, type: 'button', 'aria-pressed': String(starred),
      title: starred ? 'Take your star back' : 'It worked for me too', text: `${starred ? '★' : '☆'} ${starred ? 'Starred' : 'It worked for me'}`,
      onclick: (ev) => voteRecipe(r, starred ? null : true, ev.currentTarget),
    }),
    el('button', {
      class: `button quiet small failed-button${saidNo ? ' on' : ''}`, type: 'button', 'aria-pressed': String(saidNo),
      title: saidNo ? 'Take that back' : 'I tried it and it did not help', text: saidNo ? 'Did not work for me ✓' : 'Did not work for me',
      onclick: (ev) => voteRecipe(r, saidNo ? null : false, ev.currentTarget),
    }),
    el('button', { class: 'button quiet small', type: 'button', text: 'Report', onclick: () => reportRecipe(r) }),
    r.mine && el('button', { class: 'button quiet small', type: 'button', text: 'Edit', onclick: () => editRecipe(r) }),
    (r.mine || isAdmin()) && el('button', { class: 'button quiet small danger', type: 'button', text: 'Remove', onclick: () => removeRecipe(r) }),
    isAdmin() && el('button', { class: 'button quiet small', type: 'button', text: r.hidden ? 'Unhide' : 'Hide', onclick: () => hideRecipe(r, !r.hidden) }),
    isAdmin() && el('button', { class: 'button quiet small', type: 'button', text: r.absorbedIn ? `Built in: ${r.absorbedIn}` : 'Built in…', onclick: () => absorbRecipe(r) }));

  return el('li', { class: `sound${r.hidden ? ' is-hidden' : ''}${r.id === recipeTarget ? ' is-target' : ''}`, 'data-id': r.id },
    el('div', { class: 'sound-head' }, el('h3', { text: r.name }), el('span', { class: 'pill', text: RECIPE_KINDS[r.kind] || r.kind })),
    r.hidden && el('span', { class: 'flag', text: 'Hidden: only admins see this' }),
    r.absorbedIn && el('span', { class: 'flag', text: r.absorbed
      ? `Built into VST Environment ${r.absorbedIn}: only admins see this`
      : `Built into VST Environment ${r.absorbedIn} when it comes out` }),
    el('p', { class: 'about', text: r.why ? `What was wrong: ${r.why}` : 'The person who shared it did not say what was wrong.' }),
    el('p', { class: 'about' }, el('b', { text: 'What it changes:' })),
    settingsList(r.settings),
    RECIPE_HOWTO[r.kind] && el('p', { class: 'about howto', text: RECIPE_HOWTO[r.kind] }),
    tally, meta, actions);
}

// helped: true (a star), false (it did not work), null (take my word back).
async function voteRecipe(r, helped, button) {
  if (!session) {
    status('Sign in to say whether a recipe worked for you.');
    return;
  }
  button.disabled = true;
  try {
    const path = `/recipes/${encodeURIComponent(r.id)}/vote`;
    const counts = helped === null ? await api('DELETE', path) : await api('PUT', path, { helped });
    r.helped = counts.helped;
    r.failed = counts.failed;
    r.vote = helped === null ? undefined : (helped ? 'helped' : 'failed');
    renderRecipes();
  } catch (e) {
    status(e.message, true);
    button.disabled = false;
  }
}

async function reportRecipe(r) {
  if (!session) {
    status('Sign in to report a recipe.');
    return;
  }
  const reason = window.prompt(`What is wrong with the recipe for "${r.name}"? A sentence is enough.`);
  if (reason === null) return;
  const text = reason.trim().slice(0, 300);
  if (!text) return;
  try {
    await api('POST', `/recipes/${encodeURIComponent(r.id)}/report`, { reason: text });
    status('Thank you. An admin will look at it.');
    if (isAdmin()) loadAdminData();
  } catch (e) {
    status(e.message, true);
  }
}

async function editRecipe(r) {
  const why = window.prompt(`What was wrong with "${r.name}" before these settings? (300 characters at most)`, r.why || '');
  if (why === null) return;
  try {
    await api('PATCH', `/recipes/${encodeURIComponent(r.id)}`, { why: why.trim().slice(0, 300) });
    r.why = why.trim().slice(0, 300);
    renderRecipes();
  } catch (e) {
    status(e.message, true);
  }
}

async function removeRecipe(r) {
  if (!window.confirm(`Remove the recipe for "${r.name}" from the library? Its stars go with it.`)) return;
  try {
    await api('DELETE', `/recipes/${encodeURIComponent(r.id)}`);
    recipes = recipes.filter((x) => x.id !== r.id);
    renderRecipes();
    status(`The recipe for "${r.name}" is gone.`);
  } catch (e) {
    status(e.message, true);
  }
}

// The VST Environment version whose own fix makes this recipe unneeded. Once
// that version is out the recipe leaves this page, and the app stops offering it
// to anyone who has that version; an empty answer takes the mark off.
async function absorbRecipe(r) {
  const v = window.prompt(`Which VST Environment version has this fix built in, so the recipe for "${r.name}" is no longer needed? `
    + 'It leaves this page once that version is out. Leave it empty to take the mark off.', r.absorbedIn || '');
  if (v === null) return;
  try {
    await api('PATCH', `/recipes/${encodeURIComponent(r.id)}`, { absorbedIn: v.trim() });
    await loadRecipes(v.trim() ? `The recipe for "${r.name}" is marked as built into ${v.trim().replace(/^v/i, '')}.` : `The recipe for "${r.name}" is no longer marked as built in.`);
  } catch (e) {
    status(e.message, true);
  }
}

async function hideRecipe(r, hidden) {
  try {
    await api('PATCH', `/recipes/${encodeURIComponent(r.id)}`, { hidden });
    r.hidden = hidden;
    renderRecipes();
    status(hidden ? `The recipe for "${r.name}" is hidden: only admins see it, and the app no longer gets it.` : `The recipe for "${r.name}" is back.`);
  } catch (e) {
    status(e.message, true);
  }
}

// ---- Sounds or recipes ---------------------------------------------------------------------------------------

const SOUNDS_TITLE = document.title;
function setView(v, { keepHash = false } = {}) {
  view = v;
  const r = v === 'recipes';
  // Recipes are part of What works (VST Environment); sounds are StageRig's page. One file, two pages.
  $('views').hidden = !r;
  document.title = r ? 'Recipes for Windows plugins on Linux: VST Environment' : SOUNDS_TITLE;
  for (const a of document.querySelectorAll('#site-header nav a')) {
    const mine = a.getAttribute('href') === (r ? 'works.html' : 'library.html');
    if (mine) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  for (const id of ['sounds-intro', 'kinds', 'sounds', 'sounds-note']) $(id).hidden = r;
  for (const id of ['recipes-intro', 'recipe-kinds', 'recipes', 'recipes-note']) $(id).hidden = !r;
  closeShare();
  $('search').placeholder = r ? 'Search by plugin, program or setting' : 'Search by name, description or plugin';
  if (!keepHash) history.replaceState(null, '', `${location.pathname}${location.search}${r ? '#recipes' : ''}`);
  $('status').classList.remove('error');
  status('');
  renderAccount();
  if (r) renderRecipes(); else render();
}

// #recipes, or #recipe=<id>: a link to one recipe, which is then shown first and outlined
function readHash() {
  const h = location.hash;
  if (h.startsWith('#signin=')) {
    // The link in a sign-in mail: the request and its code. Out of the address bar at once.
    const [request, code] = h.slice('#signin='.length).split('.');
    history.replaceState(null, '', `${location.pathname}${location.search}`);
    if (request && code && !session) signInBy({ emailRequest: request, emailCode: code }).then((ok) => { if (ok) status('You are signed in.'); });
  } else if (h.startsWith('#recipe=')) {
    recipeTarget = h.slice('#recipe='.length).replace(/[^A-Za-z0-9]/g, '');
    setView('recipes', { keepHash: true });
  } else if (h === '#recipes') {
    setView('recipes', { keepHash: true });
  } else if (h === '#songs') {
    kindFilter = 'Songs';
    renderKinds();
    if (view === 'recipes') setView('sounds', { keepHash: true }); else render();
  } else if (!h && view === 'recipes') {
    setView('sounds', { keepHash: true });          // the header's Sounds link, followed from the recipes
  }
}

// ---- Signing in ------------------------------------------------------------------------------------------

// Trades a Google ID token (or, in development, the fake JSON one) for a
// library session, and remembers it.
function signInWith(googleIdToken) {
  return signInBy({ googleIdToken });
}

// `proof` is what the library takes for a sign-in: { googleIdToken }, or
// { emailRequest, emailCode }. `fail` shows an error where the player is looking.
async function signInBy(proof, fail = (text) => status(text, true)) {
  try {
    const s = await api('POST', '/session', proof);
    setSession({ token: s.token, uid: s.uid, name: s.name, admin: !!s.admin, banned: !!s.banned });
    closeShare();
    await loadSounds(s.banned ? 'You are signed in. Sharing is turned off for your account.' : '');
    await loadRecipes();            // with a session they say which ones are mine and how I voted
    await loadAdminData();
    return true;
  } catch (e) {
    fail(e.message);
    return false;
  }
}

// ---- Signing in with a code sent by email ------------------------------------------------------------------

// For players without a Google account: the library mails six digits to the
// address, and the digits typed here (or the mail's link, #signin=<request>.<code>)
// are the sign-in. Offered only when the library says it can send mail.
async function loadSignInWays() {
  try { emailSignIn = !!(await api('GET', '/signin')).email; } catch (_) { emailSignIn = false; }
  renderAccount();
}

function emailError(text) {
  const p = $('email-error');
  p.textContent = text || '';
  p.hidden = !text;
}

function emailStep(two) {
  $('email-step-1').hidden = two;
  $('email-step-2').hidden = !two;
  $('email-again').hidden = !two;
  $('email-submit').textContent = two ? 'Sign in' : 'Send me a code';
}

function openEmail() {
  emailRequest = null;
  emailError('');
  emailStep(false);
  $('email-code').value = '';
  $('email-panel').hidden = false;
  $('email-address').focus();
}

function closeEmail() {
  emailRequest = null;
  $('email-panel').hidden = true;
}

async function submitEmail(ev) {
  ev.preventDefault();
  emailError('');
  const form = $('email-form');
  form.classList.add('busy');
  try {
    if (!emailRequest) {
      const email = $('email-address').value.trim();
      if (!email) return emailError('Type your email address.');
      const r = await api('POST', '/session/email', { email, name: $('email-name').value.trim() });
      emailRequest = r.request;
      $('email-sent').replaceChildren('A code is on its way to ', el('b', { text: email }), `. It works once, for ${r.minutes || 15} minutes. Look in the spam folder if it does not come.`);
      emailStep(true);
      $('email-code').value = r.devCode || '';        // development: there is no mail to read
      $('email-code').focus();
    } else {
      const code = $('email-code').value.replace(/\s+/g, '');
      if (!code) return emailError('Type the six digits from the mail.');
      await signInBy({ emailRequest, emailCode: code }, emailError);
    }
  } catch (e) {
    emailError(e.message || 'Something went wrong.');
  } finally {
    form.classList.remove('busy');
  }
}

function signOut() {
  setSession(null);
  banned = [];
  closeShare();
  if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect();
  status('');
  loadSounds();
  loadRecipes();
}

// Google's sign-in button: their script draws it and hands back an ID token.
function setUpGoogle() {
  if (DEV || !GOOGLE_READY) return;
  const script = el('script', { src: 'https://accounts.google.com/gsi/client', async: true, defer: true });
  script.addEventListener('load', () => {
    google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: (response) => signInWith(response.credential),
      ux_mode: 'popup',
    });
    google.accounts.id.renderButton($('google-button'), { theme: 'filled_black', size: 'large', shape: 'pill', text: 'signin_with', width: 200 });
    googleButtonDrawn = true;
    renderAccount();
  });
  script.addEventListener('error', () => status('Google’s sign-in did not load. Browsing and downloading still work.', true));
  document.head.append(script);
}

// In development the Worker takes a made-up player as plain JSON.
function devSignIn(ev) {
  ev.preventDefault();
  const sub = $('dev-uid').value.trim() || 'alice-1';
  const knownNames = { 'alice-1': 'Alice Brown', 'bob-1': 'Bob Carter', 'admin-1': 'Keeper' };
  const name = knownNames[sub] || `${sub.replace(/[-_\d]+$/, '').replace(/^./, (c) => c.toUpperCase())} Test`;
  signInWith(JSON.stringify({ sub, name }));
}

// An old session comes back on its own; ask the library whether it still
// stands and whether this player is an admin or banned by now.
async function resumeSession() {
  session = loadSession();
  renderAccount();
  if (!session) return;
  try {
    const me = await api('GET', '/me');
    setSession({ ...session, name: me.name, admin: !!me.admin, banned: !!me.banned });
  } catch (_) {
    // api() already dropped a session that has run out; a network failure keeps it for next time.
  }
}

// ---- Wiring ----------------------------------------------------------------------------------------------

$('sign-out').addEventListener('click', signOut);
$('dev-sign-in').addEventListener('submit', devSignIn);
$('share-button').addEventListener('click', () => openShare());
$('cancel').addEventListener('click', closeShare);
$('share-form').addEventListener('submit', submitShare);
$('file').addEventListener('change', (ev) => chooseFile(ev.target.files[0]));
$('name').addEventListener('input', updateCounts);
$('about').addEventListener('input', updateCounts);
$('search').addEventListener('input', (ev) => { searchText = ev.target.value.trim().toLowerCase(); render(); });
$('email-button').addEventListener('click', openEmail);
$('email-form').addEventListener('submit', submitEmail);
$('email-cancel').addEventListener('click', closeEmail);
$('email-again').addEventListener('click', openEmail);
window.addEventListener('hashchange', readHash);
renderKinds();
renderRecipeKinds();
fillKinds('Other');
setUpGoogle();
resumeSession().then(async () => {
  readHash();                       // after the old session is back: a sign-in link is for someone not signed in
  loadSignInWays();
  await loadSounds();
  await loadRecipes();
  await loadAdminData();
});
