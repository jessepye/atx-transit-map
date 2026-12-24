import type { GeoJSONSource, Map as MapGL } from 'maplibre-gl';
import type { Feature } from 'geojson';
import raw from './diagram.json';
import after from './diagram-night.json';
import { heading, metres, Path, type LngLat } from './geo';
import { order, type Network, type Pattern } from './network';

export interface Station { night: boolean; name: string; at: LngLat; lines: string[]; main: boolean; bar: [LngLat, LngLat]; label: { text: string; side: string; at: LngLat } }
interface Line { night: boolean; id: string; color: string; path: LngLat[]; stops: [number, number][] }

/*
 * The subway-style map: Rail, Rapid and the frequent local routes, laid out for clarity instead
 * of geography. The layout comes from scripts/build_diagram.py. It's drawn at a made-up place
 * and scale that happen to overlap the real city, so it can use the same map and camera.
 *
 * There are two sheets: one by day, and one for the Night Owl routes that replace it after midnight.
 */
/** The size of a grid square in metres, and of a station's name in grid squares. */
export const UNIT_M = raw.unit, NAME_SIZE = raw.size;
export const STATIONS = [...raw.stations.map((s) => ({ ...s, night: false })), ...after.stations.map((s) => ({ ...s, night: true }))] as unknown as Station[];
/** A Night Owl line can appear twice, where it goes out one way and comes back another. */
export const LINES = [
  ...raw.lines.map((l) => ({ ...l, night: false })),
  ...after.lines.map((l) => ({ ...l, night: true, stops: l.stops.map(([d, ix]) => [d, ix + raw.stations.length]) })),
] as unknown as Line[];
export const ENDS = [...raw.ends.map((e) => ({ ...e, night: false })), ...after.ends.map((e) => ({ ...e, night: true }))];
const PATHS = new Map(LINES.map((l) => [l, new Path(l.path)]));
const NIGHT = new Set(LINES.filter((l) => l.night).map((l) => l.id));
export const isNight = (route: string) => NIGHT.has(route);
export const LINE_COLOR = new Map(LINES.map((l) => [l.id, l.color]));
export const inDiagram = (route: string) => LINE_COLOR.has(route);

/** The drawn path that best fits a stop pattern, and how the two line up. */
export function trace(net: Network, p: Pattern): { path: Path; table: [number, number][] } | null {
  const tries = LINES.filter((l) => l.id === p.r).map((l) => ({ path: PATHS.get(l)!, table: anchors(net, p, l) }));
  const best = tries.sort((a, b) => b.table.length - a.table.length)[0];
  return best?.table.length ? best : null;
}

/**
 * Pairs of (metres along the real route, metres along the drawn line) for one stop pattern,
 * from the stations it calls at. Between stations we interpolate. A route can pass a station
 * twice, so pick the longest set of matches that runs steadily in one direction.
 */
export function anchors(net: Network, p: Pattern, line = LINES.find((l) => l.id === p.r)): [number, number][] {
  if (!line) return [];
  const found: [number, number][] = [];
  for (const [drawn, ix] of line.stops) {
    p.st.forEach((s, i) => {
      if (metres(net.stops[s].pos, STATIONS[ix].at) < 330) found.push([p.sd[i], drawn]);
    });
  }
  const longest = (dir: 1 | -1) => {
    const c = [...found].sort((a, b) => a[0] - b[0] || dir * (a[1] - b[1]));
    const len = c.map(() => 1), prev = c.map(() => -1);
    let end = -1;
    c.forEach((x, i) => {
      for (let j = 0; j < i; j++) {
        if (c[j][0] < x[0] && dir * (x[1] - c[j][1]) > 0 && len[j] + 1 > len[i]) [len[i], prev[i]] = [len[j] + 1, j];
      }
      if (end < 0 || len[i] > len[end]) end = i;
    });
    const out: [number, number][] = [];
    for (let i = end; i >= 0; i = prev[i]) out.unshift(c[i]);
    return out;
  };
  const a = longest(1), b = longest(-1);
  const best = a.length >= b.length ? a : b;
  return best.length > 1 ? best : [];
}

/** The real stops a station on the diagram stands for. */
export const stationStops = (net: Network, s: Station) => net.stops.filter((x) => metres(x.pos, s.at) < 260 && s.lines.some((r) => x.routes.has(r)));

const point = (coordinates: LngLat, properties: Record<string, unknown>): Feature => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates } });
const line = (coordinates: LngLat[], properties: Record<string, unknown>): Feature => ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates } });
const faint = (color: string, paper: string) => `#${[1, 3, 5].map((i) => { const [c, p] = [color, paper].map((x) => parseInt(x.slice(i, i + 2), 16)); return Math.round(p + (c - p) * 0.13).toString(16).padStart(2, '0'); }).join('')}`;
export const PAPER = ['#ffffff', '#171a21'], IDLE = ['#dfe2e6', '#3a404b'];

export class Diagram {
  private readonly traces = new Map<Pattern, ReturnType<typeof trace>>();
  night = false;
  readonly layers: string[] = [];
  shown: { id: string; pos: LngLat; dim: boolean }[] = [];

  constructor(private readonly gl: MapGL, private readonly net: Network) {}

  /** Where a vehicle belongs on the drawing, or null if it's off the part we draw. */
  place(p: Pattern | undefined, along: number | undefined): { pos: LngLat; bearing: number } | null {
    if (!p || along === undefined || !inDiagram(p.r) || isNight(p.r) !== this.night) return null;
    if (!this.traces.has(p)) this.traces.set(p, trace(this.net, p));
    const found = this.traces.get(p);
    if (!found) return null;
    const { path, table: t } = found;
    if (along < t[0][0] - 400 || along > t[t.length - 1][0] + 400) return null;
    let i = 1;
    while (i < t.length - 1 && t[i][0] < along) i++;
    const [a, b] = [t[i - 1], t[i]];
    const k = Math.max(0, Math.min(1, (along - a[0]) / (b[0] - a[0])));
    const d = a[1] + (b[1] - a[1]) * k, way = Math.sign(b[1] - a[1]);
    return { pos: path.at(d).pos, bearing: heading(path.at(d - way * 60).pos, path.at(d + way * 60).pos) };
  }

  addLayers() {
    const { gl } = this;
    const add = (layer: any) => {
      this.layers.push(layer.id);
      gl.addLayer({ ...layer, layout: { ...layer.layout, visibility: 'none' } });
    };
    // Widths are in grid units, so the drawing scales as one picture. Pixels double each zoom level.
    const px = (units: number, z: number) => (units * raw.unit) / ((156543 * Math.cos(0.528)) / 2 ** z / 2);
    const wide = (units: number): any => ['interpolate', ['exponential', 2], ['zoom'], 8, px(units, 8), 18, px(units, 18)];
    const source = (id: string, features: Feature[]) => gl.addSource(id, { type: 'geojson', data: { type: 'FeatureCollection', features }, tolerance: 0 });

    source('d-lake', [line(raw.lake as LngLat[], {})]);
    for (const [id, features] of this.sheet()) source(id, features);
    source('d-vehicles', []);

    add({ id: 'd-paper', type: 'background', paint: { 'background-color': '#ffffff' } });
    add({ id: 'd-lake', type: 'line', source: 'd-lake', layout: { 'line-join': 'round' }, paint: { 'line-color': '#d5eef8', 'line-width': wide(0.75) } });
    add({ id: 'd-lake-name', type: 'symbol', source: 'd-lake', minzoom: 9.6, layout: { 'symbol-placement': 'line', 'text-field': 'Lady Bird Lake', 'text-font': ['Noto Sans Italic'], 'text-size': 12, 'symbol-spacing': 900 }, paint: { 'text-color': '#5aa3bf' } });
    const cap = { 'line-cap': 'round', 'line-join': 'round' };
    add({ id: 'd-line', type: 'line', source: 'd-lines', layout: cap, paint: { 'line-color': ['get', 'color'], 'line-width': wide(0.28) } });
    add({ id: 'd-line-on', type: 'line', source: 'd-lines', filter: ['boolean', false], layout: cap, paint: { 'line-color': ['get', 'color'], 'line-width': wide(0.36) } });
    add({ id: 'd-station-edge', type: 'line', source: 'd-stations', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#202124', 'line-width': wide(0.36) } });
    add({ id: 'd-station', type: 'line', source: 'd-stations', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': wide(0.22) } });
    add({ id: 'd-dot', type: 'circle', source: 'd-dots', paint: { 'circle-radius': wide(0.145), 'circle-color': '#ffffff', 'circle-stroke-color': '#202124', 'circle-stroke-width': wide(0.07) } });
    add({ id: 'd-vehicle', type: 'symbol', source: 'd-vehicles', layout: { 'icon-image': ['case', ['get', 'moving'], 'arrow-moving', 'arrow-stopped'], 'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map', 'icon-size': ['interpolate', ['linear'], ['zoom'], 9.2, 0.38, 10.2, 0.52, 11, 0.8, 12.6, 1.25], 'icon-allow-overlap': true, 'icon-ignore-placement': true }, paint: { 'icon-opacity': ['case', ['get', 'dim'], 0, ['get', 'stale'], 0.45, 1] } });
    // Names scale with the drawing too, so the generator can place them where they're clear of it
    const look = { 'text-field': ['get', 'name'], 'text-anchor': ['get', 'side'], 'text-justify': 'auto', 'text-max-width': 99, 'text-line-height': 1.1, 'text-padding': 0, 'text-size': wide(raw.size), 'symbol-sort-key': ['get', 'rank'] };
    const ink = { 'text-color': '#202124', 'text-halo-color': 'rgba(255,255,255,.9)', 'text-halo-width': 1.4 };
    const hub = ['get', 'main'];
    add({ id: 'd-name', type: 'symbol', source: 'd-names', minzoom: 9.3, filter: ['!', hub], layout: { ...look, 'text-font': ['Noto Sans Regular'] }, paint: ink });
    add({ id: 'd-name-hub', type: 'symbol', source: 'd-names', filter: hub, layout: { ...look, 'text-allow-overlap': true, // already placed clear of each other
      'text-font': ['Noto Sans Bold'] }, paint: ink });
    add({ id: 'd-end', type: 'symbol', source: 'd-ends', layout: { 'icon-image': ['concat', 'line-', ['get', 'r']], 'icon-allow-overlap': true, 'icon-size': ['interpolate', ['exponential', 2], ['zoom'], 8, px(1, 8) / 21, 18, px(1, 18) / 21] } });
  }

  /** Everything drawn on the current sheet, by source. */
  private sheet(): [string, Feature[]][] {
    const mine = <T extends { night: boolean }>(x: T) => x.night === this.night;
    const stations = STATIONS.map((s, ix) => ({ s, ix })).filter(({ s }) => mine(s));
    return [
      ['d-lines', LINES.filter((l) => mine(l) && this.net.routes.has(l.id)).map((l) => line(l.path, { r: l.id, color: l.color, faint: faint(l.color, PAPER[Number(this.night)]), order: order(this.net.routes.get(l.id)!) }))],
      ['d-stations', stations.map(({ s, ix }) => line(s.bar, { ix, lines: s.lines }))],
      ['d-dots', stations.flatMap(({ s, ix }) => (metres(...s.bar) < 5 ? [point(s.bar[0], { ix, lines: s.lines })] : []))],
      ['d-names', stations.map(({ s, ix }) => point(s.label.at, { ix, name: s.label.text, side: s.label.side, main: s.main, lines: s.lines, rank: -s.lines.length }))],
      ['d-ends', ENDS.filter(mine).map((e) => point(e.at as LngLat, { r: e.r }))],
    ];
  }

  /** Swap between the day sheet and the night one, which is on dark paper so you can't mistake it. */
  setNight(night: boolean) {
    if (night === this.night) return;
    this.night = night;
    const { gl } = this;
    for (const [id, features] of this.sheet()) (gl.getSource(id) as GeoJSONSource).setData({ type: 'FeatureCollection', features });
    gl.setPaintProperty('d-paper', 'background-color', PAPER[Number(night)]);
    gl.setPaintProperty('d-lake', 'line-color', night ? '#22384a' : '#d5eef8');
    for (const id of ['d-name', 'd-name-hub']) {
      gl.setPaintProperty(id, 'text-color', night ? '#e8eaed' : '#202124');
      gl.setPaintProperty(id, 'text-halo-color', night ? 'rgba(23,26,33,.9)' : 'rgba(255,255,255,.9)');
    }
  }

  /** Fade everything except these routes; null shows them all. Lines that aren't running go grey. */
  highlight(routes: string[] | null, station: number | null, running: string[] | null) {
    const { gl } = this;
    const on: any = running ? ['in', ['get', 'r'], ['literal', running]] : true;
    gl.setPaintProperty('d-line', 'line-color', routes ? ['get', 'faint'] : (['case', on, ['get', 'color'], IDLE[Number(this.night)]] as any));
    gl.setLayoutProperty('d-line', 'line-sort-key', ['+', ['get', 'order'], ['case', on, 20, 0]]);
    const mine: any = routes ? ['in', ['get', 'r'], ['literal', routes]] : ['boolean', false];
    gl.setFilter('d-line-on', mine);
    const calls: any = routes ? ['any', ...routes.map((r) => ['in', r, ['get', 'lines']]), ['==', ['get', 'ix'], station ?? -1]] : null;
    const open: any = running ? ['any', false, ...running.filter(inDiagram).map((r) => ['in', r, ['get', 'lines']])] : true;
    const show: any = routes ? ['case', calls, 1, 0.12] : ['case', open, 1, 0.4];
    for (const id of ['d-station', 'd-station-edge']) gl.setPaintProperty(id, 'line-opacity', show);
    for (const p of ['circle-opacity', 'circle-stroke-opacity'] as const) gl.setPaintProperty('d-dot', p, show);
    for (const id of ['d-name', 'd-name-hub']) gl.setPaintProperty(id, 'text-opacity', show);
    const fill: any = ['case', ['==', ['get', 'ix'], station ?? -1], '#ffb938', '#ffffff'];
    gl.setPaintProperty('d-station', 'line-color', fill);
    gl.setPaintProperty('d-dot', 'circle-color', fill);
    gl.setPaintProperty('d-end', 'icon-opacity', (routes ? ['case', mine, 1, 0.15] : ['case', on, 1, 0.35]) as any);
  }

  draw(features: Feature[]) {
    (this.gl.getSource('d-vehicles') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features });
  }

  /** Corners of the drawing, or of some lines in it. */
  points(routes?: string[]): LngLat[] {
    const mine = (r: string, night: boolean) => (routes ? routes.includes(r) : night === this.night);
    // Names stick out past the lines, and they scale with the drawing, so their size on it is known
    const names = routes ? [] : STATIONS.filter((s) => s.night === this.night).map(({ label: { text, side, at } }): LngLat => {
      const wide = (Math.max(...text.split('\n').map((t) => t.length)) * raw.size * 0.54 * raw.unit) / 96150;
      return [at[0] + (side.includes('left') ? wide : side.includes('right') ? -wide : 0), at[1]];
    });
    return [...names, ...LINES.filter((l) => mine(l.id, l.night)).flatMap((l) => l.path), ...ENDS.filter((e) => mine(e.r, e.night)).map((e) => e.at as LngLat)];
  }
}
