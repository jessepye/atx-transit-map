import { describe, expect, it } from 'vitest';
import { PbfWriter } from 'pbf';
import { decode, Path, type LngLat } from '../src/geo';
import { parseTripUpdates, parseVehicles } from '../src/feed';
import { Network } from '../src/network';
import { anchors, LINES, STATIONS } from '../src/diagram';
import { Fleet } from '../src/vehicles';

// Out 1 km east, then back along the same street.
const E1 = -97.74 + 1000 / (111320 * Math.cos((30.27 * Math.PI) / 180));
const outAndBack: LngLat[] = [[-97.74, 30.27], [E1, 30.27], [-97.74, 30.27]];

describe('Path', () => {
  const p = new Path(outAndBack);
  it('measures in metres', () => expect(p.length).toBeCloseTo(2000, 0));
  it('uses the expected distance to tell the two directions apart', () => {
    const quarter: LngLat = [-97.74 + (E1 + 97.74) / 4, 30.27];
    expect(p.locate(quarter, 100)).toBeCloseTo(250, 0);
    expect(p.locate(quarter, 1900)).toBeCloseTo(1750, 0);
  });
  it('reports off-route points', () => expect(p.locate([-97.74, 30.28], 0)).toBeNull());
  it('undoes the delta encoding', () => expect(decode([3027000, -9774000, 1, -2])).toEqual([[-97.74, 30.27], [-97.74002, 30.27001]]));
});

describe('Fleet', () => {
  const net = new Network({
    routes: [{ id: '1', short: '1', name: 'Test', kind: 'local', daily: 10 }],
    stops: [['a', 'A', 30.27, -97.74], ['b', 'B', 30.27, E1], ['c', 'C', 30.27, -97.74]],
    shapes: [[3027000, -9774000, 0, Math.round(E1 * 1e5) + 9774000, 0, -Math.round(E1 * 1e5) - 9774000]],
    patterns: [{ r: '1', d: 0, h: 'B', s: 0, st: [0, 1, 2], sd: [0, 1000, 2000], n: 1 }],
  }, { t1: 0 });
  const fix = (m: number, time: number) => ({ id: 'v', tripId: 't1', stopSeq: 2, stopId: 'b', time, pos: [-97.74 + ((E1 + 97.74) * m) / 1000, 30.27] as LngLat });
  const at = (f: Fleet, now: number) => net.paths[0].locate(f.frame(now)[0].pos, 500)!;

  it('glides between fixes and stops at the newest one', () => {
    const f = new Fleet(net);
    f.update([fix(200, 100)], 0);
    f.update([fix(400, 120)], 0);
    expect(at(f, 10_000)).toBeCloseTo(300, -1);
    expect(at(f, 60_000)).toBeCloseTo(400, -1);
  });
  it('does not reverse for GPS wobble', () => {
    const f = new Fleet(net);
    f.update([fix(400, 100)], 0);
    f.update([fix(380, 120)], 0);
    expect(at(f, 60_000)).toBeCloseTo(400, -1);
  });
  it('leaves out vehicles that are not on a trip', () => {
    const f = new Fleet(net);
    f.update([{ id: 'x', time: 1, pos: [-97.74, 30.27] }], 0);
    expect(f.all()).toHaveLength(0);
  });
});

describe('feeds', () => {
  it('reads a vehicle', () => {
    const w = new PbfWriter();
    w.writeMessage(1, (_, p) => p.writeVarintField(3, 1000), null);
    w.writeMessage(2, (_, p) => p.writeMessage(4, (_, v) => {
      v.writeMessage(1, (_, t) => { t.writeStringField(1, 'trip'); t.writeStringField(5, '801'); }, null);
      v.writeMessage(2, (_, q) => { q.writeFloatField(1, 30.25); q.writeFloatField(2, -97.75); }, null);
      v.writeVarintField(3, 4);
      v.writeVarintField(5, 990);
      v.writeMessage(8, (_, d) => d.writeStringField(1, '2551'), null);
    }, null), null);
    expect(parseVehicles(w.finish())).toEqual({ time: 1000, vehicles: [{ id: '2551', tripId: 'trip', routeId: '801', stopSeq: 4, pos: [-97.75, 30.25], time: 990 }] });
  });
  it('flags canceled trips', () => {
    const w = new PbfWriter();
    w.writeMessage(2, (_, p) => p.writeMessage(3, (_, u) => u.writeMessage(1, (_, t) => { t.writeStringField(1, 'x'); t.writeVarintField(4, 3); }, null), null), null);
    expect(parseTripUpdates(w.finish())[0].canceled).toBe(true);
  });
});

describe('diagram', () => {
  const line = LINES.find((l) => l.id === '801')!;
  const calls = line.stops.map(([, ix]) => STATIONS[ix]);
  const net = (order: typeof calls) => new Network({
    routes: [{ id: '801', short: '801', name: 'Test', kind: 'rapid', daily: 190 }],
    stops: order.map((s, i) => [String(i), s.name, s.at[1], s.at[0]]),
    shapes: [[3027000, -9774000, 100, 0]],
    patterns: [{ r: '801', d: 0, h: '', s: 0, st: order.map((_, i) => i), sd: order.map((_, i) => i * 1000), n: 1 }],
  }, {});
  const steady = (a: [number, number][], dir: number) => a.every((x, i) => !i || (x[0] > a[i - 1][0] && dir * (x[1] - a[i - 1][1]) > 0));

  it('matches every station, in both directions', () => {
    for (const [order, dir] of [[calls, 1], [[...calls].reverse(), -1]] as const) {
      const n = net([...order]), a = anchors(n, n.patterns[0]);
      expect(a.length).toBeGreaterThan(calls.length * 0.9);
      expect(steady(a, dir)).toBe(true);
    }
  });
});
