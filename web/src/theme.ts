// The map's colours, light or dark. The canvas reads `theme`; the page reads the same choice
// through the data-theme attribute (styles.css).
type RGB = [number, number, number];
const LIGHT = { page: [244, 241, 233] as RGB, land: [232, 227, 214] as RGB, ink: [36, 34, 31] as RGB, muted: [107, 101, 91] as RGB };
const DARK = { page: [22, 24, 27] as RGB, land: [46, 47, 48] as RGB, ink: [236, 230, 216] as RGB, muted: [168, 160, 146] as RGB };
/** page is also the sea and lakes; Canada is a solid shape a shade away from it, so coasts and
 *  islands read as land rather than as hairlines, and fields fade into it. */
export const theme = { dark: false, ...LIGHT };
const KEY = 'cpm-theme';

export function setTheme(dark: boolean, remember = true) {
  Object.assign(theme, dark ? DARK : LIGHT, { dark });
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#16181b' : '#f4f1e9');
  if (remember) try { localStorage.setItem(KEY, dark ? 'dark' : 'light'); } catch { /* storage blocked */ }
}
export function initTheme() {
  const asked = new URLSearchParams(location.search).get('theme');
  let saved: string | null = null;
  try { saved = localStorage.getItem(KEY); } catch { /* storage blocked */ }
  setTheme((asked ?? saved) === 'dark', false);
}
const mix = (c: RGB, a: number) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;
export const page = (a = 1) => mix(theme.page, a);
export const ink = (a = 1) => mix(theme.ink, a);
export const muted = (a = 1) => mix(theme.muted, a);
