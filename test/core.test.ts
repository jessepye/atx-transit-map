import { describe, expect, it } from 'vitest';
import { PbfWriter } from 'pbf';
import { decode, metres, Path, type LngLat } from '../src/geo';
import { parseTripUpdates, parseVehicles } from '../src/feed';
import { Network } from '../src/network';
import { anchors, LINES, STATIONS } from '../src/diagram';
import { routeStrands } from '../src/morph';
import { googleName } from '../src/panel';
import { Hours, now } from '../src/hours';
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
  it('morphs from the drawing to the street, both directions as one line', () => {
    const at = calls.map((s) => s.at), way = [at, [...at].reverse()];
    const encode = (pts: LngLat[]) => { let la = 0, lo = 0; return pts.flatMap(([x, y]) => { const [a, b] = [Math.round(y * 1e5), Math.round(x * 1e5)], d = [a - la, b - lo]; [la, lo] = [a, b]; return d; }); };
    const paths = way.map((w) => new Path(decode(encode(w))));
    const n = new Network({
      routes: [{ id: '801', short: '801', name: 'Test', kind: 'rapid', daily: 190 }],
      stops: way.flatMap((w, d) => w.map((p, i) => [`${d}-${i}`, '', p[1], p[0]])),
      shapes: way.map(encode),
      patterns: way.map((w, d) => ({ r: '801', d, h: '', s: d, st: w.map((_, i) => d * at.length + i), sd: paths[d].cum, n: 1 })),
    }, {});
    const drawn = new Path(line.path), strands = routeStrands(n, '801');
    expect(strands).toHaveLength(2);
    strands.forEach((s, i) => {
      for (const p of s.from) expect(metres(drawn.at(drawn.locate(p, 0, 50)!).pos, p)).toBeLessThan(30);
      s.to.forEach((p, j) => expect(metres(paths[i].at(s.real[j]).pos, p)).toBeLessThan(12));
      expect(Math.max(...s.mid.map((p, j) => metres(p, s.to[j])))).toBeLessThan(12);
    });
    // The drawing is covered end to end, so nothing appears or disappears at the start
    for (const tip of [line.path[0], line.path[line.path.length - 1]]) expect(Math.min(...strands[0].from.map((p) => metres(p, tip)))).toBeLessThan(5);
  });
});

describe('Hours', () => {
  const week = { trips: 100, routes: { day: [[300, 1470, 10]], owl: [[1450, 1700, 25]] } }, sunday = { trips: 60, routes: { day: [[360, 1400, 20]] } };
  // Two weeks from Monday, January 11, 2027, with a holiday on the first Friday
  const dates = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [String(20270111 + i), i % 7 === 6 || i === 4 ? 1 : 0]));
  const h = new Hours({ days: [week, sunday] as any, dates });
  const on = (date: string, minute: number) => [...h.running({ date, minute })!.keys()].sort();

  it('keeps a night with the day it started on', () => {
    expect(now(Date.parse('2027-01-13T07:30:00Z'))).toEqual({ date: '20270112', minute: 1530 }); // 1:30 AM Wednesday
    expect(now(Date.parse('2027-01-13T13:30:00Z'))).toEqual({ date: '20270113', minute: 450 });
  });
  it('knows what runs when', () => {
    expect(on('20270112', 700)).toEqual(['day']);
    expect(on('20270112', 1460)).toEqual(['day', 'owl']);
    expect(on('20270112', 1600)).toEqual(['owl']);
    expect(on('20270113', 160)).toEqual(['owl']); // the same moment, counted from the next day
    expect(on('20270117', 1600)).toEqual([]);
    expect(h.running({ date: '20300101', minute: 700 })).toBeNull();
  });
  it('finds the next start across a gap', () => expect(h.next('owl', { date: '20270117', minute: 1600 })).toEqual({ date: '20270118', minute: 1450 }));
  it('sums up a week, and picks out holidays', () => {
    expect(h.usual('owl', '20270112').map((g) => g.days)).toEqual(['Monday to Saturday nights', 'Sunday']);
    expect(h.exceptions('day', '20270112').map((x) => x.date)).toEqual(['20270115']);
    expect(h.reduced('20270115')).toBe(true);
    expect(h.reduced('20270117')).toBe(false);
  });
});

// Each of these was tried on Google Maps and opened that stop's own page, or a short list with it on top
it('searches Google for a stop by the name that finds it', () => {
  expect(googleName('Hyde Park Station (SB)', '5405', false)).toBe('Hyde Park Station (SB), Austin, TX');
  expect(googleName('Riverside/Burton', '1002', false)).toBe('bus stop Riverside/Burton, Austin, TX');
});
