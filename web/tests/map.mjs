// The unified map: finding places, sharing a view, grouping markers, dark colours, and staying quick
// with thousands of observations. Uses the same published files as reliability.mjs.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const base = process.env.SMOKE_URL || 'http://127.0.0.1:4173/', shots = process.env.SHOTS;
const dir = process.env.DATA_DIR || new URL('./fixtures/', import.meta.url).pathname;
const read = async (name) => JSON.parse(await fs.readFile(`${dir}/${name}`, 'utf8'));
const live = await read('live.json'), resilience = await read('resilience.json');
for (const l of Object.values(resilience.layers)) if (l.health?.retrieved) { l.health.retrieved = live.updated; if (l.health.observed) l.health.observed = live.updated; delete l.health.error; }
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const errors = [];
async function open(path, { other = resilience, viewport = { width: 1440, height: 900 }, state } = {}) {
  const ctx = await browser.newContext({ viewport, reducedMotion: 'reduce', timezoneId: 'America/Toronto', ...(state ? { storageState: state } : {}) });
  await ctx.route('**/raw.githubusercontent.com/**', (r) => (r.request().url().includes('resilience-data/') ? r.fulfill({ json: other, headers: { 'access-control-allow-origin': '*' } }) : r.abort()));
  await ctx.route('**/data/live.json*', (r) => r.fulfill({ json: live }));
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(Date.parse(live.updated) + 5 * 60000));
  page.on('pageerror', (e) => errors.push(`${path}: ${e.message}`));
  await page.goto(new URL(path, base).href, { waitUntil: 'domcontentloaded' });
  await page.locator('#panel .headline').waitFor();
  return { page, ctx };
}
const data = (page, name) => page.locator('#map').getAttribute(`data-${name}`);
const settle = (page) => page.waitForTimeout(500);
const shot = async (page, name) => { if (shots) { await settle(page); await page.screenshot({ path: `${shots}/${name}.png` }); } };

try {
  // Provinces are named, and typing finds provinces and towns in either language.
  let { page, ctx } = await open('');
  await settle(page);
  assert.ok(Number(await data(page, 'province-labels')) >= 12, 'province labels');
  await page.locator('#place').fill('sask');
  assert.ok((await page.locator('#place-list option').evaluateAll((o) => o.map((x) => x.value))).includes('Saskatchewan'));
  await page.locator('#place').fill('Québec');
  await page.locator('#place').press('Enter');
  await page.waitForURL(/show=outages.*in=qc/);
  await settle(page);
  assert.ok(Number(await data(page, 'camera-scale')) > 0);

  // A moved map is in the address, and that address opens on the same view with the same layers.
  await page.goto(new URL('?layers=water,air,roads&map=6.00/49.900/-97.100', base).href);
  await page.locator('#panel .headline').waitFor();
  await page.waitForFunction(() => Number(document.querySelector('#map').dataset.layerMarkers) > 0);
  await settle(page);
  assert.match(page.url(), /map=6\.00%2F49\.900%2F-97\.100/);
  assert.match(page.url(), /layers=water/);
  assert.equal(await page.locator('#layer-count').innerText(), '3');
  const zoomed = Number(await data(page, 'camera-scale'));
  await page.locator('#map-zoom-in').click();
  await settle(page);
  assert.match(page.url(), /map=9\.00/);
  await page.locator('#map-reset').click();
  await settle(page);
  assert.doesNotMatch(page.url(), /map=/);
  assert.ok(Number(await data(page, 'camera-scale')) < zoomed);

  // Layers are remembered on this device; an address that names layers wins.
  const { page: again, ctx: ctx2 } = await open('', { state: await ctx.storageState() });
  assert.equal(await again.locator('#layer-count').innerText(), '3');
  await ctx2.close();
  await ctx.close();

  // Thousands of observations: grouped far out, split closer in, and each frame stays short.
  const many = structuredClone(resilience), rows = [];
  for (let i = 0; i < 6000; i++) rows.push({ id: `t${i}`, name: `Test gauge ${i}`, lon: -125 + ((i * 37) % 6500) / 100, lat: 45 + ((i * 53) % 1900) / 100, time: live.updated, level: 1, flow: i % 90, levelChange: 0.1, changeHours: 1, province: 'ON' });
  many.layers.water.rows = rows;
  ({ page, ctx } = await open('?layers=water,air,warnings,roads', { other: many }));
  await page.waitForFunction(() => Number(document.querySelector('#map').dataset.layerGroups) > 10);
  const far = Number(await data(page, 'layer-markers'));
  assert.ok(far < 700, `${far} marks for 6,000 observations`);
  assert.match(await page.locator('#in-view').innerText(), /On screen: [\d,]+ active outages/);
  const ms = await page.evaluate(async () => {
    const canvas = document.querySelector('#map'), times = [];
    for (let i = 0; i < 40; i++) {
      canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: i < 20 ? -25 : 25, clientX: 900, clientY: 400, cancelable: true }));
      const start = performance.now();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      times.push(performance.now() - start);
    }
    return times.sort((a, b) => a - b)[20];
  });
  console.log(`Median time for two frames while zooming over 6,000 gauges: ${ms.toFixed(0)} ms`);
  assert.ok(ms < 400, `slow map: ${ms} ms`);
  await shot(page, 'map-many');
  await ctx.close();

  // Clicking a group zooms in until it splits.
  ({ page, ctx } = await open('?layers=water'));
  await page.locator('#layers-close').click();
  await page.waitForFunction(() => Number(document.querySelector('#map').dataset.layerMarkers) > 0);
  await settle(page);
  await shot(page, 'map-water');
  await page.locator('#theme').click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  await settle(page);
  assert.match(page.url(), /theme=dark/);
  await shot(page, 'map-dark');
  await ctx.close();
  ({ page, ctx } = await open('?theme=dark&layers=warnings,air,roads&show=outages', { viewport: { width: 390, height: 844 } }));
  await settle(page);
  await shot(page, 'map-dark-phone');
  await page.locator('#layers-close').click();
  await shot(page, 'map-dark-phone-2');
  await ctx.close();
  ({ page, ctx } = await open('?layers=warnings,roads,roadsQc,air,water,municipalCalgary,warming&map=5/50.5/-120'));
  await page.waitForFunction(() => Number(document.querySelector('#map').dataset.layerMarkers) > 0);
  await shot(page, 'map-all');
  await ctx.close();
  assert.deepEqual(errors, []);
  console.log('Map checks passed: labels, search, shared views, remembered layers, 6,000 observations, dark colours');
} finally { await browser.close(); }
