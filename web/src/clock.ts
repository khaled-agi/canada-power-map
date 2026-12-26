// The moment the page is showing. Normally now; while a recorded moment is on screen, that moment,
// so ages, durations and estimates read as they did then.
let fixed: number | null = null;
export const clock = () => fixed ?? Date.now();
export const setClock = (at: number | null) => { fixed = at; };
