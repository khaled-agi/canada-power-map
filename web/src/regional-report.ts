// A report on one province, territory or the whole country that can be shared, printed or copied as
// text. It is built from the same data as the map each time it is opened: a plain link always shows
// the latest reading, and a link with a time shows the recorded moment nearest to it.
import '@fontsource/newsreader/400.css';
import './status.css';
import './fresh.css';
import './report.css';
import { Base, Places, type BaseFile, type City, type PlacesFile } from './base';
import { setClock } from './clock';
import { coverageOf, UTILITIES } from './coverage';
import { alertGroups, layerState, type Layers } from './dashboard';
import { load, loadManifest, type Manifest } from './data';
import { ageText, chip, sourceChip, timesText, type Lang } from './freshness';
import { COUNTING_CHANGED, historyChart, loadShot, loadShots, nearest, readings, shots } from './history';
import { covered, covers, instant, loadLive, provinceStatus, provinceTime, readable, sourceStatus, tally, type GridEvent, type Live } from './live';
import { placeName } from './naming';
import { order, regions, type Region } from './regions';
import { loadResilience } from './resilience-feed';
import { text, type Key } from './strings';

const NAMES: Record<string, [string, string]> = {
  CA: ['Canada', 'Canada'], BC: ['British Columbia', 'Colombie-Britannique'], AB: ['Alberta', 'Alberta'], SK: ['Saskatchewan', 'Saskatchewan'], MB: ['Manitoba', 'Manitoba'], ON: ['Ontario', 'Ontario'], QC: ['Quebec', 'Québec'],
  NB: ['New Brunswick', 'Nouveau-Brunswick'], NS: ['Nova Scotia', 'Nouvelle-Écosse'], PE: ['Prince Edward Island', 'Île-du-Prince-Édouard'], NL: ['Newfoundland and Labrador', 'Terre-Neuve-et-Labrador'],
  YT: ['Yukon', 'Yukon'], NT: ['Northwest Territories', 'Territoires du Nord-Ouest'], NU: ['Nunavut', 'Nunavut'],
};
const FEEDS = 'https://raw.githubusercontent.com/khaled-agi/canada-power-map/live/feeds/';
const params = new URLSearchParams(location.search);
const lang: Lang = params.get('lang') === 'fr' ? 'fr' : 'en', fr = lang === 'fr', locale = fr ? 'fr-CA' : 'en-CA';
const asked = (params.get('region') ?? 'CA').toUpperCase(), code = NAMES[asked] ? asked : 'CA', province = code === 'CA' ? null : code;
const wanted = Date.parse(params.get('t') ?? '');
const t = (en: string, french: string) => (fr ? french : en), s = (key: Key, vars?: Record<string, string>) => text(lang, key, vars);
const safe = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (n: number) => n.toLocaleString(locale), pct = (v: number) => `${Math.round(v * 100)}${fr ? '\u00a0%' : '%'}`;
const nameOf = (c: string) => NAMES[c][fr ? 1 : 0];
/** The same rounding as the map: a sum of ceilings and partial feeds isn't exact. */
const about = (n: number) => (n < 100 ? num(n) : s('approximately', { n: num(n < 1000 ? Math.round(n / 10) * 10 : Math.round(n / 100) * 100) }));
const capital = (x: string) => (x ? x[0].toUpperCase() + x.slice(1) : x);
const address = (changes: Record<string, string | null>, page = './report.html') => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ region: page.includes('report') ? code : null, lang: fr ? 'fr' : null, ...changes })) if (v) p.set(k, v);
  const q = p.toString();
  return q ? `${page}?${q}` : page;
};

document.documentElement.lang = lang;
document.title = `${t('Power report', 'Rapport sur l’électricité')}: ${nameOf(code)} · ${t('Canada Power Map', 'Carte de l’électricité au Canada')}`;
for (const a of document.querySelectorAll<HTMLAnchorElement>('[data-home]')) a.href = address({}, './');
for (const [id, label, href] of [['nav-map', t('Map', 'Carte'), address({}, './')], ['nav-status', t('Data status', 'État des données'), address({}, './status.html')], ['nav-about', t('About', 'À propos'), address({}, './about.html')],
  ['nav-lang', t('Français', 'English'), address({ lang: fr ? null : 'fr', t: params.get('t') })]]) {
  const a = document.getElementById(id) as HTMLAnchorElement;
  a.textContent = label; a.href = href;
}
const main = document.getElementById('main')!;
main.innerHTML = `<h1>${nameOf(code)}</h1><p class="lede">${s('loading')}</p>`;

let manifest: Manifest | null = null, cities: City[] = [], places: Places | null = null, layers: Layers | null = null, layersTried = false, live: Live | null = null, hoursShown = 168, made = Date.now();
const here = (e: { province: string }) => !province || e.province === province;
const place = (e: GridEvent) => { const p = manifest?.provinces.find((x) => x.code === e.province); return placeName(e, places, cities, p, fr); };
function when(stamp: string | number, where: string): string {
  const d = typeof stamp === 'number' ? new Date(stamp) : instant(stamp);
  if (!d) return '';
  const { at, timeZone } = provinceTime(d, where);
  return at.toLocaleString(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone });
}
const stamp = (at: Date) => at.toLocaleString(locale, { dateStyle: 'long', timeStyle: 'short' }) + ` (${Intl.DateTimeFormat(locale, { timeZoneName: 'short' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? ''})`;
const customers = (e: GridEvent) => (e.unknown ? s('customersUnknown') : e.atMost ? s('fewerThan', { n: num(e.customers + 1) }) : s(e.customers === 1 ? 'customer1' : 'customers', { n: num(e.customers) }));

/** Everything the report says, gathered once so the page and the copied text can't disagree. */
function gather(data: Live) {
  const active = data.outages.filter(here), sum = tally(active), known = province ? covered(data, province) : readable(provinceStatus(data)), cover = coverageOf(data, province ?? undefined);
  const groups = order(regions(active), 'largest'), causes = new Map<string, { outages: number; customers: number }>();
  for (const e of active) if (!e.shared) { const c = causes.get(e.cause || 'unknown') ?? { outages: 0, customers: 0 }; c.outages += e.count; c.customers += e.unknown ? 0 : e.customers; causes.set(e.cause || 'unknown', c); }
  const now = data.recorded?.getTime() ?? Date.now(), week = now + 7 * 86400000;
  const planned = data.planned.filter((e) => here(e) && (Date.parse(e.start) || 0) < week && !(Date.parse(e.end) < now)).sort((a, b) => (a.start || '9').localeCompare(b.start || '9'));
  const sources = data.sources.filter((x) => here(x));
  const missing = UTILITIES.filter((u) => here(u) && u.level !== 'outages').sort((a, b) => (b.customers ?? 0) - (a.customers ?? 0));
  const down = sources.filter((x) => covers(x) && !readable(sourceStatus(x)));
  const doubt = data.unconfirmed.filter((e) => here(e) && e.why !== 'missing').length;
  // The same alert at different colour levels reads as one line here.
  const levels = data.recorded ? null : alertGroups(layers, fr)?.filter((a) => !province || a.province === province) ?? null;
  const alerts = levels && [...levels.reduce((m, a) => { const k = `${a.name}|${a.province}`, old = m.get(k); return m.set(k, old ? { ...old, areas: old.areas + a.areas } : a); }, new Map<string, (typeof levels)[number]>()).values()];
  return { active, sum, known, cover, groups, causes: [...causes].sort((a, b) => b[1].customers - a[1].customers || b[1].outages - a[1].outages), planned, sources, missing, down, doubt, alerts };
}
type Facts = ReturnType<typeof gather>;

function opening(f: Facts): string {
  const status = provinceStatus(live!, province ?? undefined);
  if (!f.known) return status === 'none' ? t('No source of current outages covers this area, so the number without power is unknown.', 'Aucune source de pannes actuelles ne couvre ce territoire : le nombre de clients sans électricité est inconnu.')
    : t('The outage data for this area can’t be read now, so the number without power is unknown.', 'Les données de pannes de ce territoire sont illisibles en ce moment : le nombre de clients sans électricité est inconnu.');
  if (!f.sum.outages) return t('No active outages are listed by the utilities we can read.', 'Aucune panne active n’est signalée par les distributeurs que nous pouvons lire.');
  if (f.sum.unknown === f.sum.outages) return t(`${num(f.sum.outages)} active outages are listed. The utilities don’t say how many customers they affect.`, `${num(f.sum.outages)} pannes actives sont signalées. Les distributeurs n’indiquent pas le nombre de clients touchés.`);
  const n = capital(about(f.sum.customers));
  return fr ? `${n} clients signalés sans électricité, dans ${num(f.sum.outages)} ${f.sum.outages === 1 ? 'panne active' : 'pannes actives'}.` : `${n} ${f.sum.customers === 1 ? 'customer' : 'customers'} reported without power, in ${num(f.sum.outages)} active ${f.sum.outages === 1 ? 'outage' : 'outages'}.`;
}
const reach = (f: Facts) => !f.known ? '' : t(`The utilities read serve ${pct(f.cover.known ? f.cover.readable / f.cover.known : 0)} of customers here. Outages elsewhere aren’t counted.`, `Les distributeurs lus desservent ${pct(f.cover.known ? f.cover.readable / f.cover.known : 0)} des clients de ce territoire. Les autres pannes ne sont pas comptées.`);

/** Against the recorded reading closest to a day before, only when both count the same utilities. */
function dayChange(f: Facts): string {
  const at = live!.recorded?.getTime() ?? live!.updated.getTime(), rows = readings(province, 24 * 90, at);
  if (!f.known || !rows.length) return '';
  const last = rows[rows.length - 1], before = rows.filter((r) => Math.abs(at - r.at - 86400000) < 1.6 * 3600000).sort((a, b) => Math.abs(at - a.at - 86400000) - Math.abs(at - b.at - 86400000))[0];
  if (!before || before.set !== last.set || at - last.at > 3 * 3600000) return t('No comparison with yesterday: the recorded totals count different utilities or were counted another way.', 'Aucune comparaison avec hier : les totaux enregistrés ne comptent pas les mêmes distributeurs ou suivent une autre méthode.');
  const d = f.sum.customers - before.value;
  return capital(d ? s(d > 0 ? 'changeMore' : 'changeFewer', { n: num(Math.abs(d)), when: s('agoDay') }) : s('changeSame', { when: s('agoDay') })) + '.';
}

const eta = (e: GridEvent) => { const due = instant(e.end); return !due ? s('noEta') : s(due.getTime() < (live!.recorded?.getTime() ?? Date.now()) ? 'etaPassed' : 'eta', { time: when(e.end, e.province) }); };
const title = (g: Region) => (g.members.length > 1 && !/^(near|près de) /.test(place(g.members[0])) ? t(`${capital(place(g.members[0]))} area`, `Région : ${place(g.members[0])}`) : capital(place(g.members[0]))) + (province ? '' : `, ${g.province}`);
const size = (g: Region) => (g.unknown === g.outages ? s('customersUnknown') : `${num(g.customers)} ${t(g.customers === 1 ? 'customer' : 'customers', g.customers === 1 ? 'client' : 'clients')}`);
const facts = (g: Region) => [g.outages > 1 ? s('regionOutages', { n: num(g.outages) }) : '', g.first === null ? '' : `${t('since', 'depuis le')} ${when(g.first, g.province)}`, g.cause ? s(`cause_${g.cause}` as Key) : '', g.members.length === 1 ? eta(g.members[0]) : '', g.utilities.join(', ')].filter(Boolean).join(' · ');
const MOST = 12;

function incidents(f: Facts): string {
  if (!f.known) return '';
  if (!f.groups.length) return '';
  const row = (g: Region) => `<li><details><summary><span>${safe(title(g))}<small>${safe(facts(g))}</small></span><b>${size(g)}</b></summary><ul>${g.members.map((e) => `<li>${safe(capital(place(e)))} · ${customers(e)} · ${e.start ? `${t('since', 'depuis le')} ${when(e.start, e.province)} · ` : ''}${eta(e)} · ${safe(e.utility)}</li>`).join('')}</ul></details></li>`;
  return `<section id="incidents"><h2>${t('Largest regional incidents', 'Principaux incidents régionaux')}</h2><p class="muted">${s('methodRegions')}</p><ul class="incidents">${f.groups.slice(0, MOST).map(row).join('')}</ul>
    ${f.groups.length > MOST ? `<p class="muted">${t(`${num(f.groups.length - MOST)} smaller ones are on the map.`, `${num(f.groups.length - MOST)} plus petits figurent sur la carte.`)}</p>` : ''}</section>`;
}
function provinces(): string {
  if (province) return '';
  const rows = Object.keys(NAMES).filter((c) => c !== 'CA').map((c) => ({ c, known: covered(live!, c), sum: tally(live!.outages.filter((e) => e.province === c)), cover: coverageOf(live!, c), status: provinceStatus(live!, c) }))
    .sort((a, b) => Number(b.known) - Number(a.known) || b.sum.customers - a.sum.customers || a.c.localeCompare(b.c));
  return `<section id="provinces"><h2>${t('By province and territory', 'Par province et territoire')}</h2><table><thead><tr><th>${t('Province', 'Province')}</th><th>${t('Customers', 'Clients')}</th><th>${t('Outages', 'Pannes')}</th><th>${t('Share of customers covered', 'Part des clients couverts')}</th></tr></thead><tbody>${rows.map((r) => `<tr><td><a href="${address({ region: r.c, t: params.get('t') })}">${nameOf(r.c)}</a></td>${
    r.known ? `<td>${r.sum.unknown && r.sum.unknown === r.sum.outages ? s('customersUnknown') : num(r.sum.customers)}</td><td>${num(r.sum.outages)}</td>` : `<td colspan="2">${r.status === 'none' ? t('No source of current outages', 'Aucune source de pannes actuelles') : t('Can’t be read now', 'Illisible en ce moment')}</td>`}<td>${pct(r.cover.known ? r.cover.readable / r.cover.known : 0)}</td></tr>`).join('')}</tbody></table></section>`;
}
function history(): string {
  const at = live!.recorded?.getTime() ?? Date.now(), rows = readings(province, hoursShown, at);
  const day = (x: number) => new Date(x).toLocaleString(locale, hoursShown <= 24 ? { hour: 'numeric' } : { month: 'short', day: 'numeric' });
  const chart = historyChart(rows, hoursShown, at, null, t('Customers without power over time', 'Clients sans électricité au fil du temps'), day, num);
  return `<section id="history"><h2>${t('Recorded history', 'Historique enregistré')}</h2><div class="pills">${[[24, t('24 hours', '24 heures')], [168, t('7 days', '7 jours')], [2160, t('All', 'Tout')]].map(([h, label]) => `<button type="button" data-hours="${h}" aria-pressed="${hoursShown === h}">${label}</button>`).join('')}</div>
    ${chart || `<p class="muted">${shots().length ? t('Too few recorded readings for this place to draw a history.', 'Trop peu de relevés enregistrés pour ce territoire.') : `${chip('unavailable', lang)} ${s('historyFailed')}`}</p>`}<p class="muted" id="history-text">${chart ? t('Each dot is one recorded reading. Dots are joined only when they count the same utilities the same way. The dashed line marks a change in counting on December 26, 2026.', 'Chaque point est un relevé enregistré. Les points ne sont reliés que s’ils comptent les mêmes distributeurs de la même façon. La ligne pointillée marque un changement de méthode, le 26 décembre 2026.') : ''}</p></section>`;
}

function draw() {
  if (!live) return;
  const f = gather(live), then = live.recorded, status = provinceStatus(live, province ?? undefined), list = shots(), last = list[list.length - 1];
  const fix = then ? then.toISOString() : last && Date.now() - Date.parse(last.time) < 7 * 3600000 ? last.time : '';
  const open = new Set([...main.querySelectorAll('details[open] > summary span')].map((x) => x.firstChild?.textContent));
  main.innerHTML = `<p class="kicker">${chip(status, lang)} · ${then ? t(`Recorded ${stamp(then)}`, `Enregistré le ${stamp(then)}`) : t(`Outages read ${ageText(live.updated, lang)} ago`, `Pannes lues il y a ${ageText(live.updated, lang)}`)}</p>
    <h1>${nameOf(code)}</h1><p class="answer" id="answer">${opening(f)}</p>
    <p class="lede">${reach(f)} ${f.cover.level === 'partial' ? t('The real number may be higher.', 'Le nombre réel peut être plus élevé.') : ''} ${dayChange(f)}</p>
    ${then ? `<p class="alert">${t('This is a recorded moment, not the current situation.', 'Ce moment est enregistré : il ne décrit pas la situation actuelle.')} <a href="${address({})}">${t('See the latest report', 'Voir le rapport le plus récent')}</a></p>` : ''}
    ${then && then.getTime() < COUNTING_CHANGED ? `<p class="alert">${s('oldCounting')}</p>` : ''}
    <div class="pills no-print"><label class="pick">${t('Region', 'Région')} <select id="region">${Object.keys(NAMES).map((c) => `<option value="${c}"${c === code ? ' selected' : ''}>${nameOf(c)}</option>`).join('')}</select></label>
      <button type="button" data-copy="link">${t('Copy link', 'Copier le lien')}</button>${fix && !then ? `<button type="button" data-copy="fixed" title="${t('Opens the reading recorded at', 'Ouvre le relevé enregistré le')} ${stamp(new Date(fix))}">${t('Copy link to this moment', 'Copier le lien vers ce moment')}</button>` : ''}
      <button type="button" data-copy="text">${t('Copy as text', 'Copier en texte')}</button><button type="button" id="print">${t('Print or save as PDF', 'Imprimer ou enregistrer en PDF')}</button>
      <a href="${address({ show: 'outages', in: province?.toLowerCase() ?? null, ...(then ? { mode: 'historical', t: then.toISOString() } : {}) }, './')}">${t('Open on the map', 'Ouvrir sur la carte')}</a>${province ? `<a href="${FEEDS}${province}.xml">${t('Follow in a feed reader', 'Suivre dans un lecteur de flux')}</a>` : ''}<span id="copied" role="status"></span></div>
    ${incidents(f)}${provinces()}${history()}
    ${f.known && f.causes.length ? `<section id="causes"><h2>${t('Causes given by utilities', 'Causes indiquées par les distributeurs')}</h2><table><thead><tr><th>${t('Cause', 'Cause')}</th><th>${t('Customers', 'Clients')}</th><th>${t('Outages', 'Pannes')}</th></tr></thead><tbody>${f.causes.map(([c, n]) => `<tr><td>${capital(s(`cause_${c}` as Key))}</td><td>${num(n.customers)}</td><td>${num(n.outages)}</td></tr>`).join('')}</tbody></table></section>` : ''}
    ${then ? '' : `<section id="warnings"><h2>${t('Weather alerts in effect', 'Alertes météo en vigueur')}</h2>${!layersTried ? `<p class="muted">${s('loading')}</p>` : f.alerts === null ? `<p>${chip(layerState(layers, 'warnings'), lang)} ${t('Environment Canada’s alerts can’t be read now. That doesn’t mean there are none.', 'Les alertes d’Environnement Canada sont illisibles en ce moment. Cela ne veut pas dire qu’il n’y en a pas.')}</p>`
      : f.alerts.length ? `<ul class="plain">${f.alerts.slice(0, 12).map((a) => `<li>${safe(capital(a.name))}${province ? '' : `, ${safe(a.province)}`}<small>${t(`${num(a.areas)} forecast ${a.areas === 1 ? 'area' : 'areas'}`, `${num(a.areas)} ${a.areas === 1 ? 'région de prévision' : 'régions de prévision'}`)}</small></li>`).join('')}</ul>` : `<p>${t('None listed by Environment Canada.', 'Aucune selon Environnement Canada.')}</p>`}<p class="muted"><a href="https://weather.gc.ca/warnings/index_${fr ? 'f' : 'e'}.html">${t('Official alerts', 'Alertes officielles')}</a></p></section>
    <section id="planned"><h2>${t('Planned interruptions, next 7 days', 'Interruptions planifiées, 7 prochains jours')}</h2>${f.planned.length ? `<ul class="plain">${f.planned.slice(0, 8).map((e) => `<li>${safe(capital(place(e)))}${province ? '' : `, ${e.province}`} · ${customers(e)}<small>${when(e.start, e.province)}${e.end ? ` – ${when(e.end, e.province)}` : ''} · ${safe(e.utility)}</small></li>`).join('')}</ul>${f.planned.length > 8 ? `<p class="muted">${t(`${num(f.planned.length - 8)} more on the map.`, `${num(f.planned.length - 8)} de plus sur la carte.`)}</p>` : ''}` : `<p class="muted">${t('None published by the utilities read. Several don’t publish planned work.', 'Aucune publiée par les distributeurs lus. Plusieurs ne publient pas leurs travaux.')}</p>`}</section>`}
    <section id="gaps"><h2>${t('What this report can’t see', 'Ce que ce rapport ne voit pas')}</h2><ul class="plain">${f.down.map((x) => `<li>${chip(sourceStatus(x), lang)} ${safe(x.name)}<small>${t('Connected, but its data can’t be relied on for this moment. Its outages aren’t counted.', 'Relié, mais ses données ne sont pas fiables pour ce moment. Ses pannes ne sont pas comptées.')}</small></li>`).join('')}
      ${f.missing.map((u) => `<li>${safe(u.name)}${province ? '' : `, ${u.province}`}<small>${u.customers ? t(`About ${num(u.customers)} customers. Outages aren’t connected.`, `Environ ${num(u.customers)} clients. Pannes non reliées.`) : t('Size unknown. Outages aren’t connected.', 'Taille inconnue. Pannes non reliées.')}${u.page ? ` <a href="${safe(u.page)}">${t('Its site', 'Son site')}</a>` : ''}</small></li>`).join('')}
      ${f.doubt ? `<li>${t(`${num(f.doubt)} outages we can’t vouch for`, `${num(f.doubt)} pannes non confirmées`)}<small>${s('methodUnconfirmed')}</small></li>` : ''}${!f.down.length && !f.missing.length && !f.doubt ? `<li>${t('Every known utility here is being read.', 'Tous les distributeurs connus du territoire sont lus.')}</li>` : ''}</ul></section>
    <section id="sources"><h2>${t('Sources', 'Sources')}</h2><ul class="plain">${f.sources.map((x) => `<li>${x.map ? `<a href="${safe(x.map)}">${safe(x.name)}</a>` : safe(x.name)} ${then ? chip(sourceStatus(x), lang) : sourceChip(sourceStatus(x), x.health, lang)}<small>${then ? '' : timesText(x.health, lang)}</small></li>`).join('') || `<li>${t('No outage source for this area.', 'Aucune source de pannes pour ce territoire.')}</li>`}</ul>
      <footer>${t('Independent report made automatically from public utility and Environment Canada data. Not an emergency warning service. A customer is one connection, not one person. Restoration times are the utilities’ estimates. A utility that stops listing an outage has probably restored it, but we don’t confirm it.', 'Rapport indépendant produit automatiquement à partir de données publiques des distributeurs et d’Environnement Canada. Ce n’est pas un service d’alerte. Un client est un branchement, pas une personne. Les heures de rétablissement sont des estimations des distributeurs.')} ${t('Page opened', 'Page ouverte le')} ${stamp(new Date(made))}. <a href="https://khaled-agi.github.io/canada-power-map/">khaled-agi.github.io/canada-power-map</a></footer></section>`;
  for (const d of main.querySelectorAll('details')) if (open.has(d.querySelector('summary span')?.firstChild?.textContent ?? null)) d.open = true;
  current = { f, fix };
}
let current: { f: Facts; fix: string } | null = null;

const absolute = (x: string) => new URL(x, location.href).href;
function asText({ f }: { f: Facts }): string {
  const then = live!.recorded, lines = [`${nameOf(code)}: ${t('power report', 'rapport sur l’électricité')}, ${stamp(then ?? live!.updated)}${then ? t(' (recorded, not current)', ' (enregistré, non actuel)') : ''}`, '', opening(f), reach(f), dayChange(f)];
  if (f.known && f.groups.length) lines.push('', t('Largest regional incidents:', 'Principaux incidents régionaux :'), ...f.groups.slice(0, 5).map((g) => `- ${title(g)}: ${size(g)}. ${facts(g)}`));
  if (f.alerts?.length) lines.push('', t('Weather alerts:', 'Alertes météo :'), ...f.alerts.slice(0, 5).map((a) => `- ${capital(a.name)}${province ? '' : `, ${a.province}`}`));
  const gaps = [...f.down.map((x) => x.name), ...f.missing.map((u) => u.name)];
  if (gaps.length) lines.push('', `${t('Not counted', 'Non comptés')}: ${gaps.slice(0, 6).join(', ')}${gaps.length > 6 ? '…' : ''}.`);
  lines.push('', t('Restoration times are the utilities’ estimates. Not an emergency warning service.', 'Les heures de rétablissement sont des estimations des distributeurs. Ce n’est pas un service d’alerte.'), absolute(address({ t: then ? then.toISOString() : null })));
  return lines.filter((x, i, all) => x || all[i - 1]).join('\n');
}
main.addEventListener('click', async (e) => {
  const el = e.target as HTMLElement, hours = el.closest<HTMLElement>('[data-hours]'), copy = el.closest<HTMLElement>('[data-copy]');
  if (hours) { hoursShown = Number(hours.dataset.hours); draw(); main.querySelector<HTMLElement>(`[data-hours="${hoursShown}"]`)?.focus(); }
  if (el.closest('#print')) window.print();
  if (!copy || !current) return;
  const what = copy.dataset.copy, value = what === 'text' ? asText(current) : absolute(address({ t: what === 'fixed' ? current.fix : live!.recorded?.toISOString() ?? null }));
  const said = document.getElementById('copied')!;
  try { await navigator.clipboard.writeText(value); said.textContent = t('Copied', 'Copié'); }
  catch { said.innerHTML = `<textarea readonly rows="3" aria-label="${t('Copy this', 'À copier')}">${safe(value)}</textarea>`; said.querySelector('textarea')!.select(); }
});
main.addEventListener('change', (e) => { const el = e.target as HTMLSelectElement; if (el.id === 'region') location.href = address({ region: el.value, t: params.get('t') }); });
window.addEventListener('beforeprint', () => { for (const d of main.querySelectorAll('details')) d.open = true; });

async function start() {
  const history = loadShots().catch(() => []);
  if (Number.isFinite(wanted)) {
    const list = await history;
    try {
      if (!list.length) throw Error('no history');
      const shot = list[nearest(wanted)];
      // Nothing was recorded near the time asked for: say so rather than show another day.
      if (Math.abs(Date.parse(shot.time) - wanted) > 12 * 3600000) throw Error('not recorded');
      live = await loadShot(shot);
      setClock(live.recorded!.getTime());
    } catch {
      main.innerHTML = `<h1>${nameOf(code)}</h1><p class="answer">${t('This moment wasn’t recorded, or the archive can’t be read now.', 'Ce moment n’a pas été enregistré, ou les archives sont illisibles en ce moment.')}</p><p class="lede"><a href="${address({})}">${t('See the latest report', 'Voir le rapport le plus récent')}</a></p>`;
      return;
    }
  } else live = await loadLive();
  if (!live) {
    main.innerHTML = `<p class="kicker">${chip('unavailable', lang)}</p><h1>${nameOf(code)}</h1><p class="answer">${s('outagesUnavailable')}</p><p class="lede">${t('This doesn’t mean there are no outages.', 'Cela ne veut pas dire qu’il n’y a aucune panne.')} <a href="${address({}, './status.html')}">${t('Data status', 'État des données')}</a></p>`;
    return;
  }
  draw();
  void history.then(draw);
  void loadManifest().then(async (m) => {
    manifest = m;
    await Promise.all([m.base ? load<BaseFile>(`base/${m.base}`).then((x) => { cities = new Base(x).cities; }) : null, m.places ? load<PlacesFile>(`base/${m.places}`).then((x) => { places = new Places(x); }) : null].map((p) => p?.catch(() => {})));
    draw();
  }).catch(() => {});
  if (!live.recorded) {
    void loadResilience().then((d) => { layers = d.layers as Layers; }).catch(() => {}).then(() => { layersTried = true; draw(); });
    setInterval(() => { if (!document.hidden) void loadLive().then((x) => { if (x && x.updated.getTime() !== live!.updated.getTime()) { live = x; made = Date.now(); draw(); } }); }, 5 * 60000);
  }
}
void start();
