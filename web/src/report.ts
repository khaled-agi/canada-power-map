// What is known near one place beyond the power lines: water, roads, internet and help. Each part
// says whether it is local, regional or missing; a place with no source never reads as "all clear".
import { UTILITIES, unconnectedAt, type Utility } from './coverage';
import { layerState, type Layers } from './dashboard';
import { chip, type Lang } from './freshness';

export type Scope = 'local' | 'regional' | 'none';
export interface Spot { lon: number; lat: number; province: string; town: string }
const R = Math.PI / 180;
export const kmBetween = (a: { lon: number; lat: number }, b: { lon: number; lat: number }) =>
  12742 * Math.asin(Math.sqrt(Math.sin((b.lat - a.lat) * R / 2) ** 2 + Math.cos(a.lat * R) * Math.cos(b.lat * R) * Math.sin((b.lon - a.lon) * R / 2) ** 2));
const safe = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

const SCOPE: Record<Scope, [string, string]> = { local: ['Local', 'Local'], regional: ['Regional estimate', 'Estimation régionale'], none: ['Not available here', 'Non disponible ici'] };
export const scopeTag = (s: Scope, lang: Lang) => `<span class="scope scope-${s}">${SCOPE[s][lang === 'fr' ? 1 : 0]}</span>`;

/** Who delivers electricity here: known for the town, or only the province's main supplier. Null
 *  where several utilities share the province and none is known for the town. */
export function provider(town: string, province: string): { utility: Utility; basis: 'town' | 'province' } | null {
  const name = plain(town).replace(/^greater /, '');
  const fits = (u: Utility) => u.towns.some(([t]) => name === plain(t) || name.startsWith(`${plain(t)} `));
  const missing = town ? unconnectedAt(town, province) : null;
  if (missing) return /^(Other|Municipal|About)/.test(missing.utility.name) ? null : { utility: missing.utility, basis: 'town' };
  const known = town ? UTILITIES.find((u) => u.province === province && u.level === 'outages' && fits(u)) : undefined;
  if (known) return { utility: known, basis: 'town' };
  const main = { BC: 'bc-hydro', SK: 'saskpower', MB: 'manitoba-hydro', QC: 'hydro-quebec', NB: 'nb-power', NS: 'ns-power', PE: 'maritime-electric' }[province];
  const utility = main ? UTILITIES.find((u) => u.feed === main) : province === 'NU' ? UTILITIES.find((u) => u.province === 'NU') : undefined;
  return utility ? { utility, basis: 'province' } : null;
}

const ROAD_HELP: Record<string, string> = { BC: 'https://www.drivebc.ca/', AB: 'https://511.alberta.ca/', SK: 'https://www.saskatchewan.ca/highwayhotline', MB: 'https://www.manitoba511.ca/', ON: 'https://511on.ca/', QC: 'https://www.quebec511.info/', NB: 'https://511.gnb.ca/', NS: 'https://511.novascotia.ca/', PE: 'https://511.gov.pe.ca/', NL: 'https://511nl.ca/', YT: 'https://511yukon.ca/', NT: 'https://www.inf.gov.nt.ca/', NU: '' };

/** Water, roads, internet and community help around a place. */
export function surroundings(spot: Spot, layers: Layers | null, tried: boolean, radius: number, lang: Lang): string {
  const t = (en: string, fr: string) => (lang === 'fr' ? fr : en), town = plain(spot.town);
  const usable = (key: string) => layerState(layers, key) !== 'unavailable';
  const near = (key: string) => (usable(key) ? layers![key].rows : []).filter((r) => Number.isFinite(r.lon) && Number.isFinite(r.lat))
    .map((row) => ({ row, km: kmBetween(spot, row as { lon: number; lat: number }) })).filter((x) => x.km <= radius).sort((a, b) => a.km - b.km);
  const dist = (km: number) => `${km < 10 ? km.toLocaleString(lang === 'fr' ? 'fr-CA' : 'en-CA', { maximumFractionDigits: 1 }) : Math.round(km)} km`;
  const section = (id: string, title: string, scope: Scope, body: string, key?: string) => `<section class="near" id="near-${id}"><h2 class="mini-title">${title} ${scopeTag(scope, lang)}</h2>${key && usable(key) ? `<p class="note small">${chip(layerState(layers, key), lang)}</p>` : ''}${body}</section>`;
  const line = (text: string) => `<p class="near-line">${text}</p>`, list = (rows: string[]) => `<ul class="near-list">${rows.map((r) => `<li>${r}</li>`).join('')}</ul>`;
  if (!layers) return `<p class="note small">${tried ? `${chip('unavailable', lang)} ${t('Water, roads and other local information can’t be read right now.', 'L’eau, les routes et les autres renseignements locaux sont illisibles en ce moment.')}` : t('Loading…', 'Chargement…')}</p>`;
  const out: string[] = [];

  // Water service: only two cities publish work on their mains that we can read.
  const city = spot.province === 'ON' && /^(kitchener)/.test(town) ? 'municipal' : spot.province === 'AB' && town.startsWith('calgary') ? 'municipalCalgary' : null;
  if (city) {
    const rows = near(city).slice(0, 4);
    out.push(section('water', t('Water service', 'Service d’eau'), usable(city) ? 'local' : 'none', !usable(city) ? line(t('The city’s records can’t be read right now.', 'Les relevés de la ville sont illisibles en ce moment.'))
      : rows.length ? list(rows.map(({ row, km }) => `${safe(row.name)} · ${safe(row.status)} · ${dist(km)}`)) + `<p class="note small">${t('City work records. They don’t confirm that your water is off.', 'Relevés de travaux de la ville. Ils ne confirment pas une coupure chez vous.')}</p>`
      : line(t(`No water-main work listed within ${radius} km.`, `Aucuns travaux de conduite signalés à moins de ${radius} km.`)), city));
  } else out.push(section('water', t('Water service', 'Service d’eau'), 'none', line(t(`We have no source for water interruptions${spot.town ? ` in ${safe(spot.town)}` : ''}. Check with your municipality.`, `Aucune source sur les interruptions d’eau${spot.town ? ` à ${safe(spot.town)}` : ''}. Consultez votre municipalité.`))));

  // Drinking water: a federal list with names but no coordinates, so only a name can match.
  if (usable('drinking')) {
    const KIND: Record<string, string> = { BWA: t('boil water', 'faire bouillir l’eau'), DNC: t('do not consume', 'ne pas consommer'), DNU: t('do not use', 'ne pas utiliser') };
    const REGION: Record<string, string[]> = { Atlantic: ['NB', 'NS', 'PE', 'NL'], Quebec: ['QC'], Ontario: ['ON'], Manitoba: ['MB'], Saskatchewan: ['SK'], Alberta: ['AB'] };
    const all = layers.drinking.rows, mine = town ? all.filter((r) => [r.name, r.nation].some((n) => plain(String(n ?? '')) === town)) : [], region = all.filter((r) => REGION[r.region]?.includes(spot.province)).length;
    const covers = !['BC', 'YT', 'NT', 'NU'].includes(spot.province);
    out.push(section('drinking', t('Drinking-water advisories', 'Avis sur l’eau potable'), mine.length ? 'local' : covers ? 'regional' : 'none',
      mine.length ? list(mine.map((r) => `<strong>${KIND[r.kind] ?? safe(r.kind)}</strong> · ${safe(r.system)} · ${safe(r.issued)}`))
        : line(covers ? t(`${region} short-term advisories in First Nations communities in this region, none matching this place’s name. Municipal advisories aren’t in this list.`, `${region} avis à court terme dans des communautés des Premières Nations de la région, aucun au nom de ce lieu. Les avis municipaux n’y figurent pas.`)
          : t('The federal list we read doesn’t cover this province or territory. Check with your local health authority.', 'La liste fédérale consultée ne couvre pas cette province ou ce territoire. Consultez votre autorité sanitaire locale.')), 'drinking'));
  }
  const gauge = near('water')[0];
  if (gauge) out.push(section('gauge', t('Nearest river or lake gauge', 'Station hydrométrique la plus proche'), 'local', line(`${safe(gauge.row.name)} · ${dist(gauge.km)}${gauge.row.level != null ? ` · ${gauge.row.level} m` : ''}${gauge.row.levelChange != null ? ` (${gauge.row.levelChange >= 0 ? '+' : ''}${gauge.row.levelChange} m, ${gauge.row.changeHours} h)` : ''}`) + `<p class="note small">${t('A measurement, not a flood warning.', 'Une mesure, pas une alerte d’inondation.')}</p>`, 'water'));

  // Roads: two provinces.
  const roads = spot.province === 'BC' ? 'roads' : spot.province === 'QC' ? 'roadsQc' : null, help = ROAD_HELP[spot.province], link = help ? ` <a href="${help}" target="_blank" rel="noopener">${t('Official road conditions', 'État officiel des routes')} ↗</a>` : '';
  if (roads && usable(roads)) {
    const major = (r: Record<string, any>) => /major|severe/i.test(r.severity ?? ''), rows = near(roads).sort((a, b) => Number(major(b.row)) - Number(major(a.row)) || a.km - b.km);
    const words = (r: Record<string, any>) => { const s = String(r.description || r.name).trim().split(/\n/)[0]; return safe(s.length > 150 ? `${s.slice(0, 148)}…` : s); };
    out.push(section('roads', t('Roads', 'Routes'), 'local', (rows.length ? list(rows.slice(0, 4).map(({ row, km }) => `${major(row) ? `<strong>${t('Major', 'Majeur')}</strong> · ` : ''}${words(row)} · ${dist(km)}`)) + (rows.length > 4 ? `<p class="note small">${t(`and ${rows.length - 4} more`, `et ${rows.length - 4} autres`)}</p>` : '') : line(t(`No events listed within ${radius} km.`, `Aucun événement signalé à moins de ${radius} km.`))) + `<p class="note small">${spot.province === 'QC' ? t('Roadwork on provincial roads only.', 'Travaux sur les routes provinciales seulement.') : t('Provincial highways only.', 'Routes provinciales seulement.')}${link}</p>`, roads));
  } else out.push(section('roads', t('Roads', 'Routes'), 'none', line(t('We have no road source for this area.', 'Aucune source routière pour ce secteur.') + link)));

  // Internet: signals are for the whole country.
  const signals = usable('telecom') ? layers.telecom.rows.length : null;
  out.push(section('internet', t('Internet', 'Internet'), signals === null ? 'none' : 'regional', line(signals === null ? t('Disruption signals can’t be read right now.', 'Les signaux de perturbation sont illisibles en ce moment.')
    : t(`${signals || 'No'} disruption signal${signals === 1 ? '' : 's'} for Canada as a whole in the last day. Nothing is measured for this town: your provider’s status page knows more.`, `${signals || 'Aucun'} ${signals > 1 ? 'signaux' : 'signal'} de perturbation pour l’ensemble du Canada depuis un jour. Rien n’est mesuré pour cette ville : consultez votre fournisseur.`)), 'telecom'));

  // Help: city directories within reach, then the services that exist everywhere.
  const listed = near('warming'), byCity = usable('warming') && town ? layers.warming.rows.filter((r) => !Number.isFinite(r.lon) && town.startsWith(plain(String(r.city ?? '-')))).map((row) => ({ row, km: NaN })) : [];
  const warm = [...listed, ...byCity].slice(0, 5), power = provider(spot.town, spot.province);
  out.push(section('help', t('Help nearby', 'Aide à proximité'), warm.length ? 'local' : 'regional', (warm.length ? list(warm.map(({ row, km }) => `${t('Warming centre', 'Centre de réchauffement')}: ${safe(row.address || row.name)}${Number.isFinite(km) ? ` · ${dist(km)}` : ''}`)) + `<p class="note small">${t('From the city’s directory. Call before going: we can’t confirm they are open.', 'Selon le répertoire de la ville. Appelez avant : nous ne pouvons pas confirmer l’ouverture.')}</p>`
    : line(t('We have no list of warming or community centres for this area.', 'Aucune liste de centres de réchauffement ou communautaires pour ce secteur.')))
    + `<p class="near-line"><a href="https://211.ca/" target="_blank" rel="noopener">${t('Call or text 211 for local services', 'Appelez ou textez le 211 pour les services locaux')} ↗</a>${power?.utility.page ? ` · <a href="${power.utility.page}" target="_blank" rel="noopener">${safe(power.utility.name)} ↗</a>` : ''}</p><p class="note small">${t('In an emergency, call 911 where it is available.', 'En cas d’urgence, composez le 911 là où il est offert.')}</p>`));
  return out.join('');
}

// --- Places kept on this device ------------------------------------------------------------

export interface Kept { at: string; label: string }
const KEY = 'cpm-places', MOST = 8;
export function keptPlaces(): Kept[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((p) => typeof p?.at === 'string' && typeof p?.label === 'string').slice(0, MOST) : [];
  } catch { return []; }
}
function store(list: Kept[]) { try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, MOST))); return true; } catch { return false; } }
export const keepPlace = (p: Kept) => store([p, ...keptPlaces().filter((k) => k.at !== p.at)]);
export const dropPlace = (at: string) => store(keptPlaces().filter((k) => k.at !== at));
