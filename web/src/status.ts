// The public data status page: every source, how current it is, and what went wrong recently.
import '@fontsource/newsreader/400.css';
import './status.css';
import './fresh.css';
import {
  ageText, ALL_STATUSES, chip, dateText, layerHealth, noteTexts, reasonText, REFERENCE, SOURCES, statusMeaning, statusOf, UNSUPPORTED,
  type Health, type Lang, type Source, type Status,
} from './freshness';
import { fetchLive, liveSources } from './live';
import { loadResilience } from './resilience-feed';

const lang: Lang = new URLSearchParams(location.search).get('lang') === 'fr' ? 'fr' : 'en';
const t = (en: string, fr: string) => (lang === 'fr' ? fr : en);
const safe = (text: unknown) => String(text ?? '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const query = lang === 'fr' ? '?lang=fr' : '';
document.documentElement.lang = lang;
document.title = t('Data status · Canada Power Map', 'État des données · Carte de l’électricité au Canada');
document.querySelectorAll<HTMLAnchorElement>('[data-home]').forEach((a) => { a.href = `./${query}`; });
for (const [id, text, href] of [['nav-map', t('Map', 'Carte'), `./${query}`], ['nav-resilience', t('Resilience', 'Résilience'), `./resilience.html${query}`],
  ['nav-about', t('About', 'À propos'), `./about.html${query}`], ['nav-lang', t('Français', 'English'), lang === 'fr' ? '?lang=en' : '?lang=fr']]) {
  const a = document.getElementById(id) as HTMLAnchorElement;
  a.textContent = text; a.href = href;
}

const GROUPS: [string, string, string][] = [
  ['power', t('Power outages', 'Pannes de courant'), t('What each utility’s public outage map lists.', 'Ce que publie la carte des pannes de chaque distributeur.')],
  ['weather', t('Weather, air and fire', 'Météo, air et feux'), ''], ['water', t('Water', 'Eau'), ''],
  ['transport', t('Roads', 'Routes'), ''], ['internet', t('Internet', 'Internet'), ''],
  ['community', t('Community', 'Communauté'), ''], ['history', t('History', 'Histoire'), ''],
];

function every(s: Source): string {
  if (!s.every) return t('Irregular: when there is something to report', 'Irrégulier : lorsqu’il y a quelque chose à signaler');
  const text = s.every >= 1440 ? t('Daily', 'Quotidien') : s.every >= 60 ? t('Hourly', 'Toutes les heures') : t(`Every ${s.every} minutes`, `Toutes les ${s.every} minutes`);
  return s.everyBasis === 'published' ? `${text} ${t('(stated by the source)', '(selon la source)')}` : `${text} ${t('(our assumption: the source doesn’t say)', '(notre hypothèse : la source ne le précise pas)')}`;
}

function sourceRow(s: Source, h: Health | null): string {
  const status = statusOf(s, h), history = h?.history ?? [];
  const failed = history.filter((x) => !x.ok).length;
  const fact = (name: string, value: string) => (value ? `<dt>${name}</dt><dd>${value}</dd>` : '');
  const last = h?.lastFailure;
  const published = h?.published;
  return `<details class="source" data-source="${s.id}" data-status="${status}"><summary>
      <span class="name">${safe(s.label[lang])}<small>${s.provinces.length > 9 ? t('Across Canada', 'Partout au Canada') : s.provinces.join(', ')}</small></span>
      <span class="state">${chip(status, lang)}</span>
      <span class="cell observed"><b>${t('Data from', 'Données du')} </b>${h?.observed ? `${ageText(h.observed, lang)} <small>${dateText(h.observed, lang)}</small>` : h?.retrieved ? `<small>${t('Not dated by the source', 'Non datées par la source')}</small>` : '—'}</span>
      <span class="cell read"><b>${t('Last read', 'Dernière lecture')} </b>${h?.retrieved ? `${ageText(h.retrieved, lang)} <small>${dateText(h.retrieved, lang)}</small>` : t('Never', 'Jamais')}</span>
      <span class="strip" role="img" aria-label="${history.length ? t(`${history.length - failed} of the last ${history.length} reads worked`, `${history.length - failed} des ${history.length} dernières lectures réussies`) : t('No history yet', 'Pas encore d’historique')}">${history.map((x) => `<i${x.ok ? '' : ' class="bad"'}></i>`).join('')}</span>
    </summary><div class="more"><dl>
      ${fact(t('Problem now', 'Problème actuel'), h?.error ? `${reasonText(h.error, lang)}${h.failingSince ? ` · ${t('since', 'depuis')} ${dateText(h.failingSince, lang)} · ${h.failures} ${t('reads in a row', 'lectures de suite')}` : ''}` : h?.frozen ? `${t('The feed has listed exactly the same outages since', 'La source affiche exactement les mêmes pannes depuis')} ${dateText(h.unchangedSince, lang)}` : h?.volume ? t(`${h.volume.rows} records, where ${h.volume.usual} is usual`, `${h.volume.rows} relevés, au lieu d’environ ${h.volume.usual}`) : '')}
      ${fact(t('Last failure', 'Dernier échec'), last?.at && !h?.error ? `${dateText(last.at, lang)} · ${reasonText(last, lang)}` : '')}
      ${fact(t('Remarks', 'Remarques'), [...noteTexts(h, lang), s.note?.[lang]].filter(Boolean).map(safe).join('<br>'))}
      ${fact(t('Records', 'Relevés'), h?.retrieved ? (h.rows ?? 0).toLocaleString(lang === 'fr' ? 'fr-CA' : 'en-CA') + (h.rows ? '' : ` · ${t('none listed, which isn’t proof that nothing is happening', 'aucun signalé, ce qui ne prouve pas que rien ne se passe')}`) : '')}
      ${fact(t('Utility’s own total', 'Total du distributeur'), published?.customers !== undefined ? t(`${published.customers.toLocaleString('en-CA')} customers out`, `${published.customers.toLocaleString('fr-CA')} clients touchés`) : '')}
      ${fact(t('Coverage', 'Couverture'), safe(s.coverage[lang]))}
      ${fact(t('Source updates', 'Mise à jour par la source'), every(s))}
      ${fact(t('Counted as current', 'Considéré à jour'), limits(s))}
      ${fact(t('Publisher', 'Éditeur'), `<a href="${s.page}" target="_blank" rel="noopener">${safe(s.publisher)} ↗</a>`)}
      ${fact(t('Read from', 'Lu à partir de'), safe(s.endpoint))}
      ${fact(t('Licence', 'Licence'), s.licence.url ? `<a href="${s.licence.url}" target="_blank" rel="noopener">${safe(s.licence[lang])}</a>` : safe(s.licence[lang]))}
    </dl></div></details>`;
}
const span = (m: number) => (m < 120 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} ${t('days', 'jours')}`);
function limits(s: Source): string {
  if (s.kind === 'historical') return t('Always historical', 'Toujours historique');
  return t(`Read within ${span(s.read[0])}${s.observed ? `, data under ${span(s.observed[0])} old` : ''}. Out of date after ${span(s.read[1])}${s.observed ? ` or ${span(s.observed[1])}` : ''}.`,
    `Lu depuis moins de ${span(s.read[0])}${s.observed ? `, données de moins de ${span(s.observed[0])}` : ''}. Périmé après ${span(s.read[1])}${s.observed ? ` ou ${span(s.observed[1])}` : ''}.`);
}

let health: Record<string, Health | null> | null = null;
let runs: { power?: string; other?: string } = {};
let trouble: string[] = [];

function render() {
  const main = document.getElementById('main')!;
  const open = new Set([...main.querySelectorAll<HTMLDetailsElement>('details[open]')].map((d) => d.dataset.source));
  const all = Object.values(SOURCES);
  const count = new Map<Status, number>();
  if (health) for (const s of all) { const x = statusOf(s, health[s.id]); count.set(x, (count.get(x) ?? 0) + 1); }
  main.innerHTML = `<h1>${t('Data status', 'État des données')}</h1>
    <p class="lede">${t('What this site can and can’t tell you right now. For each source: when its data was observed, and separately when we last read it.', 'Ce que ce site peut et ne peut pas vous dire en ce moment. Pour chaque source : quand ses données ont été observées et, séparément, quand nous les avons lues.')}</p>
    ${!health ? `<p class="runs" role="status">${t('Reading the status of each source…', 'Lecture de l’état de chaque source…')}</p>` : `
    <div class="counts" id="counts">${ALL_STATUSES.filter((x) => count.get(x)).map((x) => `<span>${chip(x, lang)} ${count.get(x)}</span>`).join('')}</div>
    <p class="runs">${t('Outages last collected:', 'Dernière collecte des pannes :')} ${runs.power ? `${ageText(runs.power, lang)} · ${dateText(runs.power, lang)}` : '—'}<br>${t('Everything else last collected:', 'Dernière collecte des autres sources :')} ${runs.other ? `${ageText(runs.other, lang)} · ${dateText(runs.other, lang)}` : '—'}</p>`}
    ${trouble.map((x) => `<p class="alert" role="alert">${x}</p>`).join('')}
    ${GROUPS.map(([group, title, note]) => `<h2>${title}</h2>${note ? `<p class="runs" style="margin:0">${note}</p>` : ''}
      <div class="head" aria-hidden="true"><span>${t('Source', 'Source')}</span><span>${t('Status', 'État')}</span><span>${t('Data observed', 'Données observées')}</span><span>${t('Last read', 'Dernière lecture')}</span><span style="text-align:right">${t('Recent reads', 'Lectures')}</span></div>
      ${all.filter((s) => s.group === group).map((s) => sourceRow(s, health?.[s.id] ?? null)).join('')}`).join('')}
    <h2>${t('Estimates and records', 'Estimations et archives')}</h2>
    <ul class="plain">${REFERENCE.map((r) => `<li>${chip(r.kind, lang)} <a href="${r.page}" target="_blank" rel="noopener">${safe(r.label[lang])}</a><small>${safe(r.coverage[lang])} · ${safe(r.publisher)} · ${safe(r.licence[lang])}</small></li>`).join('')}
      <li>${t('Radar', 'Radar')} <small>${t('Your browser loads radar images straight from Environment Canada when you open them, so they aren’t tracked here.', 'Votre navigateur charge les images radar directement d’Environnement Canada à l’ouverture; elles ne sont donc pas suivies ici.')}</small></li></ul>
    <h2>${t('Not covered', 'Non couvert')}</h2>
    <p class="runs" style="margin:0">${t('An empty map in these places means we have no source, not that all is well.', 'Une carte vide à ces endroits signifie que nous n’avons aucune source, pas que tout va bien.')}</p>
    <ul class="plain" id="uncovered">${UNSUPPORTED.map((u) => `<li>${chip('none', lang)} ${u.page ? `<a href="${u.page}" target="_blank" rel="noopener">${safe(u.name)}</a>` : safe(u.name)}<small>${u.provinces.length > 9 ? '' : `${u.provinces.join(', ')} · `}${safe(u.reason[lang])}</small></li>`).join('')}</ul>
    <h2>${t('What the labels mean', 'Signification des étiquettes')}</h2>
    <ul class="legend">${ALL_STATUSES.map((x) => `<li>${chip(x, lang)} ${statusMeaning(x, lang)}</li>`).join('')}</ul>
    <footer>${t('This page updates itself every minute. When a source fails, the site keeps its last good data with its real age and never reads the gap as “no problems”. In an emergency, follow local authorities.', 'Cette page se met à jour chaque minute. Quand une source échoue, le site garde ses dernières données valides avec leur âge réel et n’interprète jamais ce vide comme « aucun problème ». En cas d’urgence, suivez les autorités locales.')}</footer>`;
  main.querySelectorAll<HTMLDetailsElement>('details[data-source]').forEach((d) => { d.open = open.has(d.dataset.source); });
}

async function load() {
  const [live, other] = await Promise.allSettled([fetchLive(), loadResilience()]);
  const next: Record<string, Health | null> = { ...health };
  trouble = [];
  if (live.status === 'fulfilled' && live.value) {
    runs.power = live.value.updated;
    for (const s of liveSources(live.value)) next[s.id] = s.health;
  } else trouble.push(t('This page couldn’t load the outage file from GitHub, so utilities below may show older information or none.', 'Cette page n’a pas pu charger le fichier des pannes depuis GitHub : l’état des distributeurs peut être ancien ou absent.'));
  if (other.status === 'fulfilled') {
    runs.other = other.value.updated;
    for (const [key, layer] of Object.entries(other.value.layers)) next[key] = layerHealth(layer);
  } else trouble.push(t('This page couldn’t load the weather, water, road and internet file from GitHub.', 'Cette page n’a pas pu charger le fichier météo, eau, routes et Internet depuis GitHub.'));
  health = next;
  render();
}
render();
void load();
setInterval(() => void load(), 60000);
