export interface Point {
  lat: number;
  lng: number;
}

/** Great-circle distance in metres. */
export function distanceM(a: Point, b: Point): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Simple van ETA: average 38 km/h plus parking. Good enough for a demo; a routing API would replace it. */
export function etaMinutes(metres: number): number {
  return Math.round((metres / 1000 / 38) * 60 + 6);
}
