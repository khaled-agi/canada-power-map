// Weather: measured and forecast kept apart, the forecast timeline, images that fail, and maps that
// aren't offered. GeoMet's replies are stand-ins; the list of maps has the shape geomet.py writes.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const base = process.env.SMOKE_URL || 'http://127.0.0.1:4173/', shots = process.env.SHOTS;
const dir = process.env.DATA_DIR || new URL('./fixtures/', import.meta.url).pathname;
const read = async (name) => JSON.parse(await fs.readFile(`${dir}/${name}`, 'utf8'));
const live = await read('live.json'), resilience = await read('resilience.json');
const start = Date.parse(live.updated), iso = (h) => new Date(start + h * 3600000).toISOString().slice(0, 14) + '00:00Z';
for (const l of Object.values(resilience.layers)) if (l.health?.retrieved) { l.health.retrieved = live.updated; if (l.health.observed) l.health.observed = live.updated; delete l.health.error; }
const offer = (id, layer) => ({ id, layer, start: iso(-5), end: iso(60), step: 60, run: iso(-5), title: layer });
resilience.layers.geomet = { ok: true, updated: live.updated, health: { retrieved: live.updated, observed: iso(-5), rows: 3 }, rows: [offer('temp', 'TEST_TEMP'), offer('wind', 'TEST_WIND'), offer('precip', 'TEST_PRECIP')] };
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const errors = [], asked = [];
/** A test image with a gradient, made in the browser once. */
const maker = await browser.newPage();
const png = Buffer.from((await maker.evaluate(() => { const c = document.createElement('canvas'); c.width = 1024; c.height = 512; const g = c.getContext('2d'), l = g.createLinearGradient(0, 0, 0, 512); l.addColorStop(0, '#4b5fb0'); l.addColorStop(0.5, '#8fc7b0'); l.addColorStop(1, '#e09a4a'); g.fillStyle = l; g.fillRect(0, 0, 1024, 512); return c.toDataURL().split(',')[1]; })), 'base64');
await maker.close();
async function open(path, { broken = [], viewport = { width: 1440, height: 900 }, other = resilience } = {}) {
  const ctx = await browser.newContext({ viewport, reducedMotion: 'reduce', timezoneId: 'America/Toronto' });
  await ctx.route('**/raw.githubusercontent.com/**', (r) => (r.request().url().includes('resilience-data/') ? r.fulfill({ json: other, headers: { 'access-control-allow-origin': '*' } }) : r.abort()));
  await ctx.route('**/data/live.json*', (r) => r.fulfill({ json: live }));
  await ctx.route('https://geo.weather.gc.ca/geomet?*', (r) => {
    const q = new URL(r.request().url()).searchParams, headers = { 'access-control-allow-origin': '*' };
    asked.push(Object.fromEntries(q));
    if (broken.includes(q.get('time'))) return r.fulfill({ status: 200, contentType: 'text/xml', headers, body: '<ServiceExceptionReport/>' });
    return r.fulfill({ contentType: 'image/png', headers, body: png });
  });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(start + 5 * 60000));
  page.on('pageerror', (e) => errors.push(`${path}: ${e.message}`));
  await page.goto(new URL(path, base).href, { waitUntil: 'domcontentloaded' });
  await page.locator('#weather-controls').waitFor();
  return { page, ctx };
}
const drawn = (page, text) => page.waitForFunction((x) => document.querySelector('#map').dataset.forecast.includes(x), text);
const shot = async (page, name) => { if (shots) { await page.waitForTimeout(500); await page.screenshot({ path: `${shots}/${name}.png` }); } };
const status = (page) => page.locator('#weather-status').innerText();

try {
  // A forecast map says it is one, with its hour and model run, and asks only for hours on offer.
  let { page, ctx } = await open('?weather=1&weatherMode=map-temp');
  await drawn(page, 'TEST_TEMP');
  assert.match(await status(page), /Forecast, not measured\. Model run: /);
  assert.match(await page.locator('#model-time').innerText(), /this hour/);
  assert.equal(await page.locator('#radar-options').isVisible(), false);
  assert.equal(await page.locator('#model-hour').getAttribute('max'), '48');
  assert.match(await page.locator('#weather-legend img').getAttribute('src'), /GetLegendGraphic.*TEST_TEMP/);
  await page.locator('#model-hour').evaluate((e) => { e.value = '6'; e.dispatchEvent(new Event('input', { bubbles: true })); });
  await drawn(page, String(Date.parse(iso(6))));
  assert.match(await page.locator('#model-time').innerText(), /^Valid .* · in [56] h/);
  // Another map keeps the hour; it can be shared.
  await page.locator('[data-weather-mode=map-wind]').click();
  await drawn(page, `TEST_WIND|${Date.parse(iso(6))}`);
  assert.match(page.url(), /weatherMode=map-wind/);
  const maps = asked.filter((q) => q.request === 'GetMap');
  assert.ok(maps.every((q) => q.time >= iso(0) && q.time <= iso(48) && q.DIM_REFERENCE_TIME === iso(-5)));
  // A map that isn't offered can't be chosen.
  assert.equal(await page.locator('[data-weather-mode=map-snow]').isDisabled(), true);
  // Outages stay on top unless hidden, and warning areas can be added.
  await page.locator('#with-warnings').check();
  assert.match(page.url(), /layers=warnings/);
  await shot(page, 'weather-map');
  // Closer in, a sharper image of what is on screen is asked for.
  const before = asked.length;
  for (let i = 0; i < 5; i++) await page.locator('#map-zoom-in').click();
  await page.waitForTimeout(700);
  assert.ok(asked.slice(before).some((q) => q.request === 'GetMap' && !q.bbox.startsWith('40,-142')), 'a closer image');
  await ctx.close();

  // An image that fails is said, not left blank or replaced by an older one.
  ({ page, ctx } = await open('?weather=1&weatherMode=map-precip', { broken: [iso(0), iso(1)] }));
  await page.waitForFunction(() => /didn’t send this image/.test(document.querySelector('#weather-status').textContent));
  assert.equal(await page.locator('#map').getAttribute('data-forecast'), '');
  await ctx.close();

  // No list of maps at all.
  const none = structuredClone(resilience); delete none.layers.geomet;
  ({ page, ctx } = await open('?weather=1&weatherMode=map-temp', { other: none }));
  await page.waitForFunction(() => /isn’t offered right now/.test(document.querySelector('#weather-status').textContent));
  await ctx.close();

  // Stations: measured now, city forecast later.
  ({ page, ctx } = await open('?weather=1&weatherMode=wind&lang=fr', { viewport: { width: 390, height: 844 } }));
  await page.waitForFunction(() => /Mesuré maintenant/.test(document.querySelector('#weather-time').textContent));
  await page.locator('#weather-hour').evaluate((e) => { e.value = '6'; e.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.match(await page.locator('#weather-time').innerText(), /Prévision locale/);
  await shot(page, 'weather-phone');
  await ctx.close();
  assert.deepEqual(errors, []);
  console.log('Weather checks passed: forecast maps, timeline, sharper images, failed image, nothing offered, stations');
} finally { await browser.close(); }
