import { decode, Path, type LngLat } from './geo';

export type Kind = 'rail' | 'rapid' | 'local' | 'express' | 'campus' | 'night';
export interface Route { id: string; short: string; name: string; kind: Kind }
export interface Stop { ix: number; id: string; name: string; pos: LngLat; routes: Set<string> }
export interface Pattern { r: string; d: number; h: string; s: number; st: number[]; sd: number[]; n: number }

/** Drawing order runs bottom to top, so rail and Rapid sit above everything else. */
export const KINDS: { kind: Kind; label: string; color: string }[] = [
  { kind: 'rail', label: 'Rail', color: '#d3203a' },
  { kind: 'rapid', label: 'Rapid', color: '#6b2fbf' },
  { kind: 'local', label: 'Local', color: '#2460b8' },
  { kind: 'express', label: 'Express', color: '#0b7a70' },
  { kind: 'campus', label: 'UT shuttles', color: '#b45309' },
  { kind: 'night', label: 'Night Owl', color: '#4b4a6b' },
];
export const COLOR = Object.fromEntries(KINDS.map((k) => [k.kind, k.color])) as Record<Kind, string>;

export class Network {
  readonly routes = new Map<string, Route>();
  readonly stops: Stop[];
  readonly stopById = new Map<string, Stop>();
  readonly paths: Path[];
  readonly patterns: Pattern[];

  constructor(raw: any, private readonly trips: Record<string, number>) {
    for (const r of raw.routes as Route[]) this.routes.set(r.id, r);
    this.stops = raw.stops.map(([id, name, lat, lon]: [string, string, number, number], ix: number) => ({
      ix, id, name, pos: [lon, lat], routes: new Set<string>(),
    }));
    for (const s of this.stops) this.stopById.set(s.id, s);
    this.paths = raw.shapes.map((s: number[]) => new Path(decode(s)));
    this.patterns = raw.patterns;
    for (const p of this.patterns) for (const s of p.st) this.stops[s].routes.add(p.r);
  }

  patternFor(tripId: string | undefined): Pattern | undefined {
    return tripId === undefined ? undefined : this.patterns[this.trips[tripId]];
  }

  /** The most common stop pattern in each direction, which is what people mean by "the route". */
  mainPatterns(routeId: string): Pattern[] {
    const best = new Map<number, Pattern>();
    for (const p of this.patterns) {
      if (p.r === routeId && p.n > (best.get(p.d)?.n ?? 0)) best.set(p.d, p);
    }
    return [...best.values()].sort((a, b) => a.d - b.d);
  }

  routesAt(ids: Iterable<string>): Route[] {
    return [...ids].map((id) => this.routes.get(id)!).filter(Boolean).sort(byKind);
  }
}

const rank = (k: Kind) => KINDS.findIndex((x) => x.kind === k);
export const byKind = (a: Route, b: Route) => rank(a.kind) - rank(b.kind) || Number(a.short) - Number(b.short);

export async function loadNetwork(): Promise<Network> {
  const get = async (name: string) => {
    const r = await fetch(`./data/${name}`);
    if (!r.ok) throw new Error(`${name}: ${r.status}`);
    return r.json();
  };
  const [network, trips] = await Promise.all([get('network.json'), get('trips.json')]);
  return new Network(network, trips);
}
