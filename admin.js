// The admin page: what people reported, how many use the apps, and the
// library's moderation. It talks to the library's Worker (library/SCHEMA.md)
// and shares the Sounds page's session, so signing in on either is enough.
// Every list here is refused by the Worker to anyone who is not an admin;
// this page only shows what it is given.

const DEV = new URLSearchParams(location.search).has('dev')
  || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
const API = DEV ? 'http://127.0.0.1:8787/v1' : 'https://library.stagerig.org/v1';
const GOOGLE_CLIENT_ID = '675919577227-urf626t9siet2vsrdh72evqjvfcmog0v.apps.googleusercontent.com';
const SESSION_KEY = 'stagerig-library-session';       // the same as library.js
const PROBLEMS = { 'no-sound': 'no sound', display: 'its window draws wrong', licence: 'licence or sign-in', crash: 'crashes while in use', other: 'something else' };

// What a fix means for an answer (the Worker's adminCompatSaid decides which)
const FIX_SAYS = {
  unconfirmed: (f) => `We think this is fixed in ${f.version}. Said before the fix; nobody on ${f.version} or later has confirmed it yet.`,
  again: (f) => `Said on a version that has the fix (${f.version}): the fix did not hold for this person.`,
  known: () => 'A known problem, listed with a way around it.',
};
let session = null, emailRequest = null, emailSignIn = false, googleDrawn = false;
let data = { said: [], compat: null, logs: [], scripts: [], questions: [], reports: [], banned: [], players: null, vstenv: null, stagerigOs: null, sounds: [], recipes: [] };

const $ = (id) => document.getElementById(id);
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
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const formatDate = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
};
function status(text, isError = false) { $('status').textContent = text; $('status').classList.toggle('error', isError); }
const isAdmin = () => !!(session && session.admin);

async function api(method, path, body) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session) headers['Authorization'] = `Bearer ${session.token}`;
  let r;
  try { r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch (_) { throw new Error('Could not reach the library. Check your connection and try again.'); }
  let d = null;
  try { d = await r.json(); } catch (_) { /* no body */ }
  if (!r.ok) {
    if (r.status === 401 && session) setSession(null);
    throw new Error((d && d.error) || `The library answered ${r.status} and said nothing more.`);
  }
  return d;
}

function setSession(s) {
  session = s;
  try { if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s)); else localStorage.removeItem(SESSION_KEY); } catch (_) { /* this visit only */ }
  renderAccount();
}

// ---- Signing in ---------------------------------------------------------------------------

function renderAccount() {
  const signedIn = !!session;
  $('google-button').hidden = signedIn || !googleDrawn;
  $('dev-sign-in').hidden = signedIn || !DEV;
  $('email-button').hidden = signedIn || !emailSignIn;
  if (signedIn) $('email-panel').hidden = true;
  $('who').hidden = !signedIn;
  $('sign-out').hidden = !signedIn;
  $('refresh').hidden = !isAdmin();
  $('panels').hidden = !isAdmin();
  if (signedIn) $('who').replaceChildren('Signed in as ', el('b', { text: session.name || 'a player' }));
  $('lede').textContent = !signedIn ? 'For the people who run StageRig and VST Environment. Sign in to see it.'
    : isAdmin() ? 'What people reported, how many use the apps, and the library’s moderation.'
      : 'This account is not an admin, so there is nothing to show here.';
}

async function signInBy(proof, fail = (text) => status(text, true)) {
  try {
    const s = await api('POST', '/session', proof);
    setSession({ token: s.token, uid: s.uid, name: s.name, admin: !!s.admin, banned: !!s.banned });
    status('');
    await load();
    return true;
  } catch (e) { fail(e.message); return false; }
}

function emailError(text) { $('email-error').textContent = text || ''; $('email-error').hidden = !text; }
function emailStep(two) {
  $('email-step-1').hidden = two; $('email-step-2').hidden = !two;
  $('email-submit').textContent = two ? 'Sign in' : 'Send me a code';
}
async function submitEmail(ev) {
  ev.preventDefault();
  emailError('');
  try {
    if (!emailRequest) {
      const email = $('email-address').value.trim();
      if (!email) return emailError('Type your email address.');
      const r = await api('POST', '/session/email', { email, name: '' });
      emailRequest = r.request;
      $('email-sent').replaceChildren('A code is on its way to ', el('b', { text: email }), '. Look in the spam folder if it does not come.');
      emailStep(true);
      $('email-code').value = r.devCode || '';
      $('email-code').focus();
    } else {
      const code = $('email-code').value.replace(/\s+/g, '');
      if (!code) return emailError('Type the six digits from the mail.');
      await signInBy({ emailRequest, emailCode: code }, emailError);
    }
  } catch (e) { emailError(e.message || 'Something went wrong.'); }
}

function setUpGoogle() {
  if (DEV) return;
  const script = el('script', { src: 'https://accounts.google.com/gsi/client', async: true, defer: true });
  script.addEventListener('load', () => {
    google.accounts.id.initialize({ client_id: GOOGLE_CLIENT_ID, callback: (response) => signInBy({ googleIdToken: response.credential }), ux_mode: 'popup' });
    google.accounts.id.renderButton($('google-button'), { theme: 'filled_black', size: 'large', shape: 'pill', text: 'signin_with', width: 200 });
    googleDrawn = true;
    renderAccount();
  });
  document.head.append(script);
}

// ---- Loading --------------------------------------------------------------------------------

async function load() {
  if (!isAdmin()) return;
  status('Loading…');
  const get = (path, fallback) => api('GET', path).catch(() => fallback);
  // (said.said, oldest answers a confirmed fix has cleared are left out by the Worker)
  const [said, compat, logs, reports, banned, players, vstenv, sounds, recipes, scripts, autologs] = await Promise.all([
    get('/admin/compat/said', { said: [] }), get('/admin/compat', null), get('/admin/compat/logs', { plugins: [] }),
    get('/admin/reports', { reports: [] }), get('/admin/banned', { banned: [] }),
    get('/admin/players', null), get('/admin/players?app=vstenv', null),
    get('/sounds?what=everything', { sounds: [] }), get('/recipes', { recipes: [] }),
    get('/admin/scripts', { scripts: [] }), get('/admin/autologs', { items: [] })]);
  const [ratings, questions] = await Promise.all([get('/admin/ratings', null), get('/admin/questions', { questions: [] })]);
  const stagerigOs = await get('/admin/players?app=stagerig-os', null);
  data = { said: said.said || [], confirmed: said.confirmed || 0, compat, logs: logs.plugins || [], scripts: scripts.scripts || [], autologs: autologs.items || [], questions: questions.questions || [], reports: reports.reports || [], banned: banned.banned || [],
           players, vstenv, stagerigOs, sounds: sounds.sounds || [], recipes: recipes.recipes || [], ratings };
  status('');
  render();
}

// ---- Rendering ------------------------------------------------------------------------------

const hasLog = (format, name) => data.logs.some((l) => l.format.toUpperCase() === format.toUpperCase() && l.name.toLowerCase() === name.toLowerCase());

async function showLog(format, name, from = 'compat/logs') {
  try {
    const r = await api('GET', `/admin/${from}?format=${encodeURIComponent(format)}&name=${encodeURIComponent(name)}`);
    $('log-title').textContent = `${name} (${format}): ${plural((r.logs || []).length, 'log')}`;
    $('log-text').textContent = (r.logs || []).map((l) => `==== ${l.at} · VST Environment ${l.appVersion} · ${l.distro}${l.what ? ' · ' + l.what : ''}\n${l.log}`).join('\n\n') || 'No log is kept for it any more.';
    $('log-dialog').showModal();
  } catch (e) { status(e.message, true); }
}

// ---- Asking the person behind a report (they stay anonymous: the app carries it) ---------------

const questionState = (q) => (q.fix ? `Asked by itself, about the fix in ${q.fix}. ` : '') + (q.state === 'answered' ? `Answered ${formatDate(q.answered)} from VST Environment ${q.appVersion}`
  : q.state === 'declined' ? `They chose not to answer (${formatDate(q.answered)})`
    : q.fetched ? `Asked ${formatDate(q.at)}; their app has it since ${formatDate(q.fetched)}` : `Asked ${formatDate(q.at)}; their app has not picked it up yet`);
let asking = null;
const askButton = (from, x, label = 'Ask…') => el('button', { class: 'button quiet small', type: 'button', disabled: !!x.asked,
  text: x.asked ? 'Asked' : label, onclick: () => {
    asking = { from, ref: x.ref, format: x.format, name: x.name };
    $('ask-title').textContent = `Ask about ${x.name}`;
    $('ask-text').value = ''; $('ask-error').hidden = true;
    $('ask-dialog').showModal(); $('ask-text').focus();
  } });
async function sendQuestion(ev) {
  ev.preventDefault();
  try {
    await api('POST', '/admin/questions', { ...asking, question: $('ask-text').value });
    $('ask-dialog').close();
    await load(); status('Asked. Their app shows it the next time it looks, usually within a day of being open.');
  } catch (e) { $('ask-error').textContent = e.message; $('ask-error').hidden = false; }
}

// ---- PowerShell scripts: which ones VST Environment has learned since ---------------------------
// Add a line here when tools/psshim in vstenv learns a kind of script: `is` tells it from the
// script's text, `in` is the first version that carries it out.
const SCRIPT_FIXES = [
  { is: (t) => /Get-AuthenticodeSignature/i.test(t) && /ConvertTo-Json/i.test(t) && !/where/i.test(t), in: '0.1.337', what: 'it checks who signed the download' },
  { is: (t) => /^\W*ConvertTo-Json test\W*$/i.test(t), in: '0.1.337', what: 'it gives the answer the program looks for' },
];
const olderThan = (a, b) => {
  const [x, y] = [a, b].map((v) => String(v).split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  return false;
};
function scriptFix(x) {
  const fix = SCRIPT_FIXES.find((f) => f.is(x.text));
  if (!fix) return null;
  return olderThan(x.appVersion, fix.in)
    ? { state: 'fixed', says: `Fixed in ${fix.in}: ${fix.what}.` }
    : { state: 'again', says: `Fixed in ${fix.in}, but sent again from ${x.appVersion}: worth another look.` };
}

function render() {
  const plugins = data.compat?.plugins || [];
  const failing = plugins.filter((x) => x.fails > 0).sort((a, b) => b.fails - a.fails || a.name.localeCompare(b.name));

  const tile = (n, label, href) => el('li', { class: n ? 'some' : '' }, el('a', { href }, el('b', { text: String(n) }), el('span', { text: label })));
  $('tiles').replaceChildren(
    tile(data.said.filter((x) => x.fix?.state !== 'unconfirmed').length, 'said not to work, not fixed', '#said'),
    tile(data.said.filter((x) => x.fix?.state === 'unconfirmed').length, 'fixed, waiting for someone to confirm', '#said'),
    tile(failing.length, 'fail to start', '#fails'),
    tile(data.logs.reduce((n, l) => n + l.logs, 0), 'logs sent', '#said'),
    tile(data.autologs.length, 'crashed or would not open', '#autologs'),
    tile(data.questions.filter((q) => q.state === 'answered').length, 'questions answered', '#questions'),
    tile(data.scripts.filter((x) => scriptFix(x)?.state !== 'fixed').length, 'scripts not understood, not fixed', '#scripts'),
    tile(data.reports.length, 'flagged in the library', '#reports'),
    tile(poorlyRated().length, 'rated poorly (2.5 stars or less)', '#ratings'));

  $('said').replaceChildren(...(data.said.length ? data.said.map((x) => el('li', {},
    el('div', {},
      el('span', { class: 'reason' }, el('b', { text: x.name }), ` (${x.format}${x.vendor ? ', ' + x.vendor : ''}${x.version ? ' ' + x.version : ''}): ${PROBLEMS[x.problem] || x.problem || 'no reason given'}`,
        x.note ? el('span', {}, ' — “', el('span', { text: x.note }), '”') : null),
      el('span', { class: 'on', text: [formatDate(x.day), x.appVersion && 'VST Environment ' + x.appVersion, x.distro, x.mail && 'asked for the mail when fixed'].filter(Boolean).join(' · ') }),
      x.fix && el('span', { class: 'on fixnote ' + x.fix.state, text: FIX_SAYS[x.fix.state](x.fix) })),
    x.log && el('button', { class: 'button quiet small', type: 'button', text: 'Read the log', onclick: () => showLog(x.format, x.name) }),
    askButton('said', x)))
    : [el('li', { class: 'empty', text: 'Nobody has said anything does not work.' })]));
  $('said-confirmed').textContent = data.confirmed ? `${plural(data.confirmed, 'older answer')} left this list: someone on the fixed version said it works.` : '';

  $('questions').replaceChildren(...(data.questions.length ? data.questions.map((q) => el('li', {},
    el('div', {},
      el('span', { class: 'reason' }, el('b', { text: q.name }), ` (${q.format}): `, el('span', { class: 'lines', text: q.question })),
      q.state === 'answered' && el('span', { class: 'answer lines', text: [q.works === 'yes' ? 'It works now.' : q.works === 'no' ? 'It still does not work.' : '', q.answer].filter(Boolean).join(' ') }),
      el('span', { class: 'on', text: questionState(q) })),
    el('button', { class: 'button quiet small', type: 'button', text: q.state === 'waiting' ? 'Take it back' : 'Remove',
      onclick: () => act(() => api('DELETE', `/admin/questions/${encodeURIComponent(q.id)}`)) })))
    : [el('li', { class: 'empty', text: 'Nothing asked yet. Press Ask… beside a report on this page.' })]));

  $('autologs').replaceChildren(...(data.autologs.length ? data.autologs.map((x) => el('li', {},
    el('div', {},
      el('span', { class: 'reason' }, el('b', { text: x.name }), ` (${x.format === 'APP' ? 'App' : x.format}): ${x.what.replace (/^\([^)]*\)\s*/, '')}`),
      el('span', { class: 'on', text: `${plural(x.computers, 'computer')} · ${formatDate(x.newest)} · VST Environment ${x.appVersion}` })),
    el('button', { class: 'button quiet small', type: 'button', text: 'Read the log', onclick: () => showLog(x.format, x.name, 'autologs') }),
    askButton('auto', x, x.computers > 1 ? 'Ask the newest…' : 'Ask…')))
    : [el('li', { class: 'empty', text: 'No logs were sent.' })]));

  $('fails').replaceChildren(...(failing.length ? failing.map((x) => el('li', {},
    el('div', {},
      el('span', { class: 'reason' }, el('b', { text: x.name }), ` (${x.format}${x.vendor ? ', ' + x.vendor : ''}${x.version ? ' ' + x.version : ''})`),
      el('span', { class: 'on', text: `${x.fails} of ${plural(x.installs, 'computer')} could not ${x.format === 'App' ? 'open' : 'start'} it`
        + (x.works || x.broken ? ` · ${x.works} say it works, ${x.broken} not` : '') + (x.fix ? ` · ${x.fix.status === 'fixed' ? 'fixed in ' + x.fix.version : 'known problem'}` : '') })),
    hasLog(x.format, x.name) && el('button', { class: 'button quiet small', type: 'button', text: 'Read the log', onclick: () => showLog(x.format, x.name) })))
    : [el('li', { class: 'empty', text: 'Nothing failed to start.' })]));

  $('scripts').replaceChildren(...(data.scripts.length ? data.scripts.map((x) => [x, scriptFix(x)]).sort((a, b) => (a[1]?.state === 'fixed') - (b[1]?.state === 'fixed')).map(([x, fix]) => el('li', {},
    el('div', {},
      el('span', { class: 'reason' }, el('b', { text: x.app || 'Unknown program' }), ': ', el('code', { text: x.text.split('\n')[0].slice(0, 160) })),
      el('span', { class: 'on', text: `${plural(x.computers, 'computer')} · ran ${plural(x.runs, 'time')} · ${formatDate(x.newest)} · VST Environment ${x.appVersion}` }),
      fix && el('span', { class: 'on fixnote ' + fix.state, text: fix.says })),
    el('button', { class: 'button quiet small', type: 'button', text: 'Read it', onclick: () => {
      $('log-title').textContent = x.app || 'Unknown program'; $('log-text').textContent = x.text; $('log-dialog').showModal();
    } })))
    : [el('li', { class: 'empty', text: 'No scripts were sent.' })]));

  const top = (list) => (list || []).slice(0, 6).map((x) => `${x.name} ${x.n}`).join(', ');
  const counted = (c) => !c ? 'The count is not available.'
    : `${c.today} today, ${c.week} this week, ${c.month} in 30 days, ${c.ever} ever. `
      + (c.versions?.length ? `Versions: ${top(c.versions)}. ` : '') + (c.distros?.length ? `Distributions: ${top(c.distros)}.` : '');
  $('players').textContent = counted(data.players);
  const packs = data.players?.packs;
  const packName = (id) => id.charAt(0).toUpperCase() + id.slice(1).replace(/-/g, ' ');
  $('packs').textContent = !packs ? 'The count is not available.'
    : !packs.told ? 'No StageRig has said yet: only versions newer than 0.1.183 say which packs they have.'
    : `Of ${plural(packs.told, 'computer')} that said in 30 days: `
      + (packs.by.length ? packs.by.map((p) => `${packName(p.name)} ${p.n}`).join(', ') : 'none has a pack')
      + (packs.none ? `; ${packs.none} with none.` : '.');
  $('vstenv-installs').textContent = counted(data.vstenv);
  $('os-installs').textContent = counted(data.stagerigOs);
  $('sharing').textContent = !data.compat ? 'The report is not available.'
    : `${plural(data.compat.computers, 'computer')} shared or answered, ${plural(plugins.length, 'plugin')} and apps.`;

  renderAll();
  renderRatings();
  renderReports();

  $('banned').replaceChildren(...(data.banned.length ? data.banned.map((b) => el('li', {},
    el('div', {}, el('span', { text: b.reason || 'No reason written down' }),
      el('span', { class: 'uid' }, el('code', { text: b.uid }), ` · since ${formatDate(b.createdAt)}`)),
    el('button', { class: 'button quiet small', type: 'button', text: 'Unban', onclick: () => unban(b.uid) })))
    : [el('li', { class: 'empty', text: 'Nobody is banned.' })]));
}

function renderAll() {
  const q = $('search').value.trim().toLowerCase();
  const rows = (data.compat?.plugins || []).filter((x) => !q || `${x.name} ${x.vendor} ${x.format}`.toLowerCase().includes(q))
    .sort((a, b) => (b.fails + b.broken) - (a.fails + a.broken) || b.computers - a.computers || a.name.localeCompare(b.name));
  $('all-status').textContent = `${rows.length} shown.`;
  $('all').replaceChildren(
    el('thead', {}, el('tr', {}, ...['Plugin or app', 'Format', 'Maker', 'Version', 'Computers', 'Starts', 'Works', 'Does not', 'What they say'].map((h) => el('th', { text: h })))),
    el('tbody', {}, ...rows.map((x) => el('tr', { class: x.fails + x.broken ? 'bad' : '' },
      el('td', { text: x.name }), el('td', { text: x.format }), el('td', { text: x.vendor || '' }), el('td', { text: x.version || '' }),
      el('td', { text: String(x.computers) }), el('td', { text: x.installs ? `${x.loads} of ${x.installs}` : '' }),
      el('td', { text: x.works ? String(x.works) : '' }), el('td', { text: x.broken ? String(x.broken) : '' }),
      el('td', { text: [Object.entries(x.problems || {}).map(([k, n]) => `${PROBLEMS[k] || k} ${n}`).join(', '), (x.notes || []).map((n) => `“${n}”`).join(' ')].filter(Boolean).join(' · ') })))));
}

// ---- Plugin ratings ---------------------------------------------------------------------------

const APP_NAMES = { stagerig: 'StageRig', vstenv: 'VST Environment' };
const starsOf = (avg) => { const w = Math.round(avg); return '\u2605'.repeat(w) + '\u2606'.repeat(5 - w); };
const poorlyRated = () => (data.ratings?.plugins || []).filter((x) => x.stars <= 2.5)
  .sort((a, b) => a.stars - b.stars || b.ratings - a.ratings || a.name.localeCompare(b.name));

// The same weighting as the apps' and the Works page's "best rated": one 5 does not outrank 4.8 from fifty
function ratingScore(list) {
  const total = list.reduce((n, x) => n + x.ratings, 0);
  const mean = total ? list.reduce((n, x) => n + x.stars * x.ratings, 0) / total : 3.5;
  return (x) => (3 * mean + x.stars * x.ratings) / (3 + x.ratings);
}

function renderRatings() {
  const r = data.ratings;
  if (!r) { $('ratings-summary').textContent = 'The ratings are not available.'; return; }
  const spread = r.spread.map((n, i) => `${i + 1}\u2605 ${n}`).join(', ');
  $('ratings-summary').textContent = !r.ratings ? 'Nobody has rated a plugin yet.'
    : `${plural(r.ratings, 'rating')} of ${plural(r.rated, 'plugin')} from ${plural(r.computers, 'computer')} `
      + `(StageRig ${r.byApp.stagerig}, VST Environment ${r.byApp.vstenv}); ${r.week} this week. Stars given: ${spread}.`;
  const poor = poorlyRated();
  $('ratings-poor').replaceChildren(...(poor.length ? poor.map((x) => el('li', {},
    el('div', {},
      el('span', { class: 'reason' }, el('b', { text: x.name }), ` (${x.format}${x.vendor ? ', ' + x.vendor : ''}): ${x.stars.toFixed(1)} from ${plural(x.ratings, 'rating')}`),
      el('span', { class: 'on', text: [x.low && `${x.low} gave 1 or 2`, x.stagerig && `StageRig ${x.stagerig}`, x.vstenv && `VST Environment ${x.vstenv}`, 'newest ' + formatDate(x.newest)].filter(Boolean).join(' · ') }))))
    : [el('li', { class: 'empty', text: 'No plugin is rated poorly.' })]));

  const q = $('ratings-search').value.trim().toLowerCase();
  const score = ratingScore(r.plugins);
  const how = $('ratings-sort').value;
  const order = { most: (a, b) => b.ratings - a.ratings, best: (a, b) => score(b) - score(a), worst: (a, b) => score(a) - score(b),
                  newest: (a, b) => (b.newest || '').localeCompare(a.newest || '') }[how];
  const rows = r.plugins.filter((x) => !q || `${x.name} ${x.vendor} ${x.format}`.toLowerCase().includes(q))
    .sort((a, b) => order(a, b) || a.name.localeCompare(b.name));
  $('ratings-all').replaceChildren(
    el('thead', {}, el('tr', {}, ...['Plugin', 'Format', 'Maker', 'Stars', 'Average', 'Ratings', 'StageRig', 'VST Environment', '1 or 2', 'Newest'].map((h) => el('th', { text: h })))),
    el('tbody', {}, ...(rows.length ? rows.map((x) => el('tr', { class: x.stars <= 2.5 ? 'bad' : '' },
      el('td', { text: x.name }), el('td', { text: x.format }), el('td', { text: x.vendor }),
      el('td', { class: 'stars', text: starsOf(x.stars) }), el('td', { text: x.stars.toFixed(1) }), el('td', { text: String(x.ratings) }),
      el('td', { text: x.stagerig ? String(x.stagerig) : '' }), el('td', { text: x.vstenv ? String(x.vstenv) : '' }),
      el('td', { text: x.low ? String(x.low) : '' }), el('td', { text: formatDate(x.newest) })))
      : [el('tr', {}, el('td', { colspan: '10', text: r.plugins.length ? 'Nothing matches this search.' : 'No ratings yet.' }))])));

  $('ratings-recent').replaceChildren(...(r.recent.length ? r.recent.map((x) => el('li', {},
    el('div', {},
      el('span', { class: 'reason' }, el('b', { text: x.name }), ` (${x.format}): ${starsOf(x.stars)} ${x.stars}`),
      el('span', { class: 'on', text: `${formatDate(x.day)} · ${APP_NAMES[x.app] || x.app} ${x.appVersion}` }))))
    : [el('li', { class: 'empty', text: 'No ratings yet.' })]));
}
$('ratings-search').addEventListener('input', () => data && renderRatings());
$('ratings-sort').addEventListener('change', () => data && renderRatings());

function renderReports() {
  const byId = new Map(data.sounds.map((s) => [s.id, s]));
  const bannedUids = new Set(data.banned.map((b) => b.uid));
  const button = (text, onclick, danger = false) => el('button', { class: 'button quiet small' + (danger ? ' danger' : ''), type: 'button', text, onclick });
  const banReporter = (r) => button(bannedUids.has(r.uid) ? 'Unban reporter' : 'Ban reporter',
    () => (bannedUids.has(r.uid) ? unban(r.uid) : ban(r.uid, 'the player who sent this report')), true);
  const dismiss = (r) => button('Dismiss', () => act(() => api('DELETE', `/admin/reports/${encodeURIComponent(r.id)}`)));
  const tail = (r) => ` · ${formatDate(r.createdAt)} · reported by `;

  $('reports').replaceChildren(...(data.reports.length ? data.reports.map((r) => {
    const s = byId.get(r.soundId);
    if (r.recipeId) {
      const rec = data.recipes.find((x) => x.id === r.recipeId);
      return el('li', {},
        el('div', {}, el('span', { class: 'reason', text: r.reason }),
          el('span', { class: 'on' }, 'On the recipe for ', el('b', { text: rec ? rec.name : `${r.recipeName || 'a recipe'} (gone)` }), tail(r), el('code', { text: r.uid }))),
        rec && button(rec.hidden ? 'Unhide' : 'Hide', () => act(() => api('PATCH', `/recipes/${encodeURIComponent(rec.id)}`, { hidden: !rec.hidden }))),
        dismiss(r), banReporter(r));
    }
    if (r.noteId) {
      const writerBanned = bannedUids.has(r.noteUid);
      return el('li', {},
        el('div', {}, el('span', { class: 'reason', text: r.reason }),
          el('span', { class: 'on' }, 'On a note by ', el('b', { text: r.noteName || 'a player' }), ' under ', el('b', { text: s ? s.name : `${r.soundName || 'a sound'} (gone)` }),
            ': “', el('span', { text: r.noteText }), '”', tail(r), el('code', { text: r.uid }))),
        button('Remove the note', () => act(() => api('DELETE', `/notes/${encodeURIComponent(r.noteId)}`)), true),
        dismiss(r),
        r.noteUid && button(writerBanned ? 'Unban writer' : 'Ban writer', () => (writerBanned ? unban(r.noteUid) : ban(r.noteUid, r.noteName || 'the player who wrote this note')), true));
    }
    return el('li', {},
      el('div', {}, el('span', { class: 'reason', text: r.reason }),
        el('span', { class: 'on' }, 'On ', el('b', { text: s ? s.name : `${r.soundName || 'a sound'} (gone)` }), tail(r), el('code', { text: r.uid }))),
      s && button(s.hidden ? 'Unhide' : 'Hide', () => act(() => api('PATCH', `/sounds/${encodeURIComponent(s.id)}`, { hidden: !s.hidden }))),
      dismiss(r), banReporter(r));
  }) : [el('li', { class: 'empty', text: 'Nothing is flagged.' })]));
}

// ---- Acting ---------------------------------------------------------------------------------

// One change, then everything is fetched again so the page shows what the library now holds.
async function act(change, said = '') {
  try { await change(); await load(); if (said) status(said); }
  catch (e) { status(e.message, true); }
}
function ban(uid, who) {
  const reason = window.prompt(`Ban ${who} from sharing? Write why, for the record.`);
  if (reason === null) return;
  return act(() => api('PUT', `/admin/banned/${encodeURIComponent(uid)}`, { reason: reason.trim().slice(0, 300) }),
    `${uid} can no longer share or write notes. Their notes are hidden; their sounds stay until you hide or remove them.`);
}
const unban = (uid) => act(() => api('DELETE', `/admin/banned/${encodeURIComponent(uid)}`), `${uid} may share again.`);

// ---- Wiring ---------------------------------------------------------------------------------

$('sign-out').addEventListener('click', () => { setSession(null); status(''); });
$('refresh').addEventListener('click', load);
$('search').addEventListener('input', renderAll);
$('log-close').addEventListener('click', () => $('log-dialog').close());
$('ask-form').addEventListener('submit', sendQuestion);
$('ask-cancel').addEventListener('click', () => $('ask-dialog').close());
$('dev-sign-in').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const sub = $('dev-uid').value.trim() || 'admin-1';
  signInBy({ googleIdToken: JSON.stringify({ sub, name: sub === 'admin-1' ? 'Keeper' : sub }) });
});
$('email-button').addEventListener('click', () => { emailRequest = null; emailError(''); emailStep(false); $('email-panel').hidden = false; $('email-address').focus(); });
$('email-cancel').addEventListener('click', () => { emailRequest = null; $('email-panel').hidden = true; });
$('email-form').addEventListener('submit', submitEmail);
$('ban-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const uid = $('ban-uid').value.trim();
  if (uid) Promise.resolve(ban(uid, `the player with the uid ${uid}`)).then(() => { $('ban-uid').value = ''; });
});

setUpGoogle();
api('GET', '/signin').then((r) => { emailSignIn = !!r.email; renderAccount(); }).catch(() => {});
try {
  const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
  session = s && typeof s.token === 'string' && s.uid ? s : null;
} catch (_) { session = null; }
renderAccount();
// Development only: admin.html?dev&as=admin-1 signs the test player in, for a screenshot.
const as = DEV && new URLSearchParams(location.search).get('as');
if (as) await signInBy({ googleIdToken: JSON.stringify({ sub: as, name: 'Keeper' }) });
else if (session) {
  try {
    const me = await api('GET', '/me');
    setSession({ ...session, name: me.name, admin: !!me.admin, banned: !!me.banned });
  } catch (_) { /* a session that ran out was dropped by api() */ }
  await load();
}
