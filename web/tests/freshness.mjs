// The browser's freshness rules against the same cases as the pipeline's (pipeline/test_feedkit.py),
// and local times against provinces that stopped changing their clocks.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { build } from 'vite';

globalThis.location = { hostname: 'localhost', pathname: '/' };
const load = async (entry) => {
  const out = await build({ configFile: false, logLevel: 'error', build: { write: false, minify: false, target: 'es2022', lib: { entry: new URL(`../src/${entry}`, import.meta.url).pathname, formats: ['es'] } } });
  const code = (Array.isArray(out) ? out[0] : out).output[0].code;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
};
const { statusOf, worst } = await load('freshness.ts');
const data = JSON.parse(await fs.readFile(new URL('../../pipeline/freshness_cases.json', import.meta.url)));
for (const c of data.cases) assert.equal(statusOf(c.source, c.health, Date.parse(data.now)), c.status, c.name);
assert.equal(worst(['live', 'stale', 'delayed']), 'stale');

const { provinceTime, tally } = await load('live.ts');
const at = new Date('2027-01-05T18:00:00Z');
const local = (p) => { const x = provinceTime(at, p); return x.at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: x.timeZone }); };
assert.deepEqual(['BC', 'AB', 'SK', 'MB', 'ON', 'NS', 'NL'].map(local), ['11:00', '12:00', '12:00', '13:00', '13:00', '14:00', '14:30']);
assert.deepEqual(tally([{ customers: 100, count: 1 }, { customers: 19, count: 1, atMost: true }, { customers: 0, count: 1, unknown: true }, { customers: 40, count: 1, shared: true }, { customers: 700, count: 32 }]), { outages: 35, customers: 819, atMost: 1, unknown: 1 });
// Regional incidents: close in place and time, never across provinces, chained only so far, and a
// utility's regional total stays by itself. Every member keeps its own record.
const { regions, order, passes, NO_FILTER } = await load('regions.ts');
const KM = 1 / 6371, ev = (id, x, hour, customers, more = {}) => ({ id, p: [x * KM, 0], start: hour === null ? '' : `2026-12-26T${String(hour).padStart(2, '0')}:00Z`, end: '', customers, count: 1, province: 'BC', utility: 'U', cause: 'weather', kind: 'outage', ...more });
const groups = regions([ev('a', 0, 10, 500), ev('b', 10, 11, 300), ev('c', 20, 12, 100), ev('d', 40, 12, 90), ev('e', 5, 20, 80), ev('f', 6, 10, 70, { province: 'AB' }), ev('g', 1, null, 60), ev('h', 0, 10, 700, { count: 9 })]);
assert.deepEqual(groups.map((g) => g.members.map((m) => m.id).join('')), ['h', 'abcg', 'd', 'e', 'f']);
assert.deepEqual([groups[1].customers, groups[1].outages, groups[1].cause], [960, 4, 'weather']);
assert.deepEqual(order(groups, 'newest')[0].id, 'e');
assert.equal(order(groups, 'longest').at(-1).id === 'e', true);
const at20 = Date.parse('2026-12-26T21:00Z');
assert.equal(passes(ev('x', 0, null, 5), { ...NO_FILTER, duration: 'short' }, at20), false, 'an outage with no start time can’t be shown to match a duration');
assert.equal(passes(ev('x', 0, 20, 0, { unknown: true }), { ...NO_FILTER, min: 10 }, at20), false);
assert.equal(passes(ev('x', 0, 20, 50), { ...NO_FILTER, min: 10, cause: 'weather', duration: 'short' }, at20), true);

// Published prices against a bill worked out by hand from the same page.
const { TARIFFS, monthly: tariffCost } = await load('tariffs.ts');
const file = JSON.parse(await fs.readFile(new URL('../../pipeline/tariffs.json', import.meta.url)));
assert.ok(TARIFFS.every((x) => x.source.startsWith('https://') && /^\d{4}-\d\d-\d\d$/.test(x.from)), JSON.stringify(file).slice(0, 80));
const qc = TARIFFS.find((x) => x.province === 'QC');
assert.ok(Math.abs(tariffCost(qc, 1000) - (13.85 + 1000 * 0.07065)) < 0.35, `Quebec: ${tariffCost(qc, 1000)}`);
console.log(`Freshness rules: ${data.cases.length} shared cases, local times, totals, regional incidents and tariffs passed`);
