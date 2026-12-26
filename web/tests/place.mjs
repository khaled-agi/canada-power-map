// The local report, for places in every province and territory, including remote ones. The postal
// areas and the two-node grid are stand-ins; outages, weather, water and roads are published files.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const base = process.env.SMOKE_URL || 'http://127.0.0.1:4173/', shots = process.env.SHOTS;
const dir = process.env.DATA_DIR || new URL('./fixtures/', import.meta.url).pathname;
const read = async (name) => JSON.parse(await fs.readFile(`${dir}/${name}`, 'utf8'));
const live = await read('live.json'), resilience = await read('resilience.json');
for (const l of Object.values(resilience.layers)) if (l.health?.retrieved) { l.health.retrieved = live.updated; if (l.health.observed) l.health.observed = live.updated; delete l.health.error; }
const now = Date.parse(live.updated) + 5 * 60000;
const PLACES = { // code: [lon, lat, province, town, provider or null, can outages be read there]
  M5V: [-79.39, 43.64, 'ON', 'Toronto', /Toronto Hydro/, true], N6A: [-81.25, 42.98, 'ON', 'London', /London Hydro/, false], P0T: [-86.6, 49.7, 'ON', 'Longlac', /Not known/, true],
  V6B: [-123.11, 49.28, 'BC', 'Vancouver', /BC Hydro/, true], V0T: [-126.75, 52.37, 'BC', 'Bella Coola', /BC Hydro/, true], T2P: [-114.07, 51.05, 'AB', 'Calgary', /ENMAX/, true], T8V: [-118.8, 55.17, 'AB', 'Grande Prairie', /ATCO Electric/, false],
  S4P: [-104.61, 50.45, 'SK', 'Regina', /SaskPower/, true], S7K: [-106.66, 52.13, 'SK', 'Saskatoon', /Saskatoon Light/, true], R3C: [-97.14, 49.89, 'MB', 'Winnipeg', /Manitoba Hydro/, true], H2X: [-73.57, 45.51, 'QC', 'Montréal', /Hydro-Québec/, true],
  J0M: [-68.42, 58.1, 'QC', 'Kuujjuaq', /Hydro-Québec/, true], E1C: [-64.78, 46.09, 'NB', 'Moncton', /NB Power/, null], B3H: [-63.58, 44.64, 'NS', 'Halifax', /Nova Scotia Power/, true], C1A: [-63.13, 46.24, 'PE', 'Charlottetown', /Maritime Electric/, true],
  A1C: [-52.71, 47.56, 'NL', "St. John's", /Newfoundland Power/, true], A0P: [-61.69, 56.54, 'NL', 'Nain', /NL Hydro/, true], Y1A: [-135.06, 60.72, 'YT', 'Whitehorse', /ATCO Electric Yukon/, false], X1A: [-114.37, 62.45, 'NT', 'Yellowknife', /Naka Power/, false], X0A: [-68.52, 63.75, 'NU', 'Iqaluit', /Qulliq/, false],
};
const grid = { notice: 'test', fuels: ['hydro'], nodes: [-79400, 43700, -79500, 43800], edges: [], plants: [], fsa: Object.fromEntries(Object.entries(PLACES).map(([c, [lon, lat, p, town]]) => [c, [Math.round(lon * 1000), Math.round(lat * 1000), p, town]])) };
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const errors = [];
async function context(viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.newContext({ viewport, reducedMotion: 'reduce', timezoneId: 'America/Toronto' });
  await ctx.route('**/raw.githubusercontent.com/**', (r) => (r.request().url().includes('resilience-data/') ? r.fulfill({ json: resilience, headers: { 'access-control-allow-origin': '*' } }) : r.abort()));
  await ctx.route('**/data/live.json*', (r) => r.fulfill({ json: live }));
  await ctx.route('**/data/map.json*', async (r) => { const res = await r.fetch(), m = await res.json(); m.grid = 'test.json'; delete m.places; await r.fulfill({ json: m }); });
  await ctx.route('**/data/grid/test.json*', (r) => r.fulfill({ json: grid }));
  return ctx;
}
async function open(ctx, path) {
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(now));
  page.on('pageerror', (e) => errors.push(`${path}: ${e.message}`));
  await page.goto(new URL(path, base).href, { waitUntil: 'domcontentloaded' });
  return page;
}
const text = (page, s) => page.locator(s).innerText();
const km = (a, b) => { const R = Math.PI / 180; return 12742 * Math.asin(Math.sqrt(Math.sin((b[1] - a[1]) * R / 2) ** 2 + Math.cos(a[1] * R) * Math.cos(b[1] * R) * Math.sin((b[0] - a[0]) * R / 2) ** 2)); };
const shot = async (page, name) => { if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: `${shots}/${name}.png` }); } };

try {
  const ctx = await context();
  for (const [code, [lon, lat, province, town, who, readable]] of Object.entries(PLACES)) {
    const page = await open(ctx, `?at=${code}`);
    await page.locator('#near-roads').waitFor();
    const headline = await text(page, '#panel h1'), panel = await text(page, '#panel');
    assert.match(await text(page, '#provider'), who, `${code} provider`);
    // A town whose own utility is connected but missing from this file can't be vouched for either.
    if (code === 'S7K' && !live.sources.some((x) => x.id === 'saskatoon' && x.ok)) { assert.match(headline, /out of date/, headline); assert.match(panel, /can’t read Saskatoon Light/); }
    else if (readable === false) { assert.match(headline, /can’t see outages here/, `${code}: ${headline}`); assert.doesNotMatch(panel, /None listed by the utilities/); }
    else if (readable) {
      // Counted here the long way: listed, not in doubt, within 25 km on the globe (the map's own distances differ by under 3 %).
      const count = (r) => live.outages.filter((o) => !o[10]?.why && !(Date.parse(o[4]) < now - 86400000) && km([lon, lat], o) <= r).length, n = Number((headline.match(/^[\d,]+/) ?? ['0'])[0].replace(',', ''));
      assert.ok(n >= count(24) && n <= count(26), `${code}: ${headline}, expected ${count(24)} to ${count(26)}`);
    }
    if (!['BC', 'QC'].includes(province)) assert.match(await text(page, '#near-roads'), /no road source/, code);
    if (town !== 'Calgary') assert.match(await text(page, '#near-water'), /no source for water interruptions/, code);
    if (['YT', 'NT', 'NU', 'BC'].includes(province)) assert.match(await text(page, '#near-drinking'), /doesn’t cover/, code);
    assert.match(await text(page, '#near-internet'), /Canada as a whole/);
    if (code === 'M5V') { assert.match(await text(page, '#near-help'), /Warming centre/); await shot(page, 'place-toronto'); }
    if (code === 'Y1A') await shot(page, 'place-whitehorse');
    await page.close();
  }
  // Radius, saving several places without an account, and forgetting one.
  let page = await open(ctx, '?at=V6B');
  await page.locator('#near-roads').waitFor();
  const wide = await page.locator('[data-radius="100"]').click().then(() => text(page, '#panel h1'));
  assert.match(wide, /100 km/);
  await page.locator('#keep-place').click();
  assert.match(await text(page, '#keep-place'), /Saved/);
  await page.close();
  page = await open(ctx, '?at=N6A');
  await page.locator('#keep-place').click();
  await page.locator('[data-kwh="2000"]').click();
  assert.equal(await page.locator('[data-kwh="2000"]').getAttribute('aria-pressed'), 'true');
  await page.locator('#back').click();
  await page.locator('.my-place').first().waitFor();
  assert.equal(await page.locator('.my-place').count(), 2);
  assert.match(await text(page, '.my-place >> nth=0'), /London[\s\S]*No outage source covers/);
  assert.match(await text(page, '.my-place >> nth=1'), /Vancouver[\s\S]*100 km/);
  await shot(page, 'home-places');
  await page.locator('[data-forget-place=N6A]').click();
  assert.equal(await page.locator('.my-place').count(), 1);
  // A town by name.
  await page.locator('#home-input').fill('Halifax');
  await page.locator('#home-input').press('Enter');
  await page.locator('#near-roads').waitFor();
  assert.match(await text(page, '#panel .eyebrow'), /B3H[\s\S]*Halifax/i);
  await ctx.close();
  const phone = await context({ width: 390, height: 844 });
  page = await open(phone, '?at=V6B&lang=fr');
  await page.locator('#near-roads').waitFor();
  assert.ok(await page.evaluate(() => document.querySelector('#panel').scrollWidth <= innerWidth));
  await page.evaluate(() => { document.body.dataset.sheet = 'max'; });
  await shot(page, 'place-phone-fr');
  await phone.close();
  assert.deepEqual(errors, []);
  console.log(`Place checks passed: ${Object.keys(PLACES).length} places in 13 provinces and territories, radius, saved places, town search, phone`);
} finally { await browser.close(); }
