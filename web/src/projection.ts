// Statistics Canada Lambert Conformal Conic (EPSG:3347 parameters), on a unit sphere.
// National maps use it because Web Mercator badly stretches the north.

const RAD = Math.PI / 180;
const PHI1 = 49 * RAD;
const PHI2 = 77 * RAD;
const PHI0 = 63.390675 * RAD;
const LAMBDA0 = -91.866667 * RAD;

const t = (phi: number) => Math.tan(Math.PI / 4 + phi / 2);
const N = Math.log(Math.cos(PHI1) / Math.cos(PHI2)) / Math.log(t(PHI2) / t(PHI1));
const F = (Math.cos(PHI1) * t(PHI1) ** N) / N;
const RHO0 = F / t(PHI0) ** N;

/** Longitude and latitude in degrees → projected [x, y], y pointing down for the canvas. */
export function project(lon: number, lat: number): [number, number] {
  const rho = F / t(lat * RAD) ** N;
  const theta = N * (lon * RAD - LAMBDA0);
  return [rho * Math.sin(theta), -(RHO0 - rho * Math.cos(theta))];
}

/** Projected [x, y] → [longitude, latitude] in degrees. */
export function unproject(x: number, y: number): [number, number] {
  const yy = RHO0 + y; // undo the flip: RHO0 - rho·cos(theta) = -y
  const rho = Math.sign(N) * Math.hypot(x, yy);
  const theta = Math.atan2(Math.sign(N) * x, Math.sign(N) * yy);
  const lat = 2 * Math.atan((F / rho) ** (1 / N)) - Math.PI / 2;
  return [(theta / N + LAMBDA0) / RAD, lat / RAD];
}
