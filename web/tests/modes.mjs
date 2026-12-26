// Live, historical, simulation and forecast kept apart; replay; filters, sorting and regional
// incidents; notices; and the shareable report. HISTORY_DIR can hold a copy of the outage-history
// branch (index.json, snapshots/); without it, a few test moments are made from the live file.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const base = process.env.SMOKE_URL || 'http://127.0.0.1:4173/', shots = process.env.SHOTS;
const dir = process.env.DATA_DIR || new URL('./fixtures/', import.meta.url).pathname, archive = process.env.HISTORY_DIR;
const read = async (name) => JSON.parse(await fs.readFile(`${dir}/${name}`, 'utf8'));
const live = await read('live.json'), resilience = await read('resilience.json'), HOUR = 3600000, updated = Date.parse(live.updated);
for (const l of Object.values(resilience.layers)) if (l.health?.retrieved) { l.health.retrieved = live.updated; if (l.health.observed) l.health.observed = live.updated; delete l.health.error; }
if (!resilience.layers.geomet?.rows?.length) { // the shape geomet.py writes
  const hour = (h) => new Date(updated + h * HOUR).toISOString().slice(0, 14) + '00:00Z';
  resilience.layers.geomet = { ok: true, updated: live.updated, health: { retrieved: live.updated, observed: hour(-5), rows: 1 }, rows: [{ id: 'temp', layer: 'RDPS-WEonG_10km_AirTemp', start: hour(-5), end: hour(60), step: 60, run: hour(-5), title: 'test' }] };
}
const stamp = (at) => new Date(at).toISOString().slice(0, 19) + 'Z';

/** Test moments: the live outages, fewer of them the further back. */
function made() {
  const names = live.sources.filter((s) => s.ok && s.scope !== 'planned').map((s) => s.name), files = {}, series = [];
  for (let i = 5; i >= 1; i--) {
    const time = stamp(updated - i * 5 * HOUR), rows = live.outages.filter((r, k) => !r[10].why && k % 5 >= i - 1).map((r) => ({ id: r[10].id, lon: r[0], lat: r[1], customers: r[2], start: r[3], eta: r[4], status: r[5], cause: r[6], province: r[7], place: r[8], source: live.sources[r[9]].name }));
    const provinces = {};
    for (const r of rows) { const p = (provinces[r.province] ??= [0, 0]); p[0]++; p[1] += r.customers; }
    const file = `test-${i}.json`;
    files[file] = { time, rows, sources: live.sources.map((s) => ({ id: s.id, name: s.name, province: s.province, ok: s.ok, scope: s.scope })) };
    series.push({ time, count: rows.length, customers: rows.reduce((a, r) => a + r.customers, 0), coverage: names, provinces, file });
  }
  return { index: { schema: 1, series }, get: async (f) => files[f] };
}
const history = archive ? { index: JSON.parse(await fs.readFile(`${archive}/index.json`, 'utf8')), get: async (f) => JSON.parse(await fs.readFile(`${archive}/snapshots/${f}`, 'utf8')) } : made();
const series = [...history.index.series].sort((a, b) => a.time.localeCompare(b.time));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const errors = [], headers = { 'access-control-allow-origin': '*' };
async function open(path, { viewport = { width: 1440, height: 900 }, power = live, past = history, grid = null, permissions = [] } = {}) {
  const ctx = await browser.newContext({ viewport, reducedMotion: 'reduce', timezoneId: 'America/Toronto', permissions });
  const feed = { power };
  await ctx.route('**/raw.githubusercontent.com/**', async (r) => {
    const url = r.request().url().split('?')[0];
    if (url.includes('resilience-data/')) return r.fulfill({ json: resilience, headers });
    if (past && url.endsWith('outage-history/index.json')) return r.fulfill({ json: past.index, headers });
    const file = past && url.match(/outage-history\/snapshots\/(.+)$/)?.[1], shot = file && await past.get(file);
    return shot ? r.fulfill({ json: shot, headers }) : r.abort();
  });
  await ctx.route('**/data/live.json*', (r) => (feed.power ? r.fulfill({ json: feed.power }) : r.abort()));
  if (grid) {
    await ctx.route('**/data/map.json*', async (r) => { const m = await (await r.fetch()).json(); m.grid = 'test.json'; delete m.places; await r.fulfill({ json: m }); });
    await ctx.route('**/data/grid/test.json*', (r) => r.fulfill({ json: grid }));
  }
  // Some test browsers refuse all notices, whatever is granted: there, record what would be shown.
  if (permissions.includes('notifications')) await ctx.addInitScript(() => {
    if (Notification.permission === 'granted') return;
    Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
    const shown = [];
    ServiceWorkerRegistration.prototype.showNotification = async (title, o) => { shown.push({ title, body: o.body }); };
    ServiceWorkerRegistration.prototype.getNotifications = async () => shown;
  });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(updated + 5 * 60000));
  page.on('pageerror', (e) => errors.push(`${path}: ${e.message}`));
  await page.goto(new URL(path, base).href, { waitUntil: 'domcontentloaded' });
  return { page, ctx, feed };
}
const text = (page, s) => page.locator(s).first().innerText();
const pressed = (page) => page.locator('#timebar [aria-pressed=true][data-mode-choice]').getAttribute('data-mode-choice');
const shot = async (page, name) => { if (shots) { await page.waitForTimeout(500); await page.screenshot({ path: `${shots}/${name}.png` }); } };
const set = (page, s, value) => page.locator(s).evaluate((e, v) => { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }, value);
const exact = (page) => page.locator('#methodology').textContent().then((x) => Number(x.match(/exact sum is ([\d,]+)/)[1].replace(/,/g, '')));

try {
  // 1. Live says so, and its address carries no day or hour.
  let { page, ctx } = await open('?show=outages');
  await page.locator('#methodology').waitFor();
  assert.equal(await pressed(page), 'live');
  assert.doesNotMatch(page.url(), /day=|hour=|[?&]t=|mode=/);
  assert.match(await text(page, '#tb-text'), /Latest readings/);

  // 2. Regional incidents: every active outage is in exactly one line, and none is lost.
  while (await page.locator('#more-items').count()) await page.locator('#more-items').click();
  const active = live.outages.filter((r) => !r[10].why && !(Date.parse(r[4]) < updated + 5 * 60000 - 24 * HOUR));
  assert.equal(await page.locator('button[data-event^="outage:"]').count(), active.length, 'each outage keeps its own record');
  const groups = await page.locator('details[data-region]').count();
  if (archive) {
    assert.ok(groups > 5, `${groups} regional incidents in real data`);
    const g = page.locator('details[data-region]').first();
    assert.equal(await g.locator('button[data-event]').first().isVisible(), false);
    await g.locator('summary').click();
    const parts = (await g.locator('button[data-event] .ev-n').allInnerTexts()).map((x) => Number(x.replace(/[^\d]/g, '')));
    const total = Number((await g.locator('summary .ev-n').innerText()).replace(/,/g, ''));
    if (!(await g.locator('button[data-event] .ev-n').allInnerTexts()).some((x) => /[<—]/.test(x))) assert.equal(parts.reduce((a, b) => a + b, 0), total, 'a group is the sum of its records');
    await shot(page, 'region-open');
  }
  // Sorting and filters change the list, the total and the address together.
  const cause = [...new Set(active.map((r) => r[6] || 'unknown'))].sort((a, b) => active.filter((r) => (r[6] || 'unknown') === a).length - active.filter((r) => (r[6] || 'unknown') === b).length)[0];
  await page.locator('#filters summary').click();
  await page.locator('[data-filter=cause]').selectOption(cause);
  assert.match(page.url(), new RegExp(`cause=${cause}`));
  assert.equal(await exact(page), active.filter((r) => (r[6] || 'unknown') === cause && !r[10].sharedWith).reduce((s, r) => s + (r[10].unknown ? 0 : r[2]), 0), 'the filtered total');
  assert.ok(await page.locator('#filtered-note').isVisible(), 'a narrowed total says it is one');
  await page.reload(); await page.locator('#filtered-note').waitFor();
  await page.locator('#filters').evaluate((e) => { e.open = true; });
  await page.locator('#clear-filters').click();
  assert.equal(await page.locator('#filtered-note').count(), 0);
  await page.locator('[data-sort=newest]').click();
  assert.match(page.url(), /sort=newest/);
  if (live.planned.length) { await page.locator('[data-sort=planned]').click(); assert.equal(await page.locator('button[data-event^="outage:"]').count(), 0); }
  await page.locator('[data-sort=largest]').click();

  // 3. Historical: a recorded moment is shown as recorded, and never as the present.
  await page.locator('[data-mode-choice=historical]').click();
  await page.waitForFunction(() => document.querySelector('#timebar').dataset.mode === 'historical');
  const last = series.at(-1);
  assert.match(await text(page, '#feed-status'), /^\s*Historical/);
  assert.doesNotMatch(await text(page, '#panel .eyebrow'), /Current|read .* ago/);
  assert.equal(new URL(page.url()).searchParams.get('t'), new Date(last.time).toISOString().replace('.000', ''));
  const early = series[Math.max(0, series.length - 4)];
  await set(page, '#history-at', String(series.length - Math.min(4, series.length)));
  await page.waitForFunction((t) => new URL(location.href).searchParams.get('t')?.startsWith(t), early.time.slice(0, 16));
  const rows = (await history.get(early.file)).rows;
  const note = await page.locator('#methodology').textContent(), sum = Number(note.match(/exact sum is ([\d,]+)/)[1].replace(/,/g, ''));
  assert.ok(sum > 0 && sum <= rows.reduce((s, r) => s + (r.customers ?? 0), 0), `${sum} from the recording`);
  assert.equal(await page.locator('#weather-controls').isVisible(), false, 'today’s weather isn’t mixed into a recorded moment');
  assert.equal(await page.locator('[data-sort=planned]').count(), 0, 'planned work isn’t recorded');
  await shot(page, 'mode-historical');
  await page.locator('#history-back').click();
  await page.waitForFunction((t) => !new URL(location.href).searchParams.get('t')?.startsWith(t), early.time.slice(0, 16));
  // A shared address opens the same moment.
  const there = page.url();
  await page.goto(there); await page.waitForFunction(() => document.querySelector('#timebar').dataset.mode === 'historical');
  assert.equal(page.url(), there);
  await page.locator('[data-mode-choice=live]').click();
  await page.waitForFunction(() => document.querySelector('#timebar').dataset.mode === 'live');
  assert.doesNotMatch(await text(page, '#feed-status'), /Historical/);
  assert.doesNotMatch(page.url(), /[?&]t=/);

  // 4. Simulation is labelled an estimate and is the only mode with a day and hour.
  await page.locator('[data-mode-choice=simulation]').click();
  assert.match(await text(page, '#tb-text'), /typical day/);
  assert.match(await text(page, '#panel'), /Estimated/);
  assert.match(page.url(), /mode=simulation.*hour=/);
  await set(page, '#sim-hour', '3');
  assert.match(page.url(), /hour=3/);
  await page.locator('[data-mode-choice=forecast]').click();
  assert.equal(await pressed(page), 'forecast');
  assert.match(await text(page, '#tb-text'), /Weather still to come\. Outages shown are the latest reading/);
  assert.match(await text(page, '#weather-model'), /grid/, 'the model and its resolution are named');
  assert.match(await text(page, '#model-time'), /^Valid /);
  assert.ok((await page.locator('#weather-opacity').boundingBox()).width > 60);
  await set(page, '#weather-opacity', '40');
  assert.equal(await text(page, '#opacity-value'), '40%');
  assert.doesNotMatch(page.url(), /hour=/);
  await shot(page, 'mode-forecast');
  // The panel folds away so the weather and the outages have the map to themselves.
  await page.locator('#panel-toggle').click();
  assert.equal(await page.locator('#panel').isVisible(), false);
  assert.ok(Number(await page.locator('#map').getAttribute('data-camera-scale')) > 0);
  await page.locator('#panel-toggle').click();
  await ctx.close();

  // 5. The archive can't be read: said plainly, and the live page still works.
  ({ page, ctx } = await open('?show=outages', { past: null }));
  await page.waitForFunction(() => /can’t be read/.test(document.querySelector('#history-block')?.textContent ?? ''));
  await page.locator('[data-mode-choice=historical]').click();
  await page.waitForFunction(() => /can’t be read/.test(document.querySelector('#tb-text').textContent));
  assert.equal(await pressed(page), 'live');
  assert.ok(await exact(page) > 0);
  await ctx.close();

  // 6. A phone: the bar, the map and the sheet fit, in French.
  ({ page, ctx } = await open('?mode=historical&lang=fr', { viewport: { width: 390, height: 844 } }));
  await page.waitForFunction(() => document.querySelector('#timebar').dataset.mode === 'historical');
  assert.match(await text(page, '#tb-text'), /non actuelles/);
  const bar = await page.locator('#timebar').boundingBox(), sheet = await page.locator('#panel').boundingBox();
  assert.ok(bar.x >= 0 && bar.x + bar.width <= 390 && bar.y + bar.height <= sheet.y, 'the bar sits above the sheet');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await shot(page, 'mode-historical-phone-fr');
  await ctx.close();

  // 7. Notices: only for something new near a saved place, never for what was there already, and
  // not when a utility drops out and comes back.
  const big = active.filter((r) => !r[10].n).sort((a, b) => b[2] - a[2])[0], [lon, lat] = big;
  const grid = { notice: 'test', fuels: ['hydro'], nodes: [-79400, 43700, -79500, 43800], edges: [], plants: [], fsa: { X9X: [Math.round(lon * 1000), Math.round(lat * 1000), big[7], 'Testville'] } };
  let feed;
  ({ page, ctx, feed } = await open('?at=X9X', { grid, permissions: ['notifications'] }));
  await page.locator('#keep-place').waitFor();
  if (await page.locator('#keep-place').getAttribute('aria-pressed') !== 'true') await page.locator('#keep-place').click();
  await page.locator('#back').click();
  await page.locator('#notify-on').check();
  await page.waitForFunction(() => localStorage.getItem('cpm-notify') === '1' || Object.values({ ...localStorage }).includes('1'));
  await page.evaluate(() => navigator.serviceWorker.ready);
  const again = async (power) => {
    feed.power = power;
    const got = page.waitForResponse((r) => r.url().includes('/data/live.json'));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await got; await page.waitForTimeout(400);
    return page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => n.body));
  };
  const change = (fn, min) => { const d = structuredClone(live); d.updated = stamp(updated + min * 60000); fn(d); return d; };
  assert.deepEqual(await again(change(() => {}, 1)), [], 'nothing new, no notice');
  assert.deepEqual(await again(change((d) => { for (const r of d.outages) if (r[9] === big[9]) Object.assign(r[10], { state: 'unconfirmed', why: 'source' }); }, 2)), []);
  assert.deepEqual(await again(change(() => {}, 3)), [], 'a utility coming back isn’t news');
  const news = await again(change((d) => { const r = structuredClone(big); r[2] = 1234; r[8] = 'New place'; r[10] = { ...r[10], id: 'test:new' }; d.outages.push(r); }, 4));
  assert.equal(news.length, 1); assert.match(news[0], /New place: 1,234 customers/);
  await ctx.close();

  // 8. The report: the same numbers as the map, what is missing, and links that can be shared.
  const biggest = Object.entries(live.totals.active.provinces).sort((a, b) => b[1].customers - a[1].customers)[0];
  ({ page, ctx } = await open(`report.html?region=${biggest[0]}`, { permissions: ['clipboard-read', 'clipboard-write'], viewport: { width: 1100, height: 1500 } }));
  await page.locator('#history').waitFor();
  const near = Math.round(biggest[1].customers / 100) * 100;
  assert.ok((await text(page, '#answer')).includes(biggest[1].customers < 100 ? String(biggest[1].customers) : biggest[1].customers < 1000 ? String(Math.round(biggest[1].customers / 10) * 10) : near.toLocaleString('en-CA')), await text(page, '#answer'));
  await page.locator('[data-copy=text]').click();
  await page.waitForFunction(() => document.querySelector('#copied').textContent === 'Copied');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(copied.includes(await text(page, '#answer')) && /Restoration times are the utilities’ estimates/.test(copied) && /report\.html\?region=/.test(copied), copied);
  await page.locator('[data-copy=link]').click();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), new RegExp(`report\\.html\\?region=${biggest[0]}$`));
  await shot(page, 'report');
  await page.goto(new URL(`report.html?region=NU`, base).href); await page.locator('#gaps').waitFor();
  assert.match(await text(page, '#answer'), /number without power is unknown/);
  assert.equal(await page.locator('.history').count(), 0, 'no history line where nothing was ever read');
  await page.goto(new URL(`report.html?lang=fr&t=${encodeURIComponent(early.time)}`, base).href); await page.locator('#provinces').waitFor();
  assert.match(await text(page, '.kicker'), /Historique[\s\S]*Enregistré/);
  assert.match(await text(page, 'main .alert'), /ne décrit pas la situation actuelle/);
  assert.equal(await page.locator('#warnings, #planned').count(), 0, 'what wasn’t recorded isn’t shown for a recorded moment');
  assert.deepEqual((await text(page, 'main')).split('\n').filter((x) => /\b(outages|customers|recorded|Unavailable|Out of date)\b/i.test(x)), [], 'English left on the French report');
  await page.goto(new URL('report.html?region=BC&t=2020-01-01T00:00:00Z', base).href);
  await page.waitForFunction(() => /wasn’t recorded/.test(document.querySelector('.answer')?.textContent ?? ''));
  await ctx.close();
  ({ page, ctx } = await open('report.html?region=ON', { power: null, past: null, viewport: { width: 390, height: 844 } }));
  await page.locator('.fresh-unavailable').waitFor();
  assert.match(await text(page, 'main'), /doesn’t mean there are no outages/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await ctx.close();

  assert.deepEqual(errors, []);
  console.log(`Mode checks passed: live, ${series.length} recorded moments, simulation, forecast, ${groups} regional incidents, filters, notices, report`);
} finally { await browser.close(); }
