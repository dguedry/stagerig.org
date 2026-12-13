// The community library page. It talks to the library's Worker over the API
// in library/SCHEMA.md and to nothing else: plain fetch, no framework. The
// one outside script is Google's sign-in button.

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
const kindsFor = (effects) => effects ? EFFECT_KINDS : KINDS;

const MAX_FILE = 1024 * 1024;       // a sound is a few KB; a megabyte is a plugin state gone wrong

// ---- State -------------------------------------------------------------------------------

let sounds = [];            // every sound this viewer may see, newest first
let session = null;         // { token, uid, name, admin, banned } or null
let banned = [];            // [{ uid, reason, createdAt }], admins only
let players = null;         // { today, week, month, ever, versions, distros, days }, admins only
let vstenvInstalls = null;  // the same, for VST Environment
let compatReport = null;    // { computers, plugins: [{ name, format, vendor, version, installs, loads, fails }] }, admins only
let reports = [];           // [{ id, soundId, soundName, uid, reason, createdAt }], admins only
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
  return `${clean}${isEffects(sound) ? '.stagerig-effects' : '.stagerig-sound'}`;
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
    const data = await api('GET', '/sounds?what=all');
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

async function loadAdminData() {
  if (!isAdmin()) return;
  try {
    const [r, b] = await Promise.all([api('GET', '/admin/reports'), api('GET', '/admin/banned')]);
    reports = r.reports || [];
    banned = b.banned || [];
    players = await api('GET', '/admin/players').catch(() => null);
    vstenvInstalls = await api('GET', '/admin/players?app=vstenv').catch(() => null);
    compatReport = await api('GET', '/admin/compat').catch(() => null);
  } catch (e) {
    status(e.message, true);
  }
  renderAdmin();
  render();           // the cards' Ban sharer / Unban sharer follow the banned list
}

// ---- Rendering ------------------------------------------------------------------------------

function renderKinds() {
  const bar = $('kinds');
  bar.replaceChildren(...['All', ...KINDS, 'Effects'].map((kind) =>
    el('button', {
      type: 'button', role: 'tab', 'aria-selected': String(kind === kindFilter), text: kind,
      onclick: () => { kindFilter = kind; renderKinds(); render(); },
    })));
}

function matches(sound) {
  // A kind's tab is that kind of sound; Effects is every set of effects (theirs have kinds of their own)
  if (kindFilter === 'Effects') { if (!isEffects(sound)) return false; }
  else if (kindFilter !== 'All' && (isEffects(sound) || sound.kind !== kindFilter)) return false;
  if (!searchText) return true;
  const hay = [sound.name, sound.about, sound.uploaderName, sound.kind, isEffects(sound) ? 'effects' : '',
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
    else if (shown.length === 0) status('No sound matches. Try another word, or another kind.');
    else status(shown.length === sounds.length ? '' : `${plural(shown.length, 'sound')} of ${sounds.length}`);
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

function card(s) {
  const plugins = (s.plugins || []).filter((p) => p && p.name);

  const needs = plugins.length
    ? el('p', { class: 'needs' }, el('span', { class: 'label', text: isEffects(s) ? 'Its effects' : 'Plays through' }),
        ...plugins.map(needOf))
    : el('p', { class: 'needs' }, el('span', { class: 'label', text: 'Plays through' }),
        el('span', { class: 'one', text: 'nothing to install: StageRig’s own instruments' }));

  const meta = el('p', { class: 'meta' },
    'Shared by ', el('b', { text: s.uploaderName || 'a player' }),
    ` · ${formatDate(s.createdAt)}${s.updatedAt ? ` · updated ${formatDate(s.updatedAt)}` : ''} · ${formatSize(s.size || 0)} · ${plural(s.downloads || 0, 'download')} · ${plural(s.stars || 0, 'star')}`);

  const starButton = el('button', {
    class: `button quiet small star${s.starred ? ' on' : ''}`, type: 'button',
    'aria-pressed': String(!!s.starred), title: s.starred ? 'Take your star back' : 'Star this sound',
    text: `${s.starred ? '★' : '☆'} ${s.starred ? 'Starred' : 'Star'}`,
    onclick: (ev) => star(s, !s.starred, ev.currentTarget),
  });

  const actions = el('div', { class: 'sound-actions' },
    el('button', { class: 'button primary small', type: 'button', text: 'Download', onclick: (ev) => download(s, ev.currentTarget) }),
    starButton,
    el('button', { class: 'button quiet small notes-button', type: 'button', 'aria-expanded': String(openNotes.has(s.id)),
                   text: s.notes ? plural(s.notes, 'note') : 'Notes', title: 'What players say about this sound', onclick: () => toggleNotes(s) }),
    el('button', { class: 'button quiet small', type: 'button', text: 'Report', onclick: () => report(s) }),
    s.mine && el('button', { class: 'button quiet small', type: 'button', text: 'Edit', onclick: () => openShare(s) }),
    (s.mine || isAdmin()) && el('button', { class: 'button quiet small danger', type: 'button', text: 'Remove', onclick: () => remove(s) }),
    isAdmin() && el('button', { class: 'button quiet small', type: 'button', text: s.hidden ? 'Unhide' : 'Hide', onclick: () => setHidden(s, !s.hidden) }),
    isAdmin() && !s.mine && s.uploaderUid && (banned.some((b) => b.uid === s.uploaderUid)
      ? el('button', { class: 'button quiet small', type: 'button', text: 'Unban sharer', onclick: () => unban(s.uploaderUid) })
      : el('button', { class: 'button quiet small danger', type: 'button', text: 'Ban sharer', onclick: () => ban(s.uploaderUid, s.uploaderName || 'this player') })));

  return el('li', { class: `sound${s.hidden ? ' is-hidden' : ''}`, 'data-id': s.id },
    el('div', { class: 'sound-head' }, el('h3', { text: s.name }), el('span', { class: 'pill', text: isEffects(s) ? `Effects: ${s.kind}` : s.kind })),
    s.hidden && el('span', { class: 'flag', text: 'Hidden: only admins see this' }),
    s.about && el('p', { class: 'about', text: s.about }),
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
      isAdmin() ? ' (admin)' : '', amBanned() ? '. Sharing is turned off for your account.' : '');
  }
  $('admin-panel').hidden = !isAdmin();
}

function renderAdmin() {
  if (!isAdmin()) return;
  // How many computers run StageRig with its update check on (on unless turned off under Options), and VST Environment.
  const top = (list) => (list || []).slice(0, 5).map((x) => `${x.name} ${x.n}`).join(', ');
  const counted = (c) => `${c.today} today, ${c.week} this week, ${c.month} in 30 days, ${c.ever} ever. `
      + (c.versions?.length ? `Versions: ${top(c.versions)}. ` : '')
      + (c.distros?.length ? `Distributions: ${top(c.distros)}. ` : '');
  $('players').textContent = !players ? 'The count is not available.'
    : counted(players) + 'Only computers with the update check turned on are counted.';
  $('vstenv-installs').textContent = !vstenvInstalls ? 'The count is not available.'
    : counted(vstenvInstalls) + 'Only computers that have not turned the count off under Health are counted.';
  // Which plugins load, from the computers that share it; the failing ones first, as they are what needs work.
  const plugins = (compatReport?.plugins || []).slice().sort((a, b) => ((b.fails + b.broken) - (a.fails + a.broken)) || (b.computers - a.computers));
  $('compat-report').textContent = !compatReport ? 'The report is not available.'
    : `${plural(compatReport.computers, 'computer')} shared, ${plugins.length} plugins and apps. `
      + (plugins.length ? plugins.slice(0, 40).map((x) => `${x.name} (${x.format}${x.vendor ? ', ' + x.vendor : ''}): `
          + [x.installs ? `${x.loads} of ${x.installs} ${x.format === 'App' ? 'open' : 'load'}` : '',
             x.works || x.broken ? `${x.works} say it works, ${x.broken} not` + (Object.keys(x.problems || {}).length ? ` (${Object.entries(x.problems).map(([k, n]) => k + ' ' + n).join(', ')})` : '') : '',
             x.notes?.length ? `"${x.notes.join('" "')}"` : ''].filter(Boolean).join(', ')).join('; ') + '.' : '');
  const byId = new Map(sounds.map((s) => [s.id, s]));
  const bannedUids = new Set(banned.map((b) => b.uid));

  $('reports').replaceChildren(...(reports.length ? reports.map((r) => {
    const s = byId.get(r.soundId);
    const reporterBanned = bannedUids.has(r.uid);
    if (r.recipeId) {
      const rec = recipes.find((x) => x.id === r.recipeId);
      return el('li', {},
        el('div', {},
          el('span', { class: 'reason', text: r.reason }),
          el('span', { class: 'on' }, 'On the recipe for ', el('b', { text: rec ? rec.name : `${r.recipeName || 'a recipe'} (gone)` }),
            ` · ${formatDate(r.createdAt)} · reported by `, el('code', { text: r.uid }))),
        rec && el('button', { class: 'button quiet small', type: 'button', text: rec.hidden ? 'Unhide' : 'Hide', onclick: () => hideRecipe(rec, !rec.hidden) }),
        el('button', { class: 'button quiet small', type: 'button', text: 'Dismiss', onclick: () => dismiss(r) }),
        el('button', { class: 'button quiet small danger', type: 'button', text: reporterBanned ? 'Unban reporter' : 'Ban reporter',
                       onclick: () => (reporterBanned ? unban(r.uid) : ban(r.uid, 'the player who sent this report')) }));
    }
    if (r.noteId) {
      const writerBanned = bannedUids.has(r.noteUid);
      return el('li', {},
        el('div', {},
          el('span', { class: 'reason', text: r.reason }),
          el('span', { class: 'on' }, 'On a note by ', el('b', { text: r.noteName || 'a player' }), ' under ', el('b', { text: s ? s.name : `${r.soundName || 'a sound'} (gone)` }),
            ': “', el('span', { text: r.noteText }), `” · ${formatDate(r.createdAt)} · reported by `, el('code', { text: r.uid }))),
        el('button', { class: 'button quiet small danger', type: 'button', text: 'Remove the note', onclick: async () => {
          try { await api('DELETE', `/notes/${encodeURIComponent(r.noteId)}`); notesOf.delete(r.soundId); await loadAdminData(); if (s && openNotes.has(s.id)) fetchNotes(s); }
          catch (e) { status(e.message, true); } } }),
        el('button', { class: 'button quiet small', type: 'button', text: 'Dismiss', onclick: () => dismiss(r) }),
        r.noteUid && el('button', { class: 'button quiet small danger', type: 'button', text: writerBanned ? 'Unban writer' : 'Ban writer',
                                    onclick: () => (writerBanned ? unban(r.noteUid) : ban(r.noteUid, r.noteName || 'the player who wrote this note')) }));
    }
    return el('li', {},
      el('div', {},
        el('span', { class: 'reason', text: r.reason }),
        el('span', { class: 'on' }, 'On ', el('b', { text: s ? s.name : `${r.soundName || 'a sound'} (gone)` }),
          ` · ${formatDate(r.createdAt)} · reported by `, el('code', { text: r.uid }))),
      s && el('button', { class: 'button quiet small', type: 'button', text: s.hidden ? 'Unhide' : 'Hide', onclick: () => setHidden(s, !s.hidden) }),
      el('button', { class: 'button quiet small', type: 'button', text: 'Dismiss', onclick: () => dismiss(r) }),
      el('button', {
        class: 'button quiet small danger', type: 'button',
        text: reporterBanned ? 'Unban reporter' : 'Ban reporter',
        title: 'The report carries the reporter’s uid. To ban a sound’s sharer, use Ban sharer on its card.',
        onclick: () => (reporterBanned ? unban(r.uid) : ban(r.uid, 'the player who sent this report')),
      }));
  }) : [el('li', { class: 'empty', text: 'No reports.' })]));

  $('banned').replaceChildren(...(banned.length ? banned.map((b) =>
    el('li', {},
      el('div', {}, el('span', { text: b.reason || 'No reason written down' }),
        el('span', { class: 'uid' }, el('code', { text: b.uid }), ` · since ${formatDate(b.createdAt)}`)),
      el('button', { class: 'button quiet small', type: 'button', text: 'Unban', onclick: () => unban(b.uid) })))
    : [el('li', { class: 'empty', text: 'Nobody is banned.' })]));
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
    if (r) {
      const blob = await r.blob();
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
    renderAdmin();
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
    renderAdmin();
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

async function dismiss(r) {
  try {
    await api('DELETE', `/admin/reports/${encodeURIComponent(r.id)}`);
    reports = reports.filter((x) => x.id !== r.id);
    renderAdmin();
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

function fillKinds(selected, effects = false) {
  $('kind').replaceChildren(...kindsFor(effects).map((k) => el('option', { value: k, text: k, selected: k === selected })));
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
  $('file-label').textContent = s ? 'A newer version of it (optional)' : 'Sound or effects file';
  $('licence-field').hidden = !!s;          // shown again once a new file is chosen
  $('share-title').textContent = s ? `Change "${s.name}"` : 'Share a sound or a set of effects';
  $('share-help').hidden = !!s;
  $('submit').textContent = s ? 'Save the changes' : 'Share it';
  $('file').value = '';
  $('file-name').textContent = s ? `Keep the file it has, or choose a ${isEffects(s) ? '.stagerig-effects' : '.stagerig-sound'} file to put in its place…` : 'Choose a .stagerig-sound or .stagerig-effects file…';
  $('name').value = s ? s.name : '';
  $('about').value = s ? (s.about || '') : '';
  $('licence').checked = false;
  fillKinds(s ? s.kind : 'Other', isEffects(s));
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
  formError('');
  if (!file) return;
  $('file-name').textContent = `${file.name} (${formatSize(file.size)})`;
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
  if (editing && isEffects(editing) !== effects) {
    formError(effects ? 'That is a set of effects: a sound is replaced by a sound.' : 'That is a sound: a set of effects is replaced by a set of effects.');
    return;
  }
  if (sound.stagerigSound > 1 || sound.stagerigEffects > 1) {
    formError('That sound was saved by a newer StageRig than this page knows. Update the page, or share it from StageRig.');
    return;
  }
  shareFile = { sound, text, effects, plugins: pluginsIn(effects ? { effects: sound.effects } : sound.program) };
  $('licence').checked = false;
  $('licence-field').hidden = false;
  if (!editing) {           // a change keeps the listed name, kind and sentence unless they are edited
    $('name').value = String(sound.name || file.name.replace(/\.stagerig-(sound|effects)$/i, '')).slice(0, 60);
    $('about').value = String(sound.about || '').slice(0, 300);
    fillKinds(kindsFor(effects).includes(sound.kind) ? sound.kind : 'Other', effects);
    updateCounts();
  }
  const names = shareFile.plugins.map((p) => p.name);
  $('plugins-line').replaceChildren(effects ? 'Its effects: ' : 'Plays through: ', el('b', { text: names.length ? names.join(', ') : 'StageRig’s own instruments only' }));
}

async function submitShare(ev) {
  ev.preventDefault();
  formError('');
  const name = $('name').value.trim();
  const kind = $('kind').value;
  const about = $('about').value.trim();
  if (!name) return formError('Give it a name.');
  if (name.length > 60) return formError('The name is too long: 60 characters at most.');
  if (!kindsFor(shareFile ? shareFile.effects : isEffects(editing)).includes(kind)) return formError('Choose a kind.');
  if (about.length > 300) return formError('The sentence is too long: 300 characters at most.');

  const form = $('share-form');
  form.classList.add('busy');
  try {
    let done;
    if (editing && !shareFile) {
      await api('PATCH', `/sounds/${encodeURIComponent(editing.id)}`, { name, kind, about });
      Object.assign(editing, { name, kind, about });
      done = `"${name}" is updated.`;
    } else {
      if (!shareFile) return formError('Choose the file first.');
      if (!$('licence').checked) return formError('Tick the box: the library only takes what its makers place in the public domain.');

      // The file carries its own name, kind and sentence: write the edited
      // ones back so the file and the listing agree.
      const sound = { ...shareFile.sound, name, kind };
      if (about) sound.about = about; else delete sound.about;
      if (sound.program && typeof sound.program === 'object') sound.program = stripPaths({ ...sound.program, name });
      if (shareFile.effects) sound.effects = stripPaths({ effects: sound.effects }).effects;
      const file = JSON.stringify(sound);
      if (new Blob([file]).size >= MAX_FILE) return formError('That file is over 1 MB.');

      const entry = { name, kind, about, plugins: shareFile.plugins, file };
      if (typeof sound.stagerigVersion === 'string') entry.stagerigVersion = sound.stagerigVersion.slice(0, 40);
      if (editing) {
        // A newer version in its place: its id, stars and downloads stay
        await api('PUT', `/sounds/${encodeURIComponent(editing.id)}`, entry);
        done = `"${name}" is replaced with the new file.`;
      } else {
        await api('POST', '/sounds', entry);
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
  renderAdmin();
  if (message && view === 'recipes' && !$('status').classList.contains('error')) status(message);
}

function renderRecipeKinds() {
  $('recipe-kinds').replaceChildren(...['All', ...Object.keys(RECIPE_KINDS)].map((kind) =>
    el('button', {
      type: 'button', role: 'tab', 'aria-selected': String(kind === recipeKind), text: kind === 'All' ? 'All' : `${RECIPE_KINDS[kind]}s`,
      onclick: () => { recipeKind = kind; renderRecipeKinds(); renderRecipes(); },
    })));
}

function recipeMatches(r) {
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
    if (recipes.length === 0) status('No recipes yet. They come from VST Environment: Troubleshoot, then Share this recipe…');
    else if (shown.length === 0) status('No recipe matches. Try another word, or another kind.');
    else status(shown.length === recipes.length ? '' : `${plural(shown.length, 'recipe')} of ${recipes.length}`);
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
    isAdmin() && el('button', { class: 'button quiet small', type: 'button', text: r.hidden ? 'Unhide' : 'Hide', onclick: () => hideRecipe(r, !r.hidden) }));

  return el('li', { class: `sound${r.hidden ? ' is-hidden' : ''}${r.id === recipeTarget ? ' is-target' : ''}`, 'data-id': r.id },
    el('div', { class: 'sound-head' }, el('h3', { text: r.name }), el('span', { class: 'pill', text: RECIPE_KINDS[r.kind] || r.kind })),
    r.hidden && el('span', { class: 'flag', text: 'Hidden: only admins see this' }),
    r.why && el('p', { class: 'about', text: r.why }),
    settingsList(r.settings), tally, meta, actions);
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
    renderAdmin();
    status(`The recipe for "${r.name}" is gone.`);
  } catch (e) {
    status(e.message, true);
  }
}

async function hideRecipe(r, hidden) {
  try {
    await api('PATCH', `/recipes/${encodeURIComponent(r.id)}`, { hidden });
    r.hidden = hidden;
    renderRecipes();
    renderAdmin();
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
  reports = [];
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
$('ban-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const uid = $('ban-uid').value.trim();
  if (!uid) return;
  ban(uid, `the player with the uid ${uid}`).then(() => { $('ban-uid').value = ''; });
});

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
