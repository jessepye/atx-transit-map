import { Map as MapGL, AttributionControl, GeoJSONSource, LngLatBounds, MercatorCoordinate, setWorkerUrl, type CustomLayerInterface, type ExpressionSpecification } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import type { Feature, FeatureCollection } from 'geojson';
import { Matrix4 } from 'three';
import { baseStyle, buildings3d, labelLayers, sky } from './style';
import { COLOR, KINDS, order, PALE, tier, type Network, type Pattern, type Stop } from './network';
import { STALE_S, type Fleet, type Vehicle } from './vehicles';
import { heading, metres, offset, type LngLat } from './geo';
import { arrowIcon, ICON_RATIO, iconLength, vehicleIcon } from './icons';
import { TRAINSETS } from './models';
import { Diagram, inDiagram, isNight, LINE_COLOR, STATIONS } from './diagram';
import { ease, Morph } from './morph';
import { VehicleScene, type Placement } from './scene';

setWorkerUrl(workerUrl);

/** Diagram is the subway-style drawing. Map is flat and north-up. 3D is tilted. Orbit is 3D, circling downtown by itself. */
export type Mode = 'diagram' | 'map' | '3d' | 'orbit';

const DOWNTOWN: LngLat = [-97.7473, 30.2676]; // Republic Square, where the bus lines meet
const ORIGIN = MercatorCoordinate.fromLngLat(DOWNTOWN);
const UNIT = ORIGIN.meterInMercatorCoordinateUnits();
/**
 * Zoomed out past here, vehicles become dots. Map is for reading routes, so it holds off on full
 * icons until you're close; 3D is for watching vehicles, so it brings them in sooner. Vehicles
 * on a route you've picked are always shown in full, since there are only a few.
 */
const dotsBelow = (mode: Mode) => (mode === 'map' ? 14.7 : 12.8);
const SHIELDS = [['shield-rare', 14.2], ['shield-regular', 12.4], ['shield-main', 10.8]] as const;
const MIN_ICON = 9;
/**
 * How much larger than life the 3D vehicles are, at every zoom. Big enough that Orbit shows
 * buses rather than specks; wider than their lane, but they still read as being on the street.
 */
const SCALE = 5;
const FAR_3D = 15.4; // zoomed out past this, the model arrows are too small to read
const LAP_S = 85; // one full circle, in seconds

const metresPerPixel = (zoom: number) => (156543 * Math.cos((30.27 * Math.PI) / 180)) / 2 ** zoom / 2;

/** Pixels from the ground up to a vehicle's number label in 3D. */
const lift = (zoom: number) => 16 + 1.15 * 2 ** (zoom - 12);

const NO_PADDING = { top: 0, right: 0, bottom: 0, left: 0 };
const mid = ([a, b]: [LngLat, LngLat]): LngLat => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

export type Hit = { vehicle: string } | { stop: number } | { station: number } | { routes: string[] } | null;

const kindColor = ['match', ['get', 'kind'], ...KINDS.flatMap((k) => [k.kind, k.color]), '#666'] as unknown as ExpressionSpecification;
const paleColor = ['match', ['get', 'kind'], ...Object.entries(PALE).flat(), '#d5d7d9'] as unknown as ExpressionSpecification;
/** Less frequent routes get a lighter line. Vehicles keep the full colour. */
const lineColor = ['case', ['==', ['get', 'tier'], 'regular'], ['match', ['get', 'kind'], 'local', '#8fb5ea', 'express', '#83c0b9', 'campus', '#e2b283', '#b4b8bd'], kindColor] as unknown as ExpressionSpecification;
const fc = (features: Feature[]): FeatureCollection => ({ type: 'FeatureCollection', features });

export class TransitMap {
  readonly gl: MapGL;
  private focus: string[] | null = null;
  private selected: string | null = null;
  mode: Mode = 'map';
  private started = false;
  private readonly scene: VehicleScene;
  private readonly signs = new Map<string, number>();
  private shown: { id: string; pos: LngLat; dim: boolean }[] = [];
  private turnedAt = 0;
  private orbitFrom = 0;
  private following: string | null = null;
  private followFrom = 0;

  readonly diagram: Diagram;
  private readonly morph: Morph;
  private morphing: { to: Mode; from: number; goal: number; start: number; ms: number } | null = null;
  /** The service last asked for while a morph was under way. */
  private waiting: [string[] | null, boolean, boolean] | null = null;
  /** Station names the diagram had room for, last time we saw it. */
  private readonly named = new Map<boolean, Set<number>>();
  private station: number | null = null;
  private buildingOpacity = 0.7;
  private running: string[] | null = null;
  private night = false;
  private live = true;
  private readonly mapLayers: string[] = [];

  get tilted() {
    return this.mode === '3d' || this.mode === 'orbit';
  }

  constructor(el: HTMLElement, private readonly net: Network, private readonly onPick: (hit: Hit) => void, private readonly onMode: (m: Mode) => void) {
    this.gl = new MapGL({ container: el, style: baseStyle, center: [-97.735, 30.285], zoom: 11.6, minZoom: 9, maxZoom: 20, maxPitch: 80, attributionControl: false, fadeDuration: 200, canvasContextAttributes: { antialias: true } });
    this.gl.addControl(new AttributionControl({ compact: true, customAttribution: 'Transit data: Texas Open Data Portal. Not an official transit agency map.' }), 'bottom-right');
    const text: [string, string][] = [];
    for (const p of net.patterns) {
      const r = net.routes.get(p.r)!, key = `${p.r}|${p.h}`;
      if (!this.signs.has(key)) this.signs.set(key, text.push([r.short, p.h || r.name]) - 1);
    }
    for (const r of net.routes.values()) this.signs.set(r.id, text.push([r.short, r.name]) - 1);
    this.scene = new VehicleScene(text);
    this.diagram = new Diagram(this.gl, net);
    this.morph = new Morph(this.gl, net, ORIGIN, UNIT, (id) => pill(net.routes.get(id)?.short ?? id, LINE_COLOR.get(id)!, isNight(id) ? '#171a21' : '#fff'));
  }

  async ready() {
    if (!this.gl.isStyleLoaded()) await new Promise<void>((ok) => this.gl.once('style.load', () => ok()));
    this.addLayers();
    this.gl.setSky(sky);
    this.mapLayers.push(...this.gl.getStyle().layers.map((l) => l.id), 'vehicle-3d');
    for (const [id, color] of LINE_COLOR) this.gl.addImage(`line-${id}`, pill(this.net.routes.get(id)?.short ?? id, color, isNight(id) ? '#171a21' : '#fff'), { pixelRatio: 2 });
    this.diagram.addLayers();
    this.gl.addLayer(this.morph.layer);
    // Faded by hand during a morph, so the map's own easing would only make them lag
    for (const [id, p] of [['d-paper', 'background-opacity'], ['d-lake', 'line-opacity'], ['route', 'line-opacity'], ['route-casing', 'line-opacity'], ['route-focus', 'line-opacity'], ['route-focus-casing', 'line-opacity'], ['focus-stop', 'circle-opacity'], ['focus-stop', 'circle-stroke-opacity'], ['building-3d', 'fill-extrusion-opacity']]) this.gl.setPaintProperty(id, `${p}-transition` as any, { duration: 0, delay: 0 });
    // Any grab of the map means "let me drive".
    for (const type of ['mousedown', 'touchstart', 'wheel'] as const) this.gl.on(type, () => {
      this.following = null;
      if (this.mode === 'orbit') this.setMode('3d', false);
    });
    this.gl.on('click', (e) => !this.morphing && this.onPick(this.hit(e.point.x, e.point.y)));
    this.gl.on('mousemove', (e) => {
      this.gl.getCanvas().style.cursor = this.hit(e.point.x, e.point.y) ? 'pointer' : '';
    });
  }

  private addLayers() {
    const { gl, net } = this;
    gl.addSource('routes', { type: 'geojson', data: fc(net.patterns.map((p, ix) => {
      const r = net.routes.get(p.r)!;
      return { type: 'Feature', properties: { r: p.r, kind: r.kind, tier: tier(r), ix, rank: order(r), usual: net.isUsual(p) }, geometry: { type: 'LineString', coordinates: net.paths[p.s].line } };
    })) });
    gl.addSource('route-names', { type: 'geojson', data: fc([...net.routes.values()].flatMap((r) => net.mainPatterns(r.id).slice(0, 1).map((p) => ({ type: 'Feature' as const, properties: { r: r.id, shield: tier(r) !== 'regular' ? 'shield-main' : r.daily >= 20 ? 'shield-regular' : 'shield-rare', first: -(Math.floor(order(r)) * 1000 + r.daily) }, geometry: { type: 'LineString' as const, coordinates: net.paths[p.s].line } })))) });
    gl.addSource('stops', { type: 'geojson', data: fc(net.stops.map((s) => ({ type: 'Feature', properties: { ix: s.ix }, geometry: { type: 'Point', coordinates: s.pos } }))) });
    gl.addSource('focus-stops', { type: 'geojson', data: fc([]) });
    gl.addSource('vehicles', { type: 'geojson', data: fc([]) });

    const width = (scale: number, extra = 0): any => {
      const at = (top: number, frequent: number, regular: number, edge: number) => ['+', edge, ['*', scale, ['match', ['get', 'tier'], 'top', top, 'frequent', frequent, regular]]];
      return ['interpolate', ['linear'], ['zoom'], 10, at(2.8, 1.7, 0.8, extra), 13, at(5, 3.2, 1.7, extra * 1.3), 16, at(8, 5.5, 3.6, extra * 1.6)];
    };
    const line = { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': ['get', 'rank'] } as any;
    gl.addLayer({ id: 'route-casing', type: 'line', source: 'routes', filter: ['get', 'usual'], layout: line, paint: { 'line-color': '#fff', 'line-width': width(1, 1.4), 'line-opacity': 0.7 } });
    gl.addLayer({ id: 'route', type: 'line', source: 'routes', filter: ['get', 'usual'], layout: line, paint: { 'line-color': lineColor, 'line-width': width(1) } });
    gl.addLayer({ id: 'route-focus-casing', type: 'line', source: 'routes', filter: ['boolean', false], layout: line, paint: { 'line-color': '#fff', 'line-width': width(1.5, 3.5) } });
    gl.addLayer({ id: 'route-focus', type: 'line', source: 'routes', filter: ['boolean', false], layout: line, paint: { 'line-color': kindColor, 'line-width': width(1.5, 1) } });
    gl.addLayer(this.vehicleLayer());
    gl.addLayer(buildings3d);
    gl.addLayer({ id: 'stop', type: 'circle', source: 'stops', minzoom: 14.7, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 14.7, 3, 17, 6], 'circle-color': '#fff', 'circle-stroke-color': '#5f6368', 'circle-stroke-width': 1.4 } });
    gl.addLayer({ id: 'focus-stop', type: 'circle', source: 'focus-stops', minzoom: 11, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, ['case', ['get', 'big'], 6, 1.8], 15, ['case', ['get', 'big'], 9, 5]], 'circle-color': ['case', ['get', 'big'], '#ffb938', '#fff'], 'circle-stroke-color': '#202124', 'circle-stroke-width': 1.6 } });
    for (const l of labelLayers) gl.addLayer(l);

    const fade: any = ['case', ['get', 'dim'], 0, ['get', 'stale'], 0.45, 1];
    // draw() decides which of the two each vehicle gets
    const asIcon: any = ['case', ['get', 'dot'], 0, fade], asDot: any = ['case', ['get', 'dot'], fade, 0];
    // Route numbers along the lines. Outlined, so they can't be mistaken for a vehicle's solid label.
    // Main routes are named first; ones with only a few trips a day wait until you're close.
    for (const [id, minzoom] of SHIELDS) {
      gl.addLayer({ id, type: 'symbol', source: 'route-names', minzoom, filter: ['==', ['get', 'shield'], id], layout: { 'icon-image': ['concat', 'shield-', ['get', 'r']], 'symbol-placement': 'line', 'symbol-spacing': 260, 'icon-rotation-alignment': 'viewport', 'icon-pitch-alignment': 'viewport', 'icon-size': ['interpolate', ['linear'], ['zoom'], 11, 0.8, 14, 1], 'icon-padding': 5, 'symbol-sort-key': ['get', 'first'] } });
    }
    gl.addLayer({ id: 'dot', type: 'circle', source: 'vehicles', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 2.6, 11, 4, 14.7, 6.5], 'circle-color': kindColor, 'circle-stroke-color': '#fff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 1, 12, 1.8], 'circle-opacity': asDot, 'circle-stroke-opacity': asDot } });
    // In 3D the number floats over the model. On the flat map the icon is the vehicle.
    // Sit just above a roof whose height on screen doubles with each zoom level
    const above: any = ['interpolate', ['exponential', 2], ['zoom'], 12, ['literal', [0, -lift(12)]], 20, ['literal', [0, -lift(20)]]];
    gl.addLayer({ id: 'pill', type: 'symbol', source: 'vehicles', minzoom: MIN_ICON, layout: { visibility: 'none', 'icon-image': ['concat', ['case', ['get', 'sel'], 'sel-', 'pill-'], ['get', 'r']], 'icon-offset': above, 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'symbol-sort-key': ['get', 'order'] }, paint: { 'icon-opacity': asIcon } });
    const grow: any = ['interpolate', ['linear'], ['zoom'], 10.4, 0.55, 12, 0.8, 14, 1.05, 17, 1.3];
    const ahead: any = ['match', ['get', 'kind'], ...KINDS.flatMap((k) => [k.kind, ['literal', [0, -(iconLength(k.kind) / 2 + 11)]]]), ['literal', [0, -34]]];
    const turned: any = { 'icon-size': grow, 'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'symbol-sort-key': ['get', 'order'] };
    gl.addLayer({ id: 'arrow', type: 'symbol', source: 'vehicles', minzoom: MIN_ICON, layout: { ...turned, 'icon-image': ['case', ['get', 'moving'], 'arrow-moving', 'arrow-stopped'], 'icon-rotate': ['get', 'bearing'], 'icon-offset': ahead }, paint: { 'icon-opacity': asIcon } });
    // From a distance in 3D the arrow rides on the number label, aimed the way the vehicle is going on screen
    gl.addLayer({ id: 'arrow-3d', type: 'symbol', source: 'vehicles', minzoom: MIN_ICON, maxzoom: FAR_3D, layout: { ...turned, visibility: 'none', 'icon-size': 0.8, 'icon-rotation-alignment': 'viewport', 'icon-pitch-alignment': 'viewport', 'icon-image': ['case', ['get', 'moving'], 'arrow-moving', 'arrow-stopped'], 'icon-rotate': ['get', 'aim'], 'icon-offset': ['array', 'number', 2, ['get', 'aimAt']] }, paint: { 'icon-opacity': asIcon } }, 'pill');
    gl.addLayer({ id: 'icon', type: 'symbol', source: 'vehicles', minzoom: MIN_ICON, layout: { ...turned, 'icon-image': ['concat', 'icon-', ['case', ['get', 'flip'], 'flip-', ''], ['case', ['get', 'sel'], 'sel-', ''], ['get', 'r']], 'icon-rotate': ['-', ['get', 'bearing'], 90] }, paint: { 'icon-opacity': asIcon } });

    for (const moving of [true, false]) gl.addImage(`arrow-${moving ? 'moving' : 'stopped'}`, arrowIcon(moving), { pixelRatio: ICON_RATIO });
    for (const r of net.routes.values()) {
      for (const flip of [false, true]) {
        for (const sel of [false, true]) gl.addImage(`icon-${flip ? 'flip-' : ''}${sel ? 'sel-' : ''}${r.id}`, vehicleIcon(r.short, r.kind, COLOR[r.kind], flip, sel), { pixelRatio: ICON_RATIO });
      }
      gl.addImage(`shield-${r.id}`, shield(r.short, COLOR[r.kind]), { pixelRatio: 2 });
      gl.addImage(`pill-${r.id}`, pill(r.short, COLOR[r.kind], '#fff'), { pixelRatio: 2 });
      gl.addImage(`sel-${r.id}`, pill(r.short, '#202124', '#ffb938'), { pixelRatio: 2 });
    }
  }

  /** Fingers and pointers are imprecise, so look around the tap: vehicles win, then stops, then lines. */
  private hit(x: number, y: number): Hit {
    const near = (layers: string[], r: number) => {
      const seen = this.gl.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers });
      if (seen.length < 2 || seen[0].geometry.type !== 'Point') return seen;
      const off = (f: any) => { const p = this.gl.project(f.geometry.coordinates); return Math.hypot(p.x - x, p.y - y); };
      return seen.sort((a, b) => off(a) - off(b));
    };
    if (this.mode === 'diagram') {
      const near = this.diagram.shown.filter((v) => !v.dim).map((v) => { const p = this.gl.project(v.pos); return { id: v.id, off: Math.hypot(p.x - x, p.y - y) }; }).sort((a, b) => a.off - b.off)[0];
      const at = (layers: string[], n: number) => this.gl.queryRenderedFeatures([[x - n, y - n], [x + n, y + n]], { layers });
      const station = at(['d-dot', 'd-station', 'd-station-edge'], 2)[0] ?? at(['d-name', 'd-name-hub'], 1)[0];
      if (station && !(near && near.off < 7)) return { station: Number(station.properties.ix) };
      if (near && near.off < 13) return { vehicle: near.id };
      const nearby = at(['d-dot', 'd-station-edge'], 9)[0];
      if (nearby) return { station: Number(nearby.properties.ix) };
      const lines = new Set(at(['d-end'], 2).concat(at(['d-line'], 4)).map((f) => String(f.properties.r)));
      return lines.size ? { routes: [...lines] } : null;
    }
    // A route number is an exact target, so it goes first.
    const [name] = near(SHIELDS.map(([id]) => id), 2);
    if (name) return { routes: [String(name.properties.r)] };
    // Then vehicles: the vehicle itself is a target, and so is its icon or number label.
    const live = this.shown.filter((v) => !v.dim), zoom = this.gl.getZoom();
    const dots = zoom < dotsBelow(this.mode) && this.focus === null;
    const reach = dots ? 11 : this.tilted ? Math.max(20, (8 * SCALE) / metresPerPixel(zoom)) : 18;
    const [best] = live.map((v) => { const p = this.gl.project(v.pos); return { id: v.id, off: Math.hypot(p.x - x, p.y - y) }; }).sort((a, b) => a.off - b.off);
    if (best && best.off < reach) return { vehicle: best.id };
    if (!dots) {
      const [mark] = near([this.tilted ? 'pill' : 'icon'], 6).filter((f) => !f.properties.dim);
      if (mark) return { vehicle: String(mark.properties.id) };
    }
    const [stop] = near(['focus-stop', 'stop'], 9);
    if (stop) return { stop: Number(stop.properties.ix) };
    const lines = new Set(near(['route-focus', 'route'], 7).map((f) => String(f.properties.r)));
    return lines.size ? { routes: [...lines] } : null;
  }

  private vehicleLayer(): CustomLayerInterface {
    const toWorld = new Matrix4().makeTranslation(ORIGIN.x, ORIGIN.y, 0).scale({ x: UNIT, y: -UNIT, z: UNIT } as any);
    return {
      id: 'vehicle-3d', type: 'custom', renderingMode: '3d',
      onAdd: (map, gl) => this.scene.init(map.getCanvas(), gl as WebGL2RenderingContext),
      render: (_gl, args) => {
        if (!this.tilted) return;
        const toClip = new Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]).multiply(toWorld);
        this.scene.render(toClip);
      },
    };
  }

  private drawDiagram(fleet: Fleet, now: number) {
    const wall = Date.now() / 1000;
    this.diagram.shown = [];
    this.lastReal.clear();
    const features: Feature[] = [];
    for (const { v, moving, along, pos } of this.vehicles(fleet, now)) {
      this.lastReal.set(v.id, pos);
      const spot = this.diagram.place(v.pattern, along);
      if (!spot) continue;
      const dim = this.focus !== null && !this.focus.includes(v.route.id);
      this.diagram.shown.push({ id: v.id, pos: spot.pos, dim });
      features.push({ type: 'Feature', properties: { id: v.id, bearing: spot.bearing, moving, dim, stale: wall - v.fix.time > STALE_S }, geometry: { type: 'Point', coordinates: spot.pos } });
    }
    this.diagram.draw(features);
  }

  draw(fleet: Fleet, now: number) {
    if (this.morph.clock && !this.morphing) this.moveVehicles(fleet, now);
    if (this.morphing) {
      this.drawMorph(fleet, now);
      return;
    }
    if (this.mode === 'diagram') {
      this.drawDiagram(fleet, now);
      return;
    }
    const wall = Date.now() / 1000, zoom = this.gl.getZoom(), turn = this.gl.getBearing();
    const metresPerPx = metresPerPixel(zoom);
    const c = this.gl.getCenter(), middle: LngLat = [c.lng, c.lat];
    const points: Feature[] = [], models: Placement[] = [];
    const local = (p: LngLat): [number, number] => { const m = MercatorCoordinate.fromLngLat(p); return [(m.x - ORIGIN.x) / UNIT, -(m.y - ORIGIN.y) / UNIT]; };
    const allDots = this.focus === null && zoom < dotsBelow(this.mode);
    this.shown = [];
    for (const { v, moving, pos: centre, bearing, path, along } of this.vehicles(fleet, now)) {
      const { kind } = v.route;
      const dim = this.focus !== null && !this.focus.includes(v.route.id);
      const selected = v.id === this.selected, stale = wall - v.fix.time > STALE_S;
      const at = (d: number) => (path ? path.beyond(along! + d) : offset(centre, bearing, d));
      // Sight along the length of the vehicle, so it turns smoothly through a kink in the line.
      const reach = this.tilted ? 6 * SCALE : 20 * metresPerPx;
      const facing = heading(at(-reach), at(reach));
      // Keep to the right, so vehicles going opposite ways don't drive through each other.
      const lane = kind === 'rail' ? 0 : this.tilted ? 1.6 * SCALE : (allDots ? 0 : 7) * metresPerPx;
      const pos = lane ? offset(centre, facing + 90, lane) : centre;
      // Tilted, the view runs to the horizon. Leave out what's too far away to read.
      if (this.tilted && !selected && zoom > 13 && metres(pos, middle) > 2600 * metresPerPx) continue;
      this.shown.push({ id: v.id, pos, dim });
      // Numbers read left to right, or bottom to top, however the vehicle and the map are turned.
      const onScreen = (((facing - turn) % 360) + 360) % 360;
      let aim = 0, aimAt = [0, 0];
      if (this.tilted && zoom < FAR_3D) {
        const from = this.gl.project(pos), to = this.gl.project(offset(pos, facing, 20));
        const a = Math.atan2(to.x - from.x, from.y - to.y), up = lift(zoom);
        aim = (a * 180) / Math.PI;
        // Offsets turn with the icon, so undo the turn for the part that should stay upright.
        aimAt = [-up * Math.sin(a), -22 - up * Math.cos(a)].map((n) => n / 0.8);
      }
      points.push({ type: 'Feature', properties: { id: v.id, r: v.route.id, kind, bearing: facing, aim, aimAt, flip: onScreen > 181 && onScreen < 359, moving, dim, dot: allDots, sel: selected, stale, order: selected ? 9 : kind === 'rail' ? 2 : kind === 'rapid' ? 1 : 0 }, geometry: { type: 'Point', coordinates: pos } });
      if (!this.tilted || dim || zoom < 12) continue;

      const set = TRAINSETS[kind === 'rail' ? 'rail' : kind === 'rapid' ? 'artic' : 'bus'];
      const sign = this.signs.get(`${v.route.id}|${v.pattern?.h}`) ?? this.signs.get(v.route.id)!;
      const look = { color: COLOR[kind], scale: SCALE, sign, selected, stale };
      const inLane = (d: number) => {
        const way = heading(at(d - 5 * SCALE), at(d + 5 * SCALE));
        return { p: lane ? offset(at(d), way + 90, lane) : at(d), way };
      };
      const joints = set.joints.map((j) => inLane(j * SCALE).p);
      set.sections.forEach((part, i) => {
        const [front, back] = [joints[i], joints[i + 1]];
        const [x, y] = local([(front[0] + back[0]) / 2, (front[1] + back[1]) / 2]);
        models.push({ ...look, model: part.model, x, y, heading: heading(back, front) + (part.turned ? 180 : 0) });
      });
      if (zoom < FAR_3D || this.mode === 'orbit') continue;
      const tip = inLane((set.joints[0] + 4) * SCALE), [x, y] = local(tip.p);
      models.push({ ...look, model: moving ? 'arrowMoving' : 'arrowStopped', x, y, heading: tip.way });
    }
    (this.gl.getSource('vehicles') as GeoJSONSource | undefined)?.setData(fc(points));
    if (this.tilted) {
      this.scene.place(models);
      this.gl.triggerRepaint();
    }
    const lead = this.following && this.shown.find((s) => s.id === this.following);
    if (lead && now > this.followFrom) this.gl.setCenter(lead.pos);
  }

  /** Advance the orbit. Called every animation frame. */
  turn(now: number) {
    const dt = Math.min(100, now - this.turnedAt);
    this.turnedAt = now;
    if (this.mode === 'orbit' && now > this.orbitFrom) this.gl.setBearing(this.gl.getBearing() + (dt / 1000) * (360 / LAP_S));
  }

  /** Which routes are running at the time being shown, and whether that's the present. */
  setService(running: string[] | null, night: boolean, live: boolean) {
    const same = night === this.night && live === this.live && String(running) === String(this.running);
    if (this.morphing) {
      this.waiting = [running, night, live];
      return;
    }
    if (same) return;
    const sheet = this.diagram.night;
    Object.assign(this, { running, night, live });
    this.restyle();
    if (this.mode === 'diagram' && this.diagram.night !== sheet) this.fitDiagram();
  }

  private restyle() {
    const { gl, focus, running } = this;
    // A line you've picked decides the sheet: asking for a Night Owl route at noon shows the night one.
    this.diagram.setNight(focus?.length ? focus.every(isNight) : this.night);
    this.diagram.highlight(focus, this.station, running);
    const on: any = running ? ['in', ['get', 'r'], ['literal', running]] : true;
    gl.setPaintProperty('route', 'line-color', focus ? paleColor : (['case', on, lineColor, '#dcdfe3'] as any));
    for (const id of ['route', 'route-casing']) gl.setLayoutProperty(id, 'line-sort-key', ['+', ['get', 'rank'], ['case', on, 20, 0]]);
    for (const [id] of SHIELDS) gl.setFilter(id, ['all', ['==', ['get', 'shield'], id], focus ? ['in', ['get', 'r'], ['literal', focus]] : on] as any);
  }

  /** Vehicles are only known for the present. */
  private vehicles(fleet: Fleet, now: number) {
    return this.live ? fleet.frame(now) : [];
  }

  /** Fade everything except these routes. Null shows the whole network. */
  highlight(routeIds: string[] | null, stops: Stop[] = [], bigStop: number | null = null, vehicle: string | null = null, station: number | null = null) {
    this.focus = routeIds;
    this.selected = vehicle;
    this.station = station;
    this.following = null;
    this.buildingOpacity = routeIds ? 0.35 : 0.7;
    const filter: any = routeIds ? ['in', ['get', 'r'], ['literal', routeIds]] : ['boolean', false];
    this.gl.setFilter('route-focus', filter);
    this.gl.setFilter('route-focus-casing', filter);
    this.restyle();
    this.gl.setPaintProperty('building-3d', 'fill-extrusion-opacity', this.buildingOpacity);
    this.gl.setPaintProperty('route-casing', 'line-opacity', routeIds ? 0 : 0.7);
    (this.gl.getSource('focus-stops') as GeoJSONSource).setData(fc(stops.map((s) => ({ type: 'Feature', properties: { ix: s.ix, big: s.ix === bigStop }, geometry: { type: 'Point', coordinates: s.pos } }))));
  }

  /** Everything animated needs frames as fast as the screen can show them. */
  get busy() {
    return this.morphing !== null;
  }

  setMode(mode: Mode, move = true) {
    const was = this.mode, { gl } = this;
    const flip = (was === 'diagram') !== (mode === 'diagram');
    // Changing your mind partway just turns the morph around
    if (this.morphing && !flip) this.settle();
    this.mode = mode;
    this.setGestures();
    this.onMode(mode);
    if (flip && move && this.started && motionOk()) {
      this.startMorph(mode);
      return;
    }
    if (this.morphing) this.settle();
    this.morph.clock = null;
    this.setLayers();
    this.started = true;
    if (mode === 'diagram') {
      gl.jumpTo({ pitch: 0, bearing: 0 });
      if (move) this.fitDiagram();
      return;
    }
    this.followFrom = performance.now() + 1450;
    if (!move) {
      gl.stop();
      return;
    }
    // The drawing isn't to scale, so its camera position means nothing on the real map.
    if (flip && mode !== 'orbit') gl.jumpTo({ center: DOWNTOWN, zoom: mode === 'map' ? 12.6 : 14.6 });
    const duration = motionOk() ? 1400 : 0;
    this.orbitFrom = performance.now() + duration + 50; // let the camera arrive before it turns
    if (mode === 'orbit') gl.easeTo({ ...this.orbitView(), padding: NO_PADDING, duration });
    else if (mode === '3d') gl.easeTo({ pitch: 58, bearing: gl.getBearing() || -18, zoom: Math.max(gl.getZoom(), 14.6), duration });
    else gl.easeTo({ pitch: 0, bearing: 0, zoom: Math.min(gl.getZoom(), 12.9), duration });
  }

  private orbitView() {
    return { center: DOWNTOWN, zoom: innerWidth <= 720 ? 14.7 : 15.1, pitch: 71, bearing: this.gl.getBearing() || -20 };
  }

  private setGestures() {
    const { gl } = this, turn = this.mode !== 'diagram';
    this.following = null;
    gl.dragRotate[turn ? 'enable' : 'disable']();
    gl.touchZoomRotate[turn ? 'enableRotation' : 'disableRotation']();
    gl.touchPitch[turn ? 'enable' : 'disable']();
  }

  private visible(ids: readonly string[], yes: boolean) {
    for (const id of ids) this.gl.setLayoutProperty(id, 'visibility', yes ? 'visible' : 'none');
  }

  /** Turn on exactly the layers this view uses. */
  private setLayers() {
    const { mode, gl } = this, on = this.tilted, diagram = mode === 'diagram';
    gl.setMaxZoom(diagram ? 12.6 : 20);
    this.visible(this.mapLayers, !diagram);
    this.visible(this.diagram.layers, diagram);
    if (diagram) return;
    this.visible(SHIELDS.map(([id]) => id), !on);
    this.visible(['pill', 'building-3d'], on);
    // In Orbit the vehicles are big enough to show their own direction, so skip the arrows.
    this.visible(['arrow-3d'], mode === '3d');
    this.visible(['icon', 'arrow', 'building'], !on);
    // Orbit is for looking, so drop the small print.
    this.visible(['stop', 'road-name'], mode !== 'orbit');
  }

  /** Do the morph's homework early. */
  prepare() {
    this.morph.prepare();
  }

  /** Between two views, 0 is the diagram and 1 is the map. */
  private progress(now: number): number {
    const m = this.morphing!;
    return m.from + (m.goal - m.from) * ease(Math.max(0, Math.min(1, (now - m.start) / m.ms)));
  }

  /** Turn the diagram into the real map, or back, with the camera moving along. See morph.ts. */
  private startMorph(to: Mode) {
    const { gl } = this, now = performance.now(), goal = to === 'diagram' ? 0 : 1;
    const from = this.morphing ? this.progress(now) : 1 - goal, ms = 600 + 2400 * Math.abs(goal - from);
    const { night } = this.diagram;
    if (!this.morphing && goal === 1) {
      const seen = gl.queryRenderedFeatures({ layers: ['d-name', 'd-name-hub'] }).map((f) => Number(f.properties.ix));
      if (seen.length && !this.focus) this.named.set(night, new Set(seen));
    }
    gl.stop();
    gl.setMaxZoom(20);
    this.morph.setLook({
      routes: this.focus, station: this.station, running: this.running, night, dots: this.focus === null && (to === 'map' || (to === 'diagram' && gl.getPitch() < 20 && gl.getZoom() < dotsBelow('map'))),
      names: this.named.get(night) ?? new Set(STATIONS.flatMap((s, ix) => (s.main ? [ix] : []))),
    });
    this.morphing = { to, from, goal, start: now, ms };
    this.morph.clock = () => ({ k: this.morphing ? this.progress(performance.now()) : goal, alpha: 1 });
    // The street map waits underneath a sheet of paper that fades. Of the transit on it, the moving
    // objects stand in for every line on the diagram, and the rest fades in around them.
    this.visible(this.diagram.layers, false);
    this.visible(this.mapLayers, true);
    this.visible([...SHIELDS.map(([id]) => id), 'stop', 'dot', 'icon', 'arrow', 'pill', 'arrow-3d', 'vehicle-3d'], false);
    this.visible(['building-3d'], (to !== 'map' && to !== 'diagram') || (to === 'diagram' && gl.getPitch() > 20));
    this.visible(['d-paper', 'd-lake'], true);
    const ours = this.morph.patterns(night).map((p) => this.net.patterns.indexOf(p));
    this.filterRoutes(['!', ['in', ['get', 'ix'], ['literal', ours]]]);
    this.orbitFrom = this.followFrom = now + ms + 80;
    this.clearPadding();
    gl.easeTo({ ...this.aim(to), duration: ms, easing: ease });
  }

  private filterRoutes(also: any = true) {
    for (const id of ['route', 'route-casing']) this.gl.setFilter(id, ['all', ['get', 'usual'], also] as any);
  }

  /** Where the camera should end up: on whatever is selected, or the usual view. */
  private aim(to: Mode): { center: LngLat; zoom: number; pitch: number; bearing: number } {
    const flat = { pitch: 0, bearing: 0 }, tilt = { pitch: 55, bearing: -18 };
    const around = (points: LngLat[], margin: number, most: number) => {
      const b = new LngLatBounds();
      for (const p of points) b.extend(p);
      const c = this.gl.cameraForBounds(b, { padding: this.padding(margin), bearing: 0, pitch: 0, maxZoom: most } as any);
      const at = c?.center ? (Array.isArray(c.center) ? c.center : [(c.center as any).lng, (c.center as any).lat]) : DOWNTOWN;
      return { center: at as LngLat, zoom: c?.zoom ?? 11 };
    };
    const lines = this.focus?.filter(inDiagram);
    if (to === 'diagram') {
      if (this.station !== null) return { ...this.beside(mid(STATIONS[this.station].bar), 11.6), ...flat };
      return { ...around(this.diagram.points(lines?.length === 1 ? lines : undefined), innerWidth <= 720 ? 10 : 24, 12), ...flat };
    }
    if (to === 'orbit') return this.orbitView();
    const pose = to === '3d' ? tilt : flat;
    if (this.selected) {
      const v = this.diagram.shown.find((x) => x.id === this.selected);
      if (v) return { ...this.beside(this.lastReal.get(v.id) ?? DOWNTOWN, to === '3d' ? 16.4 : 14.5), ...pose };
    }
    if (this.station !== null) return { ...this.beside(STATIONS[this.station].at, to === '3d' ? 15.8 : 14.8), ...pose };
    if (lines?.length) {
      const view = around(this.morph.extent(lines), 40, 14);
      return { ...view, zoom: view.zoom - (to === '3d' ? 0.45 : 0), ...pose }; // leaning over needs more room
    }
    return to === '3d' ? { center: DOWNTOWN, zoom: 14.6, ...tilt } : { center: DOWNTOWN, zoom: innerWidth <= 720 ? 11.2 : 11.7, ...flat };
  }

  /** A camera that puts a point in the middle of the space the panel leaves free. */
  private beside(p: LngLat, zoom: number): { center: LngLat; zoom: number } {
    const pad = this.padding(0), m = metresPerPixel(zoom);
    return { center: offset(offset(p, 270, ((pad.left - pad.right) / 2) * m), 0, ((pad.top - pad.bottom) / 2) * m), zoom };
  }

  private lastReal = new Map<string, LngLat>();

  /** Fades what stays put during a morph. The moving things are morph.ts's job. */
  private fades(k: number) {
    const { gl } = this, fade = (from: number, to: number) => Math.max(0, Math.min(1, (k - from) / (to - from)));
    gl.setPaintProperty('d-paper', 'background-opacity', 1 - fade(0.15, 0.8));
    gl.setPaintProperty('d-lake', 'line-opacity', 1 - fade(0.1, 0.5));
    // Other routes often share these streets, so they wait until the lines on the move have landed
    gl.setPaintProperty('route', 'line-opacity', fade(0.99, 1));
    gl.setPaintProperty('route-casing', 'line-opacity', this.focus ? 0 : 0.7 * fade(0.99, 1));
    for (const id of ['route-focus', 'route-focus-casing']) gl.setPaintProperty(id, 'line-opacity', fade(0.99, 1));
    for (const p of ['circle-opacity', 'circle-stroke-opacity'] as const) gl.setPaintProperty('focus-stop', p, fade(0.9, 1));
    gl.setPaintProperty('building-3d', 'fill-extrusion-opacity', this.buildingOpacity * fade(0.7, 1));
  }

  private drawMorph(fleet: Fleet, now: number) {
    this.fades(this.progress(now));
    this.moveVehicles(fleet, now);
    if (now >= this.morphing!.start + this.morphing!.ms) this.settle();
  }

  private moveVehicles(fleet: Fleet, now: number) {
    const wall = Date.now() / 1000;
    this.morph.setVehicles(this.vehicles(fleet, now).map(({ v, moving, pos, bearing, along }) => {
      const spot = this.diagram.place(v.pattern, along);
      return { r: v.route.id, kind: v.route.kind, pattern: v.pattern, along, from: spot?.pos ?? null, to: pos, fromBearing: spot?.bearing ?? bearing, toBearing: bearing, moving, stale: wall - v.fix.time > STALE_S };
    }));
  }

  /** End a morph, wherever it had got to, and hand over to the ordinary layers. */
  private settle() {
    const goal = this.mode === 'diagram' ? 0 : 1, done = performance.now();
    this.morphing = null;
    this.fades(1);
    this.gl.setPaintProperty('d-paper', 'background-opacity', 1);
    this.gl.setPaintProperty('d-lake', 'line-opacity', 1);
    this.filterRoutes();
    this.setLayers();
    // Stay on top, looking the same, until the layers underneath have had time to load; then go.
    this.morph.clock = () => {
      const t = performance.now() - done;
      if (t > 650) this.morph.clock = null;
      return { k: goal, alpha: 1 - Math.max(0, Math.min(1, (t - 350) / 300)) };
    };
    this.gl.triggerRepaint();
    if (this.mode !== 'diagram' && this.mode !== 'orbit') this.following = this.selected;
    if (this.waiting) this.setService(...this.waiting);
    this.waiting = null;
  }

  /** Frame the whole drawing, or just some of its lines. */
  fitDiagram(routes?: string[]) {
    this.gl.resize(); // the window may have changed shape a moment ago
    const b = new LngLatBounds();
    for (const p of this.diagram.points(routes)) b.extend(p);
    this.clearPadding();
    this.gl.fitBounds(b, { padding: this.padding(innerWidth <= 720 ? 10 : 24), duration: this.started && motionOk() ? 600 : 0 });
  }

  goStation(ix: number) {
    if (this.mode === 'diagram') this.go(mid(STATIONS[ix].bar), 11.6);
    else this.go(STATIONS[ix].at, 14.8);
  }

  /** Can this view show that route? */
  covers(route: string) {
    return this.mode !== 'diagram' || inDiagram(route);
  }

  fit(patterns: Pattern[]) {
    const b = new LngLatBounds();
    for (const p of patterns) for (const c of this.net.paths[p.s].line) b.extend(c);
    if (b.isEmpty()) return;
    if (!this.tilted) this.clearPadding();
    this.gl.fitBounds(b, { pitch: 0, bearing: 0, padding: this.padding(40), maxZoom: 14, duration: motionOk() ? 800 : 0 });
  }

  go(pos: LngLat, zoom = 15) {
    this.gl.easeTo({ center: pos, zoom: Math.max(this.gl.getZoom(), zoom), padding: this.padding(0), duration: motionOk() ? 700 : 0 });
  }

  /** Go to a vehicle and stay with it until the map is grabbed or something else is chosen. */
  follow(id: string, pos: LngLat, zoom: number) {
    this.go(pos, zoom);
    this.following = id;
    this.followFrom = performance.now() + (motionOk() ? 750 : 0);
  }

  /** Keep whatever we're showing clear of the panel, or of just the search bar when it's closed. */
  private padding(p: number) {
    const home = document.body.dataset.view === 'home';
    if (innerWidth <= 720) return { top: p + 30, left: p, right: p, bottom: p + (home ? 150 : innerHeight * 0.45) };
    return home ? { top: p + 56, right: p, bottom: p, left: p } : { top: p + 40, right: p, bottom: p, left: p + (innerWidth < 1000 ? 316 : 380) };
  }

  /** The camera remembers old padding and adds to it, so clear it without moving the view. */
  private clearPadding() {
    const box = this.gl.getContainer();
    this.gl.jumpTo({ center: this.gl.unproject([box.clientWidth / 2, box.clientHeight / 2]), padding: NO_PADDING });
  }
}

export const motionOk = () => !matchMedia('(prefers-reduced-motion: reduce)').matches;
export type { Vehicle };

const FONT = '600 27px "Barlow Semi Condensed", sans-serif';

/** White with a coloured edge: names a line, where a solid label names a vehicle. */
function shield(text: string, color: string): ImageData {
  const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  const font = '600 24px "Barlow Semi Condensed", sans-serif';
  c.font = font;
  const w = Math.max(34, Math.ceil(c.measureText(text).width) + 18), h = 34;
  c.canvas.width = w;
  c.canvas.height = h;
  c.font = font;
  c.fillStyle = '#ffffff';
  c.strokeStyle = color;
  c.lineWidth = 3;
  c.roundRect(2, 2, w - 4, h - 4, 13);
  c.fill();
  c.stroke();
  c.fillStyle = color;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(text, w / 2, h / 2 + 1.5);
  return c.getImageData(0, 0, w, h);
}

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
