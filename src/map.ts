import { Map as MapGL, AttributionControl, GeoJSONSource, LngLatBounds, setWorkerUrl, type ExpressionSpecification } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import type { Feature, FeatureCollection } from 'geojson';
import { baseStyle, buildings3d, labelLayers } from './style';
import { COLOR, KINDS, type Network, type Pattern, type Route, type Stop } from './network';
import { STALE_S, type Fleet, type Vehicle } from './vehicles';
import type { LngLat } from './geo';

setWorkerUrl(workerUrl);

export type Hit = { vehicle: string } | { stop: number } | { routes: string[] } | null;

const kindColor = ['match', ['get', 'kind'], ...KINDS.flatMap((k) => [k.kind, k.color]), '#666'] as unknown as ExpressionSpecification;
/** Solid pale versions for faded lines: see-through ones build up where routes overlap. */
const paleColor = ['match', ['get', 'kind'], 'rail', '#e3bccd', 'rapid', '#cdbde6', 'local', '#bfcae4', 'express', '#b9d2d7', 'campus', '#dcc9c8', '#c7c1d2'] as unknown as ExpressionSpecification;
const fc = (features: Feature[]): FeatureCollection => ({ type: 'FeatureCollection', features });

export class TransitMap {
  readonly gl: MapGL;
  private focus: string[] | null = null;
  private selected: string | null = null;
  tilted = false;

  constructor(el: HTMLElement, private readonly net: Network, private readonly onPick: (hit: Hit) => void) {
    this.gl = new MapGL({ container: el, style: baseStyle, center: [-97.735, 30.285], zoom: 11.6, minZoom: 9, maxZoom: 18, maxPitch: 65, attributionControl: false });
    this.gl.addControl(new AttributionControl({ compact: true, customAttribution: 'Transit data: Texas Open Data Portal. Not an official transit agency map.' }), 'bottom-right');
    this.gl.touchZoomRotate.enable();
  }

  async ready() {
    if (!this.gl.isStyleLoaded()) await new Promise<void>((ok) => this.gl.once('style.load', () => ok()));
    this.addLayers();
    this.gl.on('click', (e) => this.onPick(this.hit(e.point.x, e.point.y)));
    this.gl.on('mousemove', (e) => {
      this.gl.getCanvas().style.cursor = this.hit(e.point.x, e.point.y) ? 'pointer' : '';
    });
  }

  private addLayers() {
    const { gl, net } = this;
    const rank = (r: Route) => KINDS.length - KINDS.findIndex((k) => k.kind === r.kind);
    gl.addSource('routes', { type: 'geojson', data: fc(net.patterns.map((p) => {
      const r = net.routes.get(p.r)!;
      return { type: 'Feature', properties: { r: p.r, kind: r.kind, rank: rank(r) }, geometry: { type: 'LineString', coordinates: net.paths[p.s].line } };
    })) });
    gl.addSource('stops', { type: 'geojson', data: fc(net.stops.map((s) => ({ type: 'Feature', properties: { ix: s.ix }, geometry: { type: 'Point', coordinates: s.pos } }))) });
    gl.addSource('focus-stops', { type: 'geojson', data: fc([]) });
    gl.addSource('vehicles', { type: 'geojson', data: fc([]) });
    gl.addSource('boxes', { type: 'geojson', data: fc([]) });

    const width = (scale: number, extra = 0): any => ['interpolate', ['linear'], ['zoom'],
      10, ['+', extra, ['*', scale, ['match', ['get', 'kind'], ['rail', 'rapid'], 2.4, 'local', 1.1, 0.8]]],
      15, ['+', extra * 1.6, ['*', scale, ['match', ['get', 'kind'], ['rail', 'rapid'], 6, 'local', 3.4, 2.6]]]];
    const line = { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': ['get', 'rank'] } as any;
    gl.addLayer({ id: 'route-casing', type: 'line', source: 'routes', layout: line, paint: { 'line-color': '#fff', 'line-width': width(1, 1.4), 'line-opacity': 0.7 } });
    gl.addLayer({ id: 'route', type: 'line', source: 'routes', layout: line, paint: { 'line-color': kindColor, 'line-width': width(1) } });
    gl.addLayer({ id: 'route-focus-casing', type: 'line', source: 'routes', filter: ['boolean', false], layout: line, paint: { 'line-color': '#fff', 'line-width': width(1.5, 3.5) } });
    gl.addLayer({ id: 'route-focus', type: 'line', source: 'routes', filter: ['boolean', false], layout: line, paint: { 'line-color': kindColor, 'line-width': width(1.5, 1) } });
    gl.addLayer(buildings3d);
    gl.addLayer({ id: 'stop', type: 'circle', source: 'stops', minzoom: 13.5, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 13.5, 2, 17, 6], 'circle-color': '#fff', 'circle-stroke-color': '#4a3b61', 'circle-stroke-width': 1.4 } });
    gl.addLayer({ id: 'focus-stop', type: 'circle', source: 'focus-stops', minzoom: 11, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, ['case', ['get', 'big'], 6, 1.8], 15, ['case', ['get', 'big'], 9, 5]], 'circle-color': ['case', ['get', 'big'], '#ffb938', '#fff'], 'circle-stroke-color': '#2b1a40', 'circle-stroke-width': 1.6 } });
    for (const l of labelLayers) gl.addLayer(l);

    gl.addLayer({ id: 'box', type: 'fill-extrusion', source: 'boxes', layout: { visibility: 'none' }, paint: { 'fill-extrusion-color': ['case', ['get', 'sel'], '#ffb938', kindColor], 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-vertical-gradient': true } });
    const fade: any = ['case', ['get', 'dim'], 0.15, ['get', 'stale'], 0.45, 1];
    gl.addLayer({ id: 'dot', type: 'circle', source: 'vehicles', maxzoom: 11.4, filter: ['!', ['get', 'hot']], paint: { 'circle-radius': ['case', ['get', 'sel'], 8, 4.5], 'circle-color': kindColor, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5, 'circle-opacity': fade, 'circle-stroke-opacity': fade } });
    gl.addLayer({ id: 'arrow', type: 'symbol', source: 'vehicles', minzoom: 12.5, layout: { 'icon-image': ['concat', 'arrow-', ['get', 'kind']], 'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-offset': [0, -21] }, paint: { 'icon-opacity': fade } });
    gl.addLayer({ id: 'pill', type: 'symbol', source: 'vehicles', minzoom: 11.4, layout: { 'icon-image': ['concat', ['case', ['get', 'sel'], 'sel-', 'pill-'], ['get', 'r']], 'icon-size': ['interpolate', ['linear'], ['zoom'], 11.4, 0.72, 13.5, 1], 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'symbol-sort-key': ['get', 'order'] }, paint: { 'icon-opacity': fade } });
    gl.addLayer({ id: 'pill-far', type: 'symbol', source: 'vehicles', maxzoom: 11.4, filter: ['get', 'hot'], layout: { 'icon-image': ['concat', ['case', ['get', 'sel'], 'sel-', 'pill-'], ['get', 'r']], 'icon-size': 0.8, 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'symbol-sort-key': ['get', 'order'] }, paint: { 'icon-opacity': fade } });

    for (const r of net.routes.values()) {
      gl.addImage(`pill-${r.id}`, pill(r.short, COLOR[r.kind], '#fff'), { pixelRatio: 2 });
      gl.addImage(`sel-${r.id}`, pill(r.short, '#2b1a40', '#ffb938'), { pixelRatio: 2 });
    }
    for (const k of KINDS) gl.addImage(`arrow-${k.kind}`, arrow(k.color), { pixelRatio: 2 });
  }

  /** Fingers and pointers are imprecise, so look around the tap: vehicles win, then stops, then lines. */
  private hit(x: number, y: number): Hit {
    const near = (layers: string[], r: number) => {
      const seen = this.gl.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers });
      if (seen.length < 2 || seen[0].geometry.type !== 'Point') return seen;
      const off = (f: any) => { const p = this.gl.project(f.geometry.coordinates); return Math.hypot(p.x - x, p.y - y); };
      return seen.sort((a, b) => off(a) - off(b));
    };
    const usable = near(['dot', 'pill', 'pill-far'], 12).filter((f) => !f.properties.dim);
    if (usable.length) return { vehicle: String(usable[0].properties.id) };
    const [stop] = near(['focus-stop', 'stop'], 9);
    if (stop) return { stop: Number(stop.properties.ix) };
    const lines = new Set(near(['route-focus', 'route'], 7).map((f) => String(f.properties.r)));
    return lines.size ? { routes: [...lines] } : null;
  }

  draw(fleet: Fleet, now: number) {
    const wall = Date.now() / 1000;
    const metresPerPx = (156543 * Math.cos(0.528)) / 2 ** this.gl.getZoom() / 2;
    const points: Feature[] = [], boxes: Feature[] = [];
    for (const { v, pos, bearing } of fleet.frame(now)) {
      const dim = this.focus !== null && !this.focus.includes(v.route.id);
      const properties = { id: v.id, r: v.route.id, kind: v.route.kind, bearing, dim, hot: this.focus !== null && !dim, sel: v.id === this.selected, stale: wall - v.fix.time > STALE_S, order: v.id === this.selected ? 9 : v.route.kind === 'rail' ? 2 : v.route.kind === 'rapid' ? 1 : 0 };
      points.push({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: pos } });
      if (this.tilted && !dim) boxes.push(box(pos, bearing, Math.max(13, metresPerPx * 34) * (v.route.kind === 'rail' ? 1.8 : 1), Math.max(4, metresPerPx * 13), properties));
    }
    (this.gl.getSource('vehicles') as GeoJSONSource | undefined)?.setData(fc(points));
    if (this.tilted) (this.gl.getSource('boxes') as GeoJSONSource | undefined)?.setData(fc(boxes));
  }

  /** Fade everything except these routes. Null shows the whole network. */
  highlight(routeIds: string[] | null, stops: Stop[] = [], bigStop: number | null = null, vehicle: string | null = null) {
    this.focus = routeIds;
    this.selected = vehicle;
    const filter: any = routeIds ? ['in', ['get', 'r'], ['literal', routeIds]] : ['boolean', false];
    this.gl.setFilter('route-focus', filter);
    this.gl.setFilter('route-focus-casing', filter);
    this.gl.setPaintProperty('route', 'line-color', routeIds ? paleColor : kindColor);
    this.gl.setPaintProperty('route-casing', 'line-opacity', routeIds ? 0 : 0.7);
    (this.gl.getSource('focus-stops') as GeoJSONSource).setData(fc(stops.map((s) => ({ type: 'Feature', properties: { ix: s.ix, big: s.ix === bigStop }, geometry: { type: 'Point', coordinates: s.pos } }))));
  }

  setTilt(on: boolean) {
    this.tilted = on;
    for (const id of ['building-3d', 'box']) this.gl.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    this.gl.setLayoutProperty('arrow', 'visibility', on ? 'none' : 'visible');
    this.gl.setLayoutProperty('pill', 'icon-offset', on ? [0, -26] : [0, 0]);
    this.gl.easeTo({ pitch: on ? 58 : 0, bearing: on ? -18 : 0, zoom: on ? Math.max(this.gl.getZoom(), 14.2) : this.gl.getZoom(), duration: motionOk() ? 900 : 0 });
  }

  fit(patterns: Pattern[]) {
    const b = new LngLatBounds();
    for (const p of patterns) for (const c of this.net.paths[p.s].line) b.extend(c);
    if (!b.isEmpty()) this.gl.fitBounds(b, { padding: this.padding(40), maxZoom: 14, duration: motionOk() ? 800 : 0 });
  }

  go(pos: LngLat, zoom = 15) {
    this.gl.easeTo({ center: pos, zoom: Math.max(this.gl.getZoom(), zoom), padding: this.padding(0), duration: motionOk() ? 700 : 0 });
  }

  /** Keep whatever we're showing clear of the panel. */
  private padding(p: number) {
    return innerWidth <= 720 ? { top: p, left: p, right: p, bottom: p + innerHeight * 0.45 } : { top: p, right: p, bottom: p, left: p + 380 };
  }
}

export const motionOk = () => !matchMedia('(prefers-reduced-motion: reduce)').matches;
export type { Vehicle };

function box([lon, lat]: LngLat, bearing: number, length: number, width: number, properties: Record<string, unknown>): Feature {
  const t = (bearing * Math.PI) / 180, s = Math.sin(t), c = Math.cos(t);
  const at = (f: number, r: number) => [lon + (f * s + r * c) / 96140, lat + (f * c - r * s) / 110850];
  const L = length / 2, W = width / 2;
  return { type: 'Feature', properties: { ...properties, h: width * 1.1 }, geometry: { type: 'Polygon', coordinates: [[at(L, W), at(L, -W), at(-L, -W), at(-L, W), at(L, W)]] } };
}

const FONT = '600 27px "Barlow Semi Condensed", sans-serif';

function pill(text: string, bg: string, fg: string): ImageData {
  const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  c.font = FONT;
  const w = Math.max(44, Math.ceil(c.measureText(text).width) + 22), h = 40;
  c.canvas.width = w;
  c.canvas.height = h;
  c.font = FONT;
  c.fillStyle = '#fff';
  c.roundRect(0, 0, w, h, 11);
  c.fill();
  c.beginPath();
  c.fillStyle = bg;
  c.roundRect(3, 3, w - 6, h - 6, 8);
  c.fill();
  c.fillStyle = fg;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(text, w / 2, h / 2 + 1.5);
  return c.getImageData(0, 0, w, h);
}

function arrow(color: string): ImageData {
  const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  c.canvas.width = 26;
  c.canvas.height = 20;
  c.beginPath();
  c.moveTo(13, 3);
  c.lineTo(22, 16);
  c.lineTo(4, 16);
  c.closePath();
  c.lineJoin = 'round';
  c.lineWidth = 5;
  c.strokeStyle = '#fff';
  c.stroke();
  c.fillStyle = color;
  c.fill();
  return c.getImageData(0, 0, 26, 20);
}
