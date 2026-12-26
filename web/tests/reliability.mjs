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
  await page.locator('#total-note').waitFor();
  const active = live.totals.active;
  assert.match(await text(page, '#panel h1'), new RegExp(`^${number(active.customers)} customer`));
  assert.match(await text(page, '#panel .subline'), new RegExp(`${number(active.outages)} active outages`));
  assert.match(await text(page, '#total-note'), /not a national total/);
  assert.match(await text(page, '#total-note'), /It isn’t a count of people/);
  const provinces = Object.fromEntries((await page.locator('.prov-out span').allInnerTexts()).map((x) => [x.slice(0, 2), x]));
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
  assert.match(await text(page, '#panel h1'), /were without power/);
  assert.equal(await page.locator('#panel .live-dot').count(), 0);
  assert.equal(await page.locator('#map').getAttribute('data-uncovered-provinces'), '13');
  await shot(page, 'outages-272-minutes');
  await done();
  ({ page, done } = await open('', { minutes: 272 }));
  await page.locator('.live-strip').waitFor();
  assert.match(await text(page, '.live-strip'), /Out of date[\s\S]*were out[\s\S]*4 h 32 min ago/);
  await shot(page, 'home-272-minutes');
  await done();

  // 3. The December 21 record: listed, but apart, never as restored, never in the total.
  const old = live.outages.find((r) => r[10].why === 'expired');
  if (old) {
    ({ page, done } = await open('?show=outages', { other: recent }));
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
  await page.locator('.utilities[open]').waitFor();
  const line = await page.locator('.utilities li').filter({ hasText: target.name }).first().innerText();
  assert.match(line, /Out of date[\s\S]*didn’t answer in time/);
  const now = Number((await text(page, '#panel h1')).replace(/\D/g, ''));
  assert.ok(now < active.customers, 'a failed utility’s last known customers are not in the current total');
  assert.match(await text(page, '#unconfirmed-title'), /Not confirmed/i);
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
  assert.equal(await page.locator('details[data-source]').count(), 31);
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
  await page.locator('#total-note').waitFor({ state: 'attached' });
  assert.match(await text(page, '#total-note'), /Ce n’est pas un nombre de personnes/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2), false);
  await shot(page, 'outages-phone-fr');
  await done();

  assert.deepEqual(errors, []);
  console.log('Reliability checks passed: current, 272 minutes old, expired estimate, failed utility, stale layers, nothing loaded, status page, French, phone');
} finally { await browser.close(); }
