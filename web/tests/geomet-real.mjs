// The built site in a real browser with Environment Canada's real images: each forecast map that is
// offered, a later hour, a closer view, and radar. DATA_DIR holds files collected minutes ago.
import { chromium } from 'playwright';
import fs from 'node:fs/promises';

const base = process.env.SMOKE_URL || 'http://127.0.0.1:4173/', dir = process.env.DATA_DIR;
const live = JSON.parse(await fs.readFile(`${dir}/live.json`, 'utf8')), resilience = JSON.parse(await fs.readFile(`${dir}/resilience.json`, 'utf8'));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' }), page = await ctx.newPage();
await ctx.route('**/raw.githubusercontent.com/**', (r) => (r.request().url().includes('resilience-data/') ? r.fulfill({ json: resilience, headers: { 'access-control-allow-origin': '*' } }) : r.abort()));
await ctx.route('**/data/live.json*', (r) => r.fulfill({ json: live }));
// What the service answered whenever it wasn't an image.
page.on('response', async (r) => { if (!r.url().includes('geo.weather.gc.ca')) return; const type = r.headers()['content-type'] ?? ''; if (!type.includes('image/')) { const q = new URL(r.url()).searchParams, body = await r.text().catch(() => ''); console.log(`        ${q.get('request')} ${q.get('layer') ?? q.get('layers')} ${q.get('time') ?? ''}: ${r.status()} ${type}, ${body.length} characters${q.get('request') === 'GetMap' ? `: ${body.replace(/\s+/g, ' ').slice(0, 300)}` : `, times ${(body.match(/<Dimension[^>]*name="time"[^>]*>[^<]*/i) ?? ['none'])[0].slice(-120)}`}`); } });
page.on('requestfailed', (r) => { if (r.url().includes('geo.weather.gc.ca')) console.log(`        request failed: ${r.failure()?.errorText} ${r.url().slice(0, 200)}`); });
page.on('console', (m) => { if (m.type() === 'error') console.log(`        browser: ${m.text().slice(0, 200)}`); });
let bad = 0;
const check = async (name, done) => { const from = Date.now(); try { await done(); console.log(`ok      ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)`); } catch { bad++; console.log(`FAILED  ${name}: ${await page.locator('#weather-status').innerText()}`); } };
const image = (layer) => page.waitForFunction((l) => document.querySelector('#map').dataset.forecast.startsWith(l), layer, { timeout: 45000 });
const legend = () => page.waitForFunction(() => { const i = document.querySelector('#weather-legend img'); return i && i.complete && i.naturalWidth > 20; }, null, { timeout: 30000 });
try {
  await page.goto(new URL('?weather=1', base).href);
  await page.locator('#weather-controls').waitFor();
  for (const { id, layer } of resilience.layers.geomet?.rows ?? []) {
    await page.waitForFunction((x) => !document.querySelector(`[data-weather-mode="map-${x}"]`).disabled, id);
    await page.locator(`[data-weather-mode="map-${id}"]`).click();
    await check(`${id}: image`, () => image(layer));
    await check(`${id}: colour scale`, legend);
  }
  await page.locator('#model-hour').evaluate((e) => { e.value = '24'; e.dispatchEvent(new Event('input', { bubbles: true })); });
  await check('24 hours ahead', async () => { await page.waitForFunction(() => /2[345] h/.test(document.querySelector('#model-time').textContent) && Number(document.querySelector('#map').dataset.forecast.split('|')[1]) > Date.now() + 22 * 3600000, null, { timeout: 45000 }); });
  for (let i = 0; i < 5; i++) await page.locator('#map-zoom-in').click();
  await check('closer view', () => page.waitForFunction(() => { const v = document.querySelector('#map').dataset.forecast; return v && !v.endsWith('-142,40,-52,84'); }, null, { timeout: 45000 }));
  await page.locator('[data-weather-mode=radar]').click();
  await check('radar', () => page.waitForFunction(() => Number(document.querySelector('#map').dataset.radarFrames) >= 2 && document.querySelector('#map').dataset.radarTimestamp, null, { timeout: 90000 }));
} finally { await browser.close(); }
console.log(bad ? `${bad} checks failed` : 'Real images checked');
process.exit(bad ? 1 : 0);
