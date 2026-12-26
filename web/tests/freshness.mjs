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
assert.deepEqual(tally([{ customers: 100 }, { customers: 19, atMost: true }, { customers: 0, unknown: true }, { customers: 40, shared: true }]), { outages: 3, customers: 119, atMost: 1, unknown: 1 });
console.log(`Freshness rules: ${data.cases.length} shared cases, local times and totals passed`);
