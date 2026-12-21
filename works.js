// The public compatibility list: GET /v1/compat from the library (SCHEMA.md,
// "VST Environment's compatibility report"). No sign-in, nothing stored here.
const API = new URLSearchParams(location.search).has('dev') ? 'http://127.0.0.1:8787/v1' : 'https://library.stagerig.org/v1';
const $ = (id) => document.getElementById(id);
const PROBLEMS = { 'no-sound': 'no sound', display: 'its window draws wrong', licence: 'licence or sign-in', crash: 'crashes while in use', other: 'something else' };
const PAGE = 60;
let items = [], kind = 'all', limit = PAGE;

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (k === 'class') e.className = v; else e[k] = v;
  for (const k of kids) if (k != null) e.append(k);
  return e;
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const pct = (a, b) => (b ? Math.round((100 * a) / b) + '%' : '');

function card(x) {
  const app = x.format === 'App';
  const lines = [];
  if (x.installs) lines.push(el('p', { class: 'needs' }, el('b', {}, `${pct(x.loads, x.installs)} ${app ? 'open' : 'start'}`),
    ` on ${plural(x.installs, 'computer')} that share it`));
  if (x.works || x.broken || x.brokenBefore) {
    const top = Object.entries(x.problems || {}).sort((a, b) => b[1] - a[1])[0];
    lines.push(el('p', { class: 'tally' }, el('span', { class: 'stars' }, `${x.works} ${x.works === 1 ? 'says' : 'say'} it works`),
      x.broken ? `, ${x.broken} ${x.broken === 1 ? 'says' : 'say'} it does not` + (top ? ` (most often: ${PROBLEMS[top[0]] || top[0]})` : '') : '',
      x.brokenBefore ? `; ${x.brokenBefore} said it did not before the fix` : ''));
  }
  if (!app) {
    // Stars people gave it in StageRig or VST Environment, 1 to 5; every plugin's card has the line, rated or not
    const whole = x.ratings ? Math.round(x.stars) : 0;
    lines.push(x.ratings
      ? el('p', { class: 'tally rating' }, el('span', { class: 'stars', title: `${x.stars} of 5` }, '\u2605'.repeat(whole) + '\u2606'.repeat(5 - whole)),
          ` ${x.stars.toFixed(1)} from ${plural(x.ratings, 'rating')}`)
      : el('p', { class: 'tally rating none', title: "Rate it with VST Environment's Works? button, or Rate... in StageRig's Plugins window" },
          el('span', { class: 'stars' }, '\u2606'.repeat(5)), ' Not rated yet'));
  }
  if (x.fix) {
    const issue = x.fix.issue ? el('a', { href: `https://github.com/dguedry/vstenv/issues/${x.fix.issue}` }, `#${x.fix.issue}`) : null;
    lines.push(el('p', { class: 'about fix' }, el('b', {}, x.fix.status === 'fixed' ? `Fixed in VST Environment ${x.fix.version}: ` : 'Known problem: '),
      x.fix.note, issue ? ' (' : null, issue, issue ? ')' : null));
  }
  if (x.unshared && x.fix.status === 'fixed') lines.push(el('p', { class: 'needs' }, 'Nobody has shared it since the fix, so it is not confirmed yet.'));
  const meta = [x.vendor, x.version && 'version ' + x.version, app ? 'program' : x.format || 'every format'].filter(Boolean).join(' · ');
  return el('li', { class: 'sound' },
    el('div', { class: 'sound-head' }, el('h3', {}, x.name)),
    el('p', { class: 'meta' }, meta),
    ...lines,
    x.recipe ? el('p', { class: 'about' }, 'People shared a ', el('a', { href: 'library.html#recipes' }, 'recipe'), ' that made it work for them.') : null);
}

// A fix or a known problem is a line on its plugin's card. One whose plugin nobody shares yet
// gets a card of its own, last in the list, so a search still finds it.
function withFixes(plugins, fixes) {
  const out = plugins.slice();
  for (const f of fixes) {
    if (plugins.some((x) => f.names.includes(x.name.toLowerCase()) && (!f.formats.length || f.formats.includes(x.format)))) continue;
    for (const format of f.formats.length ? f.formats : [''])
      out.push({ name: f.name, format, vendor: '', version: '', installs: 0, loads: 0, works: 0, broken: 0, unshared: true, also: f.names.join(' '),
                 fix: { status: f.status, version: f.version, note: f.note, issue: f.issue } });
  }
  return out;
}

// Best rated: the average pulled toward everyone's mean until enough people rated it, so one
// 5 does not outrank 4.8 from fifty; nobody rated it: the mean (neither good nor poor).
// The same reckoning as VST Environment's and StageRig's own "best rated first".
const RANK_WEIGHT = 3;
function ranked(list) {
  const rated = list.filter((x) => x.ratings);
  const total = rated.reduce((n, x) => n + x.ratings, 0);
  const mean = total ? rated.reduce((n, x) => n + x.stars * x.ratings, 0) / total : 3.5;
  const score = (x) => x.ratings ? (RANK_WEIGHT * mean + x.stars * x.ratings) / (RANK_WEIGHT + x.ratings) : mean;
  return list.slice().sort((a, b) => score(b) - score(a) || (b.ratings || 0) - (a.ratings || 0));
}

function sorted(list) {
  const how = $('sort').value;
  if (how === 'stars') return ranked(list);
  if (how === 'name') return list.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  return list.slice().sort((a, b) => (b.installs || 0) - (a.installs || 0) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
}

function render() {
  const q = $('search').value.trim().toLowerCase();
  const shown = sorted(items).filter((x) => (kind === 'all' || (kind === 'known' ? x.fix?.status === 'known' : (kind === 'programs') === (x.format === 'App')))
    && (!q || `${x.name} ${x.vendor} ${x.format} ${x.also || ''} ${x.fix ? x.fix.note : ''}`.toLowerCase().includes(q)));
  $('list').replaceChildren(...shown.slice(0, limit).map(card));
  $('more').hidden = shown.length <= limit;
  $('more').textContent = `Show ${Math.min(PAGE, shown.length - limit)} more`;
  $('status').textContent = !items.length
    ? 'Nothing yet. Turn sharing on in VST Environment to add yours.'
    : shown.length ? (shown.length > limit ? `Showing ${limit} of ${shown.length}. Search looks through all of them.` : `${shown.length} shown.`)
      : q ? 'Nothing matches this search.' : kind === 'known' ? 'No known problems listed.' : 'Nothing matches this search.';
}

// A tab can be linked to: works.html#known, #programs (#apps before), #plugins.
function choose(b, push) {
  kind = b.dataset.kind; limit = PAGE;
  for (const o of document.querySelectorAll('#kinds button')) o.setAttribute('aria-selected', String(o === b));
  if (push) history.replaceState(null, '', kind === 'all' ? location.pathname + location.search : '#' + kind);
  render();
}
for (const b of document.querySelectorAll('#kinds button')) b.addEventListener('click', () => choose(b, true));
const linked = document.querySelector(`#kinds button[data-kind="${CSS.escape(location.hash.slice(1) === 'apps' ? 'programs' : location.hash.slice(1))}"]`);
if (linked) choose(linked, false);
$('search').addEventListener('input', () => { limit = PAGE; render(); });
$('sort').addEventListener('change', () => { limit = PAGE; render(); });
$('more').addEventListener('click', () => { limit += PAGE; render(); });

try {
  const r = await fetch(API + '/compat', { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(String(r.status));
  const d = await r.json();
  items = withFixes(d.plugins || [], d.fixes || []);
  render();
} catch (e) {
  $('status').textContent = 'The list could not be loaded just now. Try again in a minute.';
}
