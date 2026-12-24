export type LngLat = [number, number];

const KX = 111320 * Math.cos((30.27 * Math.PI) / 180);
const KY = 110850;

export const metres = (a: LngLat, b: LngLat) => Math.hypot((b[0] - a[0]) * KX, (b[1] - a[1]) * KY);

/** Move a point some metres along a compass bearing. */
export function offset([lon, lat]: LngLat, bearing: number, m: number): LngLat {
  const t = (bearing * Math.PI) / 180;
  return [lon + (Math.sin(t) * m) / KX, lat + (Math.cos(t) * m) / KY];
}

export const heading = (a: LngLat, b: LngLat) => (Math.atan2((b[0] - a[0]) * KX, (b[1] - a[1]) * KY) * 180) / Math.PI;

/** Undo the delta encoding written by scripts/build_data.py. */
export function decode(d: number[]): LngLat[] {
  const out: LngLat[] = [];
  let la = 0, lo = 0;
  for (let i = 0; i < d.length; i += 2) {
    la += d[i];
    lo += d[i + 1];
    out.push([lo / 1e5, la / 1e5]);
  }
  return out;
}

/** A route line measured in metres, so "where on the route" is a single number. */
export class Path {
  readonly cum: number[] = [0];
  constructor(readonly line: LngLat[]) {
    for (let i = 1; i < line.length; i++) this.cum.push(this.cum[i - 1] + metres(line[i - 1], line[i]));
  }

  get length() {
    return this.cum[this.cum.length - 1];
  }

  at(dist: number): { pos: LngLat; bearing: number } {
    const d = Math.max(0, Math.min(this.length, dist));
    let lo = 0, hi = this.cum.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.cum[mid] <= d) lo = mid;
      else hi = mid;
    }
    const a = this.line[lo], b = this.line[hi];
    const span = this.cum[hi] - this.cum[lo];
    const t = span ? (d - this.cum[lo]) / span : 0;
    return {
      pos: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
      bearing: heading(a, b),
    };
  }

  /** Like at(), but carries on in a straight line past either end. */
  beyond(dist: number): LngLat {
    const over = dist < 0 ? dist : Math.max(0, dist - this.length);
    const { pos, bearing } = this.at(dist);
    return over ? offset(pos, bearing, over) : pos;
  }

  /**
   * Distance along the route for a GPS point, or null if it is off the route.
   * Routes can loop back along the same street, so of all segments that are about
   * equally close to the point, take the one nearest to where we expect the vehicle.
   */
  locate(p: LngLat, expected: number, maxOff = 80): number | null {
    const hits: { off: number; dist: number }[] = [];
    let best = Infinity;
    for (let i = 1; i < this.line.length; i++) {
      const a = this.line[i - 1], b = this.line[i];
      const dx = (b[0] - a[0]) * KX, dy = (b[1] - a[1]) * KY;
      const px = (p[0] - a[0]) * KX, py = (p[1] - a[1]) * KY;
      const l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / l2)) : 0;
      const off = Math.hypot(px - t * dx, py - t * dy);
      if (off > maxOff) continue;
      best = Math.min(best, off);
      hits.push({ off, dist: this.cum[i - 1] + t * Math.sqrt(l2) });
    }
    let pick: number | null = null;
    for (const h of hits) {
      if (h.off > best + 25) continue;
      if (pick === null || Math.abs(h.dist - expected) < Math.abs(pick - expected)) pick = h.dist;
    }
    return pick;
  }
}
