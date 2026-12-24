import type { VehicleFix } from './feed';
import { metres, type LngLat, type Path } from './geo';
import type { Network, Pattern, Route } from './network';

/** Positions older than this are drawn faded: the vehicle has stopped reporting. */
export const STALE_S = 180;

export interface Vehicle { id: string; route: Route; pattern?: Pattern; fix: VehicleFix; onRoute: boolean; nextStop: number }

type Place = { along: number } | { pos: LngLat; bearing: number };
interface Track { v: Vehicle; from: Place; to: Place; start: number; ms: number; speed: number; shown: Shown }
/** `motion` runs from 0 (stopped) to 1 (moving quickly), eased so it never flickers. */
interface Shown { pos: LngLat; bearing: number; path?: Path; along?: number; motion?: number }

/**
 * Turns a fix every ~18 s into continuous movement.
 *
 * Each vehicle glides from where it is drawn to its latest reported position over roughly one
 * reporting interval. So the map runs one update behind, but never shows a place the vehicle
 * hasn't been. When we know the trip, it glides along the route line, around the corners.
 */
export class Fleet {
  private tracks = new Map<string, Track>();
  private framedAt = 0;
  constructor(private readonly net: Network) {}

  update(fixes: VehicleFix[], now: number) {
    const seen = new Set<string>();
    for (const fix of fixes) {
      const pattern = this.net.patternFor(fix.tripId);
      const route = this.net.routes.get(pattern?.r ?? fix.routeId ?? '');
      if (!route) continue; // Not on a trip: parked, or running empty.
      seen.add(fix.id);
      const old = this.tracks.get(fix.id);
      if (old && old.v.fix.time === fix.time && old.v.fix.tripId === fix.tripId) continue;
      this.tracks.set(fix.id, this.track(fix, route, pattern, old, now));
    }
    for (const id of this.tracks.keys()) if (!seen.has(id)) this.tracks.delete(id);
  }

  private track(fix: VehicleFix, route: Route, pattern: Pattern | undefined, old: Track | undefined, now: number): Track {
    const nextStop = pattern ? stopIndex(this.net, pattern, fix) : -1;
    let to: Place = { pos: fix.pos, bearing: fix.bearing ?? old?.shown.bearing ?? 0 };
    if (pattern) {
      // It should be somewhere between the last stop and the next one.
      const between = (pattern.sd[Math.max(0, nextStop - 1)] + pattern.sd[nextStop]) / 2;
      const along = this.net.paths[pattern.s].locate(fix.pos, between);
      if (along !== null) to = { along };
    }
    const v: Vehicle = { id: fix.id, route, pattern, fix, onRoute: 'along' in to, nextStop };
    const end = this.resolve(v, to);
    // First sighting, or a jump too far to be driving: just appear there.
    if (!old || metres(old.shown.pos, end.pos) > 1500) return { v, from: to, to, start: now, ms: 1, speed: fix.speed ?? 0, shown: end };

    let from: Place = { pos: old.shown.pos, bearing: old.shown.bearing };
    if ('along' in to && pattern) {
      const start = this.net.paths[pattern.s].locate(old.shown.pos, to.along);
      if (start !== null) {
        // GPS wobble can put a stopped bus slightly behind itself. Hold still instead of reversing.
        if (start > to.along && start - to.along < 60) to = { along: start };
        from = { along: start };
      }
    }
    if (!('along' in from) || !('along' in to)) {
      from = { pos: old.shown.pos, bearing: old.shown.bearing };
      to = { pos: end.pos, bearing: end.bearing };
    }
    const gap = (fix.time - old.v.fix.time) * 1000;
    const ms = Math.min(30_000, Math.max(8_000, gap));
    const travelled = 'along' in from && 'along' in to ? to.along - from.along : metres(old.shown.pos, end.pos);
    return { v, from, to, start: now, ms, speed: (Math.max(0, travelled) / ms) * 1000, shown: old.shown };
  }

  private resolve(v: Vehicle, p: Place): Shown {
    if (!('along' in p)) return p;
    const path = this.net.paths[v.pattern!.s];
    return { ...path.at(p.along), path, along: p.along };
  }

  /** Where everything should be drawn right now. */
  frame(now: number): ({ v: Vehicle } & Shown)[] {
    const out: ({ v: Vehicle } & Shown)[] = [];
    const ease = 1 - Math.exp(-Math.max(0, now - this.framedAt) / 900);
    this.framedAt = now;
    for (const t of this.tracks.values()) {
      const k = Math.max(0, Math.min(1, (now - t.start) / t.ms));
      const { from, to } = t;
      // About 45 km/h counts as full speed. Below walking pace is GPS noise, so call it stopped.
      const going = (k < 1 || t.ms === 1) && t.speed > 0.8 ? Math.min(1, 0.25 + t.speed / 16) : 0;
      const before = t.shown.motion ?? 0;
      if ('along' in from && 'along' in to) {
        t.shown = this.resolve(t.v, { along: from.along + (to.along - from.along) * k });
      } else {
        const a = this.resolve(t.v, from), b = this.resolve(t.v, to);
        t.shown = { pos: [a.pos[0] + (b.pos[0] - a.pos[0]) * k, a.pos[1] + (b.pos[1] - a.pos[1]) * k], bearing: b.bearing };
      }
      t.shown.motion = before + (going - before) * ease;
      out.push({ v: t.v, ...t.shown });
    }
    return out;
  }

  get(id: string) {
    return this.tracks.get(id);
  }

  all(): Vehicle[] {
    return [...this.tracks.values()].map((t) => t.v);
  }
}

function stopIndex(net: Network, p: Pattern, fix: VehicleFix): number {
  const want = fix.stopId ? net.stopById.get(fix.stopId)?.ix : undefined;
  const guess = Math.min(p.st.length - 1, Math.max(0, (fix.stopSeq ?? 1) - 1));
  if (want === undefined || p.st[guess] === want) return guess;
  const found = p.st.indexOf(want);
  return found >= 0 ? found : guess;
}
