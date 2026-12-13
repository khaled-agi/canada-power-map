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
  loading: 'Drawing the map',
  homeHeadline: 'See where your power comes from',
  homeSubline: 'Follow the lines from power plants to your neighbourhood.',
  homeNote: 'Enter the first three characters of a postal code, or select a province.',
  plantsSubline: 'Plants by fuel, hour by hour, for a typical day.',
  pricesSubline: 'Wholesale, delivery and retail prices by place.',
  comingSoon: 'Data arrives with the first province, Ontario.',
  operator: 'Grid operator',
  fsaUnknown: 'That doesn’t look like a postal code. Try one like K1A or M5V 3L9.',
  fsaFound: 'Postal codes starting with {fsa} are in {province}. Tracing arrives with that province’s data.',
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
  loading: 'Dessin de la carte',
  homeHeadline: 'D’où vient votre électricité',
  homeSubline: 'Suivez les lignes des centrales jusqu’à votre quartier.',
  homeNote: 'Entrez les trois premiers caractères d’un code postal, ou choisissez une province.',
  plantsSubline: 'Les centrales par source, heure par heure, pour une journée type.',
  pricesSubline: 'Prix de gros, de livraison et de détail par endroit.',
  comingSoon: 'Les données arrivent avec la première province, l’Ontario.',
  operator: 'Exploitant du réseau',
  fsaUnknown: 'Ce n’est pas un code postal. Essayez par exemple K1A ou H2X 1Y4.',
  fsaFound: 'Codes postaux commençant par {fsa} : {province}. Le traçage arrive avec les données de cette province.',
};

export type Key = keyof typeof en;
const tables: Record<Lang, typeof en> = { en, fr };

export function text(lang: Lang, key: Key, vars: Record<string, string> = {}): string {
  return tables[lang][key].replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? '');
}
