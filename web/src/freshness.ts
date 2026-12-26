// How current each source is, worked out the same way on every page and map layer.
// The rules repeat status_of in pipeline/feedkit.py; pipeline/freshness_cases.json tests both.
import catalogue from '../../pipeline/catalogue.json';
import { clock } from './clock';

export type Status = 'live' | 'delayed' | 'stale' | 'historical' | 'estimated' | 'unavailable' | 'none';
export type Lang = 'en' | 'fr';
type Text = Record<Lang, string>;

export interface Source {
  id: string; label: Text; publisher: string; group: string; kind: string; provinces: string[]; coverage: Text;
  page: string; endpoint: string; every: number | null; everyBasis: string; read: number[]; observed?: number[];
  licence: Text & { url?: string }; note?: Text; scope?: string; floor?: number; volume?: string;
}
export interface Failure { kind: string; message: string; at?: string }
export interface Health {
  attempted?: string;
  /** When this project last read the source successfully. */
  retrieved?: string;
  /** The newest time the source gives for its own data; empty when it gives none. */
  observed?: string;
  rows?: number; failures?: number; failingSince?: string; error?: Failure; lastFailure?: Failure; notes?: string[];
  frozen?: boolean; unchangedSince?: string; volume?: { kind: string; usual: number; rows: number };
  history?: { at: string; ok: boolean; rows: number | null; error?: string }[];
  published?: { customers?: number; outages?: number; served?: number };
}

export const SOURCES = Object.fromEntries((catalogue.sources as unknown as Source[]).map((s) => [s.id, s])) as Record<string, Source>;
export const REFERENCE = catalogue.reference as unknown as (Pick<Source, 'id' | 'label' | 'publisher' | 'page' | 'coverage' | 'licence'> & { kind: Status })[];
export const UNSUPPORTED = catalogue.unsupported as unknown as { name: string; group: string; provinces: string[]; reason: Text; page: string }[];

const ORDER: Status[] = ['live', 'delayed', 'stale', 'unavailable'];
const time = (text?: string) => { const t = Date.parse(text ?? ''); return Number.isFinite(t) ? t : null; };

export function statusOf(source: Pick<Source, 'kind' | 'read' | 'observed'>, health: Health | null | undefined, now = clock()): Status {
  const read = time(health?.retrieved);
  if (!health || read === null) return 'unavailable';
  if (source.kind === 'historical' || source.kind === 'estimated') return source.kind;
  const band = (at: number, limits: number[]): Status => {
    const minutes = (now - at) / 60000;
    return minutes <= limits[0] ? 'live' : minutes <= limits[1] ? 'delayed' : 'stale';
  };
  const found = [band(read, source.read)];
  const observed = time(health.observed);
  if (source.observed && observed !== null) found.push(band(observed, source.observed));
  if (health.frozen) found.push('stale');
  if (health.notes?.includes('no-heartbeat')) found.push('delayed');
  if (health.error) found.push('delayed');
  return found.sort((a, b) => ORDER.indexOf(b) - ORDER.indexOf(a))[0];
}

/** The worst status in a set: a total is only as current as its oldest part. */
export const worst = (list: Status[]): Status => ORDER.slice().reverse().find((s) => list.includes(s)) ?? 'unavailable';

/** Health for a resilience layer, including files published before health records existed. */
export function layerHealth(layer: { ok?: boolean; retained?: boolean; updated?: string; health?: Health } | null | undefined): Health | null {
  if (!layer) return null;
  if (layer.health) return layer.health;
  if (!layer.ok && !layer.retained) return null;
  return { retrieved: layer.updated, ...(layer.ok ? {} : { error: { kind: 'error', message: '' } }) };
}

const LABEL: Record<Status, Text> = {
  live: { en: 'Current', fr: 'À jour' }, delayed: { en: 'Delayed', fr: 'En retard' }, stale: { en: 'Out of date', fr: 'Périmé' },
  historical: { en: 'Historical', fr: 'Historique' }, estimated: { en: 'Estimated', fr: 'Estimé' },
  unavailable: { en: 'Unavailable', fr: 'Indisponible' }, none: { en: 'No coverage', fr: 'Non couvert' },
};
const MEANING: Record<Status, Text> = {
  live: { en: 'Read and observed within this source’s normal interval.', fr: 'Lu et observé dans l’intervalle normal de cette source.' },
  delayed: { en: 'Later than normal, or the newest read failed. Still usable with care.', fr: 'Plus tard que la normale, ou dernière lecture échouée. À utiliser avec prudence.' },
  stale: { en: 'Too old to describe conditions now. Shown as last known.', fr: 'Trop ancien pour décrire la situation actuelle. Affiché comme dernière valeur connue.' },
  historical: { en: 'A record of the past, not current conditions.', fr: 'Un relevé du passé, pas la situation actuelle.' },
  estimated: { en: 'Calculated from other data, not measured.', fr: 'Calculé à partir d’autres données, non mesuré.' },
  unavailable: { en: 'Never read successfully, or nothing kept.', fr: 'Jamais lu avec succès, ou rien de conservé.' },
  none: { en: 'No source connected here. This says nothing about conditions.', fr: 'Aucune source reliée ici. Cela ne dit rien de la situation.' },
};
export const statusLabel = (s: Status, lang: Lang) => LABEL[s][lang];
export const statusMeaning = (s: Status, lang: Lang) => MEANING[s][lang];
export const ALL_STATUSES: Status[] = ['live', 'delayed', 'stale', 'historical', 'estimated', 'unavailable', 'none'];

/** Read recently, but the source never says when its data is from: that isn't the same as current. */
export const undated = (s: Status, h: Health | null | undefined) => s === 'live' && Boolean(h?.retrieved) && !h?.observed;
const UNDATED: Text = { en: 'Retrieved recently: observation age unknown', fr: 'Lu récemment : âge des données inconnu' };
/** The mark for one source, which says when its data can't be dated. */
export const sourceChip = (s: Status, h: Health | null | undefined, lang: Lang) => undated(s, h)
  ? `<span class="fresh fresh-undated" title="${(lang === 'fr' ? 'La source ne date pas ses données.' : 'The source doesn’t date its data.')}"><i aria-hidden="true"></i>${UNDATED[lang]}</span>` : chip(s, lang);
/** A small labelled mark. Shape and words carry the meaning, not colour alone. */
export const chip = (s: Status, lang: Lang, text = statusLabel(s, lang)) =>
  `<span class="fresh fresh-${s}" title="${MEANING[s][lang].replace(/"/g, '&quot;')}"><i aria-hidden="true"></i>${text}</span>`;
export function chipNode(s: Status, lang: Lang, text?: string): HTMLElement {
  const box = document.createElement('span');
  box.innerHTML = chip(s, lang, text);
  return box.firstElementChild as HTMLElement;
}

/** "12 min", "4 h 32 min", "13 days". */
export function ageText(from: string | Date | undefined, lang: Lang, now = clock()): string {
  const at = from instanceof Date ? from.getTime() : time(from);
  if (at === null) return '—';
  const minutes = Math.max(0, Math.round((now - at) / 60000));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
  const days = Math.round(minutes / 1440);
  if (days < 730) return `${days} ${lang === 'fr' ? 'jours' : 'days'}`;
  return `${Math.floor(days / 365.25)} ${lang === 'fr' ? 'ans' : 'years'}`;
}
export function dateText(at: string | undefined, lang: Lang): string {
  const t = time(at);
  return t === null ? '—' : new Date(t).toLocaleString(lang === 'fr' ? 'fr-CA' : 'en-CA', { month: 'short', day: 'numeric', ...(Math.abs(clock() - t) > 300 * 86400000 ? { year: 'numeric' } : {}), hour: 'numeric', minute: '2-digit' });
}
/** "Observed 25 min ago · read 5 min ago": the two times are never merged. */
export function timesText(health: Health | null | undefined, lang: Lang): string {
  const fr = lang === 'fr';
  if (!health?.retrieved) return fr ? 'Jamais lu avec succès' : 'Never read successfully';
  const read = fr ? `lu il y a ${ageText(health.retrieved, lang)}` : `read ${ageText(health.retrieved, lang)} ago`;
  if (!health.observed) return `${read[0].toUpperCase()}${read.slice(1)} · ${fr ? 'la source ne date pas ses données' : 'the source doesn’t date its data'}`;
  return `${fr ? `Données d’il y a ${ageText(health.observed, lang)}` : `Data ${ageText(health.observed, lang)} old`} · ${read}`;
}

const REASON: Record<string, Text> = {
  timeout: { en: 'the source didn’t answer in time', fr: 'la source n’a pas répondu à temps' },
  connection: { en: 'the connection failed', fr: 'la connexion a échoué' },
  schema: { en: 'the reply wasn’t in the usual format', fr: 'la réponse n’avait pas le format habituel' },
  incomplete: { en: 'only part of the data could be read', fr: 'seule une partie des données a pu être lue' },
  error: { en: 'the read failed', fr: 'la lecture a échoué' },
};
export function reasonText(f: { kind: string } | undefined, lang: Lang): string {
  if (!f) return '';
  const http = /^http_(\d+)$/.exec(f.kind);
  if (http) return lang === 'fr' ? `la source a répondu par l’erreur ${http[1]}` : `the source replied with error ${http[1]}`;
  return (REASON[f.kind] ?? REASON.error)[lang];
}
const NOTE: Record<string, Text> = {
  'never-listed': { en: 'This feed has never listed an outage since tracking began, so its zero isn’t confirmed.', fr: 'Cette source n’a jamais signalé de panne depuis le début du suivi : son zéro n’est pas confirmé.' },
  'no-cross-check': { en: 'The utility’s own total couldn’t be read to check ours.', fr: 'Le total du distributeur n’a pas pu être lu pour vérifier le nôtre.' },
  'below-published-total': { en: 'We found fewer customers out than the utility’s own total, so some outages are missing.', fr: 'Nous avons trouvé moins de clients touchés que le total du distributeur : des pannes manquent.' },
  'cut-short': { en: 'Part of the utility’s map couldn’t be read.', fr: 'Une partie de la carte du distributeur n’a pas pu être lue.' },
  'planned-missing': { en: 'Planned work couldn’t be read.', fr: 'Les travaux planifiés n’ont pas pu être lus.' },
  'areas-missing': { en: 'Outage areas couldn’t be read.', fr: 'Les zones de panne n’ont pas pu être lues.' },
  'current-list-missing': { en: 'The reply had no list of current outages.', fr: 'La réponse ne contenait aucune liste de pannes en cours.' },
  'records-dropped': { en: 'Records with an impossible location were left out.', fr: 'Des relevés à l’emplacement impossible ont été écartés.' },
  'future-start': { en: 'Some start times were in the future and aren’t shown.', fr: 'Certaines heures de début, dans le futur, ne sont pas affichées.' },
  'estimate-before-start': { en: 'Some restoration estimates came before the outage and aren’t shown.', fr: 'Certaines estimations antérieures à la panne ne sont pas affichées.' },
  'no-heartbeat': { en: 'Couldn’t confirm that the source is still being updated.', fr: 'Impossible de confirmer que la source est encore mise à jour.' },
  'notices-unread': { en: 'Some notices couldn’t be read automatically.', fr: 'Certains avis n’ont pas pu être lus automatiquement.' },
  'layers-missing': { en: 'Some maps aren’t offered right now.', fr: 'Certaines cartes ne sont pas offertes en ce moment.' },
  'empty-list': { en: 'The list came back empty.', fr: 'La liste reçue était vide.' },
};
export const noteTexts = (h: Health | null | undefined, lang: Lang) => (h?.notes ?? []).map((n) => NOTE[n]?.[lang]).filter(Boolean) as string[];
