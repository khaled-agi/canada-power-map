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
  await check('24 hours ahead', async () => { await page.waitForFunction(() => /24 h/.test(document.querySelector('#model-time').textContent) && document.querySelector('#map').dataset.forecast.includes(String(Date.now()).slice(0, 3)), null, { timeout: 45000 }); });
  for (let i = 0; i < 4; i++) await page.locator('#map-zoom-in').click();
  await check('closer view', () => page.waitForFunction(() => { const v = document.querySelector('#map').dataset.forecast; return v && !v.endsWith('-142,40,-52,84'); }, null, { timeout: 45000 }));
  await page.locator('[data-weather-mode=radar]').click();
  await check('radar', () => page.waitForFunction(() => Number(document.querySelector('#map').dataset.radarFrames) >= 2 && document.querySelector('#map').dataset.radarTimestamp, null, { timeout: 90000 }));
} finally { await browser.close(); }
console.log(bad ? `${bad} checks failed` : 'Real images checked');
process.exit(bad ? 1 : 0);
