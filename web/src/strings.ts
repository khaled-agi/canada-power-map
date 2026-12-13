// Every piece of UI text lives here, so French is a table, not a rewrite.

export type Lang = 'en' | 'fr';

const en = {
  name: 'Canada Power Map',
  power: 'Power',
  plants: 'Plants',
  prices: 'Prices',
  trace: 'Trace',
  fsaTag: 'FSA',
  placeLabel: 'Postal code',
  switchLang: 'Français',
  about: 'About',
  loading: 'Drawing the map',
  homeHeadline: 'See where your power comes from',
  homeSubline: 'Follow the power from Canada’s plants to your neighbourhood.',
  homeNote: 'Enter the first three characters of a postal code, or choose Plants or Prices.',
  homeLines: 'Dots show plants of 100 MW or more, sized by their output this hour. Power lines and tracing to your postal code are next.',
  canada: 'Canada',
  provinces: 'Provinces',
  ofCountry: 'Of Canada’s {gw} at {hour} local on a typical {date}',
  ofProvince: 'Of {province}’s {gw} at {hour} local on a typical {date}',
  pickProvince: 'Select a province on the map.',
  allSites: 'All plant sites',
  mapColors: 'Map colours show the fuel making the most power nearby, weighted by each plant’s output this hour.',
  wholesale: 'Power wholesale',
  retail: 'Retail',
  avg: 'Avg',
  perMwh: 'per MWh',
  perKwh: 'per kWh',
  wholesaleSub: 'Ontario’s per MWh at {hour} local on a typical {date}',
  wholesaleMissing: 'IESO publishes no hourly Ontario price file for {month}. Choose another day.',
  wholesaleNote: 'Only Ontario’s hourly market price is shown so far. Alberta’s is next. The other provinces’ utilities are regulated, with no hourly market price; their maps stay hatched.',
  retailSub: 'Average home price per kWh across 12 cities, for 1,000 kWh a month, before taxes',
  retailProvince: '{province} home price per kWh, for 1,000 kWh a month, before taxes',
  retailNote: 'Rates in effect April 1, 2025, from Hydro-Québec’s comparison of major North American cities. The territories aren’t covered.',
  legendMwh: 'Per MWh',
  legendKwh: 'Per kWh',
  noData: 'No data',
  operator: 'Grid operator',
  fsaUnknown: 'That doesn’t look like a postal code. Try one like K1A or M5V 3L9.',
  fsaFound: 'Postal codes starting with {fsa} are in {province}.',
  play: 'Play the day',
  pause: 'Pause',
  sources: 'Sources',
  sourcesText: 'Plants: WRI Global Power Plant Database (from Natural Resources Canada). Generation: Statistics Canada table 25-10-0015-01, latest 12 months. Ontario hourly output and prices: IESO. Retail: Hydro-Québec, 2025. Outlines: Natural Earth.',
  estimated: 'Outside Ontario, hour-by-hour shapes are estimated from monthly totals.',
  hydro: 'Hydro', nuclear: 'Nuclear', naturalGas: 'Gas', wind: 'Wind', solar: 'Solar', coal: 'Coal', biomass: 'Biomass', other: 'Oil and other',
};

const fr: typeof en = {
  name: 'Carte de l’électricité au Canada',
  power: 'Électricité',
  plants: 'Centrales',
  prices: 'Prix',
  trace: 'Tracer',
  fsaTag: 'RTA',
  placeLabel: 'Code postal',
  switchLang: 'English',
  about: 'À propos',
  loading: 'Dessin de la carte',
  homeHeadline: 'D’où vient votre électricité',
  homeSubline: 'Suivez l’électricité des centrales du Canada jusqu’à votre quartier.',
  homeNote: 'Entrez les trois premiers caractères d’un code postal, ou choisissez Centrales ou Prix.',
  homeLines: 'Les points montrent les centrales de 100 MW ou plus, selon leur production à cette heure. Les lignes et le traçage par code postal suivront.',
  canada: 'Canada',
  provinces: 'Provinces',
  ofCountry: 'Des {gw} du Canada à {hour}, heure locale, un {date} type',
  ofProvince: 'Des {gw} — {province}, à {hour}, heure locale, un {date} type',
  pickProvince: 'Choisissez une province sur la carte.',
  allSites: 'Toutes les centrales',
  mapColors: 'Les couleurs montrent la source qui produit le plus à proximité, selon la production de chaque centrale à cette heure.',
  wholesale: 'Prix de gros',
  retail: 'Détail',
  avg: 'moy.',
  perMwh: 'par MWh',
  perKwh: 'par kWh',
  wholesaleSub: 'Ontario, par MWh à {hour}, heure locale, un {date} type',
  wholesaleMissing: 'La SIERE ne publie pas de prix horaire pour {month}. Choisissez un autre jour.',
  wholesaleNote: 'Seul le prix horaire de l’Ontario est affiché pour l’instant. L’Alberta suivra. Les autres provinces ont des services publics réglementés, sans prix horaire de marché.',
  retailSub: 'Prix moyen résidentiel par kWh dans 12 villes, pour 1 000 kWh par mois, avant taxes',
  retailProvince: '{province} : prix résidentiel par kWh, pour 1 000 kWh par mois, avant taxes',
  retailNote: 'Tarifs en vigueur le 1er avril 2025, selon la comparaison des grandes villes nord-américaines d’Hydro-Québec. Les territoires n’y figurent pas.',
  legendMwh: 'Par MWh',
  legendKwh: 'Par kWh',
  noData: 'Aucune donnée',
  operator: 'Exploitant du réseau',
  fsaUnknown: 'Ce n’est pas un code postal. Essayez par exemple K1A ou H2X 1Y4.',
  fsaFound: 'Codes postaux commençant par {fsa} : {province}.',
  play: 'Lire la journée',
  pause: 'Pause',
  sources: 'Sources',
  sourcesText: 'Centrales : Global Power Plant Database du WRI (données de Ressources naturelles Canada). Production : Statistique Canada, tableau 25-10-0015-01, 12 derniers mois. Ontario : SIERE. Détail : Hydro-Québec, 2025. Contours : Natural Earth.',
  estimated: 'Hors de l’Ontario, les profils horaires sont estimés à partir des totaux mensuels.',
  hydro: 'Hydro', nuclear: 'Nucléaire', naturalGas: 'Gaz', wind: 'Éolien', solar: 'Solaire', coal: 'Charbon', biomass: 'Biomasse', other: 'Pétrole et autres',
};

export type Key = keyof typeof en;
const tables: Record<Lang, typeof en> = { en, fr };

export function text(lang: Lang, key: Key, vars: Record<string, string> = {}): string {
  return tables[lang][key].replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? '');
}

const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_FR = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

export const monthName = (lang: Lang, m: number) => (lang === 'fr' ? MONTHS_FR : MONTHS_EN)[m];
export const dateLabel = (lang: Lang, m: number, d: number) => (lang === 'fr' ? `${d} ${MONTHS_FR[m]}` : `${MONTHS_EN[m]} ${d}`);
export function hourLabel(lang: Lang, h: number): string {
  if (lang === 'fr') return `${h} h`;
  if (h === 0) return '12 AM';
  if (h === 12) return 'Noon';
  return h < 12 ? `${h} AM` : `${h - 12} PM`;
}
