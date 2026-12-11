// The public compatibility list: GET /v1/compat from the library (SCHEMA.md,
// "VST Environment's compatibility report"). No sign-in, nothing stored here.
const API = new URLSearchParams(location.search).has('dev') ? 'http://127.0.0.1:8787/v1' : 'https://library.stagerig.org/v1';
const $ = (id) => document.getElementById(id);
const PROBLEMS = { 'no-sound': 'no sound', display: 'its window draws wrong', licence: 'licence or sign-in', crash: 'crashes while in use', other: 'something else' };
let items = [], kind = 'all';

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
  if (x.works || x.broken) {
    const top = Object.entries(x.problems || {}).sort((a, b) => b[1] - a[1])[0];
    lines.push(el('p', { class: 'tally' }, el('span', { class: 'stars' }, `${x.works} say it works`),
      x.broken ? `, ${x.broken} say it does not` + (top ? ` (most often: ${PROBLEMS[top[0]] || top[0]})` : '') : ''));
  }
  const meta = [x.vendor, x.version && 'version ' + x.version, app ? 'store app' : x.format].filter(Boolean).join(' · ');
  return el('li', { class: 'sound' },
    el('div', { class: 'sound-head' }, el('h3', {}, x.name)),
    el('p', { class: 'meta' }, meta),
    ...lines,
    x.recipe ? el('p', { class: 'about' }, 'People shared a ', el('a', { href: 'library.html#recipes' }, 'recipe'), ' that made it work for them.') : null);
}

function render() {
  const q = $('search').value.trim().toLowerCase();
  const shown = items.filter((x) => (kind === 'all' || (kind === 'apps') === (x.format === 'App'))
    && (!q || `${x.name} ${x.vendor} ${x.format}`.toLowerCase().includes(q)));
  $('list').replaceChildren(...shown.map(card));
  $('status').textContent = !items.length
    ? 'Nothing yet: a plugin or app is listed once five computers share it. Turn sharing on in VST Environment to add yours.'
    : shown.length ? `${shown.length} shown.` : 'Nothing matches this search.';
}

for (const b of document.querySelectorAll('#kinds button')) b.addEventListener('click', () => {
  kind = b.dataset.kind;
  for (const o of document.querySelectorAll('#kinds button')) o.setAttribute('aria-selected', String(o === b));
  render();
});
$('search').addEventListener('input', render);

try {
  const r = await fetch(API + '/compat', { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(String(r.status));
  items = (await r.json()).plugins || [];
  render();
} catch (e) {
  $('status').textContent = 'The list could not be loaded just now. Try again in a minute.';
}
