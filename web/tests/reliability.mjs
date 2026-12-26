// What the site says when data is current, late, old, failing, frozen or missing.
// Uses the files the pipeline publishes: DATA_DIR holds a live.json and resilience.json made by
// live.py and resilience.py, from their fixtures or from real sources.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const base = process.env.SMOKE_URL || 'http://127.0.0.1:4173/';
const dir = process.env.DATA_DIR || new URL('./fixtures/', import.meta.url).pathname;
const shots = process.env.SHOTS;
const read = async (name) => JSON.parse(await fs.readFile(`${dir}/${name}`, 'utf8'));
const live = await read('live.json'), resilience = await read('resilience.json');
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const errors = [];
const number = (n) => n.toLocaleString('en-CA');
const MIN = 60000;
/** The headline's rounding: exact under a hundred, then to the nearest ten or hundred. */
const rounded = (n) => (n < 100 ? number(n) : `Approximately ${number(n < 1000 ? Math.round(n / 10) * 10 : Math.round(n / 100) * 100)}`);

/** Open a page as if it were `minutes` after the outage file was made. */
async function open(path, { minutes = 5, power = live, other = resilience, viewport = { width: 1440, height: 900 }, block = false } = {}) {
  const ctx = await browser.newContext({ viewport, reducedMotion: 'reduce', timezoneId: 'America/Toronto' });
  await ctx.route('**/raw.githubusercontent.com/**', (r) => (r.request().url().includes('resilience-data/') && !block ? r.fulfill({ json: other, headers: { 'access-control-allow-origin': '*' } }) : r.abort()));
  await ctx.route('**/data/live.json*', (r) => (block ? r.abort() : r.fulfill({ json: power })));
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(Date.parse(power.updated) + minutes * MIN));
  page.on('pageerror', (e) => errors.push(`${path}: ${e.message}`));
  await page.goto(new URL(path, base).href, { waitUntil: 'domcontentloaded' });
  return { page, done: () => ctx.close() };
}
const text = (page, s) => page.locator(s).innerText();
const shot = async (page, name) => { if (shots) { await page.waitForTimeout(600); await page.screenshot({ path: `${shots}/${name}.png` }); } };
const edit = (value, fn) => { const copy = structuredClone(value); fn(copy); return copy; };
/** The same files, as if every source had just been read. */
const recent = edit(resilience, (r) => { for (const l of Object.values(r.layers)) if (l.health?.retrieved && l.ok) l.health.retrieved = live.updated; });

try {
  // 1. Current: the headline is exactly the pipeline's active total, and says what it leaves out.
  let { page, done } = await open('?show=outages', { other: recent });
  await page.locator('#methodology').waitFor();
  const active = live.totals.active;
  assert.match(await text(page, '#panel h1'), new RegExp(`^${rounded(active.customers)} reported without power`));
  assert.match(await text(page, '#panel .subline'), new RegExp(`${number(active.outages)} active outages`));
  // The exact sum and the qualifications are one click away, not in the way.
  assert.equal(await page.locator('#methodology').evaluate((e) => e.open), false);
  await page.locator('#methodology summary').click();
  const method = await text(page, '#methodology');
  assert.ok(method.includes(`${number(active.customers)} customers`), method);
  assert.match(method, /not a national total/i); assert.match(method, /isn’t a count of people|not a count of people/);
  const provinces = Object.fromEntries((await page.locator('#province-bars .bar').allInnerTexts()).map((x) => [x.slice(0, 2), x]));
  for (const [code, sum] of Object.entries(active.provinces)) if (sum.unknown < sum.outages) assert.ok(provinces[code].includes(number(sum.customers)), `${code} total`);
  assert.ok(Number(await page.locator('#map').getAttribute('data-uncovered-provinces')) >= 3, 'the territories are hatched');
  assert.match(await text(page, '#feed-status'), /Current|Delayed/);
  await shot(page, 'outages-current');
  await done();

  // 2. The reported fault: 272 minutes old. Nothing may call it live or current.
  ({ page, done } = await open('?show=outages', { minutes: 272 }));
  await page.locator('.fresh-note').waitFor();
  assert.match(await text(page, '#feed-status'), /Out of date[\s\S]*4 h 32 min/);
  assert.match(await text(page, '.fresh-note'), /last picture we have, from 4 h 32 min ago/);
  assert.match(await text(page, '#panel h1'), /were reported without power/);
  assert.equal(await page.locator('#panel .live-dot').count(), 0);
  assert.equal(await page.locator('#map').getAttribute('data-uncovered-provinces'), '13');
  await shot(page, 'outages-272-minutes');
  await done();
  ({ page, done } = await open('', { minutes: 272 }));
  await page.locator('#province-bars').waitFor();
  assert.match(await text(page, '#panel h1'), /were reported without power/);
  assert.match(await text(page, '.home-fresh'), /Out of date[\s\S]*4 h 32 min ago/);
  assert.equal(await page.locator('#province-bars .bar:not(.bar-none)').count(), 0, 'no province shows a number from an old picture');
  assert.equal(await page.locator('#largest').count(), 0);
  await shot(page, 'home-272-minutes');
  await done();

  // 2b. The overview: every number comes from the files, and says what it can't speak for.
  const minutesAgo = (m) => new Date(Date.parse(live.updated) - m * MIN).toISOString().slice(0, 19) + 'Z';
  const counted = edit(live, (d) => {
    d.covers = 'same';
    // Test values: two days of hourly readings, one from a different set of utilities.
    d.trend = Array.from({ length: 48 }, (_, i) => ({ at: minutesAgo((47 - i) * 60), outages: active.outages + i - 47, customers: active.customers + (47 - i) * 100, of: i === 20 ? 'other' : 'same' }));
  });
  const demand = edit(recent, (r) => {
    const h = { retrieved: live.updated, observed: minutesAgo(20), rows: 1 };
    r.layers.demandOn = { ok: true, updated: live.updated, health: h, rows: [{ id: 'ON', province: 'ON', name: 'Ontario', time: minutesAgo(20), demand: 15210, generation: 16100, generationTime: minutesAgo(20), fuels: { nuclear: 9100, hydro: 4000, naturalGas: 3000 } }] };
    delete r.layers.demandQc;
  });
  ({ page, done } = await open('', { power: counted, other: demand }));
  await page.locator('#incidents, #demand .big').first().waitFor();
  assert.match(await text(page, '#panel h1'), new RegExp(`^${rounded(active.customers)} reported without power`));
  assert.match(await text(page, '#panel .subline'), /serve about \d+% of Canada’s customers\. Outages elsewhere aren’t counted/);
  assert.match(await text(page, '.deltas'), /100 fewer than an hour ago[\s\S]*2,400 fewer than a day ago/);
  assert.doesNotMatch(await text(page, '.deltas'), /week/);
  assert.equal(await page.locator('.trend polyline').count(), 2, 'the line breaks where another set of utilities was read');
  for (const [code, sum] of Object.entries(active.provinces)) if (sum.unknown < sum.outages) assert.ok((await text(page, `[data-province=${code}]`)).includes(number(sum.customers)), `${code} bar`);
  for (const code of ['YT', 'NT', 'NU']) assert.match(await text(page, `[data-province=${code}]`), /Notices only/);
  assert.match(await text(page, '[data-province=ON]'), /\*/);
  const demandText = await text(page, '#demand');
  assert.match(demandText, /Ontario[\s\S]*15\.2 GW[\s\S]*57% nuclear/);
  assert.match(demandText, /Qu[ée]bec[\s\S]*Unavailable/, 'a missing operator is never filled in');
  await shot(page, 'home-current');
  if (shots) { await page.locator('.chart-head').first().evaluate((e) => e.scrollIntoView()); await shot(page, 'home-chart'); await page.locator('#incidents').evaluate((e) => e.scrollIntoView({ block: 'center' })); await shot(page, 'home-feed'); await page.locator('#demand').evaluate((e) => e.scrollIntoView({ block: 'center' })); await shot(page, 'home-demand'); }
  await page.locator('[data-bars=share]').click();
  assert.match(await text(page, '#province-bars'), /%/);
  await page.locator('[data-province=ON]').click();
  assert.match(page.url(), /show=outages.*in=on/);
  await done();
  ({ page, done } = await open('?lang=fr', { power: counted, other: demand, viewport: { width: 390, height: 844 } }));
  await page.locator('#province-bars').waitFor();
  assert.match(await text(page, '#panel h1'), /clients signalés sans électricité/);
  assert.ok(await page.evaluate(() => document.querySelector('#panel').scrollWidth <= innerWidth), 'nothing runs off a phone screen');
  await shot(page, 'home-phone-fr');
  if (shots) { await page.evaluate(() => { document.body.dataset.sheet = 'max'; }); await page.locator('#stats').evaluate((e) => e.scrollIntoView()); await shot(page, 'home-phone-fr-2'); }
  await done();
  // A reading from other utilities is never compared, and nothing is shown when warnings can't be read.
  ({ page, done } = await open('', { power: edit(counted, (d) => { d.covers = 'fewer'; }), other: edit(demand, (r) => { delete r.layers.warnings; }) }));
  await page.locator('#stats').waitFor();
  assert.equal(await page.locator('.deltas, .trend').count(), 0);
  await page.waitForFunction(() => /Not readable/.test(document.querySelector('#stats [data-layer]').textContent));
  assert.match(await text(page, '#stats [data-layer]'), /—/);
  await done();

  // 2c. The coverage map and its table.
  ({ page, done } = await open('?show=outages&coverage=1', { other: recent }));
  await page.locator('#coverage .cover-track').first().waitFor();
  await page.waitForFunction(() => document.querySelector('#map').dataset.coverage);
  const levels = await page.locator('#map').getAttribute('data-coverage');
  for (const x of ['BC:comprehensive', 'ON:partial', 'AB:partial', 'YT:notices', 'NU:notices']) assert.ok(levels.includes(x), x);
  assert.match(await page.locator('#coverage').textContent(), /London Hydro[\s\S]*About 169,142 customers/);
  await page.locator('#coverage').evaluate((e) => e.scrollIntoView());
  await shot(page, 'coverage');
  await page.locator('[data-coverage=toggle]').click();
  assert.doesNotMatch(page.url(), /coverage=1/);
  await done();

  // 3. The December 21 record: listed, but apart, never as restored, never in the total.
  const old = live.outages.find((r) => r[10].why === 'expired');
  if (old) {
    ({ page, done } = await open('?show=outages', { other: recent }));
    await page.locator('#unconfirmed summary').click();
    const row = page.locator('button[data-event^="unconfirmed:"]').filter({ hasText: 'estimate passed over a day ago' }).first();
    await row.click();
    await page.locator('#back-event').waitFor();
    const said = await text(page, '#panel');
    assert.match(said, /Unconfirmed outage/i);
    assert.match(said, /Power may still be out/);
    assert.doesNotMatch(said, /restored/i);
    await shot(page, 'unconfirmed-outage');
    await done();
  }

  // 4. A utility fails: its last known outages stay visible but leave the total, and it is named.
  const target = [...live.sources].sort((a, b) => b.outages - a.outages)[0];
  const failed = edit(live, (d) => {
    const i = d.sources.findIndex((s) => s.id === target.id), s = d.sources[i];
    s.ok = false; s.outages = 0;
    Object.assign(s.health, { error: { kind: 'timeout', message: '' }, failures: 9, failingSince: s.health.retrieved, retrieved: new Date(Date.parse(d.updated) - 200 * MIN).toISOString() });
    for (const r of d.outages) if (r[9] === i) Object.assign(r[10], { state: 'unconfirmed', why: 'source' });
  });
  ({ page, done } = await open('?show=outages', { power: failed, other: recent }));
  await page.locator('#utility-list[open]').waitFor();
  const line = await page.locator('#utility-list li').filter({ hasText: target.name }).first().innerText();
  assert.match(line, /Out of date[\s\S]*didn’t answer in time/);
  const now = Number((await page.locator('#methodology').textContent()).match(/exact sum is ([\d,]+)/)[1].replace(/,/g, ''));
  assert.ok(now < active.customers, 'a failed utility’s last known customers are not in the current total');
  assert.match(await text(page, '#unconfirmed summary'), /Not confirmed/i);
  await done();

  // 5. Weather and layers: old data shows as last known; "unavailable" is kept for no data at all.
  ({ page, done } = await open('?weather=1', { minutes: 300 }));
  await page.locator('#weather-status[data-status=stale]').waitFor();
  assert.match(await text(page, '#weather-status'), /Out of date[\s\S]*Data .* old · read/);
  await page.waitForFunction(() => Number(document.querySelector('#map').dataset.weatherLocations) > 0);
  await shot(page, 'weather-stale');
  await done();
  ({ page, done } = await open('?layers=water,roads,air', { minutes: 300 }));
  await page.locator('#layer-controls').waitFor();
  const waterRow = page.locator('.layer-row').filter({ hasText: 'Water levels' });
  await waterRow.locator('.fresh-stale').waitFor();
  assert.match(await waterRow.innerText(), /Data .* old · read/);
  await page.waitForFunction(() => Number(document.querySelector('#map').dataset.layerMarkers) > 0);
  await shot(page, 'layers-stale');
  await done();

  // 6. Nothing can be loaded: that is said plainly, and is not "no outages".
  ({ page, done } = await open('?show=outages', { block: true }));
  await page.locator('#panel .fresh-unavailable').waitFor();
  assert.match(await text(page, '#panel'), /says nothing about whether there are outages/);
  assert.doesNotMatch(await text(page, '#panel'), /No active outages/);
  await done();
  ({ page, done } = await open('status.html', { block: true }));
  await page.locator('.alert').first().waitFor();
  assert.equal(await page.locator('.alert').count(), 2);
  assert.equal(await page.locator('details[data-status=live]').count(), 0);
  await done();

  // 7. Status page: every source, both times kept apart, in both languages.
  ({ page, done } = await open('status.html', { other: recent }));
  await page.locator('#counts').waitFor();
  assert.equal(await page.locator('details[data-source]').count(), JSON.parse(await fs.readFile(new URL('../../pipeline/catalogue.json', import.meta.url), 'utf8')).sources.length);
  const weather = page.locator('details[data-source=weather]');
  assert.notEqual(await weather.locator('.observed').innerText(), await weather.locator('.read').innerText());
  await page.locator('details[data-source=nb-power] summary').click();
  await shot(page, 'status');
  await done();
  ({ page, done } = await open('status.html?lang=fr', { minutes: 272, viewport: { width: 390, height: 844 } }));
  await page.locator('#counts').waitFor();
  assert.match(await text(page, 'h1'), /État des données/);
  assert.deepEqual((await text(page, 'main')).split('\n').filter((x) => /\b((?<!Swift )Current|Delayed|Out of date|Unavailable|min ago|Not connected)\b/.test(x)), [], 'English left on the French page');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'status page overflows on a phone');
  await shot(page, 'status-phone-fr');
  await done();

  // 8. Resilience page: same labels, and a region without coverage is never "0 outages".
  ({ page, done } = await open('resilience.html', { minutes: 300 }));
  await page.locator('#status .fresh').first().waitFor();
  await page.locator('#my-province').selectOption('NU');
  assert.match(await text(page, '#my-summary'), /No outage source covers this region/);
  await page.locator('#my-province').selectOption('ON');
  assert.match(await text(page, '#my-summary'), /out of date or unavailable/);
  assert.match(await text(page, '#disaster-list'), /Historical/);
  await shot(page, 'resilience-stale');
  await done();

  // 9. A phone in French on the outages view.
  ({ page, done } = await open('?show=outages&lang=fr', { other: recent, viewport: { width: 390, height: 844 } }));
  await page.locator('#methodology').waitFor({ state: 'attached' });
  assert.match(await page.locator('#methodology').textContent(), /pas un nombre de personnes|pas une personne/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2), false);
  await shot(page, 'outages-phone-fr');
  await done();

  assert.deepEqual(errors, []);
  console.log('Reliability checks passed: current, 272 minutes old, expired estimate, failed utility, stale layers, nothing loaded, status page, French, phone');
} finally { await browser.close(); }
