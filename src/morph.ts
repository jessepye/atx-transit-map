import type { GeoJSONSource, Map as MapGL } from 'maplibre-gl';
import type { Feature } from 'geojson';
import { IDLE, LINES, STATIONS, trace } from './diagram';
import raw from './diagram.json';
import { Path, type LngLat } from './geo';
import { COLOR, tier, type Network } from './network';

/*
 * Slides the diagram onto the real map, or back. Every point drawn on a line has a real place it
 * stands for (diagram.ts knows, from the stations either side), so each just travels between the
 * two. Lines whose two directions use different streets split apart on the way.
 */
const SAMPLES = 280;
const layers = ['m-casing', 'm-line', 'm-station-edge', 'm-station', 'm-vehicle', 'm-name'];

interface Strand { night: boolean; r: string; tier: string; from: LngLat[]; to: LngLat[]; colors: [number[], number[]] }
export interface Focus { routes: string[] | null; station: number | null; running: string[] | null; night: boolean }
export interface MovingVehicle { id: string; r: string; from: LngLat; to: LngLat; fromBearing: number; toBearing: number; moving: boolean }

const mix = (a: LngLat, b: LngLat, k: number): LngLat => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const ramp = (x: number, from: number, to: number) => Math.max(0, Math.min(1, (x - from) / (to - from)));
export const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const metresPerPx = (zoom: number) => (156543 * Math.cos(0.528)) / 2 ** zoom / 2;

/** Matching points along one stop pattern: where each is on the diagram, and where it really is. */
export function strand(table: [number, number][], drawn: Path, real: Path): { from: LngLat[]; to: LngLat[] } {
  const at = new Set(table.map((t) => t[0]));
  for (let i = 0; i <= SAMPLES; i++) at.add((real.length * i) / SAMPLES);
  const from: LngLat[] = [], to: LngLat[] = [];
  let k = 1;
  for (const d of [...at].sort((a, b) => a - b)) {
    while (k < table.length - 1 && table[k][0] < d) k++;
    const [a, b] = [table[k - 1], table[k]];
    from.push(drawn.at(a[1] + (b[1] - a[1]) * ramp(d, a[0], b[0])).pos);
    to.push(real.at(d).pos);
  }
  return { from, to };
}

export class Morph {
  private strands: Strand[] | null = null;

  constructor(private readonly gl: MapGL, private readonly net: Network) {}

  addLayers() {
    const { gl } = this;
    for (const id of ['m-lines', 'm-stations', 'm-names', 'm-vehicles']) gl.addSource(id, { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, tolerance: 0 });
    const round = { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['get', 'rank'] } as any;
    gl.addLayer({ id: 'm-casing', type: 'line', source: 'm-lines', layout: round, paint: { 'line-color': '#ffffff' } });
    gl.addLayer({ id: 'm-line', type: 'line', source: 'm-lines', layout: round, paint: { 'line-color': ['get', 'color'], 'line-opacity': ['get', 'show'] } });
    gl.addLayer({ id: 'm-station-edge', type: 'line', source: 'm-stations', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#202124', 'line-opacity': ['get', 'show'] } });
    gl.addLayer({ id: 'm-station', type: 'line', source: 'm-stations', layout: { 'line-cap': 'round' }, paint: { 'line-color': ['case', ['get', 'on'], '#ffb938', '#ffffff'], 'line-opacity': ['get', 'show'] } });
    gl.addLayer({ id: 'm-vehicle', type: 'symbol', source: 'm-vehicles', layout: { 'icon-image': ['case', ['get', 'moving'], 'arrow-moving', 'arrow-stopped'], 'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map', 'icon-size': 0.6, 'icon-allow-overlap': true, 'icon-ignore-placement': true } });
    gl.addLayer({ id: 'm-name', type: 'symbol', source: 'm-names', layout: { 'text-field': ['get', 'name'], 'text-anchor': ['get', 'side'], 'text-justify': 'auto', 'text-max-width': 99, 'text-line-height': 1.1, 'text-font': ['Noto Sans Bold'], 'text-size': 11, 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': '#202124', 'text-halo-color': 'rgba(255,255,255,.9)', 'text-halo-width': 1.4 } });
    // We set these every frame, so the map's own easing would only make them lag
    for (const [id, props] of [['m-casing', ['line-width', 'line-opacity']], ['m-line', ['line-width']], ['m-station-edge', ['line-width']], ['m-station', ['line-width']], ['m-name', ['text-opacity', 'text-color', 'text-halo-color']], ['d-paper', ['background-opacity']], ['d-lake', ['line-opacity']], ['route', ['line-opacity']], ['route-casing', ['line-opacity']], ['building-3d', ['fill-extrusion-opacity']]] as const) {
      for (const p of props) gl.setPaintProperty(id, `${p}-transition` as any, { duration: 0, delay: 0 });
    }
    this.show(false);
  }

  show(on: boolean) {
    if (on && !this.strands) this.build();
    for (const id of layers) this.gl.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    if (!on) for (const id of ['m-lines', 'm-stations', 'm-names', 'm-vehicles']) this.set(id, []);
  }

  private set(id: string, features: Feature[]) {
    (this.gl.getSource(id) as GeoJSONSource).setData({ type: 'FeatureCollection', features });
  }

  private build() {
    this.strands = LINES.filter((l, i) => LINES.findIndex((x) => x.id === l.id) === i).flatMap((l) => {
      const route = this.net.routes.get(l.id);
      if (!route) return [];
      return this.net.mainPatterns(l.id).flatMap((p) => {
        const found = trace(this.net, p);
        if (!found) return [];
        return [{ night: l.night, r: l.id, tier: tier(route), ...strand(found.table, found.path, this.net.paths[p.s]), colors: [rgb(l.color), rgb(COLOR[route.kind])] as [number[], number[]] }];
      });
    });
  }

  /** Real extent of some lines, or all of them. */
  points(routes: string[]): LngLat[] {
    if (!this.strands) this.build();
    return this.strands!.filter((s) => routes.includes(s.r)).flatMap((s) => s.to);
  }

  /** k is how real it is: 0 is the diagram, 1 is the map. */
  draw(k: number, focus: Focus, vehicles: MovingVehicle[]) {
    const { gl } = this, zoom = gl.getZoom();
    const lit = (r: string) => !focus.routes || focus.routes.includes(r);
    const unit = raw.unit / metresPerPx(zoom); // one grid square of the diagram, in pixels
    const blend = (a: number, b: number) => a + (b - a) * k;
    const big = focus.routes ? 1.5 : 1;
    const on = (r: string) => !focus.running || focus.running.includes(r) || focus.routes !== null;
    const idle = [rgb(IDLE[Number(focus.night)]), rgb('#dcdfe3')];
    const stations = STATIONS.map((s, ix) => ({ s, ix })).filter(({ s }) => s.night === focus.night);

    this.set('m-lines', this.strands!.filter((s) => s.night === focus.night).map((s) => ({
      type: 'Feature',
      properties: { rank: (lit(s.r) ? 10 : 0) + (on(s.r) ? 5 : 0) + (s.tier === 'top' ? 1 : 0), show: lit(s.r) ? 1 : blend(0.13, 0.25), color: `rgb(${(on(s.r) ? s.colors : idle)[0].map((c, i) => Math.round(blend(c, (on(s.r) ? s.colors : idle)[1][i]))).join()})` },
      geometry: { type: 'LineString', coordinates: s.from.map((p, i) => mix(p, s.to[i], k)) },
    })));
    const streets = Math.max(2, Math.min(8, 3 + (zoom - 11) * 1.1)) * big;
    const width = blend(Math.min(14, unit * (focus.routes ? 0.34 : 0.28)), streets);
    gl.setPaintProperty('m-line', 'line-width', width);
    gl.setPaintProperty('m-casing', 'line-width', width + 2.4);
    gl.setPaintProperty('m-casing', 'line-opacity', focus.routes ? 0 : 0.7 * k);

    // Stations shrink from bars across several lines to a dot at the real place
    const gone = focus.routes ? 1 : 1 - ramp(k, 0.75, 1);
    const shown = (s: (typeof STATIONS)[number], ix: number) => (ix === focus.station || !focus.routes || s.lines.some((r) => focus.routes!.includes(r)) ? 1 : 0.12 * (1 - k));
    const speck = 0.00018;
    this.set('m-stations', stations.map(({ s, ix }) => ({
      type: 'Feature', properties: { on: ix === focus.station, show: shown(s, ix) * gone },
      geometry: { type: 'LineString', coordinates: [mix([s.bar[0][0] - speck, s.bar[0][1]], [s.at[0] - speck, s.at[1]], k), mix([s.bar[1][0] + speck, s.bar[1][1]], [s.at[0] + speck, s.at[1]], k)] },
    })));
    gl.setPaintProperty('m-station-edge', 'line-width', blend(Math.min(16, unit * 0.36), 8));
    gl.setPaintProperty('m-station', 'line-width', blend(Math.min(10, unit * 0.22), 5));

    // Only the names worth following, so it doesn't turn to soup halfway
    this.set('m-names', stations.flatMap(({ s, ix }) => {
      const mine = focus.station !== null ? ix === focus.station || shown(s, ix) === 1 && s.main : focus.routes ? shown(s, ix) === 1 : s.main;
      if (!mine) return [];
      const mid = mix(s.bar[0], s.bar[1], 0.5), reach = 1 - 0.35 * k;
      const p = mix(mid, s.at, k);
      return [{ type: 'Feature' as const, properties: { mine: ix === focus.station, name: s.label.text, side: s.label.side }, geometry: { type: 'Point' as const, coordinates: [p[0] + (s.label.at[0] - mid[0]) * reach, p[1] + (s.label.at[1] - mid[1]) * reach] } }];
    }));
    const dark = focus.night && k < 0.4;
    gl.setPaintProperty('m-name', 'text-color', dark ? '#e8eaed' : '#202124');
    gl.setPaintProperty('m-name', 'text-halo-color', dark ? 'rgba(23,26,33,.9)' : 'rgba(255,255,255,.9)');
    gl.setLayoutProperty('m-name', 'text-size', Math.max(8, Math.min(16, blend(unit * raw.size, 12))));
    gl.setPaintProperty('m-name', 'text-opacity', ['case', ['get', 'mine'], 1, 1 - (focus.routes ? ramp(k, 0.5, 0.85) : ramp(k, 0.3, 0.65))]);

    this.set('m-vehicles', vehicles.filter((v) => lit(v.r)).map((v) => {
      const turn = ((v.toBearing - v.fromBearing + 540) % 360) - 180;
      return { type: 'Feature', properties: { bearing: v.fromBearing + turn * k, moving: v.moving }, geometry: { type: 'Point', coordinates: mix(v.from, v.to, k) } };
    }));
  }
}

