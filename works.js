// The public compatibility list: GET /v1/compat from the library (SCHEMA.md,
// "VST Environment's compatibility report"). No sign-in, nothing stored here.
const API = new URLSearchParams(location.search).has('dev') ? 'http://127.0.0.1:8787/v1' : 'https://library.stagerig.org/v1';
const $ = (id) => document.getElementById(id);
const PROBLEMS = { 'no-sound': 'no sound', display: 'its window draws wrong', licence: 'licence or sign-in', crash: 'crashes while in use', other: 'something else' };
const PAGE = 60;
let items = [], fixes = [], kind = 'all', limit = PAGE;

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
  if (x.fix) {
    const issue = x.fix.issue ? el('a', { href: `https://github.com/dguedry/vstenv/issues/${x.fix.issue}` }, `#${x.fix.issue}`) : null;
    lines.push(el('p', { class: 'about fix' }, el('b', {}, x.fix.status === 'fixed' ? `Fixed in VST Environment ${x.fix.version}: ` : 'Known problem: '),
      x.fix.note, issue ? ' (' : null, issue, issue ? ')' : null));
  }
  const meta = [x.vendor, x.version && 'version ' + x.version, app ? 'store app' : x.format].filter(Boolean).join(' · ');
  return el('li', { class: 'sound' },
    el('div', { class: 'sound-head' }, el('h3', {}, x.name)),
    el('p', { class: 'meta' }, meta),
    ...lines,
    x.recipe ? el('p', { class: 'about' }, 'People shared a ', el('a', { href: 'library.html#recipes' }, 'recipe'), ' that made it work for them.') : null);
}

// A fixes.json entry as a card: what was fixed (newest first) or the known problem,
// with what people say when the plugin is listed above.
const newer = (a, b) => {
  const x = (a.version || '').split('.').map(Number), y = (b.version || '').split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0);
  return a.name.localeCompare(b.name);
};
function fixCard(f) {
  const listed = items.filter((x) => f.names.includes(x.name.toLowerCase()) && (!f.formats.length || f.formats.includes(x.format)));
  const meta = [f.formats.length ? f.formats.join(', ') : 'every format', f.status === 'fixed' ? 'version ' + f.version : 'not fixed yet'].join(' · ');
  const issue = f.issue ? el('a', { href: `https://github.com/dguedry/vstenv/issues/${f.issue}` }, `#${f.issue}`) : null;
  const said = listed.map((x) => el('p', { class: 'tally' }, `${x.format}: `, el('span', { class: 'stars' }, `${x.works} ${x.works === 1 ? 'says' : 'say'} it works`),
    x.broken ? `, ${x.broken} ${x.broken === 1 ? 'says' : 'say'} it does not` : '', x.brokenBefore ? `; ${x.brokenBefore} said it did not before the fix` : ''));
  return el('li', { class: 'sound' },
    el('div', { class: 'sound-head' }, el('h3', {}, f.name)),
    el('p', { class: 'meta' }, meta),
    el('p', { class: 'about fix' }, el('b', {}, f.status === 'fixed' ? `Fixed in VST Environment ${f.version}: ` : 'Known problem: '),
      f.note, issue ? ' (' : null, issue, issue ? ')' : null),
    ...said);
}

function render() {
  const q = $('search').value.trim().toLowerCase();
  const fixView = kind === 'fixed' || kind === 'known';
  const shown = fixView ? [] : items.filter((x) => (kind === 'all' || (kind === 'apps') === (x.format === 'App'))
    && (!q || `${x.name} ${x.vendor} ${x.format}`.toLowerCase().includes(q)));
  const app = (f) => f.formats.length > 0 && f.formats.every((x) => x === 'App');
  const fx = fixes.filter((f) => (kind === 'all' || (fixView ? kind === f.status : (kind === 'apps') === app(f)))
    && (!q || `${f.name} ${f.names.join(' ')} ${f.note}`.toLowerCase().includes(q)))
    .sort((a, b) => (a.status === b.status ? 0 : a.status === 'fixed' ? -1 : 1) || newer(a, b));
  $('list').replaceChildren(...shown.slice(0, limit).map(card));
  $('more').hidden = fixView || shown.length <= limit;
  $('more').textContent = `Show ${Math.min(PAGE, shown.length - limit)} more`;
  $('list').hidden = fixView;
  $('fixes').replaceChildren(...fx.map(fixCard));
  $('fixes-section').hidden = !fx.length;
  $('fixes-title').textContent = kind === 'fixed' ? 'Fixed' : kind === 'known' ? 'Known problems' : 'Fixes and known problems';
  $('status').textContent = fixView
    ? (fx.length ? `${fx.length} shown.` : q ? 'Nothing matches this search.' : kind === 'fixed' ? 'No fixes listed yet.' : 'No known problems listed.')
    : !items.length
      ? 'Nothing yet. Turn sharing on in VST Environment to add yours.'
      : shown.length ? (shown.length > limit ? `Showing ${limit} of ${shown.length}. Search looks through all of them.` : `${shown.length} shown.`) : 'Nothing matches this search.';
}

// A tab can be linked to: works.html#fixed, #known, #apps, #plugins.
function choose(b, push) {
  kind = b.dataset.kind; limit = PAGE;
  for (const o of document.querySelectorAll('#kinds button')) o.setAttribute('aria-selected', String(o === b));
  if (push) history.replaceState(null, '', kind === 'all' ? location.pathname + location.search : '#' + kind);
  render();
}
for (const b of document.querySelectorAll('#kinds button')) b.addEventListener('click', () => choose(b, true));
const linked = document.querySelector(`#kinds button[data-kind="${CSS.escape(location.hash.slice(1))}"]`);
if (linked) choose(linked, false);
$('search').addEventListener('input', () => { limit = PAGE; render(); });
$('more').addEventListener('click', () => { limit += PAGE; render(); });

try {
  const r = await fetch(API + '/compat', { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(String(r.status));
  const d = await r.json();
  items = d.plugins || []; fixes = d.fixes || [];
  render();
} catch (e) {
  $('status').textContent = 'The list could not be loaded just now. Try again in a minute.';
}
