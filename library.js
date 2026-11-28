// The community library page. The data it reads and writes is library/SCHEMA.md;
// the rules that check it are library/firestore.rules and library/storage.rules.

// ---- The Firebase project ---------------------------------------------------
//
// From the Firebase console: Project settings > Your apps > Web app > Config.
// Only these five are needed. None of them is a secret: the rules are what
// keep the data safe.

const firebaseConfig = {
  apiKey: 'YOUR_API_KEY',
  authDomain: 'YOUR_PROJECT_ID.firebaseapp.com',
  projectId: 'YOUR_PROJECT_ID',
  storageBucket: 'YOUR_PROJECT_ID.firebasestorage.app',
  appId: 'YOUR_APP_ID',
};

// Open the page as library.html?emulator (or from localhost) and it talks to
// the local emulators instead (library/README.md). `?emulator=8081` moves the
// Firestore emulator's port, for when something else sits on 8080.
const emulatorFirestorePort = new URLSearchParams(location.search).get('emulator');
const useEmulator = emulatorFirestorePort !== null
  || ((location.hostname === 'localhost' || location.hostname === '127.0.0.1') && !location.search.includes('live'));

const emulatorConfig = {
  apiKey: 'demo-no-key',
  authDomain: 'localhost',
  projectId: 'demo-stagerig',
  storageBucket: 'demo-stagerig.appspot.com',
  appId: '1:0:web:demo',
};

// ---- Firebase ------------------------------------------------------------------

import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, connectAuthEmulator, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged }
  from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { getFirestore, connectFirestoreEmulator, collection, doc, getDoc, getDocs, query, where,
         setDoc, addDoc, updateDoc, deleteDoc, serverTimestamp, increment }
  from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
import { getStorage, connectStorageEmulator, ref, uploadBytes, getDownloadURL, deleteObject }
  from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-storage.js';

const app = initializeApp(useEmulator ? emulatorConfig : firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const storage = getStorage(app);

if (useEmulator) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', Number(emulatorFirestorePort) || 8080);
  connectStorageEmulator(storage, '127.0.0.1', 9199);
}

// ---- What a sound is ------------------------------------------------------------

// StageRig's twelve kinds, in its order.
const KINDS = ['Pianos & Keys', 'Organs', 'Guitars', 'Bass', 'Strings', 'Woodwinds',
               'Brass', 'Mallets & Bells', 'Drums & Percussion', 'Synths', 'Voices', 'Other'];

const MAX_FILE = 1024 * 1024;       // a sound is a few KB; a megabyte is a plugin state gone wrong

// ---- State -----------------------------------------------------------------------

let sounds = [];            // every sound this viewer may see, newest first
let user = null;            // the signed-in Firebase user, or null
let isAdmin = false;
let amBanned = false;
let banned = new Map();     // uid -> reason, admins only
let reports = [];           // admins only
let kindFilter = 'All';
let searchText = '';
let editing = null;         // the sound the share form is changing, or null when sharing a new one
let shareFile = null;       // { bytes, program } parsed from the chosen file

// ---- The page ---------------------------------------------------------------------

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

function formatDate(ts) {
  const d = ts && typeof ts.toDate === 'function' ? ts.toDate() : null;
  return d ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'just now';
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// "Alice Beaumont" -> "Alice B."; one word stays as it is.
function shortName(displayName) {
  const words = (displayName || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'A player';
  if (words.length === 1) return words[0].slice(0, 80);
  return `${words[0]} ${words[words.length - 1][0]}.`.slice(0, 80);
}

// A file name a browser will save: the sound's name with the risky characters out.
function fileNameFor(sound) {
  const clean = sound.name.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'sound';
  return `${clean}.stagerig-sound`;
}

// What the signed-in user may do, and which error to show when Firebase says no.
function explain(e, doing) {
  const code = e && e.code ? String(e.code) : '';
  if (code.includes('permission-denied') || code.includes('unauthorized')) {
    if (amBanned) return 'Sharing is turned off for your account.';
    return `The library did not allow that (${doing}). If you are signed in and it keeps happening, report it on GitHub.`;
  }
  if (code.includes('popup-closed') || code.includes('cancelled-popup')) return '';
  if (code.includes('unavailable') || code.includes('network')) return 'Could not reach the library. Check your connection and try again.';
  return `Something went wrong while ${doing}: ${e && e.message ? e.message : e}`;
}

// ---- Loading ---------------------------------------------------------------------------

// Until the Firebase project exists, the config above is placeholders: say so
// rather than fail on them (StageRig's window says the same).
const libraryOpen = useEmulator || firebaseConfig.projectId !== 'YOUR_PROJECT_ID';

async function loadSounds() {
  if (!libraryOpen) {
    status('The community library is not open yet. It comes with a later StageRig; for now, StageRig Sounds and Ready sound have what there is.');
    return;
  }
  status('Loading the sounds…');
  try {
    // Admins see everything, hidden sounds included. Everyone else may only
    // ask for the ones that are not hidden; the rules refuse a wider query.
    // No orderBy on the server: sorted here, so no index is needed.
    const q = isAdmin ? collection(db, 'sounds') : query(collection(db, 'sounds'), where('hidden', '==', false));
    const snap = await getDocs(q);
    sounds = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    sounds.sort((a, b) => millis(b.createdAt) - millis(a.createdAt));
    status('');
  } catch (e) {
    sounds = [];
    status(explain(e, 'loading the sounds'), true);
  }
  render();
}

function millis(ts) {
  return ts && typeof ts.toMillis === 'function' ? ts.toMillis() : 0;
}

async function loadAdminData() {
  try {
    const [b, r] = await Promise.all([getDocs(collection(db, 'banned')), getDocs(collection(db, 'reports'))]);
    banned = new Map(b.docs.map((d) => [d.id, d.data().reason || '']));
    reports = r.docs.map((d) => ({ id: d.id, ...d.data() }));
    reports.sort((x, y) => millis(y.createdAt) - millis(x.createdAt));
  } catch (e) {
    status(explain(e, 'loading the reports'), true);
  }
  renderAdmin();
}

// ---- Rendering --------------------------------------------------------------------------

function renderKinds() {
  const bar = $('kinds');
  bar.replaceChildren(...['All', ...KINDS].map((kind) =>
    el('button', {
      type: 'button', role: 'tab', 'aria-selected': String(kind === kindFilter), text: kind,
      onclick: () => { kindFilter = kind; renderKinds(); render(); },
    })));
}

function matches(sound) {
  if (kindFilter !== 'All' && sound.kind !== kindFilter) return false;
  if (!searchText) return true;
  const hay = [sound.name, sound.about, sound.uploaderName, sound.kind,
               ...(sound.plugins || []).flatMap((p) => [p.name, p.maker])]
    .join(' ').toLowerCase();
  return searchText.split(/\s+/).every((word) => hay.includes(word));
}

function render() {
  const list = $('sounds');
  const shown = sounds.filter(matches);
  list.replaceChildren(...shown.map(card));
  if (!$('status').classList.contains('error')) {
    if (sounds.length === 0) status('Nothing here yet. Sign in to share the first sound.');
    else if (shown.length === 0) status('No sound matches. Try another word, or another kind.');
    else status(shown.length === sounds.length ? '' : `${plural(shown.length, 'sound')} of ${sounds.length}`);
  }
}

function card(s) {
  const mine = user && s.uploaderUid === user.uid;
  const plugins = (s.plugins || []).filter((p) => p && p.name);

  const needs = plugins.length
    ? el('p', { class: 'needs' }, el('span', { class: 'label', text: 'Plays through' }),
        ...plugins.map((p) => el('span', { class: 'one', text: p.name, title: [p.format, p.maker].filter(Boolean).join(', ') })))
    : el('p', { class: 'needs' }, el('span', { class: 'label', text: 'Plays through' }),
        el('span', { class: 'one', text: 'nothing to install: StageRig’s own instruments' }));

  const meta = el('p', { class: 'meta' },
    'Shared by ', el('b', { text: s.uploaderName || 'a player' }),
    ` · ${formatDate(s.createdAt)} · ${formatSize(s.size || 0)} · ${plural(s.downloads || 0, 'download')}`);

  const actions = el('div', { class: 'sound-actions' },
    el('button', { class: 'button primary small', type: 'button', text: 'Download', onclick: (ev) => download(s, ev.currentTarget) }),
    el('button', { class: 'button quiet small', type: 'button', text: 'Report', onclick: () => report(s) }),
    mine && el('button', { class: 'button quiet small', type: 'button', text: 'Edit', onclick: () => openShare(s) }),
    (mine || isAdmin) && el('button', { class: 'button quiet small danger', type: 'button', text: 'Remove', onclick: () => remove(s) }),
    isAdmin && el('button', { class: 'button quiet small', type: 'button', text: s.hidden ? 'Unhide' : 'Hide', onclick: () => setHidden(s, !s.hidden) }),
    isAdmin && !mine && el('button', {
      class: 'button quiet small danger', type: 'button',
      text: banned.has(s.uploaderUid) ? 'Unban uploader' : 'Ban uploader',
      onclick: () => (banned.has(s.uploaderUid) ? unban(s.uploaderUid) : ban(s.uploaderUid, s)),
    }));

  return el('li', { class: `sound${s.hidden ? ' is-hidden' : ''}`, 'data-id': s.id },
    el('div', { class: 'sound-head' }, el('h3', { text: s.name }), el('span', { class: 'pill', text: s.kind })),
    s.hidden && el('span', { class: 'flag', text: 'Hidden: only admins see this' }),
    s.about && el('p', { class: 'about', text: s.about }),
    needs, meta, actions);
}

function renderAccount() {
  $('sign-in').hidden = !!user;
  $('who').hidden = !user;
  $('share-button').hidden = !user || amBanned;
  $('sign-out').hidden = !user;
  if (user) {
    $('who').replaceChildren('Signed in as ', el('b', { text: shortName(user.displayName) }),
      isAdmin ? ' (admin)' : '', amBanned ? '. Sharing is turned off for your account.' : '');
  }
  $('admin-panel').hidden = !isAdmin;
}

function renderAdmin() {
  if (!isAdmin) return;
  const byId = new Map(sounds.map((s) => [s.id, s]));

  $('reports').replaceChildren(...(reports.length ? reports.map((r) => {
    const id = String(r.target || '').replace(/^sounds\//, '');
    const s = byId.get(id);
    return el('li', {},
      el('div', {},
        el('span', { class: 'reason', text: r.reason }),
        el('span', { class: 'on' }, 'On ', el('b', { text: s ? s.name : `a sound that is gone (${id})` }),
          ` · ${formatDate(r.createdAt)} · reported by ${r.uid}`)),
      s && el('button', { class: 'button quiet small', type: 'button', text: s.hidden ? 'Unhide' : 'Hide', onclick: () => setHidden(s, !s.hidden) }),
      el('button', { class: 'button quiet small', type: 'button', text: 'Dismiss', onclick: () => dismiss(r) }));
  }) : [el('li', { class: 'empty', text: 'No reports.' })]));

  $('banned').replaceChildren(...(banned.size ? [...banned].map(([uid, reason]) =>
    el('li', {},
      el('div', {}, el('span', { text: reason || 'No reason written down' }), el('span', { class: 'uid', text: uid })),
      el('button', { class: 'button quiet small', type: 'button', text: 'Unban', onclick: () => unban(uid) })))
    : [el('li', { class: 'empty', text: 'Nobody is banned.' })]));
}

// ---- Downloading ----------------------------------------------------------------------------

async function download(s, button) {
  button.disabled = true;
  try {
    const url = await getDownloadURL(ref(storage, s.file));
    try {
      // Fetch it, so the saved file gets the sound's name. Needs the bucket
      // to allow this page's origin (library/README.md, CORS); if it does
      // not, fall back to opening the address, which still downloads.
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const blob = await r.blob();
      const a = el('a', { href: URL.createObjectURL(blob), download: fileNameFor(s) });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    } catch (_) {
      window.open(url, '_blank', 'noopener');
    }
    // Counting is the one thing anyone may write: downloads goes up by one.
    s.downloads = (s.downloads || 0) + 1;
    updateDoc(doc(db, 'sounds', s.id), { downloads: increment(1) }).catch(() => {});
    render();
  } catch (e) {
    status(explain(e, 'downloading the sound'), true);
  } finally {
    button.disabled = false;
  }
}

// ---- Reporting --------------------------------------------------------------------------------

async function report(s) {
  if (!user) {
    status('Sign in with Google to report a sound.');
    return;
  }
  const reason = window.prompt(`What is wrong with "${s.name}"? A sentence is enough: it is not the sharer's own work, it is broken, it is not a sound at all…`);
  if (reason === null) return;
  const text = reason.trim().slice(0, 300);
  if (!text) return;
  try {
    await addDoc(collection(db, 'reports'), { target: `sounds/${s.id}`, uid: user.uid, reason: text, createdAt: serverTimestamp() });
    status('Thank you. An admin will look at it.');
    if (isAdmin) loadAdminData();
  } catch (e) {
    status(explain(e, 'sending the report'), true);
  }
}

// ---- The owner's and the admin's buttons -----------------------------------------------------

async function remove(s) {
  if (!window.confirm(`Remove "${s.name}" from the library? People who downloaded it keep their copy.`)) return;
  try {
    await deleteDoc(doc(db, 'sounds', s.id));
    if (isAdmin) await deleteObject(ref(storage, s.file)).catch(() => {});     // only admins may delete files
    sounds = sounds.filter((x) => x.id !== s.id);
    render();
    renderAdmin();
    status(`"${s.name}" is gone.`);
  } catch (e) {
    status(explain(e, 'removing the sound'), true);
  }
}

async function setHidden(s, hidden) {
  try {
    await updateDoc(doc(db, 'sounds', s.id), { hidden });
    s.hidden = hidden;
    render();
    renderAdmin();
  } catch (e) {
    status(explain(e, hidden ? 'hiding the sound' : 'showing the sound'), true);
  }
}

async function ban(uid, s) {
  const reason = window.prompt(`Ban ${s.uploaderName || 'this player'} from sharing? Write why, for the record.`);
  if (reason === null) return;
  try {
    await setDoc(doc(db, 'banned', uid), { reason: reason.trim().slice(0, 300) });
    banned.set(uid, reason.trim());
    render();
    renderAdmin();
  } catch (e) {
    status(explain(e, 'banning'), true);
  }
}

async function unban(uid) {
  try {
    await deleteDoc(doc(db, 'banned', uid));
    banned.delete(uid);
    render();
    renderAdmin();
  } catch (e) {
    status(explain(e, 'unbanning'), true);
  }
}

async function dismiss(r) {
  try {
    await deleteDoc(doc(db, 'reports', r.id));
    reports = reports.filter((x) => x.id !== r.id);
    renderAdmin();
  } catch (e) {
    status(explain(e, 'dismissing the report'), true);
  }
}

// ---- Sharing a sound ------------------------------------------------------------------------------

// Every plugin a program plays through: the instrument in each slot, the
// effects on it, its MIDI plugins, and the effects on the whole program.
// Stand-ins (`orElse`) are left out: they are what to use when the real one
// is missing, not what the sound needs. Each `plugin` is JUCE's <PLUGIN .../>
// element as a string.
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
    // an LV2 URI, a VST3 path; for an SFZ only the file's name, since the
    // path is the sharer's.
    let id = (node.getAttribute('file') || '').slice(0, 500);
    if (p.format === 'SFZ') id = id.split('/').pop();
    if (id) p.id = id;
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
  return out.slice(0, 24);
}

function formError(text) {
  const p = $('form-error');
  p.textContent = text || '';
  p.hidden = !text;
}

function fillKinds(selected) {
  $('kind').replaceChildren(...KINDS.map((k) => el('option', { value: k, text: k, selected: k === selected })));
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
  $('file-field').hidden = !!s;
  $('licence-field').hidden = !!s;
  $('share-title').textContent = s ? `Change "${s.name}"` : 'Share a sound';
  $('share-help').hidden = !!s;
  $('submit').textContent = s ? 'Save the changes' : 'Share it';
  $('file').value = '';
  $('file-name').textContent = 'Choose a .stagerig-sound file…';
  $('name').value = s ? s.name : '';
  $('about').value = s ? (s.about || '') : '';
  $('licence').checked = false;
  fillKinds(s ? s.kind : 'Other');
  $('plugins-line').textContent = '';
  updateCounts();
  $('share-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  ($('file-field').hidden ? $('name') : $('file')).focus();
}

function closeShare() {
  $('share-panel').hidden = true;
  editing = null;
  shareFile = null;
}

async function chooseFile(file) {
  shareFile = null;
  $('plugins-line').textContent = '';
  formError('');
  if (!file) return;
  $('file-name').textContent = `${file.name} (${formatSize(file.size)})`;
  if (file.size >= MAX_FILE) {
    formError('That file is over 1 MB. A sound is a few KB; this one carries something that does not belong in it.');
    return;
  }
  let sound;
  try {
    sound = JSON.parse(await file.text());
  } catch (_) {
    formError('That is not a StageRig sound file.');
    return;
  }
  if (!sound || typeof sound !== 'object' || !(sound.stagerigSound >= 1) || !sound.program || typeof sound.program !== 'object') {
    formError('That is not a StageRig sound file.');
    return;
  }
  if (sound.stagerigSound > 1) {
    formError('That sound was saved by a newer StageRig than this page knows. Update the page, or share it from StageRig.');
    return;
  }
  shareFile = { sound, plugins: pluginsIn(sound.program) };
  $('name').value = String(sound.name || file.name.replace(/\.stagerig-sound$/i, '')).slice(0, 60);
  $('about').value = String(sound.about || '').slice(0, 300);
  fillKinds(KINDS.includes(sound.kind) ? sound.kind : 'Other');
  updateCounts();
  const names = shareFile.plugins.map((p) => p.name);
  $('plugins-line').replaceChildren('Plays through: ', el('b', { text: names.length ? names.join(', ') : 'StageRig’s own instruments only' }));
}

async function submitShare(ev) {
  ev.preventDefault();
  formError('');
  const name = $('name').value.trim();
  const kind = $('kind').value;
  const about = $('about').value.trim();
  if (!name) return formError('Give the sound a name.');
  if (name.length > 60) return formError('The name is too long: 60 characters at most.');
  if (!KINDS.includes(kind)) return formError('Choose a kind.');
  if (about.length > 300) return formError('The sentence is too long: 300 characters at most.');

  const form = $('share-form');
  form.classList.add('busy');
  try {
    if (editing) {
      await updateDoc(doc(db, 'sounds', editing.id), { name, kind, about });
      Object.assign(editing, { name, kind, about });
      status(`"${name}" is updated.`);
    } else {
      if (!shareFile) return formError('Choose the sound file first.');
      if (!$('licence').checked) return formError('Tick the box: the library only takes sounds their makers place in the public domain.');

      // The file carries its own name, kind and sentence: write the edited
      // ones back so the file and the listing agree.
      const sound = { ...shareFile.sound, name, kind };
      if (about) sound.about = about; else delete sound.about;
      const bytes = new Blob([JSON.stringify(sound)], { type: 'application/json' });
      if (bytes.size >= MAX_FILE) return formError('That file is over 1 MB.');

      // The document first, under a fresh id, then the file under that id.
      const docRef = doc(collection(db, 'sounds'));
      const data = {
        name, kind, about,
        plugins: shareFile.plugins,
        file: `sounds/${docRef.id}.stagerig-sound`,
        size: bytes.size,
        uploaderUid: user.uid,
        uploaderName: shortName(user.displayName),
        licence: 'CC0-1.0',
        createdAt: serverTimestamp(),
        downloads: 0,
        stars: 0,
        hidden: false,
      };
      await setDoc(docRef, data);
      try {
        await uploadBytes(ref(storage, data.file), bytes, { contentType: 'application/json' });
      } catch (e) {
        await deleteDoc(docRef).catch(() => {});        // no file, no listing
        throw e;
      }
      status(`"${name}" is in the library. Thank you.`);
    }
    closeShare();
    await loadSounds();
  } catch (e) {
    formError(explain(e, editing ? 'saving the changes' : 'sharing the sound') || 'Something went wrong.');
  } finally {
    form.classList.remove('busy');
  }
}

// ---- Signing in -------------------------------------------------------------------------------------

async function signIn() {
  try {
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (e) {
    const text = explain(e, 'signing in');
    if (text) status(text, true);
  }
}

onAuthStateChanged(auth, async (u) => {
  user = u;
  isAdmin = false;
  amBanned = false;
  banned = new Map();
  reports = [];
  closeShare();
  if (user) {
    // You may read your own admin and banned docs, to learn where you stand.
    const [a, b] = await Promise.all([
      getDoc(doc(db, 'admins', user.uid)).catch(() => null),
      getDoc(doc(db, 'banned', user.uid)).catch(() => null),
    ]);
    isAdmin = !!(a && a.exists());
    amBanned = !!(b && b.exists());
  }
  renderAccount();
  await loadSounds();
  if (isAdmin) await loadAdminData();
});

// ---- Wiring ------------------------------------------------------------------------------------------

$('sign-in').addEventListener('click', signIn);
$('sign-out').addEventListener('click', () => signOut(auth));
$('share-button').addEventListener('click', () => openShare());
$('cancel').addEventListener('click', closeShare);
$('share-form').addEventListener('submit', submitShare);
$('file').addEventListener('change', (ev) => chooseFile(ev.target.files[0]));
$('name').addEventListener('input', updateCounts);
$('about').addEventListener('input', updateCounts);
$('search').addEventListener('input', (ev) => { searchText = ev.target.value.trim().toLowerCase(); render(); });

$('sign-in').hidden = false;
renderKinds();
fillKinds('Other');
