// The community library: a Cloudflare Worker over D1 (the index) and R2 (the
// files). ../SCHEMA.md is the contract; StageRig's Library.cpp and the page's
// library.js both follow it. Plain JavaScript, no framework: the whole API is
// the `routes` table below.

const KINDS = ['Pianos & Keys', 'Organs', 'Guitars', 'Bass', 'Strings', 'Woodwinds',
               'Brass', 'Mallets & Bells', 'Drums & Percussion', 'Synths', 'Voices', 'Other'];
// A set of effects kept as it was set (a .stagerig-effects file) is shared beside the sounds: same table, `what` = 'effects'.
const EFFECT_KINDS = ['EQ and tone', 'Dynamics', 'Reverb and delay', 'Chorus and movement', 'Guitar and bass', 'Vocal', 'Other'];
// A song (the song.json of a .stagerig-song: its sounds, parts, tempo, key) is in the table too, `what` = 'song'; its charts are files of their own.
const SONG_KINDS = ['Pop', 'Rock', 'Soul and funk', 'Blues', 'Jazz', 'Country and folk', 'Gospel and worship', 'Latin', 'Electronic', 'Classical', 'Stage and screen', 'Other'];
const kindsOf = (what) => what === 'effects' ? EFFECT_KINDS : what === 'song' ? SONG_KINDS : KINDS;
const extOf = (what) => what === 'effects' ? '.stagerig-effects' : what === 'song' ? '.json' : '.stagerig-sound';
const MAX_SONG = 4 * 1024 * 1024;    // every sound of it, as text
const MAX_CHART = 10 * 1024 * 1024, MAX_CHARTS = 12, MAX_ALL_CHARTS = 25 * 1024 * 1024;
// The charts a stand shows (StageRig's isChartFile), and what each is served as. What a browser could run a script from is a download.
const CHART_TYPES = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
                      txt: 'text/plain; charset=utf-8', cho: 'text/plain; charset=utf-8', crd: 'text/plain; charset=utf-8',
                      chordpro: 'text/plain; charset=utf-8', chopro: 'text/plain; charset=utf-8',
                      musicxml: 'application/octet-stream', mxl: 'application/octet-stream', xml: 'application/octet-stream',
                      gp: 'application/octet-stream', gpx: 'application/octet-stream', gp5: 'application/octet-stream', gp4: 'application/octet-stream', gp3: 'application/octet-stream' };
const MAX_FILE = 1024 * 1024;        // a sound is a few KB; a megabyte is a plugin state gone wrong
const SHARES_A_DAY = 30;
// vstenv's recipes: a knob is a short word, a value a short word. The fixed
// menus themselves live in vstenv (recipes.py), which cleans the table again
// when it fetches it, so a knob this does not know is still refused there.
const RECIPE_KINDS = ['programs', 'plugins', 'installs'];
const KNOB = /^[a-z][a-z0-9_]{0,31}$/, KNOB_VALUE = /^[a-z0-9][a-z0-9_.-]{0,31}$/;
const ENV_KEYS = ['gpu', 'session', 'distribution', 'wine', 'dxvk', 'vstenv'];
const SESSION_DAYS = 90;
// Signing in with a code sent by email: how long a code lasts, how many wrong
// guesses it survives, and how many codes one address, one sender and the whole
// library may ask for (the last protects the mail quota).
const CODE_MINUTES = 15, CODE_TRIES = 5;
const CODES_PER_ADDRESS = 3, CODES_PER_ADDRESS_A_DAY = 10, CODES_PER_SENDER_AN_HOUR = 10, CODES_A_DAY = 1000;

// ---- Answers -------------------------------------------------------------------

class Fail extends Error { constructor (status, message) { super (message); this.status = status; } }

function json (body, status = 200, extra = {}) {
  return new Response (JSON.stringify (body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...extra } });
}

function corsHeaders (request, env) {
  const origin = request.headers.get ('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split (',').map ((s) => s.trim()).filter (Boolean);
  const dev = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test (origin);
  const ok = allowed.includes (origin) || dev;
  return ok ? { 'Access-Control-Allow-Origin': origin,
                'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
                'Access-Control-Allow-Headers': 'Authorization, Content-Type',
                'Access-Control-Max-Age': '86400', 'Vary': 'Origin' } : {};
}

// ---- Small things ---------------------------------------------------------------

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
function randomId (n = 20) {
  const bytes = crypto.getRandomValues (new Uint8Array (n));
  return Array.from (bytes, (b) => ALPHABET[b % ALPHABET.length]).join ('');
}

const b64url = {
  encode: (bytes) => btoa (String.fromCharCode (...bytes)).replace (/\+/g, '-').replace (/\//g, '_').replace (/=+$/, ''),
  decode: (s) => Uint8Array.from (atob (s.replace (/-/g, '+').replace (/_/g, '/').padEnd (s.length + (4 - s.length % 4) % 4, '=')), (c) => c.charCodeAt (0)),
};
const utf8 = new TextEncoder();
const text = (bytes) => new TextDecoder().decode (bytes);

function now() { return new Date().toISOString(); }

/** First name and an initial: enough to say who shared a sound, no more. */
function shortName (full, email) {
  let name = (full || '').trim();
  if (!name && email) name = email.split ('@')[0];
  const parts = name.split (/\s+/).filter (Boolean);
  if (parts.length > 1) return parts[0] + ' ' + parts[parts.length - 1][0] + '.';
  return parts[0] || 'A player';
}

function str (v, max, what, { required = false } = {}) {
  if (v === undefined || v === null) { if (required) throw new Fail (400, `${what} is missing`); return ''; }
  if (typeof v !== 'string') throw new Fail (400, `${what} must be text`);
  const t = v.trim();
  if (required && !t) throw new Fail (400, `${what} is missing`);
  if (t.length > max) throw new Fail (400, `${what} is too long (${max} letters at most)`);
  return t;
}

/* A web address that is opened on a player's computer: http(s), and no character a shell could read as more
   than text. StageRig up to 0.1.161 handed the address to a shell inside double quotes, where $(...) and
   backticks run as commands; a browser needs none of these characters unencoded. */
const WEB_ADDRESS = /^https?:\/\/[^\s"'`$\\;|<>(){}\u0000-\u001f\u007f]+$/i;

/* A path under somebody's home folder says who they are: the folder becomes "~". A web address that
   happens to have /home/ in it is left alone (the match starts a path, it is not in the middle of one). */
function noHome (s) {
  return s.replace (/(^|[\s"'=:;,|(\[]|file:\/\/)\/(?:home|Users)\/[^\/\s"'|]+/g, '$1~')
          .replace (/(^|[\s"'=;,|(\[])[A-Za-z]:[\\\/]Users[\\\/][^\\\/\s"'|]+/g, '$1~');
}

/* A shared file with every home folder in it taken out: what is stored, and what is served (files stored
   before this was checked are cleaned on their way out). The text as it was when there is nothing to take out. */
function scrubFile (fileText) {
  let parsed, changed = false;
  try { parsed = JSON.parse (fileText); } catch { return fileText; }
  const walk = (v) => {
    if (typeof v === 'string') { const t = noHome (v); if (t !== v) changed = true; return t; }
    if (Array.isArray (v)) return v.map (walk);
    if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys (v)) o[k] = walk (v[k]); return o; }
    return v;
  };
  const out = walk (parsed);
  return changed ? JSON.stringify (out) : fileText;
}

/* The plugins of a row as they are given out: rows from before the checks above lose an address that is
   not safe to open and a home folder in an id. */
function pluginsOut (stored) {
  let list;
  try { list = JSON.parse (stored || '[]'); } catch { return []; }
  if (!Array.isArray (list)) return [];
  return list.map ((p) => {
    if (!p || typeof p !== 'object') return p;
    const out = { ...p };
    if (typeof out.id === 'string') out.id = noHome (out.id);
    if (out.source !== undefined && !(typeof out.source === 'string' && WEB_ADDRESS.test (out.source))) delete out.source;
    return out;
  });
}

function pluginsOf (v) {
  if (v === undefined) return [];
  if (!Array.isArray (v) || v.length > 64) throw new Fail (400, 'plugins must be a list');
  return v.map ((p) => {
    if (!p || typeof p !== 'object') throw new Fail (400, 'each plugin must be {name, format, maker}');
    const out = { name: str (p.name, 120, "a plugin's name", { required: true }),
                  format: str (p.format, 40, "a plugin's format"), maker: str (p.maker, 120, "a plugin's maker") };
    const id = str (p.id, 500, "a plugin's id");
    if (id) out.id = noHome (id);
    if (p.bridged === true) out.bridged = true;     // a Windows plugin, through yabridge (vstenv) on the sharer's computer
    const stable = str (p.stableId, 200, "a plugin's stable id");
    if (stable) out.stableId = stable;              // what names it wherever it is installed: vst3:<class id>, clap:<id>, lv2:<uri>
    // A sampled instrument: the library its recordings are in, and a page for getting it. The recordings are
    // never in a sound, so this is how a player learns what to fetch. Only a web address is kept: it gets opened.
    const library = str (p.library, 120, "a sample library's name");
    if (library) out.library = library;
    const source = str (p.source, 300, "a sample library's web address");
    if (source && WEB_ADDRESS.test (source)) out.source = source;
    return out;
  });
}

// ---- Who is asking --------------------------------------------------------------

async function hmac (env, data) {
  const key = await crypto.subtle.importKey ('raw', utf8.encode (env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array (await crypto.subtle.sign ('HMAC', key, utf8.encode (data)));
}

async function makeSession (env, uid, name) {
  const payload = b64url.encode (utf8.encode (JSON.stringify ({ uid, name, exp: Date.now() + SESSION_DAYS * 86400000 })));
  return payload + '.' + b64url.encode (await hmac (env, payload));
}

/** The session the request carries, or null. Throws only for a bad token. */
async function sessionOf (request, env) {
  const h = request.headers.get ('Authorization') || '';
  if (!h.startsWith ('Bearer ')) return null;
  const [payload, sig] = h.slice (7).trim().split ('.');
  if (!payload || !sig) throw new Fail (401, 'Sign in again');
  const want = b64url.encode (await hmac (env, payload));
  if (want.length !== sig.length || !timingSafeEqual (want, sig)) throw new Fail (401, 'Sign in again');
  const s = JSON.parse (text (b64url.decode (payload)));
  if (!s.uid || !(s.exp > Date.now())) throw new Fail (401, 'Your sign-in has run out: sign in again');
  return s;
}

function timingSafeEqual (a, b) {
  let diff = 0;
  for (let i = 0; i < a.length; ++i) diff |= a.charCodeAt (i) ^ b.charCodeAt (i);
  return diff === 0;
}

async function needSession (request, env) {
  const s = await sessionOf (request, env);
  if (!s) throw new Fail (401, 'Sign in first');
  return s;
}

async function isAdmin (env, uid)  { return !!(await env.DB.prepare ('SELECT 1 FROM admins WHERE uid = ?').bind (uid).first()); }
async function isBanned (env, uid) { return !!(await env.DB.prepare ('SELECT 1 FROM banned WHERE uid = ?').bind (uid).first()); }

async function needAdmin (request, env) {
  const s = await needSession (request, env);
  if (!(await isAdmin (env, s.uid))) throw new Fail (403, 'Only the library\'s keepers can do that');
  return s;
}

// ---- Google's word for who it is ------------------------------------------------

let googleKeys = { keys: null, until: 0 };

/** Verifies a Google ID token: Google's signature, for one of our client ids,
    not expired. Returns { sub, name }. In development (DEV_FAKE_GOOGLE) the
    token may be plain JSON instead, so tests sign in without Google. */
async function verifyGoogle (env, token) {
  if (env.DEV_FAKE_GOOGLE === '1' && token.trim().startsWith ('{')) {
    const t = JSON.parse (token);
    if (!t.sub) throw new Fail (400, 'The test token needs a sub');
    return { sub: String (t.sub), name: shortName (t.name, t.email) };
  }
  const parts = token.split ('.');
  if (parts.length !== 3) throw new Fail (400, 'That is not a Google sign-in');
  let header, claims;
  try { header = JSON.parse (text (b64url.decode (parts[0]))); claims = JSON.parse (text (b64url.decode (parts[1]))); }
  catch { throw new Fail (400, 'That is not a Google sign-in'); }
  if (header.alg !== 'RS256') throw new Fail (400, 'That is not a Google sign-in');
  if (Date.now() > googleKeys.until || !googleKeys.keys) {
    const r = await fetch ('https://www.googleapis.com/oauth2/v3/certs');
    if (!r.ok) throw new Fail (502, 'Could not reach Google to check the sign-in');
    const maxAge = /max-age=(\d+)/.exec (r.headers.get ('Cache-Control') || '');
    googleKeys = { keys: (await r.json()).keys, until: Date.now() + (maxAge ? Number (maxAge[1]) : 3600) * 1000 };
  }
  const jwk = googleKeys.keys.find ((k) => k.kid === header.kid);
  if (!jwk) throw new Fail (401, 'Google did not sign this (try signing in again)');
  const key = await crypto.subtle.importKey ('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify ('RSASSA-PKCS1-v1_5', key, b64url.decode (parts[2]), utf8.encode (parts[0] + '.' + parts[1]));
  if (!ok) throw new Fail (401, 'Google did not sign this');
  const audiences = (env.GOOGLE_CLIENT_IDS || '').split (',').map ((s) => s.trim()).filter (Boolean);
  if (!['accounts.google.com', 'https://accounts.google.com'].includes (claims.iss)) throw new Fail (401, 'Not a Google sign-in');
  if (!audiences.includes (claims.aud)) throw new Fail (401, 'That sign-in was not meant for the library');
  if (!(claims.exp * 1000 > Date.now())) throw new Fail (401, 'That sign-in has expired: sign in again');
  if (!claims.sub) throw new Fail (401, 'Not a Google sign-in');
  return { sub: claims.sub, name: shortName (claims.name, claims.email) };
}

// ---- Sounds ---------------------------------------------------------------------

function soundOut (row, { admin = false, session = null, starred = new Set(), } = {}) {
  const s = { id: row.id, name: row.name, kind: row.kind, about: row.about, plugins: pluginsOut (row.plugins),
              size: row.size, uploaderName: row.uploader_name, licence: row.licence, stagerigVersion: row.stagerig_version,
              createdAt: row.created_at, downloads: row.downloads, stars: row.stars, notes: row.notes || 0, what: row.what || 'sound' };
  if (row.updated_at) s.updatedAt = row.updated_at;
  if (s.what === 'song') { s.artist = row.artist || ''; s.song = JSON.parse (row.song || '{}'); s.charts = JSON.parse (row.charts || '[]'); }
  if (admin) { s.hidden = !!row.hidden; s.uploaderUid = row.uploader_uid; }   // to ban a sharer from their sound
  if (session) { s.starred = starred.has (row.id); s.mine = row.uploader_uid === session.uid; }
  return s;
}

async function listSounds (request, env) {
  const session = await sessionOf (request, env);
  const admin = session ? await isAdmin (env, session.uid) : false;
  /* ?what=effects lists the sets of effects, ?what=song the songs, ?what=all sounds
     and effects (as it was before songs), ?what=everything the lot; without it the
     sounds alone, which is all a StageRig from before effects were shared can open. */
  const asked = new URL (request.url).searchParams.get ('what') || 'sound';
  const where = [ ...(admin ? [] : ['hidden = 0']), ...(asked === 'everything' ? [] : [asked === 'all' ? "what <> 'song'" : 'what = ?']) ];
  const q = env.DB.prepare (`SELECT * FROM sounds ${where.length ? 'WHERE ' + where.join (' AND ') : ''} ORDER BY created_at DESC LIMIT 1000`);
  const rows = (await (asked === 'all' || asked === 'everything' ? q : q.bind (['effects', 'song'].includes (asked) ? asked : 'sound')).all()).results;
  let starred = new Set();
  if (session)
    starred = new Set ((await env.DB.prepare ('SELECT sound_id FROM stars WHERE uid = ?').bind (session.uid).all()).results.map ((r) => r.sound_id));
  return json ({ sounds: rows.map ((r) => soundOut (r, { admin, session, starred })) });
}

async function getFile (request, env, id) {
  const row = await env.DB.prepare ('SELECT name, hidden, what, charts FROM sounds WHERE id = ?').bind (id).first();
  if (!row || row.hidden) throw new Fail (404, 'There is no such sound');
  const obj = await env.FILES.get (`sounds/${id}.stagerig-sound`);
  if (!obj) throw new Fail (404, 'The sound\'s file is missing');
  await env.DB.prepare ('UPDATE sounds SET downloads = downloads + 1 WHERE id = ?').bind (id).run();
  const filename = row.name.replace (/[^\w .,'&()+-]/g, '_').slice (0, 80) + extOf (row.what);
  let file = scrubFile (await obj.text());
  if (row.what === 'song') file = withCharts (file, JSON.parse (row.charts || '[]'));
  return new Response (file, { headers: { 'Content-Type': 'application/json; charset=utf-8',
                                               'Content-Disposition': `attachment; filename="${filename}"`,
                                               'Cache-Control': 'no-store' } });
}

/* A song's file names its charts; it goes out naming the ones the library has,
   so one that was left out, or taken down, is not looked for. */
function withCharts (file, charts) {
  const v = JSON.parse (file);
  if (!v.song || !Array.isArray (v.song.charts)) return file;
  const have = new Set (charts.map ((c) => c.name));
  v.song.charts = v.song.charts.filter ((c) => c && have.has (c.file));
  return JSON.stringify (v);
}

/* What the list says of a song, read from the song itself: its tempo and key,
   its parts by name, and the sounds each keyboard plays. */
function songFacts (file) {
  const word = (v, n = 80) => typeof v === 'string' ? v.trim().slice (0, n) : '';
  const s = file.song || {};
  const facts = { keyboards: file.keyboards.slice (0, 16).map ((k) => ({ name: word (k && k.name) || 'Keyboard',
                                sounds: (Array.isArray (k && k.sounds) ? k.sounds : []).slice (0, 32).map ((p) => word (p && p.name)).filter (Boolean) })),
                  parts: (Array.isArray (s.markers) ? s.markers : []).slice (0, 64).map ((m) => word (m && m.name, 40)).filter (Boolean) };
  if (Number.isFinite (s.tempoBpm) && s.tempoBpm > 0 && s.tempoBpm < 1000) facts.tempo = Math.round (s.tempoBpm * 10) / 10;
  if (Number.isInteger (s.key) && s.key >= 0 && s.key < 12) { facts.key = s.key; facts.keyMode = Number.isInteger (s.keyMode) && s.keyMode >= 0 && s.keyMode < 64 ? s.keyMode : 0; }
  return facts;
}

// What a share (POST) and a replacement (PUT) both send: checked, and the file as bytes.
async function soundIn (request) {
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const name = str (body.name, 60, 'The name', { required: true });
  const kind = str (body.kind, 40, 'The kind', { required: true });
  const about = str (body.about, 300, 'The sentence about it');
  const plugins = pluginsOf (body.plugins);
  const version = str (body.stagerigVersion, 40, 'The StageRig version');
  if (typeof body.file !== 'string' || !body.file) throw new Fail (400, 'The sound file is missing');
  const length = utf8.encode (body.file).length;
  if (length > MAX_SONG) throw new Fail (413, 'This is too big to share');
  const bytes = utf8.encode (scrubFile (body.file));     // no home folder is kept, whatever sent it
  let parsed;
  try { parsed = JSON.parse (body.file); } catch { throw new Fail (400, 'The sound file is not a StageRig sound'); }
  // What it is is read from the file itself: a sound, or a set of effects
  const what = parsed && parsed.stagerigEffects === 1 && Array.isArray (parsed.effects) && parsed.effects.length ? 'effects'
             : parsed && parsed.stagerigSound === 1 && parsed.program ? 'sound'
             : parsed && parsed.stagerigSong === 1 && parsed.song && Array.isArray (parsed.keyboards) && parsed.keyboards.length ? 'song' : null;
  if (what !== 'song' && length > MAX_FILE) throw new Fail (413, 'This sound is too big to share (over 1 MB)');
  if (!what) throw new Fail (400, 'The file is not a StageRig sound, set of effects or song');
  if (!kindsOf (what).includes (kind)) throw new Fail (400, what === 'song' ? 'The kind must be one of the library\'s kinds of song' : what === 'effects' ? 'The kind must be one of StageRig\'s kinds of effects' : 'The kind must be one of StageRig\'s kinds of sound');
  const artist = what === 'song' ? str (body.artist, 80, 'Who the song is by') : '';
  const song = what === 'song' ? JSON.stringify (songFacts (JSON.parse (text (bytes)))) : '';
  return { name, kind, about, plugins, version, bytes, what, artist, song };
}

async function shareSound (request, env) {
  const session = await needSession (request, env);
  if (await isBanned (env, session.uid)) throw new Fail (403, 'This account cannot share');
  const { name, kind, about, plugins, version, bytes, what, artist, song } = await soundIn (request);

  const since = new Date (Date.now() - 86400000).toISOString();
  const today = await env.DB.prepare ('SELECT COUNT(*) AS n FROM sounds WHERE uploader_uid = ? AND created_at > ?').bind (session.uid, since).first();
  if (today.n >= SHARES_A_DAY) throw new Fail (429, `That is ${SHARES_A_DAY} sounds in a day: share the rest tomorrow`);

  const id = randomId();
  await env.FILES.put (`sounds/${id}.stagerig-sound`, bytes, { httpMetadata: { contentType: 'application/json' } });
  await env.DB.prepare ('INSERT INTO sounds (id, name, kind, about, plugins, size, uploader_uid, uploader_name, stagerig_version, created_at, what, artist, song) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind (id, name, kind, about, JSON.stringify (plugins), bytes.length, session.uid, session.name, version, now(), what, artist, song).run();
  return json ({ id }, 201);
}

/* The sharer puts a newer version in place of the one they shared: the file
   and all that describes it change; the id, who shared it, when, its stars
   and its downloads stay, so every link and star still points at it. */
async function replaceSound (request, env, id) {
  const session = await needSession (request, env);
  const row = await env.DB.prepare ('SELECT uploader_uid, what FROM sounds WHERE id = ?').bind (id).first();
  if (!row) throw new Fail (404, 'There is no such sound');
  if (row.uploader_uid !== session.uid) throw new Fail (403, 'Only whoever shared it can replace it');
  if (await isBanned (env, session.uid)) throw new Fail (403, 'This account cannot share');
  const { name, kind, about, plugins, version, bytes, what, artist, song } = await soundIn (request);
  if (what !== (row.what || 'sound')) throw new Fail (400, 'A sound is replaced by a sound, a set of effects by a set of effects, and a song by a song');
  await env.FILES.put (`sounds/${id}.stagerig-sound`, bytes, { httpMetadata: { contentType: 'application/json' } });
  await env.DB.prepare ('UPDATE sounds SET name = ?, kind = ?, about = ?, plugins = ?, size = ?, stagerig_version = ?, updated_at = ?, artist = ?, song = ? WHERE id = ?')
    .bind (name, kind, about, JSON.stringify (plugins), bytes.length, version, now(), artist, song, id).run();
  if (what === 'song') await dropCharts (env, id, () => true);       // the newer version's charts follow
  return json ({ ok: true });
}

async function editSound (request, env, id) {
  const session = await needSession (request, env);
  const row = await env.DB.prepare ('SELECT uploader_uid, what FROM sounds WHERE id = ?').bind (id).first();
  if (!row) throw new Fail (404, 'There is no such sound');
  const admin = await isAdmin (env, session.uid);
  const owner = row.uploader_uid === session.uid;
  if (!owner && !admin) throw new Fail (403, 'Only whoever shared it can change it');
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const sets = [], args = [];
  if (body.name !== undefined) { sets.push ('name = ?'); args.push (str (body.name, 60, 'The name', { required: true })); }
  if (body.kind !== undefined) { const k = str (body.kind, 40, 'The kind', { required: true }); if (!kindsOf (row.what).includes (k)) throw new Fail (400, 'The kind must be one of StageRig\'s kinds'); sets.push ('kind = ?'); args.push (k); }
  if (body.about !== undefined) { sets.push ('about = ?'); args.push (str (body.about, 300, 'The sentence about it')); }
  if (body.artist !== undefined && row.what === 'song') { sets.push ('artist = ?'); args.push (str (body.artist, 80, 'Who the song is by')); }
  if (body.hidden !== undefined) { if (!admin) throw new Fail (403, 'Only the library\'s keepers can hide a sound'); sets.push ('hidden = ?'); args.push (body.hidden ? 1 : 0); }
  if (!sets.length) throw new Fail (400, 'Nothing to change');
  await env.DB.prepare (`UPDATE sounds SET ${sets.join (', ')} WHERE id = ?`).bind (...args, id).run();
  return json ({ ok: true });
}

async function deleteSound (request, env, id) {
  const session = await needSession (request, env);
  const row = await env.DB.prepare ('SELECT uploader_uid FROM sounds WHERE id = ?').bind (id).first();
  if (!row) throw new Fail (404, 'There is no such sound');
  if (row.uploader_uid !== session.uid && !(await isAdmin (env, session.uid))) throw new Fail (403, 'Only whoever shared it can remove it');
  await dropCharts (env, id, () => true);
  await env.FILES.delete (`sounds/${id}.stagerig-sound`);
  await env.DB.batch ([ env.DB.prepare ('DELETE FROM sounds WHERE id = ?').bind (id),
                        env.DB.prepare ('DELETE FROM stars WHERE sound_id = ?').bind (id),
                        env.DB.prepare ('DELETE FROM notes WHERE sound_id = ?').bind (id),
                        env.DB.prepare ('DELETE FROM reports WHERE sound_id = ?').bind (id) ]);
  return json ({ ok: true });
}

// ---- A song's charts ------------------------------------------------------------------
// Each is sent and kept as a file of its own, after the song is in, by whoever
// shared it. Its sharer or an admin can take one down; the song stays.

async function chartsOf (env, id) {
  const row = await env.DB.prepare ('SELECT uploader_uid, hidden, what, charts FROM sounds WHERE id = ?').bind (id).first();
  if (!row || row.what !== 'song') throw new Fail (404, 'There is no such song');
  return { ...row, charts: JSON.parse (row.charts || '[]') };
}

async function dropCharts (env, id, which) {
  const row = await env.DB.prepare ('SELECT charts FROM sounds WHERE id = ?').bind (id).first();
  const charts = JSON.parse ((row && row.charts) || '[]');
  const gone = charts.filter (which);
  if (!gone.length) return 0;
  await env.DB.prepare ('UPDATE sounds SET charts = ? WHERE id = ?').bind (JSON.stringify (charts.filter ((c) => !gone.includes (c))), id).run();
  await env.FILES.delete (gone.map ((c) => `charts/${id}/${c.id}`));
  return gone.length;
}

async function addChart (request, env, id) {
  const session = await needSession (request, env);
  const row = await chartsOf (env, id);
  if (row.uploader_uid !== session.uid) throw new Fail (403, 'Only whoever shared the song can add its charts');
  if (await isBanned (env, session.uid)) throw new Fail (403, 'This account cannot share');
  const q = new URL (request.url).searchParams;
  const name = q.get ('name') || '';
  const title = str (q.get ('title') || '', 200, 'The chart\'s title');
  // A name alone, of a kind a stand shows: StageRig writes it into its charts folder
  if (!name || name.length > 200 || name.startsWith ('.') || /[\/\\\u0000-\u001f\u007f]/.test (name)) throw new Fail (400, 'That chart\'s name cannot be used');
  const type = CHART_TYPES[(/\.([a-z0-9]+)$/i.exec (name) || ['', ''])[1].toLowerCase()];
  if (!type) throw new Fail (400, 'That is not a kind of chart StageRig shows');
  if (Number (request.headers.get ('Content-Length') || 0) > MAX_CHART) throw new Fail (413, `"${name}" is too big to share (over 10 MB)`);
  const bytes = new Uint8Array (await request.arrayBuffer());
  if (!bytes.length) throw new Fail (400, `"${name}" is empty`);
  if (bytes.length > MAX_CHART) throw new Fail (413, `"${name}" is too big to share (over 10 MB)`);
  const others = row.charts.filter ((c) => c.name !== name);
  if (others.length >= MAX_CHARTS) throw new Fail (400, `A song takes ${MAX_CHARTS} charts at most`);
  if (others.reduce ((n, c) => n + c.size, bytes.length) > MAX_ALL_CHARTS) throw new Fail (413, 'The song\'s charts are too big to share together (over 25 MB)');
  const chart = { id: randomId (10), name, title, size: bytes.length };
  await env.FILES.put (`charts/${id}/${chart.id}`, bytes, { httpMetadata: { contentType: type } });
  await dropCharts (env, id, (c) => c.name === name);
  await env.DB.prepare ('UPDATE sounds SET charts = ? WHERE id = ?').bind (JSON.stringify ([ ...others, chart ]), id).run();
  return json (chart, 201);
}

async function getChart (request, env, id, chartId) {
  const row = await chartsOf (env, id);
  const chart = row.charts.find ((c) => c.id === chartId);
  const obj = chart && !row.hidden ? await env.FILES.get (`charts/${id}/${chartId}`) : null;
  if (!obj) throw new Fail (404, 'There is no such chart');
  const type = CHART_TYPES[(/\.([a-z0-9]+)$/i.exec (chart.name) || ['', ''])[1].toLowerCase()] || 'application/octet-stream';
  return new Response (obj.body, { headers: { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
    'Content-Disposition': `${type === 'application/octet-stream' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent (chart.name).replace (/['()*]/g, (c) => '%' + c.charCodeAt (0).toString (16))}` } });
}

async function deleteChart (request, env, id, chartId) {
  const session = await needSession (request, env);
  const row = await chartsOf (env, id);
  if (row.uploader_uid !== session.uid && !(await isAdmin (env, session.uid))) throw new Fail (403, 'Only whoever shared it can remove it');
  if (!(await dropCharts (env, id, (c) => c.id === chartId))) throw new Fail (404, 'There is no such chart');
  return json ({ ok: true });
}

async function star (request, env, id, on) {
  const session = await needSession (request, env);
  const row = await env.DB.prepare ('SELECT id FROM sounds WHERE id = ? AND hidden = 0').bind (id).first();
  if (!row) throw new Fail (404, 'There is no such sound');
  if (on) await env.DB.prepare ('INSERT OR IGNORE INTO stars (uid, sound_id, created_at) VALUES (?,?,?)').bind (session.uid, id, now()).run();
  else await env.DB.prepare ('DELETE FROM stars WHERE uid = ? AND sound_id = ?').bind (session.uid, id).run();
  await env.DB.prepare ('UPDATE sounds SET stars = (SELECT COUNT(*) FROM stars WHERE sound_id = ?) WHERE id = ?').bind (id, id).run();
  const n = await env.DB.prepare ('SELECT stars FROM sounds WHERE id = ?').bind (id).first();
  return json ({ stars: n.stars, starred: on });
}

async function report (request, env, id) {
  const session = await needSession (request, env);
  const row = await env.DB.prepare ('SELECT id FROM sounds WHERE id = ?').bind (id).first();
  if (!row) throw new Fail (404, 'There is no such sound');
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const reason = str (body.reason, 300, 'The reason', { required: true });
  await env.DB.prepare ('INSERT INTO reports (id, sound_id, uid, reason, created_at) VALUES (?,?,?,?,?)').bind (randomId(), id, session.uid, reason, now()).run();
  return json ({ ok: true }, 201);
}

// ---- Notes on a sound ---------------------------------------------------------------
// Short, plain text under a sound: how it plays, what it wants. Anyone reads
// them; writing needs a sign-in. Whoever shared the sound may answer a note,
// once; nobody else answers, so it never becomes a thread. A banned account's
// notes are not shown.

const NOTES_A_DAY = 20;
const NOTE_LETTERS = 500;

async function recountNotes (env, soundId) {
  await env.DB.prepare ('UPDATE sounds SET notes = (SELECT COUNT(*) FROM notes WHERE sound_id = ? AND uid NOT IN (SELECT uid FROM banned)) WHERE id = ?').bind (soundId, soundId).run();
}

async function listNotes (request, env, soundId) {
  const session = await sessionOf (request, env);
  const admin = session ? await isAdmin (env, session.uid) : false;
  const sound = await env.DB.prepare ('SELECT uploader_uid, hidden FROM sounds WHERE id = ?').bind (soundId).first();
  if (!sound || (sound.hidden && !admin)) throw new Fail (404, 'There is no such sound');
  const rows = (await env.DB.prepare ('SELECT * FROM notes WHERE sound_id = ? AND uid NOT IN (SELECT uid FROM banned) ORDER BY created_at LIMIT 500').bind (soundId).all()).results;
  const out = (n) => {
    const o = { id: n.id, name: n.name, text: n.text, createdAt: n.created_at, bySharer: n.uid === sound.uploader_uid };
    if (session) o.mine = n.uid === session.uid;
    if (admin) o.uid = n.uid;
    return o;
  };
  const notes = [];
  const byId = new Map();
  for (const n of rows) if (!n.reply_to) { const o = out (n); byId.set (n.id, o); notes.push (o); }
  for (const n of rows) if (n.reply_to && byId.has (n.reply_to)) byId.get (n.reply_to).reply = out (n);
  return json ({ notes, canReply: !!session && session.uid === sound.uploader_uid });
}

async function addNote (request, env, soundId) {
  const session = await needSession (request, env);
  if (await isBanned (env, session.uid)) throw new Fail (403, 'This account cannot write notes');
  const sound = await env.DB.prepare ('SELECT uploader_uid FROM sounds WHERE id = ? AND hidden = 0').bind (soundId).first();
  if (!sound) throw new Fail (404, 'There is no such sound');
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const words = str (body.text, NOTE_LETTERS, 'The note', { required: true }).replace (/\s*\n\s*/g, ' ');
  const replyTo = str (body.replyTo, 40, 'The note answered');
  if (replyTo) {
    if (session.uid !== sound.uploader_uid) throw new Fail (403, 'Only whoever shared the sound can answer a note');
    const to = await env.DB.prepare ("SELECT id FROM notes WHERE id = ? AND sound_id = ? AND reply_to = ''").bind (replyTo, soundId).first();
    if (!to) throw new Fail (404, 'There is no such note to answer');
    if (await env.DB.prepare ('SELECT 1 FROM notes WHERE reply_to = ?').bind (replyTo).first()) throw new Fail (409, 'That note has its answer already');
  }
  const since = new Date (Date.now() - 86400000).toISOString();
  const today = await env.DB.prepare ('SELECT COUNT(*) AS n FROM notes WHERE uid = ? AND created_at > ?').bind (session.uid, since).first();
  if (today.n >= NOTES_A_DAY) throw new Fail (429, `That is ${NOTES_A_DAY} notes in a day: write the rest tomorrow`);
  const id = randomId();
  const at = now();
  await env.DB.prepare ('INSERT INTO notes (id, sound_id, uid, name, text, reply_to, created_at) VALUES (?,?,?,?,?,?,?)').bind (id, soundId, session.uid, session.name, words, replyTo, at).run();
  await recountNotes (env, soundId);
  return json ({ id, name: session.name, text: words, createdAt: at }, 201);
}

async function deleteNote (request, env, id) {
  const session = await needSession (request, env);
  const row = await env.DB.prepare ('SELECT uid, sound_id FROM notes WHERE id = ?').bind (id).first();
  if (!row) throw new Fail (404, 'There is no such note');
  if (row.uid !== session.uid && !(await isAdmin (env, session.uid))) throw new Fail (403, 'Only whoever wrote it can remove it');
  await env.DB.batch ([ env.DB.prepare ('DELETE FROM notes WHERE id = ? OR reply_to = ?').bind (id, id),
                        env.DB.prepare ('DELETE FROM reports WHERE note_id = ?').bind (id) ]);
  await recountNotes (env, row.sound_id);
  return json ({ ok: true });
}

async function reportNote (request, env, id) {
  const session = await needSession (request, env);
  const row = await env.DB.prepare ('SELECT sound_id FROM notes WHERE id = ?').bind (id).first();
  if (!row) throw new Fail (404, 'There is no such note');
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const reason = str (body.reason, 300, 'The reason', { required: true });
  await env.DB.prepare ('INSERT INTO reports (id, sound_id, note_id, uid, reason, created_at) VALUES (?,?,?,?,?,?)').bind (randomId(), row.sound_id, id, session.uid, reason, now()).run();
  return json ({ ok: true }, 201);
}

// ---- Recipes (vstenv) ---------------------------------------------------------------

function settingsOf (v) {
  if (!v || typeof v !== 'object' || Array.isArray (v)) throw new Fail (400, 'The settings must be an object of knob: value');
  const out = {};
  for (const [k, val] of Object.entries (v)) {
    if (!KNOB.test (k)) throw new Fail (400, `"${k}" is not a setting`);
    if (typeof val !== 'string' || !KNOB_VALUE.test (val)) throw new Fail (400, `The value of ${k} must be a short word`);
    if (val !== 'auto') out[k] = val;                 // auto is the same as not set
  }
  if (!Object.keys (out).length) throw new Fail (400, 'A recipe sets at least one thing');
  if (Object.keys (out).length > 16) throw new Fail (400, 'Too many settings for one recipe');
  return Object.fromEntries (Object.keys (out).sort().map ((k) => [k, out[k]]));
}

function envOf (v) {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray (v)) throw new Fail (400, 'The environment must be an object');
  const out = {};
  for (const k of ENV_KEYS) if (typeof v[k] === 'string' && v[k]) out[k] = v[k].slice (0, 120);
  return out;
}

// a >= b for dotted version numbers (0.1.252 >= 0.1.99)
function versionAtLeast (a, b) {
  const x = String (a || '').split ('.').map (Number), y = String (b || '').split ('.').map (Number);
  for (let i = 0; i < Math.max (x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0;
  }
  return true;
}
const VERSION_RE = /^[0-9]+(\.[0-9]+){0,3}$/;

/* A recipe an admin marked as built into a VST Environment version: `absorbedIn`,
   and `absorbed` once that version can be installed (latest.json). The page then
   leaves it out; the app offers it only to someone on an older version. */
function recipeOut (row, { admin = false, session = null, votes = new Map(), latest = null } = {}) {
  const r = { id: row.id, kind: row.kind, name: row.name, settings: JSON.parse (row.settings || '{}'), why: row.why, version: row.version,
              env: JSON.parse (row.env || '{}'), uploaderName: row.uploader_name, createdAt: row.created_at,
              helped: row.helped, failed: row.failed };
  if (row.updated_at) r.updatedAt = row.updated_at;
  if (row.absorbed_in) { r.absorbedIn = row.absorbed_in; r.absorbed = !!(latest && versionAtLeast (latest, row.absorbed_in)); }
  if (admin) { r.hidden = !!row.hidden; r.uploaderUid = row.uploader_uid; }
  if (session) { r.mine = row.uploader_uid === session.uid; if (votes.has (row.id)) r.vote = votes.get (row.id) ? 'helped' : 'failed'; }
  return r;
}

async function listRecipes (request, env) {
  const session = await sessionOf (request, env);
  const admin = session ? await isAdmin (env, session.uid) : false;
  const rows = (await env.DB.prepare (admin ? 'SELECT * FROM recipes ORDER BY created_at DESC LIMIT 2000'
                                            : 'SELECT * FROM recipes WHERE hidden = 0 ORDER BY created_at DESC LIMIT 2000').all()).results;
  let votes = new Map();
  if (session)
    votes = new Map ((await env.DB.prepare ('SELECT recipe_id, helped FROM recipe_votes WHERE uid = ?').bind (session.uid).all()).results.map ((v) => [v.recipe_id, !!v.helped]));
  const latest = rows.some ((r) => r.absorbed_in) ? (await latestVstenv (env).catch (() => null))?.version : null;
  return json ({ recipes: rows.map ((r) => recipeOut (r, { admin, session, votes, latest })) });
}

/* The table vstenv applies, in its recipes.json shape: for each program, plugin
   or installer the one recipe that stands -- the most helped, minus the times it
   did not, newest first among equals -- and none whose failures outweigh its
   successes. A recipe is in it from the moment it is shared. */
async function recipeTable (request, env) {
  const rows = (await env.DB.prepare ('SELECT * FROM recipes WHERE hidden = 0 AND helped >= failed ORDER BY (helped - failed) DESC, created_at DESC').all()).results;
  const table = { version: 1, programs: {}, plugins: {}, installs: {} };
  for (const r of rows) {
    if (!RECIPE_KINDS.includes (r.kind) || table[r.kind][r.name]) continue;
    const entry = { ...JSON.parse (r.settings || '{}'), id: r.id, helped: r.helped, failed: r.failed, by: r.uploader_name };
    if (r.why) entry.why = r.why;
    if (r.absorbed_in) entry.absorbed_in = r.absorbed_in;
    table[r.kind][r.name] = entry;
  }
  return json (table, 200, { 'Cache-Control': 'public, max-age=300' });
}

async function recountRecipe (env, id) {
  const c = await env.DB.prepare ('SELECT SUM(helped) AS h, COUNT(*) - SUM(helped) AS f FROM recipe_votes WHERE recipe_id = ?').bind (id).first();
  await env.DB.prepare ('UPDATE recipes SET helped = ?, failed = ? WHERE id = ?').bind (c.h || 0, c.f || 0, id).run();
  return { helped: c.h || 0, failed: c.f || 0 };
}

async function shareRecipe (request, env) {
  const session = await needSession (request, env);
  if (await isBanned (env, session.uid)) throw new Fail (403, 'This account cannot share');
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const kind = str (body.kind, 20, 'The kind', { required: true });
  if (!RECIPE_KINDS.includes (kind)) throw new Fail (400, 'The kind must be programs, plugins or installs');
  const name = str (body.name, 120, 'The name', { required: true });
  if (name.includes ('/') || name.includes ('\\')) throw new Fail (400, 'The name is a file\'s name, not a path');
  const settings = settingsOf (body.settings);
  const why = str (body.why, 300, 'The sentence about it');
  const version = str (body.version, 40, 'The version');
  const e = envOf (body.env);
  const settingsText = JSON.stringify (settings);

  // The same recipe again, by anyone: a vote that it helped, not a second copy
  const same = await env.DB.prepare ('SELECT id FROM recipes WHERE kind = ? AND name = ? AND settings = ? AND hidden = 0 ORDER BY created_at LIMIT 1').bind (kind, name, settingsText).first();
  if (same) {
    await env.DB.prepare ('INSERT OR REPLACE INTO recipe_votes (uid, recipe_id, helped, env, created_at) VALUES (?,?,1,?,?)').bind (session.uid, same.id, JSON.stringify (e), now()).run();
    const counts = await recountRecipe (env, same.id);
    return json ({ id: same.id, same: true, ...counts });
  }
  const since = new Date (Date.now() - 86400000).toISOString();
  const today = await env.DB.prepare ('SELECT COUNT(*) AS n FROM recipes WHERE uploader_uid = ? AND created_at > ?').bind (session.uid, since).first();
  if (today.n >= SHARES_A_DAY) throw new Fail (429, `That is ${SHARES_A_DAY} recipes in a day: share the rest tomorrow`);
  const id = randomId();
  const t = now();
  await env.DB.batch ([
    env.DB.prepare ('INSERT INTO recipes (id, kind, name, settings, why, version, env, uploader_uid, uploader_name, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .bind (id, kind, name, settingsText, why, version, JSON.stringify (e), session.uid, session.name, t),
    env.DB.prepare ('INSERT INTO recipe_votes (uid, recipe_id, helped, env, created_at) VALUES (?,?,1,?,?)').bind (session.uid, id, JSON.stringify (e), t),
  ]);
  return json ({ id, same: false, helped: 1, failed: 0 }, 201);
}

async function voteRecipe (request, env, id, on) {
  const session = await needSession (request, env);
  const row = await env.DB.prepare ('SELECT id FROM recipes WHERE id = ? AND hidden = 0').bind (id).first();
  if (!row) throw new Fail (404, 'There is no such recipe');
  if (on) {
    const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
    if (typeof body.helped !== 'boolean') throw new Fail (400, 'Say whether it helped: true or false');
    await env.DB.prepare ('INSERT OR REPLACE INTO recipe_votes (uid, recipe_id, helped, env, created_at) VALUES (?,?,?,?,?)')
      .bind (session.uid, id, body.helped ? 1 : 0, JSON.stringify (envOf (body.env)), now()).run();
  }
  else await env.DB.prepare ('DELETE FROM recipe_votes WHERE uid = ? AND recipe_id = ?').bind (session.uid, id).run();
  return json (await recountRecipe (env, id));
}

async function editRecipe (request, env, id) {
  const session = await needSession (request, env);
  const row = await env.DB.prepare ('SELECT uploader_uid FROM recipes WHERE id = ?').bind (id).first();
  if (!row) throw new Fail (404, 'There is no such recipe');
  const admin = await isAdmin (env, session.uid);
  if (row.uploader_uid !== session.uid && !admin) throw new Fail (403, 'Only whoever shared it can change it');
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const sets = [], args = [];
  if (body.why !== undefined) { sets.push ('why = ?'); args.push (str (body.why, 300, 'The sentence about it')); }
  if (body.version !== undefined) { sets.push ('version = ?'); args.push (str (body.version, 40, 'The version')); }
  if (body.hidden !== undefined) { if (!admin) throw new Fail (403, 'Only the library\'s keepers can hide a recipe'); sets.push ('hidden = ?'); args.push (body.hidden ? 1 : 0); }
  if (body.absorbedIn !== undefined) {
    if (!admin) throw new Fail (403, 'Only the library\'s keepers can mark a recipe as built in');
    const v = String (body.absorbedIn || '').trim().replace (/^v/i, '');
    if (v && !VERSION_RE.test (v)) throw new Fail (400, 'The version is numbers and dots, like 0.1.252');
    sets.push ('absorbed_in = ?'); args.push (v);
  }
  if (!sets.length) throw new Fail (400, 'Nothing to change');
  sets.push ('updated_at = ?'); args.push (now());
  await env.DB.prepare (`UPDATE recipes SET ${sets.join (', ')} WHERE id = ?`).bind (...args, id).run();
  return json ({ ok: true });
}

async function deleteRecipe (request, env, id) {
  const session = await needSession (request, env);
  const row = await env.DB.prepare ('SELECT uploader_uid FROM recipes WHERE id = ?').bind (id).first();
  if (!row) throw new Fail (404, 'There is no such recipe');
  if (row.uploader_uid !== session.uid && !(await isAdmin (env, session.uid))) throw new Fail (403, 'Only whoever shared it can remove it');
  await env.DB.batch ([ env.DB.prepare ('DELETE FROM recipes WHERE id = ?').bind (id),
                        env.DB.prepare ('DELETE FROM recipe_votes WHERE recipe_id = ?').bind (id),
                        env.DB.prepare ('DELETE FROM reports WHERE recipe_id = ?').bind (id) ]);
  return json ({ ok: true });
}

async function reportRecipe (request, env, id) {
  const session = await needSession (request, env);
  const row = await env.DB.prepare ('SELECT id FROM recipes WHERE id = ? AND hidden = 0').bind (id).first();
  if (!row) throw new Fail (404, 'There is no such recipe');
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const reason = str (body.reason, 300, 'The reason', { required: true });
  await env.DB.prepare ('INSERT INTO reports (id, sound_id, recipe_id, uid, reason, created_at) VALUES (?,?,?,?,?,?)').bind (randomId(), '', id, session.uid, reason, now()).run();
  return json ({ ok: true }, 201);
}

// ---- Sessions and admins --------------------------------------------------------

/** StageRig signs in through the system browser and gets an authorization code
    back on a loopback page; it cannot trade that code for tokens itself, since
    Google's desktop clients need the client secret for that, and the secret
    stays here (GOOGLE_DESKTOP_CLIENT_SECRET). So StageRig sends the code and its
    PKCE verifier, and this does the exchange and returns the ID token. */
async function idTokenFromCode (env, body) {
  const { googleCode, codeVerifier, redirectUri } = body;
  if ([googleCode, codeVerifier, redirectUri].some ((x) => typeof x !== 'string' || !x)) throw new Fail (400, 'The Google sign-in is incomplete');
  if (!/^http:\/\/127\.0\.0\.1:\d+\/?$/.test (redirectUri)) throw new Fail (400, 'The sign-in did not come from the app');
  // vstenv signs in the same way; its own Desktop client when one is set up (GOOGLE_VSTENV_*), else StageRig's
  const vstenv = body.client === 'vstenv' && env.GOOGLE_VSTENV_CLIENT_ID && env.GOOGLE_VSTENV_CLIENT_SECRET;
  const clientId = vstenv ? env.GOOGLE_VSTENV_CLIENT_ID : env.GOOGLE_DESKTOP_CLIENT_ID;
  const clientSecret = vstenv ? env.GOOGLE_VSTENV_CLIENT_SECRET : env.GOOGLE_DESKTOP_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Fail (400, 'Signing in from the app is not set up on this library');
  const form = new URLSearchParams ({ code: googleCode, code_verifier: codeVerifier, redirect_uri: redirectUri, grant_type: 'authorization_code',
                                      client_id: clientId, client_secret: clientSecret });
  const r = await fetch ('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form });
  const data = await r.json().catch (() => ({}));
  if (!r.ok || typeof data.id_token !== 'string') throw new Fail (401, 'Google would not finish the sign-in' + (data.error ? ` (${data.error})` : '') + ': try again');
  return data.id_token;
}

// ---- Signing in with a code sent by email ----------------------------------------

/* For people without a Google account. The client asks for a code for an
   address (POST /v1/session/email), the library mails six digits, and the
   client trades the request and the digits for a session (POST /v1/session).
   The address is used once, to send the mail, and is not kept: the player is
   a keyed hash of it. The code has to be typed where the sign-in was asked for
   (or the mail's link opened, which carries both), so a link clicked by a mail
   scanner signs nobody in anywhere else. */

function emailConfigured (env) { return !!(env.DEV_FAKE_MAIL || (env.EMAIL && env.MAIL_FROM)); }

// When Cloudflare refuses to send a sign-in mail for a reason that is the
// account's, not the address's (the plan allows only verified addresses, the
// sending domain is not ready), the email sign-in is hidden for a while and
// offered again after, so it heals by itself once the account can send.
const MAIL_PAUSE_MINUTES = 10;
const ACCOUNT_MAIL_ERRORS = /PLAN_RESTRICTED|RECIPIENT_NOT_ALLOWED|SENDER_NOT_VERIFIED|SENDER_DOMAIN_NOT_AVAILABLE|EMAIL_SENDING_NOT_READY|DAILY_LIMIT_EXCEEDED/i;

async function mailPausedUntil (env) {
  const row = await env.DB.prepare ("SELECT value FROM library_state WHERE key = 'mail_paused_until'").first().catch (() => null);
  return row && Date.parse (row.value) > Date.now() ? row.value : '';
}

async function emailReady (env) { return emailConfigured (env) && !(await mailPausedUntil (env)); }

async function keyed (env, what) { return b64url.encode (await hmac (env, what)); }

async function emailUid (env, address) { return 'e' + (await keyed (env, 'email:' + address)).slice (0, 31); }

async function signInWays (request, env) { return json ({ google: true, email: await emailReady (env) }); }

async function askEmailCode (request, env) {
  if (!emailConfigured (env)) throw new Fail (400, 'Signing in by email is not set up on this library');
  if (await mailPausedUntil (env)) throw new Fail (503, 'Signing in by email is not available right now: sign in with Google, or try again later');
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const address = str (body.email, 254, 'The email address', { required: true }).toLowerCase();
  if (!/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;.]{2,}$/.test (address)) throw new Fail (400, 'That does not look like an email address');
  const name = str (body.name, 60, 'The name');
  const uid = await emailUid (env, address);
  const sender = await keyed (env, 'ip:' + (request.headers.get ('CF-Connecting-IP') || ''));
  const t = Date.now(), ago = (ms) => new Date (t - ms).toISOString();

  await env.DB.prepare ('DELETE FROM email_logins WHERE created_at < ?').bind (ago (86400000)).run();
  const n = async (sql, ...args) => (await env.DB.prepare (sql).bind (...args).first()).n;
  if (await n ('SELECT COUNT(*) AS n FROM email_logins WHERE uid = ? AND created_at > ?', uid, ago (CODE_MINUTES * 60000)) >= CODES_PER_ADDRESS
      || await n ('SELECT COUNT(*) AS n FROM email_logins WHERE uid = ?', uid) >= CODES_PER_ADDRESS_A_DAY)
    throw new Fail (429, 'That address has been sent several codes already: use the newest one, or try again later');
  if (await n ('SELECT COUNT(*) AS n FROM email_logins WHERE ip_hash = ? AND created_at > ?', sender, ago (3600000)) >= CODES_PER_SENDER_AN_HOUR)
    throw new Fail (429, 'Too many sign-ins from here in an hour: try again later');
  if (await n ('SELECT COUNT(*) AS n FROM email_logins') >= CODES_A_DAY)
    throw new Fail (429, 'The library has sent all the sign-in mail it can today: use Google, or try again tomorrow');

  const id = randomId (24);
  const code = String (crypto.getRandomValues (new Uint32Array (1))[0] % 1000000).padStart (6, '0');
  await env.DB.prepare ('INSERT INTO email_logins (id, uid, name, code_hash, ip_hash, created_at) VALUES (?,?,?,?,?,?)')
    .bind (id, uid, name, await keyed (env, `code:${id}:${code}`), sender, now()).run();

  if (!env.DEV_FAKE_MAIL) {
    const link = `${env.PAGE_URL || 'https://stagerig.org/library.html'}#signin=${id}.${code}`;
    try {
      await env.EMAIL.send ({
        to: address, from: env.MAIL_FROM, subject: `${code} is your StageRig library sign-in code`,
        text: `Your sign-in code for the StageRig library is ${code}\n\nType it where you asked to sign in (StageRig, VST Environment or the library page). It works once, for ${CODE_MINUTES} minutes.\n\nOn the library page you can open this link instead:\n${link}\n\nIf you did not ask to sign in, ignore this mail: nothing happens without the code.\n`,
        html: `<p>Your sign-in code for the StageRig library is</p><p style="font-size:28px;letter-spacing:4px"><b>${code}</b></p><p>Type it where you asked to sign in (StageRig, VST Environment or the library page). It works once, for ${CODE_MINUTES} minutes.</p><p>On the library page you can <a href="${link}">open this link</a> instead.</p><p>If you did not ask to sign in, ignore this mail: nothing happens without the code.</p>`,
      });
    }
    catch (e) {
      console.error ('sign-in mail failed:', e && e.code, e && e.message);
      await env.DB.prepare ('DELETE FROM email_logins WHERE id = ?').bind (id).run();
      if (ACCOUNT_MAIL_ERRORS.test (`${e && e.code} ${e && e.message}`)) {
        const until = new Date (Date.now() + MAIL_PAUSE_MINUTES * 60000).toISOString();
        await env.DB.prepare ("INSERT OR REPLACE INTO library_state (key, value) VALUES ('mail_paused_until', ?)").bind (until).run();
        throw new Fail (503, 'Signing in by email is not available right now: sign in with Google, or try again later');
      }
      throw new Fail (502, 'The sign-in mail could not be sent: check the address, or try again in a little while');
    }
  }
  const out = { request: id, minutes: CODE_MINUTES };
  if (env.DEV_FAKE_MAIL) out.devCode = code;          // development only: there is no mail to read
  return json (out, 202);
}

/** The session for a request and the six digits its mail carried. */
async function whoFromEmailCode (env, body) {
  const id = str (body.emailRequest, 40, 'The sign-in request', { required: true });
  const code = str (body.emailCode, 12, 'The code', { required: true }).replace (/\s+/g, '');
  const row = await env.DB.prepare ('SELECT * FROM email_logins WHERE id = ?').bind (id).first();
  if (!row || Date.parse (row.created_at) < Date.now() - CODE_MINUTES * 60000) throw new Fail (401, 'That code has run out: ask for a new one');
  if (row.attempts >= CODE_TRIES) throw new Fail (401, 'Too many wrong codes: ask for a new one');
  const want = await keyed (env, `code:${id}:${code}`);
  if (want.length !== row.code_hash.length || !timingSafeEqual (want, row.code_hash)) {
    await env.DB.prepare ('UPDATE email_logins SET attempts = attempts + 1 WHERE id = ?').bind (id).run();
    throw new Fail (401, 'That is not the code in the mail: check it and try again');
  }
  await env.DB.prepare ('DELETE FROM email_logins WHERE id = ?').bind (id).run();        // a code works once
  let user = await env.DB.prepare ('SELECT name FROM email_users WHERE uid = ?').bind (row.uid).first();
  if (!user) {
    user = { name: shortName (row.name) };
    await env.DB.prepare ('INSERT OR IGNORE INTO email_users (uid, name, created_at) VALUES (?,?,?)').bind (row.uid, user.name, now()).run();
  }
  return { sub: row.uid, name: user.name };
}

async function makeSessionCall (request, env) {
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  if (body.emailRequest !== undefined) {
    const who = await whoFromEmailCode (env, body);
    return json ({ token: await makeSession (env, who.sub, who.name), uid: who.sub, name: who.name, admin: await isAdmin (env, who.sub), banned: await isBanned (env, who.sub) });
  }
  let idToken = body.googleIdToken;
  if (body.googleCode !== undefined) idToken = await idTokenFromCode (env, body);
  else if (typeof idToken !== 'string' || !idToken) throw new Fail (400, 'The Google sign-in is missing');
  const who = await verifyGoogle (env, idToken);
  const token = await makeSession (env, who.sub, who.name);
  return json ({ token, uid: who.sub, name: who.name, admin: await isAdmin (env, who.sub), banned: await isBanned (env, who.sub) });
}

async function me (request, env) {
  const s = await needSession (request, env);
  return json ({ uid: s.uid, name: s.name, admin: await isAdmin (env, s.uid), banned: await isBanned (env, s.uid) });
}

async function adminReports (request, env) {
  await needAdmin (request, env);
  const rows = (await env.DB.prepare ('SELECT r.id, r.sound_id, r.recipe_id, r.note_id, s.name AS sound_name, c.name AS recipe_name, n.text AS note_text, n.name AS note_name, n.uid AS note_uid, r.uid, r.reason, r.created_at FROM reports r LEFT JOIN sounds s ON s.id = r.sound_id LEFT JOIN recipes c ON c.id = r.recipe_id LEFT JOIN notes n ON n.id = r.note_id ORDER BY r.created_at DESC LIMIT 500').all()).results;
  return json ({ reports: rows.map ((r) => r.recipe_id
    ? { id: r.id, recipeId: r.recipe_id, recipeName: r.recipe_name || '(removed)', uid: r.uid, reason: r.reason, createdAt: r.created_at }
    : r.note_id
    ? { id: r.id, soundId: r.sound_id, soundName: r.sound_name || '(removed)', noteId: r.note_id, noteText: r.note_text || '(removed)', noteName: r.note_name || '', noteUid: r.note_uid || '', uid: r.uid, reason: r.reason, createdAt: r.created_at }
    : { id: r.id, soundId: r.sound_id, soundName: r.sound_name || '(removed)', uid: r.uid, reason: r.reason, createdAt: r.created_at }) });
}

async function adminDismiss (request, env, id) {
  await needAdmin (request, env);
  await env.DB.prepare ('DELETE FROM reports WHERE id = ?').bind (id).run();
  return json ({ ok: true });
}

async function adminBanned (request, env) {
  await needAdmin (request, env);
  const rows = (await env.DB.prepare ('SELECT uid, reason, created_at FROM banned ORDER BY created_at DESC').all()).results;
  return json ({ banned: rows.map ((r) => ({ uid: r.uid, reason: r.reason, createdAt: r.created_at })) });
}

async function adminBan (request, env, uid, on) {
  const s = await needAdmin (request, env);
  if (on) {
    if (uid === s.uid) throw new Fail (400, 'You cannot ban yourself');
    const body = await request.json().catch (() => ({}));
    await env.DB.prepare ('INSERT OR REPLACE INTO banned (uid, reason, created_at) VALUES (?,?,?)').bind (uid, str (body.reason, 300, 'The reason'), now()).run();
  }
  else await env.DB.prepare ('DELETE FROM banned WHERE uid = ?').bind (uid).run();
  // Their notes go from sight with the ban, and come back without it: the counts follow.
  await env.DB.prepare ('UPDATE sounds SET notes = (SELECT COUNT(*) FROM notes WHERE sound_id = sounds.id AND uid NOT IN (SELECT uid FROM banned)) WHERE id IN (SELECT sound_id FROM notes WHERE uid = ?)').bind (uid).run();
  return json ({ ok: true });
}

// ---- StageRig's update check: the newest release, and a count of the players ------------

// The newest release, as GitHub has it, looked up at most once an hour and kept
// in library_state; when GitHub does not answer, the last one known is given.
const LATEST_MINUTES = 60;
const RELEASES = 'https://api.github.com/repos/dguedry/stagerig/releases/latest';
const RELEASE_PAGE = 'https://github.com/dguedry/stagerig/releases/latest';
const RELEASE_TAG = 'https://github.com/dguedry/stagerig/releases/tag/v';
const PACKAGES = 'https://dguedry.github.io/stagerig/apt/dists/stable/main/binary-amd64/Packages';
// The most check-ins kept in a day: well past any real count, short of what
// a flood of made-up numbers would cost the database.
const CHECKINS_A_DAY = 50000;

// The newest version of a package in an apt repository's Packages list.
function newestPackage (list, name) {
  return list.split (/\n\s*\n/)
    .filter ((b) => b.split ('\n').includes ('Package: ' + name))
    .map ((b) => (/^Version: ([0-9][0-9.]{0,19})$/m.exec (b) || [])[1]).filter (Boolean)
    .sort ((a, b) => { const x = a.split ('.').map (Number), y = b.split ('.').map (Number);
      for (let i = 0; i < Math.max (x.length, y.length); ++i) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; }).pop() || '';
}

async function latestRelease (env) {
  const row = await env.DB.prepare ("SELECT value FROM library_state WHERE key = 'latest_release'").first().catch (() => null);
  const known = row ? JSON.parse (row.value) : null;
  if (env.DEV_LATEST) return { version: env.DEV_LATEST, url: 'https://github.com/dguedry/stagerig/releases/tag/v' + env.DEV_LATEST };
  if (known && Date.now() - Date.parse (known.fetchedAt) < LATEST_MINUTES * 60000) return known;
  // The package repository first (GitHub Pages, no rate limit, and a version is
  // there only once it can be installed); then GitHub's API, which often refuses
  // Cloudflare's shared addresses; then the release page's redirect.
  let tag = '', page = '';
  try {
    const r = await fetch (PACKAGES, { headers: { 'User-Agent': 'stagerig-library' } });
    if (r.ok) {
      const newest = newestPackage (await r.text(), 'stagerig');
      if (newest) { tag = newest; page = RELEASE_TAG + newest; }
    }
    else console.log ('The package list said', r.status);
  } catch (e) { console.error ('The package list did not answer', e); }
  if (!tag) try {
    const r = await fetch (RELEASES, { headers: { 'User-Agent': 'stagerig-library', Accept: 'application/vnd.github+json' } });
    if (r.ok) { const g = await r.json(); tag = String (g.tag_name || ''); page = String (g.html_url || ''); }
    else console.log ('GitHub API said', r.status);
  } catch (e) { console.error ('GitHub API did not answer', e); }
  if (!tag) {
    try {
      const r = await fetch (RELEASE_PAGE, { method: 'HEAD', redirect: 'manual', headers: { 'User-Agent': 'stagerig-library' } });
      const to = r.headers.get ('Location') || '';
      const m = /\/releases\/tag\/([^/?#]+)$/.exec (to);
      if (m) { tag = decodeURIComponent (m[1]); page = to; }
    } catch (e) { console.error ('GitHub did not answer', e); }
  }
  const version = tag.replace (/^v/i, '');
  if (/^[0-9][0-9.]{0,19}$/.test (version)) {
    const fresh = { version, url: /^https:\/\/github\.com\//.test (page) ? page : RELEASE_PAGE, fetchedAt: now() };
    await env.DB.prepare ("INSERT OR REPLACE INTO library_state (key, value) VALUES ('latest_release', ?)").bind (JSON.stringify (fresh)).run();
    return fresh;
  }
  return known;
}

// One row per computer per day, for the app that asked; true when it was counted.
const CHECKIN_APPS = ['stagerig', 'vstenv', 'stagerig-os'];
async function countInstall (env, app, q) {
  const id = (q.get ('id') || '').toLowerCase(), version = q.get ('v') || '', distro = (q.get ('distro') || 'linux').toLowerCase();
  // Counted only when all three look like what the apps send; answered either way.
  if (!CHECKIN_APPS.includes (app) || !/^[0-9a-f]{32}$/.test (id) || !/^[0-9][0-9.]{0,19}$/.test (version) || !/^[a-z0-9._-]{1,32}$/.test (distro)) return false;
  const day = now().slice (0, 10);
  const today = await env.DB.prepare ('SELECT COUNT(*) AS n FROM checkins WHERE day = ?').bind (day).first();
  if ((today?.n || 0) >= CHECKINS_A_DAY) return false;
  // StageRig's rows keep the hash they always had; another app's has its name in it.
  const install = (await keyed (env, (app === 'stagerig' ? 'install:' : app + ':install:') + id)).slice (0, 32);
  // StageRig's own sound packs installed there, by id; none sent (an older StageRig): not known.
  const sent = q.get ('packs');
  const packs = sent === null ? null : ',' + [...new Set (sent.split (',').filter ((p) => /^[a-z0-9-]{1,32}$/.test (p)))].slice (0, 30).join (',') + ',';
  await env.DB.prepare ('INSERT OR REPLACE INTO checkins (install, day, version, distro, app, packs) VALUES (?,?,?,?,?,?)')
    .bind (install, day, version, distro, app, packs === ',,' ? '' : packs).run();
  return true;
}

async function checkIn (request, env) {
  await countInstall (env, 'stagerig', new URL (request.url).searchParams);
  const latest = await latestRelease (env);
  if (!latest) throw new Fail (503, 'The newest release is not known just now');
  return json ({ version: latest.version, url: latest.url });
}

// VST Environment's newest version, as its Flatpak repository serves it: CI
// writes latest.json beside the repo in the same deploy, so a version shows
// here only once `flatpak update` can install it (a GitHub release comes
// earlier, and a late run once put an older build in the repo after a newer
// release). Looked up at most once an hour, kept in library_state; when the
// page does not answer, the last one known is given.
const VSTENV_LATEST = 'https://dguedry.github.io/vstenv/latest.json';
const VSTENV_TAG = 'https://github.com/dguedry/vstenv/releases/tag/v';

async function latestVstenv (env) {
  if (env.DEV_LATEST_VSTENV) return { version: env.DEV_LATEST_VSTENV, url: VSTENV_TAG + env.DEV_LATEST_VSTENV };
  const row = await env.DB.prepare ("SELECT value FROM library_state WHERE key = 'latest_vstenv'").first().catch (() => null);
  const known = row ? JSON.parse (row.value) : null;
  if (known && Date.now() - Date.parse (known.fetchedAt) < LATEST_MINUTES * 60000) return known;
  try {
    const r = await fetch (VSTENV_LATEST, { headers: { 'User-Agent': 'stagerig-library', 'Cache-Control': 'no-cache' } });
    if (r.ok) {
      const version = String ((await r.json()).version || '').replace (/^v/i, '');
      if (/^[0-9][0-9.]{0,19}$/.test (version)) {
        const fresh = { version, url: VSTENV_TAG + version, fetchedAt: now() };
        await env.DB.prepare ("INSERT OR REPLACE INTO library_state (key, value) VALUES ('latest_vstenv', ?)").bind (JSON.stringify (fresh)).run();
        return fresh;
      }
    }
    else console.log ('VST Environment latest.json said', r.status);
  } catch (e) { console.error ('VST Environment latest.json did not answer', e); }
  return known;
}

// StageRig OS's newest version, as its apt repository serves it: looked up and
// kept the same way.
const STAGERIG_OS_PACKAGES = 'https://dguedry.github.io/stagerig-os/apt/dists/stable/main/binary-amd64/Packages';
const STAGERIG_OS_TAG = 'https://github.com/dguedry/stagerig-os/releases/tag/v';

async function latestStagerigOs (env) {
  if (env.DEV_LATEST_STAGERIG_OS) return { version: env.DEV_LATEST_STAGERIG_OS, url: STAGERIG_OS_TAG + env.DEV_LATEST_STAGERIG_OS };
  const row = await env.DB.prepare ("SELECT value FROM library_state WHERE key = 'latest_stagerig_os'").first().catch (() => null);
  const known = row ? JSON.parse (row.value) : null;
  if (known && Date.now() - Date.parse (known.fetchedAt) < LATEST_MINUTES * 60000) return known;
  try {
    const r = await fetch (STAGERIG_OS_PACKAGES, { headers: { 'Cache-Control': 'no-cache' } });
    const version = r.ok ? newestPackage (await r.text(), 'stagerig-os') : '';
    if (version) {
      const fresh = { version, url: STAGERIG_OS_TAG + version, fetchedAt: now() };
      await env.DB.prepare ("INSERT OR REPLACE INTO library_state (key, value) VALUES ('latest_stagerig_os', ?)").bind (JSON.stringify (fresh)).run();
      return fresh;
    }
    console.log ('The StageRig OS package list said', r.status);
  } catch (e) { console.error ('The StageRig OS package list did not answer', e); }
  return known;
}

// What VST Environment fixed (in which version) or knows to be a problem, per
// plugin or store app: vstenv/fixes.json, published by CI beside latest.json.
// Looked up at most once an hour like latest.json; the last good copy is kept.
const VSTENV_FIXES = 'https://dguedry.github.io/vstenv/fixes.json';

function cleanFixes (d) {
  const out = [];
  for (const f of (d && Array.isArray (d.fixes) ? d.fixes : []).slice (0, 500)) {
    if (!f || !Array.isArray (f.names) || !['fixed', 'known'].includes (f.status)) continue;
    const fixedIn = String (f.fixed_in || '');
    if (f.status === 'fixed' && !/^[0-9][0-9.]{0,19}$/.test (fixedIn)) continue;
    out.push ({ title: String (f.names[0]).slice (0, 80), names: f.names.map ((n) => String (n).toLowerCase().slice (0, 80)).slice (0, 20),
                formats: Array.isArray (f.formats) ? f.formats.map ((x) => String (x).toUpperCase()) : [],
                status: f.status, fixedIn: f.status === 'fixed' ? fixedIn : '', note: String (f.note || '').slice (0, 1500),
                issue: Number.isInteger (f.issue) && f.issue > 0 ? f.issue : 0 });
  }
  return out;
}

async function vstenvFixes (env) {
  if (env.DEV_VSTENV_FIXES) return cleanFixes (JSON.parse (env.DEV_VSTENV_FIXES));
  const row = await env.DB.prepare ("SELECT value FROM library_state WHERE key = 'vstenv_fixes'").first().catch (() => null);
  const known = row ? JSON.parse (row.value) : null;
  if (known && Date.now() - Date.parse (known.fetchedAt) < LATEST_MINUTES * 60000) return known.fixes;
  try {
    const r = await fetch (VSTENV_FIXES, { headers: { 'User-Agent': 'stagerig-library', 'Cache-Control': 'no-cache' } });
    if (r.ok) {
      const fixes = cleanFixes (await r.json());
      await env.DB.prepare ("INSERT OR REPLACE INTO library_state (key, value) VALUES ('vstenv_fixes', ?)").bind (JSON.stringify ({ fixes, fetchedAt: now() })).run();
      return fixes;
    }
    else console.log ('VST Environment fixes.json said', r.status);
  } catch (e) { console.error ('VST Environment fixes.json did not answer', e); }
  return known ? known.fixes : [];
}

// '0.1.215' style versions, compared part by part.
function olderThan (a, b) {
  const x = String (a || '').match (/\d+/g) || [], y = String (b || '').match (/\d+/g) || [];
  for (let i = 0; i < Math.max (x.length, y.length); i++) {
    const d = (+x[i] || 0) - (+y[i] || 0);
    if (d) return d < 0;
  }
  return false;
}

// VST Environment's and StageRig OS's once-a-day update check: counted like
// StageRig's, and answered with the newest version their repository serves.
async function appCheckIn (request, env) {
  const q = new URL (request.url).searchParams;
  const app = (q.get ('app') || '').toLowerCase();
  if (!CHECKIN_APPS.includes (app) || app === 'stagerig') throw new Fail (400, 'Unknown app');
  const counted = await countInstall (env, app, q);
  const latest = await (app === 'stagerig-os' ? latestStagerigOs : latestVstenv) (env).catch (() => null);
  return json ({ ok: true, counted, ...(latest ? { version: latest.version, url: latest.url } : {}) });
}

// ---- VST Environment's compatibility report -----------------------------------------

// Which Windows plugins load through yabridge, from the computers whose owner
// turned the report on. A computer counts only after it checked in
// (/v1/checkin) in the last 30 days; its report replaces its last one, at most
// once a day. A plugin is listed once it started or was said to work on one computer (a
// line names a plugin and never a computer); one that only failed waits for a
// second computer, since one failure may be that computer's own.
const COMPAT_MAX_PLUGINS = 1000, COMPAT_MIN = 1, COMPAT_DAYS = 90, COMPAT_REPORTS_A_DAY = 20000;
// A computer's report replaces its last one at most this often: the app sends again the same day when
// something new has a verdict (a store app opened after the report at startup).
const COMPAT_RESEND_MINUTES = 10;
const COMPAT_FORMATS = ['VST2', 'VST3', 'CLAP', 'APP'];   // APP: a vendor's store app (Native Access, ...), which opens or fails
function compatText (v, max) {
  // One line of plain text, or nothing: a name that is not a name is dropped, not refused.
  if (typeof v !== 'string') return '';
  const t = v.replace (/[\u0000-\u001f\u007f]/g, ' ').replace (/\s+/g, ' ').trim();
  // A file's name never has a slash: one that does is a path, which says whose computer it is.
  return t.length <= max && !/[\\/]/.test (t) ? t : '';
}

async function compatReport (request, env) {
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const id = String (body.id || '').toLowerCase(), appVersion = String (body.v || ''), distro = String (body.distro || 'linux').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test (id) || !/^[0-9][0-9.]{0,19}$/.test (appVersion) || !/^[a-z0-9._-]{1,32}$/.test (distro))
    throw new Fail (400, 'Not a report VST Environment sends');
  if (!Array.isArray (body.plugins) || body.plugins.length > COMPAT_MAX_PLUGINS) throw new Fail (400, `plugins must be a list of at most ${COMPAT_MAX_PLUGINS}`);
  const install = await compatInstall (env, id), at = now(), day = at.slice (0, 10);
  const last = await env.DB.prepare ('SELECT day, at FROM compat WHERE install = ? LIMIT 1').bind (install).first();
  if (last && last.day === day && last.at && Date.now() - Date.parse (last.at) < COMPAT_RESEND_MINUTES * 60000)
    return json ({ ok: true, kept: 0, already: true });
  const today = await env.DB.prepare ('SELECT COUNT(DISTINCT install) AS n FROM compat WHERE day = ?').bind (day).first();
  if ((today?.n || 0) >= COMPAT_REPORTS_A_DAY && !(last && last.day === day)) throw new Fail (503, 'Too many reports today');
  const seen = new Set(), rows = [];
  for (const p of body.plugins) {
    if (!p || typeof p !== 'object') continue;
    const format = String (p.format || '').toUpperCase(), name = compatText (p.name, 80), status = p.status;
    if (!COMPAT_FORMATS.includes (format) || !name || !(format === 'APP' ? ['opens', 'fails'] : ['loads', 'fails']).includes (status)) continue;
    const key = format + '\u0000' + name.toLowerCase();
    if (seen.has (key)) continue;
    seen.add (key);
    rows.push ([format, name, compatText (p.vendor, 60), compatText (p.version, 30), status]);
  }
  const statements = [env.DB.prepare ('DELETE FROM compat WHERE install = ?').bind (install)];
  for (const [format, name, vendor, version, status] of rows)
    statements.push (env.DB.prepare ('INSERT INTO compat (install, format, name, vendor, version, status, appVersion, distro, day, at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .bind (install, format, name, vendor, version, status, appVersion, distro, day, at));
  await env.DB.batch (statements);
  return json ({ ok: true, kept: rows.length });
}

// What people say, with no sign-in: the computer must have checked in, as for a report.
const VOTE_DAYS = 365, VOTES_A_DAY_EACH = 200, VOTES_A_DAY = 50000;
const PROBLEMS = ['no-sound', 'display', 'licence', 'crash', 'other'];

async function compatInstall (env, id) {
  // The computer's keyed hash for reports and votes, after checking that it is counted.
  const since = new Date (Date.now() - 30 * 86400000).toISOString().slice (0, 10);
  const counted = (await keyed (env, 'vstenv:install:' + id)).slice (0, 32);
  if (!await env.DB.prepare ("SELECT 1 FROM checkins WHERE install = ? AND app = 'vstenv' AND day >= ?").bind (counted, since).first())
    throw new Fail (403, 'This computer has not checked in');
  return (await keyed (env, 'vstenv:compat:' + id)).slice (0, 32);
}

// A "does not work" from a version that is not the newest: often already fixed, and its log
// describes code that has changed. The person is asked to update and try again first.
async function outdatedVstenv (env, appVersion) {
  const latest = await latestVstenv (env).catch (() => null);
  return latest && versionCompare (appVersion, latest.version) < 0 ? latest.version : '';
}
const updateFirst = (v) => `VST Environment ${v} is out. Update first (the Install button at the top of the window), then try it again. If it still does not work, tell us then.`;

async function compatVote (request, env) {
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const id = String (body.id || '').toLowerCase(), appVersion = String (body.v || ''), distro = String (body.distro || 'linux').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test (id) || !/^[0-9][0-9.]{0,19}$/.test (appVersion) || !/^[a-z0-9._-]{1,32}$/.test (distro))
    throw new Fail (400, 'Not a vote VST Environment sends');
  const format = String (body.format || '').toUpperCase(), name = compatText (body.name, 80);
  if (!COMPAT_FORMATS.includes (format) || !name) throw new Fail (400, 'Which plugin or app?');
  const verdict = body.verdict;
  if (!['works', 'broken', 'none'].includes (verdict)) throw new Fail (400, 'verdict is works, broken or none');
  const problem = verdict === 'broken' ? String (body.problem || 'other') : '';
  if (problem && !PROBLEMS.includes (problem)) throw new Fail (400, 'Not a problem from the list');
  const note = problem ? compatText (String (body.note || '').replace (/[\\/]/g, ' '), 200) : '';   // what they saw, whichever problem they picked
  // "Email me when it's fixed": only beside "does not work". The answer replaces the last one, address included.
  const email = verdict === 'broken' && body.email ? String (body.email).trim().toLowerCase() : '';
  if (email && (email.length > 254 || !EMAIL_RE.test (email))) throw new Fail (400, 'That does not look like an email address');
  if (verdict === 'broken') { const v = await outdatedVstenv (env, appVersion); if (v) throw new Fail (409, updateFirst (v)); }
  const install = await compatInstall (env, id), day = now().slice (0, 10);
  const forget = env.DB.prepare ('DELETE FROM compat_notify WHERE install = ? AND format = ? AND lower(name) = lower(?)').bind (install, format, name);
  const forgetLog = env.DB.prepare ('DELETE FROM compat_logs WHERE install = ? AND format = ? AND lower(name) = lower(?)').bind (install, format, name);
  // The plugin's log, when the person chose to send it with a "does not work" answer: text only, the end of it.
  const log = verdict === 'broken' && typeof body.log === 'string' ? body.log.replace (/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').slice (-LOG_MAX) : '';
  // a question about it that nobody answered yet has no point once the person says it works, or takes the answer back
  const forgetAsked = env.DB.prepare ("DELETE FROM compat_questions WHERE install = ? AND format = ? AND lower(name) = lower(?) AND state = 'waiting'").bind (install, format, name);
  if (verdict === 'none') {
    await env.DB.batch ([env.DB.prepare ('DELETE FROM compat_votes WHERE install = ? AND format = ? AND lower(name) = lower(?)').bind (install, format, name), forget, forgetLog, forgetAsked]);
    return json ({ ok: true });
  }
  const mine = await env.DB.prepare ('SELECT COUNT(*) AS n FROM compat_votes WHERE install = ? AND day = ?').bind (install, day).first();
  if ((mine?.n || 0) >= VOTES_A_DAY_EACH) throw new Fail (429, 'Enough for today');
  const all = await env.DB.prepare ('SELECT COUNT(*) AS n FROM compat_votes WHERE day = ?').bind (day).first();
  if ((all?.n || 0) >= VOTES_A_DAY) throw new Fail (503, 'Too many votes today');
  await env.DB.batch ([
    env.DB.prepare ('DELETE FROM compat_votes WHERE install = ? AND format = ? AND lower(name) = lower(?)').bind (install, format, name),
    env.DB.prepare ('INSERT INTO compat_votes (install, format, name, vendor, version, verdict, problem, note, appVersion, distro, day) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .bind (install, format, name, compatText (body.vendor, 60), compatText (body.version, 30), verdict, problem, note, appVersion, distro, day),
    forget, forgetLog, ...(verdict === 'works' ? [forgetAsked] : []),
  ]);
  let logged = false;
  if (log.trim()) {
    await env.DB.prepare ('DELETE FROM compat_logs WHERE at < ?').bind (new Date (Date.now() - LOG_DAYS * 86400000).toISOString()).run();
    const have = await env.DB.prepare ('SELECT COUNT(*) AS n FROM compat_logs WHERE install = ?').bind (install).first();
    if ((have?.n || 0) < LOGS_EACH) {
      await env.DB.prepare ('INSERT OR REPLACE INTO compat_logs (install, format, name, log, appVersion, distro, at) VALUES (?,?,?,?,?,?,?)')
        .bind (install, format, name, log, appVersion, distro, now()).run();
      logged = true;
    }
  }
  let notify = false;
  if (email) {
    const waiting = await env.DB.prepare ('SELECT COUNT(*) AS n FROM compat_notify WHERE install = ?').bind (install).first();
    if ((waiting?.n || 0) < NOTIFY_EACH) {
      const fix = fixFor (await vstenvFixes (env), format, name);
      await env.DB.prepare ('INSERT OR REPLACE INTO compat_notify (install, format, name, email, known_fix, at) VALUES (?,?,?,?,?,?)')
        .bind (install, format, name, email, fix && fix.status === 'fixed' ? fix.fixedIn : '', now()).run();
      notify = true;
    }
  }
  return json ({ ok: true, notify, logged });
}

// The logs people sent with a "does not work" answer, for admins: the list, or one log (?format=&name=&n=).
const LOG_MAX = 64000, LOG_DAYS = 90, LOGS_EACH = 30;

async function adminCompatLogs (request, env) {
  await needAdmin (request, env);
  const q = new URL (request.url).searchParams;
  const since = new Date (Date.now() - LOG_DAYS * 86400000).toISOString();
  if (q.get ('name')) {
    const rows = (await env.DB.prepare ('SELECT log, appVersion, distro, at FROM compat_logs WHERE format = ? AND lower(name) = lower(?) AND at >= ? ORDER BY at DESC LIMIT 20')
      .bind (String (q.get ('format') || '').toUpperCase(), q.get ('name'), since).all()).results || [];
    return json ({ logs: rows });
  }
  const rows = (await env.DB.prepare ('SELECT format, name, COUNT(*) AS logs, MAX(at) AS newest FROM compat_logs WHERE at >= ? GROUP BY format, lower(name) ORDER BY newest DESC LIMIT 500')
    .bind (since).all()).results || [];
  return json ({ plugins: rows });
}

// The log of something that crashed or would not open, sent by the app itself for people
// who said yes to that (its first screen, or Health). Kept apart from the votes: nobody
// said "does not work", so it counts nowhere and no page but the admins' shows it.
const AUTO_EACH_A_DAY = 20, AUTO_A_DAY = 2000;

async function autoLog (request, env) {
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const id = String (body.id || '').toLowerCase(), appVersion = String (body.v || ''), distro = String (body.distro || 'linux').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test (id) || !/^[0-9][0-9.]{0,19}$/.test (appVersion) || !/^[a-z0-9._-]{1,32}$/.test (distro))
    throw new Fail (400, 'Not something VST Environment sends');
  const format = String (body.format || '').toUpperCase(), name = compatText (body.name, 80);
  if (!COMPAT_FORMATS.includes (format) || !name) throw new Fail (400, 'Which plugin or app?');
  const log = typeof body.log === 'string' ? body.log.replace (/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').slice (-LOG_MAX) : '';
  if (!log.trim()) throw new Fail (400, 'There is no log');
  // 400, not 409: the app then marks it done for that version instead of trying again at every look
  { const v = await outdatedVstenv (env, appVersion); if (v) throw new Fail (400, updateFirst (v)); }
  const install = await compatInstall (env, id), at = now(), day = at.slice (0, 10);
  await env.DB.prepare ('DELETE FROM auto_logs WHERE at < ?').bind (new Date (Date.now() - LOG_DAYS * 86400000).toISOString()).run();
  const mine = await env.DB.prepare ('SELECT COUNT(*) AS n FROM auto_logs WHERE install = ? AND at >= ?').bind (install, day).first();
  if ((mine?.n || 0) >= AUTO_EACH_A_DAY) throw new Fail (429, 'Enough for today');
  const all = await env.DB.prepare ('SELECT COUNT(*) AS n FROM auto_logs WHERE at >= ?').bind (day).first();
  if ((all?.n || 0) >= AUTO_A_DAY) throw new Fail (503, 'Too many logs today');
  await env.DB.prepare ('INSERT OR REPLACE INTO auto_logs (install, format, name, what, log, appVersion, distro, at) VALUES (?,?,?,?,?,?,?,?)')
    .bind (install, format, name, compatText (String (body.what || '').replace (/[\\/]/g, ' '), 120), log, appVersion, distro, at).run();
  return json ({ ok: true });
}

// For admins: each item once with how many computers sent it, or its logs (?format=&name=).
async function adminAutoLogs (request, env) {
  await needAdmin (request, env);
  const q = new URL (request.url).searchParams;
  const since = new Date (Date.now() - LOG_DAYS * 86400000).toISOString();
  if (q.get ('name')) {
    const rows = (await env.DB.prepare ('SELECT what, log, appVersion, distro, at FROM auto_logs WHERE format = ? AND lower(name) = lower(?) AND at >= ? ORDER BY at DESC LIMIT 20')
      .bind (String (q.get ('format') || '').toUpperCase(), q.get ('name'), since).all()).results || [];
    return json ({ logs: rows });
  }
  // (with MAX(at), SQLite takes the bare columns from that newest row)
  const rows = (await env.DB.prepare (
    `SELECT rowid AS ref, format, name, what, appVersion, COUNT(*) AS computers, MAX(at) AS newest
     FROM auto_logs WHERE at >= ? GROUP BY format, lower(name) ORDER BY newest DESC LIMIT 300`).bind (since).all()).results || [];
  return json ({ items: rows });
}

// PowerShell scripts of Windows programs that VST Environment's stand-in did not
// understand, sent by the person (one press, or a switch that is off by default).
const SCRIPT_MAX = 8000, SCRIPTS_AT_ONCE = 20, SCRIPTS_EACH = 100, SCRIPTS_A_DAY = 5000, SCRIPT_DAYS = 180;

async function psScripts (request, env) {
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const id = String (body.id || '').toLowerCase(), appVersion = String (body.v || ''), distro = String (body.distro || 'linux').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test (id) || !/^[0-9][0-9.]{0,19}$/.test (appVersion) || !/^[a-z0-9._-]{1,32}$/.test (distro))
    throw new Fail (400, 'Not something VST Environment sends');
  if (!Array.isArray (body.scripts) || !body.scripts.length || body.scripts.length > SCRIPTS_AT_ONCE) throw new Fail (400, `scripts must be a list of 1 to ${SCRIPTS_AT_ONCE}`);
  const install = await compatInstall (env, id), at = now();
  await env.DB.prepare ('DELETE FROM ps_scripts WHERE at < ?').bind (new Date (Date.now() - SCRIPT_DAYS * 86400000).toISOString()).run();
  const mine = await env.DB.prepare ('SELECT COUNT(*) AS n FROM ps_scripts WHERE install = ?').bind (install).first();
  if ((mine?.n || 0) + body.scripts.length > SCRIPTS_EACH) throw new Fail (429, 'This computer has sent enough scripts for now');
  const today = await env.DB.prepare ('SELECT COUNT(*) AS n FROM ps_scripts WHERE at >= ?').bind (at.slice (0, 10)).first();
  if ((today?.n || 0) >= SCRIPTS_A_DAY) throw new Fail (503, 'Too many scripts today');
  const statements = [];
  for (const s of body.scripts) {
    if (!s || typeof s !== 'object' || typeof s.text !== 'string') continue;
    const app = compatText (s.app, 80), text = s.text.replace (/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice (0, SCRIPT_MAX);
    if (!text) continue;
    const hash = await crypto.subtle.digest ('SHA-256', new TextEncoder().encode (app.toLowerCase() + '\u0000' + text));
    const key = [...new Uint8Array (hash)].map ((b) => b.toString (16).padStart (2, '0')).join ('').slice (0, 32);
    statements.push (env.DB.prepare ('INSERT OR REPLACE INTO ps_scripts (install, key, app, text, count, appVersion, distro, at) VALUES (?,?,?,?,?,?,?,?)')
      .bind (install, key, app, text, Math.min (Math.max (Math.trunc (Number (s.count)) || 1, 1), 9999), appVersion, distro, at));
  }
  if (statements.length) await env.DB.batch (statements);
  return json ({ ok: true, kept: statements.length });
}

// For admins: each script once, with how many computers sent it.
async function adminScripts (request, env) {
  await needAdmin (request, env);
  const since = new Date (Date.now() - SCRIPT_DAYS * 86400000).toISOString();
  const rows = (await env.DB.prepare (
    `SELECT key, app, text, COUNT(*) AS computers, SUM(count) AS runs, MAX(appVersion) AS appVersion, MAX(at) AS newest
     FROM ps_scripts WHERE at >= ? GROUP BY key ORDER BY newest DESC LIMIT 300`).bind (since).all()).results || [];
  return json ({ scripts: rows });
}

// What people said does not work, one line per answer, newest first: the admin
// page's inbox. No computer's id and no address leaves here: only whether the
// person asked for the mail and whether a log came with the answer.
async function adminCompatSaid (request, env) {
  await needAdmin (request, env);
  const since = new Date (Date.now() - VOTE_DAYS * 86400000).toISOString().slice (0, 10);
  const rows = (await env.DB.prepare (
    `SELECT v.rowid AS ref, v.format, v.name, v.vendor, v.version, v.problem, v.note, v.appVersion, v.distro, v.day,
            EXISTS (SELECT 1 FROM compat_notify n WHERE n.install = v.install AND n.format = v.format AND lower(n.name) = lower(v.name)) AS mail,
            EXISTS (SELECT 1 FROM compat_logs l WHERE l.install = v.install AND l.format = v.format AND lower(l.name) = lower(v.name)) AS log,
            EXISTS (SELECT 1 FROM compat_questions q WHERE q.install = v.install AND q.format = v.format AND lower(q.name) = lower(v.name) AND q.state = 'waiting') AS asked
     FROM compat_votes v WHERE v.verdict = 'broken' AND v.day >= ? ORDER BY v.day DESC, v.name LIMIT 300`).bind (since).all()).results || [];
  // An answer older than a fix for it says "we think this is fixed"; once somebody on the fixed
  // version (or a later one) says it works, the fix is confirmed and the old answer leaves the list.
  // One given on the fixed version or later says the fix did not hold.
  const fixes = await vstenvFixes (env).catch (() => []);
  const works = (await env.DB.prepare ("SELECT format, lower(name) AS k, appVersion FROM compat_votes WHERE verdict = 'works' AND day >= ?").bind (since).all()).results || [];
  let confirmed = 0;
  const said = [];
  for (const x of rows) {
    const fix = fixFor (fixes, x.format, x.name);
    const line = { ...x, format: x.format === 'APP' ? 'App' : x.format, mail: !!x.mail, log: !!x.log, asked: !!x.asked };
    if (fix && fix.status === 'fixed') {
      const before = olderThan (x.appVersion, fix.fixedIn);
      if (before && works.some ((w) => w.format === x.format && w.k === String (x.name).toLowerCase() && !olderThan (w.appVersion, fix.fixedIn))) { ++confirmed; continue; }
      line.fix = { version: fix.fixedIn, state: before ? 'unconfirmed' : 'again', ...(fix.issue ? { issue: fix.issue } : {}) };
    } else if (fix) line.fix = { state: 'known', ...(fix.issue ? { issue: fix.issue } : {}) };
    said.push (line);
  }
  return json ({ said, confirmed });
}

// ---- Questions about a report --------------------------------------------------------

// Most people leave no address, and a report often needs one more fact. An admin
// asks about one report; the app of the computer that sent it picks the question
// up, shows it, and sends the answer back. Nobody learns who anybody is: the admin
// names a report (its row), never a computer, and the app names only its own.
const QUESTION_MAX = 500, ANSWER_MAX = 1000, QUESTION_DAYS = 180, QUESTIONS_WAITING = 3;

function plainLines (v, max) {
  // Text of several lines (an error message is often two): no control characters but the line break.
  return typeof v === 'string' ? v.replace (/\r\n?/g, '\n').replace (/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice (0, max) : '';
}

const forgetOldQuestions = (env) => env.DB.prepare ('DELETE FROM compat_questions WHERE at < ?')
  .bind (new Date (Date.now() - QUESTION_DAYS * 86400000).toISOString()).run();

function questionCaller (body) {
  const id = String (body.id || '').toLowerCase(), appVersion = String (body.v || '');
  if (!/^[0-9a-f]{32}$/.test (id) || !/^[0-9][0-9.]{0,19}$/.test (appVersion)) throw new Fail (400, 'Not something VST Environment sends');
  return { id, appVersion };
}

// "A fix is out: does it work now?", asked by the library itself. Once per fix, of a
// computer that reported the plugin or app from an older version and now runs one with
// the fix; at most one new one a day, never beyond what may wait, and not when an
// admin's question about it waits, or was answered from a version with the fix.
async function askAboutFixes (env, install, appVersion) {
  const reports = (await env.DB.prepare (
    `SELECT format, name, appVersion, day AS at FROM compat_votes WHERE install = ?1 AND verdict = 'broken'
     UNION ALL SELECT format, name, appVersion, at FROM auto_logs a WHERE install = ?1
       AND NOT EXISTS (SELECT 1 FROM compat_votes v WHERE v.install = ?1 AND v.format = a.format AND lower(v.name) = lower(a.name))
     ORDER BY at DESC LIMIT 100`).bind (install).all()).results || [];
  if (!reports.length) return;
  const fixes = await vstenvFixes (env);
  const due = reports.map ((x) => ({ ...x, fix: fixFor (fixes, x.format, x.name) }))
    .filter ((x) => x.fix && x.fix.status === 'fixed' && olderThan (x.appVersion, x.fix.fixedIn) && !olderThan (appVersion, x.fix.fixedIn));
  if (!due.length) return;
  const asked = (await env.DB.prepare ('SELECT format, lower(name) AS k, state, fix, appVersion, at FROM compat_questions WHERE install = ?').bind (install).all()).results || [];
  const dayAgo = new Date (Date.now() - 86400000).toISOString();
  if (asked.filter ((q) => q.state === 'waiting').length >= QUESTIONS_WAITING || asked.some ((q) => q.fix && q.at > dayAgo)) return;
  const x = due.find ((d) => !asked.some ((q) => q.format === d.format && q.k === d.name.toLowerCase()
    && (q.state === 'waiting' || q.fix === d.fix.fixedIn || (q.state === 'answered' && !olderThan (q.appVersion, d.fix.fixedIn)))));
  if (!x) return;
  await env.DB.prepare ('INSERT INTO compat_questions (id, install, format, name, question, at, fix) VALUES (?,?,?,?,?,?,?)')
    .bind (questionId(), install, x.format, x.name, `${x.name} had a problem on this computer. VST Environment ${x.fix.fixedIn} changed something that should fix it, and you have that version now. Does it work now? If not, what still happens?`, now(), x.fix.fixedIn).run();
}

// The app: what is waiting for this computer. POST, so its number is in no address or log of addresses.
async function myQuestions (request, env) {
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const { id, appVersion } = questionCaller (body), install = await compatInstall (env, id);
  await askAboutFixes (env, install, appVersion).catch ((e) => console.error ('no question about a fix', e));
  const since = new Date (Date.now() - QUESTION_DAYS * 86400000).toISOString();
  const rows = (await env.DB.prepare ("SELECT id, format, name, question, at, fix FROM compat_questions WHERE install = ? AND state = 'waiting' AND at >= ? ORDER BY at LIMIT 10")
    .bind (install, since).all()).results || [];
  if (rows.length) await env.DB.prepare ("UPDATE compat_questions SET fetched_at = ? WHERE install = ? AND state = 'waiting' AND fetched_at = ''").bind (now(), install).run();
  return json ({ questions: rows.map ((q) => ({ ...q, format: q.format === 'APP' ? 'App' : q.format })) });
}

async function answerQuestion (request, env, qid) {
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const { id, appVersion } = questionCaller (body), install = await compatInstall (env, id);
  const declined = body.declined === true, answer = declined ? '' : plainLines (body.answer, ANSWER_MAX);
  const works = declined || typeof body.works !== 'boolean' ? '' : body.works ? 'yes' : 'no';
  if (!declined && !answer && !works) throw new Fail (400, 'The answer is empty');
  const done = await env.DB.prepare ("UPDATE compat_questions SET state = ?, answer = ?, answered_at = ?, appVersion = ?, works = ? WHERE id = ? AND install = ? AND state = 'waiting'")
    .bind (declined ? 'declined' : 'answered', answer, now(), appVersion, works, qid, install).run();
  if (!done.meta?.changes) throw new Fail (404, 'That question is not waiting any more');
  if (works) await fixAnswered (env, install, qid, works, answer, appVersion, String (body.distro || 'linux').toLowerCase(), works === 'no' && typeof body.log === 'string' ? body.log : '');
  return json ({ ok: true });
}

// "Does it work now?" answered yes or no: their report says so too. Yes makes it a "works"
// and drops the logs; no puts it back among what does not work, from the version they have.
async function fixAnswered (env, install, qid, works, answer, appVersion, distro, log) {
  const q = await env.DB.prepare ("SELECT format, name FROM compat_questions WHERE id = ? AND fix <> ''").bind (qid).first();
  if (!q) return;
  const item = [install, q.format, q.name], WHERE = 'WHERE install = ? AND format = ? AND lower(name) = lower(?)';
  const had = await env.DB.prepare (`SELECT vendor, version, problem, note, distro FROM compat_votes ${WHERE}`).bind (...item).first();
  if (!/^[a-z0-9._-]{1,32}$/.test (distro)) distro = 'linux';
  const yes = works === 'yes', note = yes ? '' : compatText (answer.replace (/[\\/\n]/g, ' '), 200) || had?.note || '';
  const text = log.replace (/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').slice (-LOG_MAX);
  await env.DB.batch ([
    env.DB.prepare (`DELETE FROM compat_votes ${WHERE}`).bind (...item),
    env.DB.prepare ('INSERT INTO compat_votes (install, format, name, vendor, version, verdict, problem, note, appVersion, distro, day) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .bind (...item, had?.vendor || '', had?.version || '', yes ? 'works' : 'broken', yes ? '' : had?.problem || 'other', note, appVersion, had?.distro || distro, now().slice (0, 10)),
    env.DB.prepare (`DELETE FROM auto_logs ${WHERE}`).bind (...item),
    ...(yes || text.trim() ? [env.DB.prepare (`DELETE FROM compat_logs ${WHERE}`).bind (...item)] : []),
    ...(yes ? [env.DB.prepare (`DELETE FROM compat_notify ${WHERE}`).bind (...item)] : []),
    ...(!yes && text.trim() ? [env.DB.prepare ('INSERT INTO compat_logs (install, format, name, log, appVersion, distro, at) VALUES (?,?,?,?,?,?,?)').bind (...item, text, appVersion, had?.distro || distro, now())] : []),
  ]);
}

const questionId = () => [...crypto.getRandomValues (new Uint8Array (10))].map ((b) => b.toString (16).padStart (2, '0')).join ('');

// For admins: ask about one line of "said not to work" or "crashed or would not open".
async function adminAsk (request, env) {
  await needAdmin (request, env);
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const table = { said: 'compat_votes', auto: 'auto_logs' }[body.from], format = String (body.format || '').toUpperCase();
  if (!table || !Number.isInteger (body.ref)) throw new Fail (400, 'About which report?');
  const question = plainLines (body.question, QUESTION_MAX);
  if (!question) throw new Fail (400, 'Write a question');
  // the name too: a row's number can be given out again after its report is taken back
  const about = await env.DB.prepare (`SELECT install, format, name FROM ${table} WHERE rowid = ? AND format = ? AND lower(name) = lower(?)`)
    .bind (body.ref, format, String (body.name || '')).first();
  if (!about) throw new Fail (404, 'That report is gone or was replaced. Refresh the page');
  await forgetOldQuestions (env);
  const waiting = await env.DB.prepare ("SELECT COUNT(*) AS n FROM compat_questions WHERE install = ? AND state = 'waiting'").bind (about.install).first();
  if ((waiting?.n || 0) >= QUESTIONS_WAITING) throw new Fail (409, `This person already has ${QUESTIONS_WAITING} questions waiting`);
  const id = questionId();
  await env.DB.prepare ('INSERT INTO compat_questions (id, install, format, name, question, at) VALUES (?,?,?,?,?,?)')
    .bind (id, about.install, about.format, about.name, question, now()).run();
  return json ({ ok: true, id }, 201);
}

async function adminQuestions (request, env) {
  await needAdmin (request, env);
  const rows = (await env.DB.prepare ('SELECT id, format, name, question, at, fetched_at AS fetched, state, answer, answered_at AS answered, appVersion, fix, works FROM compat_questions ORDER BY max(at, answered_at) DESC LIMIT 200').all()).results || [];
  return json ({ questions: rows.map ((q) => ({ ...q, format: q.format === 'APP' ? 'App' : q.format })) });
}

async function adminDropQuestion (request, env, id) {
  await needAdmin (request, env);
  await env.DB.prepare ('DELETE FROM compat_questions WHERE id = ?').bind (id).run();
  return json ({ ok: true });
}

// ---- "Email me when it's fixed" -------------------------------------------------------

// A person who says a plugin or app does not work may leave an address. When
// fixes.json names a fix for it that is newer than the one known when they
// asked, and that version can be installed (latest.json), one mail goes out and
// the address is deleted. Nothing else is ever sent to it. Run from the
// Worker's schedule; addresses a year old are dropped unsent.
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;.]{2,}$/;
const NOTIFY_EACH = 50, NOTIFY_A_RUN = 40, NOTIFY_DAYS = 365;

function fixFor (fixes, format, name) {
  // The newest fix that names this plugin or app in this format; else its known problem.
  const mine = fixes.filter ((f) => f.names.includes (String (name).toLowerCase()) && (!f.formats.length || f.formats.includes (String (format).toUpperCase())));
  const fixed = mine.filter ((f) => f.status === 'fixed').sort ((a, b) => versionCompare (b.fixedIn, a.fixedIn))[0];
  return fixed || mine[0] || null;
}

function versionCompare (a, b) {
  const x = String (a).split ('.').map (Number), y = String (b).split ('.').map (Number);
  for (let i = 0; i < Math.max (x.length, y.length); ++i) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

async function notifyFixed (env) {
  const out = { sent: [], kept: 0, dropped: 0 };
  const old = await env.DB.prepare ('DELETE FROM compat_notify WHERE at < ?').bind (new Date (Date.now() - NOTIFY_DAYS * 86400000).toISOString()).run();
  out.dropped = old.meta?.changes || 0;
  const rows = (await env.DB.prepare ('SELECT install, format, name, email, known_fix FROM compat_notify ORDER BY at LIMIT 2000').all()).results || [];
  if (!rows.length) return out;
  const fixes = await vstenvFixes (env), latest = await latestVstenv (env);
  for (const row of rows) {
    const fix = fixFor (fixes, row.format, row.name);
    const due = fix && fix.status === 'fixed' && latest && versionCompare (fix.fixedIn, latest.version) <= 0
                && (!row.known_fix || versionCompare (fix.fixedIn, row.known_fix) > 0);
    if (!due || out.sent.length >= NOTIFY_A_RUN) { ++out.kept; continue; }
    const gone = () => env.DB.prepare ('DELETE FROM compat_notify WHERE install = ? AND format = ? AND name = ?').bind (row.install, row.format, row.name).run();
    if (!env.DEV_FAKE_MAIL) {
      if (!emailConfigured (env) || await mailPausedUntil (env)) { ++out.kept; continue; }
      const what = fix.note ? `\n\nWhat was done: ${fix.note}` : '';
      const text = `You told VST Environment that ${row.name} did not work, and asked to hear when it was fixed.\n\n`
        + `A fix is in VST Environment ${fix.fixedIn}.${what}\n\n`
        + `To get it: run "flatpak update", then quit VST Environment and start it again.\n\n`
        + `Then please tell us how it went: in VST Environment, press the "Works?" button beside ${row.name} and choose `
        + `"Yes, it works", or say what is still wrong.`
        + (['VST2', 'VST3', 'CLAP'].includes (row.format) ? ` You can also give it 1 to 5 stars there, so others know how good it is.` : '')   // vstenv's Works? button gives stars to plugins only
        + `\n\n`
        + `This is the only mail you will get about it. Your address was kept for this one mail and has now been deleted.\n`;
      try {
        await env.EMAIL.send ({ to: row.email, from: env.MAIL_FROM, subject: `${row.name}: a fix is in VST Environment ${fix.fixedIn}`, text,
                                html: '<p>' + escapeHtml (text).trim().replace (/\n\n/g, '</p><p>').replace (/\n/g, '<br>') + '</p>' });
      }
      catch (e) {
        console.error ('fix mail failed:', e && e.code, e && e.message);
        if (ACCOUNT_MAIL_ERRORS.test (`${e && e.code} ${e && e.message}`)) { ++out.kept; break; }   // the account cannot send now: try all of them next time
        await gone(); ++out.dropped; continue;                                                       // the address cannot be mailed: do not keep it
      }
    }
    await gone();
    out.sent.push ({ format: row.format, name: row.name, version: fix.fixedIn });
  }
  return out;
}

function escapeHtml (t) { return String (t).replace (/&/g, '&amp;').replace (/</g, '&lt;').replace (/>/g, '&gt;').replace (/"/g, '&quot;'); }

// Development only (DEV_FAKE_MAIL): run the schedule's work now and say what it would have mailed.
async function devNotifyFixed (request, env) {
  if (!env.DEV_FAKE_MAIL) throw new Fail (404, 'There is no such call');
  return json (await notifyFixed (env));
}

// ---- The keeper's daily mail -----------------------------------------------------------

// One mail a day, to DIGEST_TO (a secret: the address is in no file): what people
// answered, said does not work, and what failed by itself, on the days since the last
// one, each a whole day (UTC). Nothing new, no mail. A mail that could not be sent is
// tried again on the next run, with the same days.
const DIGEST_HOUR = 12, DIGEST_LINES = 40;
const PROBLEM_WORDS = { 'no-sound': 'no sound', display: 'its window looks wrong', licence: 'the licence or sign-in fails', crash: 'crashes', other: 'something else' };

async function sendDigest (env, at = new Date()) {
  if (!env.DIGEST_TO || (!env.DEV_FAKE_MAIL && (!emailConfigured (env) || await mailPausedUntil (env)))) return { sent: false, why: 'no mail is set up' };
  const today = at.toISOString().slice (0, 10);
  if (at.getUTCHours() < DIGEST_HOUR) return { sent: false, why: 'later today' };
  const row = await env.DB.prepare ("SELECT value FROM library_state WHERE key = 'digest_until'").first();
  const since = row ? row.value : new Date (at.getTime() - 86400000).toISOString().slice (0, 10);
  if (since >= today) return { sent: false, why: 'sent today' };
  const all = async (sql) => (await env.DB.prepare (sql).bind (since, today).all()).results || [];
  const answers = await all ("SELECT format, name, question, answer, state, works, fix, appVersion FROM compat_questions WHERE state <> 'waiting' AND answered_at >= ? AND answered_at < ? ORDER BY answered_at");
  const said = await all ("SELECT format, name, problem, note, appVersion, distro FROM compat_votes WHERE verdict = 'broken' AND day >= ? AND day < ? ORDER BY day, name");
  const failed = await all ('SELECT format, name, what, appVersion, distro FROM auto_logs WHERE at >= ? AND at < ? ORDER BY at');
  const kind = (x) => `${x.name} (${x.format === 'APP' ? 'App' : x.format})`, one = (t) => String (t).replace (/\s+/g, ' ').trim();
  const part = (title, rows, line) => rows.length ? `${title} (${rows.length})\n` + rows.slice (0, DIGEST_LINES).map ((x) => '- ' + line (x)).join ('\n')
    + (rows.length > DIGEST_LINES ? `\n- and ${rows.length - DIGEST_LINES} more` : '') : '';
  const given = answers.filter ((x) => x.state === 'answered'), no = answers.length - given.length;
  const parts = [
    part ('Answers to questions', given, (x) => x.works === 'yes' ? `${kind (x)}: works now, with the fix in ${x.fix}` : x.works === 'no' ? `${kind (x)}: STILL does not work with the fix in ${x.fix}${x.answer ? `: "${one (x.answer)}"` : ''}`
      : `${kind (x)}\n  Asked: ${one (x.question)}\n  Said: "${one (x.answer)}"`),
    no ? `Chose not to answer: ${no}` : '',
    part ('Said not to work', said, (x) => `${kind (x)}: ${PROBLEM_WORDS[x.problem] || x.problem}${x.note ? `: "${one (x.note)}"` : ''} [${x.appVersion}, ${x.distro}]`),
    part ('Crashed or would not open', failed, (x) => `${kind (x)}: ${one (x.what)} [${x.appVersion}, ${x.distro}]`)].filter (Boolean);
  const until = () => env.DB.prepare ("INSERT OR REPLACE INTO library_state (key, value) VALUES ('digest_until', ?)").bind (today).run();
  if (!parts.length) { await until(); return { sent: false, why: 'nothing new' }; }
  const page = (env.PAGE_URL || 'https://stagerig.org/library.html').replace (/library\.html.*$/, 'admin.html');
  const text = parts.join ('\n\n') + `\n\nThe logs, and a button to ask about a report: ${page}\n\nWhat people wrote is quoted as they typed it. No mail comes on a day with nothing new.\n`;
  const n = (k, word) => k ? `${k} ${word}${k === 1 ? '' : 's'}` : '';
  const subject = 'VST Environment: ' + ([n (given.length, 'answer'), n (said.length + failed.length, 'new report')].filter (Boolean).join (', ') || 'questions declined');
  if (!env.DEV_FAKE_MAIL) await env.EMAIL.send ({ to: env.DIGEST_TO, from: env.MAIL_FROM, subject, text,
    html: '<p>' + escapeHtml (text).trim().replace (/\n\n/g, '</p><p>').replace (/\n/g, '<br>') + '</p>' });
  await until();
  return { sent: true, subject, ...(env.DEV_FAKE_MAIL ? { text } : {}) };
}

// Development only: the mail as of the given time.
async function devDigest (request, env) {
  if (!env.DEV_FAKE_MAIL) throw new Fail (404, 'There is no such call');
  const body = await request.json().catch (() => ({}));
  return json (await sendDigest (env, new Date (body.at || Date.now())));
}

// Per plugin or app: how many computers report or vote on it, how many of the
// reports load (or open) it, what the votes say and which problem is named
// most, its maker as most give it, the newest version; and whether the library
// has a recipe for it. `min` is how many computers it needs before it is shown;
// `notes` adds the "something else" sentences, for admins.
async function compatTotals (env, min, notes = false) {
  const since = new Date (Date.now() - COMPAT_DAYS * 86400000).toISOString().slice (0, 10);
  const voteSince = new Date (Date.now() - VOTE_DAYS * 86400000).toISOString().slice (0, 10);
  const key = (format, name) => format + '\u0000' + String (name).toLowerCase();
  const out = new Map();
  const entry = (format, name) => {
    const k = key (format, name);
    if (!out.has (k)) out.set (k, { name, format: format === 'APP' ? 'App' : format, vendor: '', version: '', computers: 0, installs: 0, loads: 0, fails: 0,
                                    works: 0, broken: 0, problems: {}, recipe: false, ...(notes ? { notes: [] } : {}) });
    return out.get (k);
  };
  const reports = await env.DB.prepare (
    `SELECT format, MIN(name) AS name, COUNT(*) AS installs, SUM(status IN ('loads', 'opens')) AS loads, SUM(status = 'fails') AS fails, MAX(version) AS version
     FROM compat WHERE day >= ? GROUP BY format, lower(name)`).bind (since).all();
  for (const x of reports.results) Object.assign (entry (x.format, x.name), { installs: x.installs, loads: x.loads, fails: x.fails, version: x.version || '' });
  const fixes = await vstenvFixes (env).catch (() => []);
  const fixFor = (format, name) => {
    const k = String (name).toLowerCase(), f = format === 'APP' ? 'APP' : format;
    const found = fixes.filter ((x) => x.names.includes (k) && (!x.formats.length || x.formats.includes (f)));
    return found.sort ((a, b) => (a.status === 'fixed') - (b.status === 'fixed') || (olderThan (a.fixedIn, b.fixedIn) ? -1 : 1)).pop() || null;
  };
  // A "does not work" given with a version older than the fix counts apart, as
  // said before the fix, and no longer against the plugin.
  const votes = await env.DB.prepare (
    `SELECT format, MIN(name) AS name, verdict, problem, appVersion, COUNT(*) AS n, MAX(version) AS version
     FROM compat_votes WHERE day >= ? GROUP BY format, lower(name), verdict, problem, appVersion`).bind (voteSince).all();
  for (const x of votes.results) {
    const e = entry (x.format, x.name), fix = fixFor (x.format, x.name);
    if (x.verdict === 'works') e.works += x.n;
    else if (fix && fix.status === 'fixed' && olderThan (x.appVersion, fix.fixedIn)) e.brokenBefore = (e.brokenBefore || 0) + x.n;
    else { e.broken += x.n; if (x.problem) e.problems[x.problem] = (e.problems[x.problem] || 0) + x.n; }
    if (!e.version || (x.version && x.version > e.version)) e.version = x.version || e.version;
  }
  for (const x of await ratingTotals (env).catch (() => [])) {
    const e = out.get (key (x.format, x.name));
    if (e) Object.assign (e, { stars: x.stars, ratings: x.ratings });
  }
  for (const e of out.values()) {
    const fix = fixFor (e.format === 'App' ? 'APP' : e.format, e.name);
    if (fix) e.fix = { status: fix.status, version: fix.fixedIn, note: fix.note, ...(fix.issue ? { issue: fix.issue } : {}) };
  }
  const computers = await env.DB.prepare (
    `SELECT format, lower(name) AS k, COUNT(DISTINCT install) AS n FROM
       (SELECT install, format, name FROM compat WHERE day >= ?1 UNION SELECT install, format, name FROM compat_votes WHERE day >= ?2)
     GROUP BY format, lower(name)`).bind (since, voteSince).all();
  for (const x of computers.results) { const e = out.get (key (x.format, x.k)); if (e) e.computers = x.n; }
  const makers = await env.DB.prepare (
    `SELECT format, lower(name) AS k, vendor, COUNT(*) AS n FROM
       (SELECT format, name, vendor FROM compat WHERE day >= ?1 AND vendor <> '' UNION ALL SELECT format, name, vendor FROM compat_votes WHERE day >= ?2 AND vendor <> '')
     GROUP BY format, lower(name), vendor ORDER BY n`).bind (since, voteSince).all();
  for (const x of makers.results) { const e = out.get (key (x.format, x.k)); if (e) e.vendor = x.vendor; }   // ascending: the most given is set last
  const recipes = await env.DB.prepare ("SELECT DISTINCT lower(name) AS name, absorbed_in FROM recipes WHERE kind = 'plugins' AND hidden = 0").all().catch (() => ({ results: [] }));
  if (recipes.results.some ((r) => r.absorbed_in)) {
    const latest = (await latestVstenv (env).catch (() => null))?.version;
    recipes.results = recipes.results.filter ((r) => !r.absorbed_in || !latest || !versionAtLeast (latest, r.absorbed_in));
  }
  const ext = { VST2: '.dll', VST3: '.vst3', CLAP: '.clap' };
  const withRecipe = new Set (recipes.results.map ((r) => r.name));
  for (const e of out.values()) if (ext[e.format] && withRecipe.has (e.name.toLowerCase() + ext[e.format])) e.recipe = true;
  if (notes) {
    const n = await env.DB.prepare ("SELECT format, lower(name) AS k, note FROM compat_votes WHERE problem = 'other' AND note <> '' AND day >= ? ORDER BY day DESC LIMIT 2000").bind (voteSince).all();
    for (const x of n.results) { const e = out.get (key (x.format, x.k)); if (e && e.notes.length < 20) e.notes.push (x.note); }
  }
  return [...out.values()].filter ((e) => e.computers >= min && (min <= 1 && !notes ? e.loads + e.works > 0 || e.computers >= 2 : true))
    .sort ((a, b) => (b.computers - a.computers) || a.name.localeCompare (b.name)).slice (0, 3000);
}

// Every fix and known problem, whether or not enough computers report the plugin
// for it to be listed: they are the project's own words, not anyone's report.
async function publicFixes (env) {
  return (await vstenvFixes (env).catch (() => [])).map ((f) => ({
    name: f.title || f.names[0], names: f.names, formats: f.formats.map ((x) => x === 'APP' ? 'App' : x), status: f.status,
    version: f.fixedIn, note: f.note, ...(f.issue ? { issue: f.issue } : {}) }));
}

// Stars, 1 to 5, for a plugin: from StageRig (its own plugins and the Windows ones
// VST Environment bridges) and from VST Environment. One per computer and plugin;
// 0 takes it back. No sign-in: the computer must have checked in, as for a vote.
const RATING_APPS = ['stagerig', 'vstenv'];
const RATING_FORMATS = ['VST2', 'VST3', 'CLAP', 'LV2'];
const RATINGS_A_DAY_EACH = 200, RATINGS_A_DAY = 50000;

async function ratingInstall (env, app, id) {
  if (app === 'vstenv') return compatInstall (env, id);
  const since = new Date (Date.now() - 30 * 86400000).toISOString().slice (0, 10);
  const counted = (await keyed (env, 'install:' + id)).slice (0, 32);
  if (!await env.DB.prepare ("SELECT 1 FROM checkins WHERE install = ? AND app = 'stagerig' AND day >= ?").bind (counted, since).first())
    throw new Fail (403, 'This computer has not checked in');
  return (await keyed (env, 'stagerig:rating:' + id)).slice (0, 32);
}

async function ratePlugin (request, env) {
  const body = await request.json().catch (() => { throw new Fail (400, 'The request was not JSON'); });
  const app = String (body.app || '').toLowerCase(), id = String (body.id || '').toLowerCase(), appVersion = String (body.v || '');
  if (!RATING_APPS.includes (app) || !/^[0-9a-f]{32}$/.test (id) || !/^[0-9][0-9.]{0,19}$/.test (appVersion))
    throw new Fail (400, 'Not a rating StageRig or VST Environment sends');
  const format = String (body.format || '').toUpperCase(), name = compatText (body.name, 80);
  if (!RATING_FORMATS.includes (format) || !name) throw new Fail (400, 'Which plugin?');
  const stars = Number (body.stars);
  if (!Number.isInteger (stars) || stars < 0 || stars > 5) throw new Fail (400, 'stars is 1 to 5, or 0 to take it back');
  const install = await ratingInstall (env, app, id), day = now().slice (0, 10);
  const forget = env.DB.prepare ('DELETE FROM plugin_ratings WHERE install = ? AND format = ? AND lower(name) = lower(?)').bind (install, format, name);
  if (stars === 0) { await forget.run(); return json ({ ok: true, ...(await ratingOf (env, format, name)) }); }
  const mine = await env.DB.prepare ('SELECT COUNT(*) AS n FROM plugin_ratings WHERE install = ? AND day = ?').bind (install, day).first();
  if ((mine?.n || 0) >= RATINGS_A_DAY_EACH) throw new Fail (429, 'Enough for today');
  const all = await env.DB.prepare ('SELECT COUNT(*) AS n FROM plugin_ratings WHERE day = ?').bind (day).first();
  if ((all?.n || 0) >= RATINGS_A_DAY) throw new Fail (503, 'Too many ratings today');
  await env.DB.batch ([forget,
    env.DB.prepare ('INSERT INTO plugin_ratings (install, app, format, name, vendor, stars, appVersion, day) VALUES (?,?,?,?,?,?,?,?)')
      .bind (install, app, format, name, compatText (body.vendor, 60), stars, appVersion, day)]);
  return json ({ ok: true, ...(await ratingOf (env, format, name)) });
}

async function ratingOf (env, format, name) {
  const r = await env.DB.prepare ('SELECT AVG(stars) AS a, COUNT(*) AS n FROM plugin_ratings WHERE format = ? AND lower(name) = lower(?)').bind (format, name).first();
  return { stars: r?.n ? Math.round (r.a * 10) / 10 : 0, ratings: r?.n || 0 };
}

// Every rated plugin: its average (one decimal) and how many rated it.
async function ratingTotals (env) {
  const rows = (await env.DB.prepare (
    `SELECT format, MIN(name) AS name, MAX(vendor) AS vendor, AVG(stars) AS a, COUNT(*) AS n
     FROM plugin_ratings GROUP BY format, lower(name) ORDER BY n DESC LIMIT 5000`).all()).results || [];
  return rows.map ((x) => ({ format: x.format, name: x.name, vendor: x.vendor || '', stars: Math.round (x.a * 10) / 10, ratings: x.n }));
}

async function ratingList (request, env) {
  return json ({ ratings: await ratingTotals (env) }, 200, { 'Cache-Control': 'public, max-age=300' });
}

async function compatList (request, env) {
  return json ({ min: COMPAT_MIN, days: COMPAT_DAYS, plugins: await compatTotals (env, COMPAT_MIN), fixes: await publicFixes (env) });
}

async function adminCompat (request, env) {
  await needAdmin (request, env);
  const since = new Date (Date.now() - COMPAT_DAYS * 86400000).toISOString().slice (0, 10);
  const computers = (await env.DB.prepare ('SELECT COUNT(DISTINCT install) AS n FROM (SELECT install FROM compat WHERE day >= ? UNION SELECT install FROM compat_votes)').bind (since).first())?.n || 0;
  return json ({ computers, plugins: await compatTotals (env, 1, true) });
}

// Plugin ratings for the admin page: totals, how the stars spread, every rated plugin, the newest.
// Who rated stays out: no install keys leave here.
async function adminRatings (request, env) {
  await needAdmin (request, env);
  const week = new Date (Date.now() - 6 * 86400000).toISOString().slice (0, 10);
  const one = async (sql, ...binds) => (await env.DB.prepare (sql).bind (...binds).first()) || {};
  const all = async (sql, ...binds) => (await env.DB.prepare (sql).bind (...binds).all()).results || [];
  const totals = await one (`SELECT COUNT(*) AS ratings, COUNT(DISTINCT install) AS computers, COUNT(DISTINCT format || ':' || lower(name)) AS plugins,
      SUM(app = 'stagerig') AS stagerig, SUM(app = 'vstenv') AS vstenv, SUM(day >= ?) AS week FROM plugin_ratings`, week);
  const spread = [0, 0, 0, 0, 0];
  for (const r of await all ('SELECT stars, COUNT(*) AS n FROM plugin_ratings GROUP BY stars')) if (r.stars >= 1 && r.stars <= 5) spread[r.stars - 1] = r.n;
  const plugins = (await all (`SELECT format, MIN(name) AS name, MAX(vendor) AS vendor, AVG(stars) AS a, COUNT(*) AS n,
      SUM(app = 'stagerig') AS stagerig, SUM(app = 'vstenv') AS vstenv, SUM(stars <= 2) AS low, MAX(day) AS newest
      FROM plugin_ratings GROUP BY format, lower(name) ORDER BY n DESC LIMIT 5000`))
    .map ((x) => ({ format: x.format, name: x.name, vendor: x.vendor || '', stars: Math.round (x.a * 10) / 10, ratings: x.n,
                    stagerig: x.stagerig || 0, vstenv: x.vstenv || 0, low: x.low || 0, newest: x.newest }));
  const recent = await all ('SELECT day, app, appVersion, format, name, stars FROM plugin_ratings ORDER BY day DESC, rowid DESC LIMIT 40');
  return json ({ ratings: totals.ratings || 0, computers: totals.computers || 0, plugins: plugins, rated: totals.plugins || 0,
                 byApp: { stagerig: totals.stagerig || 0, vstenv: totals.vstenv || 0 }, week: totals.week || 0, spread, recent });
}

async function adminPlayers (request, env) {
  await needAdmin (request, env);
  const app = new URL (request.url).searchParams.get ('app') || 'stagerig';
  if (!CHECKIN_APPS.includes (app)) throw new Fail (400, 'Unknown app');
  const since = (days) => new Date (Date.now() - days * 86400000).toISOString().slice (0, 10);
  const count = async (days) => (await env.DB.prepare ('SELECT COUNT(DISTINCT install) AS n FROM checkins WHERE app = ? AND day >= ?').bind (app, since (days)).first())?.n || 0;
  const by = async (column) => (await env.DB.prepare (`SELECT ${column} AS name, COUNT(DISTINCT install) AS n FROM checkins WHERE app = ? AND day >= ? GROUP BY ${column} ORDER BY n DESC LIMIT 20`).bind (app, since (30)).all()).results;
  const days = (await env.DB.prepare ('SELECT day, COUNT(*) AS n FROM checkins WHERE app = ? AND day >= ? GROUP BY day ORDER BY day').bind (app, since (30)).all()).results;
  // The sound packs, from each computer's newest check-in in 30 days that said which it has.
  const said = (await env.DB.prepare (`SELECT packs FROM checkins c WHERE app = ? AND day >= ? AND packs IS NOT NULL
      AND day = (SELECT MAX(day) FROM checkins d WHERE d.install = c.install AND d.app = c.app AND d.day >= ? AND d.packs IS NOT NULL)`)
    .bind (app, since (29), since (29)).all()).results;
  const tally = {};
  for (const r of said) for (const p of r.packs.split (',').filter (Boolean)) tally[p] = (tally[p] || 0) + 1;
  const packs = { told: said.length, none: said.filter ((r) => !r.packs).length,
                  by: Object.entries (tally).map (([name, n]) => ({ name, n })).sort ((a, b) => b.n - a.n || a.name.localeCompare (b.name)) };
  return json ({ app, today: await count (0), week: await count (6), month: await count (29), ever: await count (36500),
                 versions: await by ('version'), distros: await by ('distro'), days, packs });
}

// ---- The routes -----------------------------------------------------------------

const routes = [
  ['GET',    /^\/v1\/sounds$/,                       (q, e) => listSounds (q, e)],
  ['POST',   /^\/v1\/sounds$/,                       (q, e) => shareSound (q, e)],
  ['GET',    /^\/v1\/sounds\/([A-Za-z0-9]+)\/file$/, (q, e, m) => getFile (q, e, m[1])],
  ['PUT',    /^\/v1\/sounds\/([A-Za-z0-9]+)$/,       (q, e, m) => replaceSound (q, e, m[1])],
  ['PATCH',  /^\/v1\/sounds\/([A-Za-z0-9]+)$/,       (q, e, m) => editSound (q, e, m[1])],
  ['DELETE', /^\/v1\/sounds\/([A-Za-z0-9]+)$/,       (q, e, m) => deleteSound (q, e, m[1])],
  ['POST',   /^\/v1\/sounds\/([A-Za-z0-9]+)\/charts$/, (q, e, m) => addChart (q, e, m[1])],
  ['GET',    /^\/v1\/sounds\/([A-Za-z0-9]+)\/charts\/([A-Za-z0-9]+)$/, (q, e, m) => getChart (q, e, m[1], m[2])],
  ['DELETE', /^\/v1\/sounds\/([A-Za-z0-9]+)\/charts\/([A-Za-z0-9]+)$/, (q, e, m) => deleteChart (q, e, m[1], m[2])],
  ['PUT',    /^\/v1\/sounds\/([A-Za-z0-9]+)\/star$/, (q, e, m) => star (q, e, m[1], true)],
  ['DELETE', /^\/v1\/sounds\/([A-Za-z0-9]+)\/star$/, (q, e, m) => star (q, e, m[1], false)],
  ['POST',   /^\/v1\/sounds\/([A-Za-z0-9]+)\/report$/, (q, e, m) => report (q, e, m[1])],
  ['GET',    /^\/v1\/sounds\/([A-Za-z0-9]+)\/notes$/, (q, e, m) => listNotes (q, e, m[1])],
  ['POST',   /^\/v1\/sounds\/([A-Za-z0-9]+)\/notes$/, (q, e, m) => addNote (q, e, m[1])],
  ['DELETE', /^\/v1\/notes\/([A-Za-z0-9]+)$/,       (q, e, m) => deleteNote (q, e, m[1])],
  ['POST',   /^\/v1\/notes\/([A-Za-z0-9]+)\/report$/, (q, e, m) => reportNote (q, e, m[1])],
  ['GET',    /^\/v1\/recipes$/,                      (q, e) => listRecipes (q, e)],
  ['GET',    /^\/v1\/recipes\/table$/,                (q, e) => recipeTable (q, e)],
  ['POST',   /^\/v1\/recipes$/,                      (q, e) => shareRecipe (q, e)],
  ['PATCH',  /^\/v1\/recipes\/([A-Za-z0-9]+)$/,      (q, e, m) => editRecipe (q, e, m[1])],
  ['DELETE', /^\/v1\/recipes\/([A-Za-z0-9]+)$/,      (q, e, m) => deleteRecipe (q, e, m[1])],
  ['PUT',    /^\/v1\/recipes\/([A-Za-z0-9]+)\/vote$/, (q, e, m) => voteRecipe (q, e, m[1], true)],
  ['DELETE', /^\/v1\/recipes\/([A-Za-z0-9]+)\/vote$/, (q, e, m) => voteRecipe (q, e, m[1], false)],
  ['POST',   /^\/v1\/recipes\/([A-Za-z0-9]+)\/report$/, (q, e, m) => reportRecipe (q, e, m[1])],
  ['POST',   /^\/v1\/session$/,                      (q, e) => makeSessionCall (q, e)],
  ['GET',    /^\/v1\/signin$/,                       (q, e) => signInWays (q, e)],
  ['POST',   /^\/v1\/session\/email$/,               (q, e) => askEmailCode (q, e)],
  ['GET',    /^\/v1\/me$/,                           (q, e) => me (q, e)],
  ['GET',    /^\/v1\/latest$/,                       (q, e) => checkIn (q, e)],
  ['GET',    /^\/v1\/checkin$/,                      (q, e) => appCheckIn (q, e)],
  ['POST',   /^\/v1\/compat$/,                       (q, e) => compatReport (q, e)],
  ['GET',    /^\/v1\/compat$/,                       (q, e) => compatList (q, e)],
  ['POST',   /^\/v1\/compat\/log$/,                  (q, e) => autoLog (q, e)],
  ['POST',   /^\/v1\/compat\/vote$/,                 (q, e) => compatVote (q, e)],
  ['POST',   /^\/v1\/ratings$/,                      (q, e) => ratePlugin (q, e)],
  ['GET',    /^\/v1\/ratings$/,                      (q, e) => ratingList (q, e)],
  ['POST',   /^\/v1\/scripts$/,                      (q, e) => psScripts (q, e)],
  ['GET',    /^\/v1\/admin\/scripts$/,               (q, e) => adminScripts (q, e)],
  ['POST',   /^\/v1\/dev\/notify-fixed$/,           (q, e) => devNotifyFixed (q, e)],
  ['POST',   /^\/v1\/dev\/digest$/,                 (q, e) => devDigest (q, e)],
  ['GET',    /^\/v1\/admin\/compat$/,                (q, e) => adminCompat (q, e)],
  ['GET',    /^\/v1\/admin\/compat\/logs$/,          (q, e) => adminCompatLogs (q, e)],
  ['GET',    /^\/v1\/admin\/autologs$/,              (q, e) => adminAutoLogs (q, e)],
  ['GET',    /^\/v1\/admin\/compat\/said$/,          (q, e) => adminCompatSaid (q, e)],
  ['POST',   /^\/v1\/questions$/,                    (q, e) => myQuestions (q, e)],
  ['POST',   /^\/v1\/questions\/([0-9a-f]{20})$/,    (q, e, m) => answerQuestion (q, e, m[1])],
  ['GET',    /^\/v1\/admin\/questions$/,             (q, e) => adminQuestions (q, e)],
  ['POST',   /^\/v1\/admin\/questions$/,             (q, e) => adminAsk (q, e)],
  ['DELETE', /^\/v1\/admin\/questions\/([0-9a-f]{20})$/, (q, e, m) => adminDropQuestion (q, e, m[1])],
  ['GET',    /^\/v1\/admin\/players$/,               (q, e) => adminPlayers (q, e)],
  ['GET',    /^\/v1\/admin\/ratings$/,               (q, e) => adminRatings (q, e)],
  ['GET',    /^\/v1\/admin\/reports$/,               (q, e) => adminReports (q, e)],
  ['DELETE', /^\/v1\/admin\/reports\/([A-Za-z0-9]+)$/, (q, e, m) => adminDismiss (q, e, m[1])],
  ['GET',    /^\/v1\/admin\/banned$/,                (q, e) => adminBanned (q, e)],
  ['PUT',    /^\/v1\/admin\/banned\/([^/]+)$/,       (q, e, m) => adminBan (q, e, decodeURIComponent (m[1]), true)],
  ['DELETE', /^\/v1\/admin\/banned\/([^/]+)$/,       (q, e, m) => adminBan (q, e, decodeURIComponent (m[1]), false)],
];

export default {
  async fetch (request, env) {
    const cors = corsHeaders (request, env);
    if (request.method === 'OPTIONS') return new Response (null, { status: 204, headers: cors });
    const path = new URL (request.url).pathname.replace (/\/+$/, '');
    try {
      if (!env.SESSION_SECRET) throw new Fail (500, 'The library is not set up (no SESSION_SECRET)');
      for (const [method, re, handler] of routes) {
        const m = re.exec (path);
        if (m && method === request.method) {
          const r = await handler (request, env, m);
          for (const [k, v] of Object.entries (cors)) r.headers.set (k, v);
          return r;
        }
      }
      throw new Fail (404, 'There is no such call');
    }
    catch (e) {
      const status = e instanceof Fail ? e.status : 500;
      if (status === 500) console.error (e);
      return json ({ error: e instanceof Fail ? e.message : 'Something went wrong in the library' }, status, cors);
    }
  },
  // The schedule (wrangler.toml [triggers]): mail the people who asked to hear of a fix.
  async scheduled (event, env, ctx) {
    ctx.waitUntil (notifyFixed (env).then ((r) => { if (r.sent.length || r.dropped) console.log ('fix mails:', JSON.stringify ({ sent: r.sent, kept: r.kept, dropped: r.dropped })); })
                                    .catch ((e) => console.error ('fix mails failed', e)));
    ctx.waitUntil (sendDigest (env).then ((r) => { if (r.sent) console.log ('daily mail sent'); }).catch ((e) => console.error ('daily mail failed', e && e.code, e && e.message)));
    ctx.waitUntil (forgetOldQuestions (env).catch ((e) => console.error ('old questions stayed', e)));
  },
};
