import { Map as MapGL, AttributionControl, GeoJSONSource, LngLatBounds, MercatorCoordinate, setWorkerUrl, type CustomLayerInterface, type ExpressionSpecification } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import type { Feature, FeatureCollection } from 'geojson';
import { Matrix4 } from 'three';
import { baseStyle, buildings3d, labelLayers, sky } from './style';
import { COLOR, KINDS, tier, type Network, type Pattern, type Route, type Stop } from './network';
import { STALE_S, type Fleet, type Vehicle } from './vehicles';
import { heading, metres, offset, type LngLat } from './geo';
import { arrowIcon, ICON_RATIO, iconLength, vehicleIcon } from './icons';
import { TRAINSETS } from './models';
import { Diagram, inDiagram, LINE_COLOR, STATIONS } from './diagram';
import { VehicleScene, type Placement } from './scene';

setWorkerUrl(workerUrl);

/** Diagram is the subway-style drawing. Map is flat and north-up. 3D is tilted. Orbit is 3D, circling downtown by itself. */
export type Mode = 'diagram' | 'map' | '3d' | 'orbit';

const DOWNTOWN: LngLat = [-97.7427, 30.2681]; // Congress Avenue around 6th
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

export type Hit = { vehicle: string } | { stop: number } | { station: number } | { routes: string[] } | null;

const kindColor = ['match', ['get', 'kind'], ...KINDS.flatMap((k) => [k.kind, k.color]), '#666'] as unknown as ExpressionSpecification;
/** Solid pale versions for faded lines: see-through ones build up where routes overlap. */
const paleColor = ['match', ['get', 'kind'], 'rail', '#f3cfcc', 'rapid', '#dfcdf0', 'local', '#c6d8f1', 'express', '#c0dcd9', 'campus', '#eddac7', '#d5d7d9'] as unknown as ExpressionSpecification;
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
  private readonly mapLayers: string[] = [];

  get tilted() {
    return this.mode === '3d' || this.mode === 'orbit';
  }

  constructor(el: HTMLElement, private readonly net: Network, private readonly onPick: (hit: Hit) => void, private readonly onMode: (m: Mode) => void) {
    this.gl = new MapGL({ container: el, style: baseStyle, center: [-97.735, 30.285], zoom: 11.6, minZoom: 9, maxZoom: 20, maxPitch: 80, attributionControl: false, canvasContextAttributes: { antialias: true } });
    this.gl.addControl(new AttributionControl({ compact: true, customAttribution: 'Transit data: Texas Open Data Portal. Not an official transit agency map.' }), 'bottom-right');
    const text: [string, string][] = [];
    for (const p of net.patterns) {
      const r = net.routes.get(p.r)!, key = `${p.r}|${p.h}`;
      if (!this.signs.has(key)) this.signs.set(key, text.push([r.short, p.h || r.name]) - 1);
    }
    for (const r of net.routes.values()) this.signs.set(r.id, text.push([r.short, r.name]) - 1);
    this.scene = new VehicleScene(text);
    this.diagram = new Diagram(this.gl, net);
  }

  async ready() {
    if (!this.gl.isStyleLoaded()) await new Promise<void>((ok) => this.gl.once('style.load', () => ok()));
    this.addLayers();
    this.gl.setSky(sky);
    this.mapLayers.push(...this.gl.getStyle().layers.map((l) => l.id), 'vehicle-3d');
    for (const [id, color] of LINE_COLOR) this.gl.addImage(`line-${id}`, pill(this.net.routes.get(id)?.short ?? id, color, '#fff'), { pixelRatio: 2 });
    this.diagram.addLayers();
    // Any grab of the map means "let me drive".
    for (const type of ['mousedown', 'touchstart', 'wheel'] as const) this.gl.on(type, () => {
      this.following = null;
      if (this.mode === 'orbit') this.setMode('3d', false);
    });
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
      return { type: 'Feature', properties: { r: p.r, kind: r.kind, tier: tier(r), rank: rank(r) + (tier(r) === 'frequent' ? 0.5 : 0), usual: net.isUsual(p) }, geometry: { type: 'LineString', coordinates: net.paths[p.s].line } };
    })) });
    gl.addSource('route-names', { type: 'geojson', data: fc([...net.routes.values()].flatMap((r) => net.mainPatterns(r.id).slice(0, 1).map((p) => ({ type: 'Feature' as const, properties: { r: r.id, shield: tier(r) !== 'regular' ? 'shield-main' : r.daily >= 20 ? 'shield-regular' : 'shield-rare', first: -(rank(r) * 1000 + r.daily) }, geometry: { type: 'LineString' as const, coordinates: net.paths[p.s].line } })))) });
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
    const features: Feature[] = [];
    for (const { v, moving, along } of fleet.frame(now)) {
      const spot = this.diagram.place(v.pattern, along);
      if (!spot) continue;
      const dim = this.focus !== null && !this.focus.includes(v.route.id);
      this.diagram.shown.push({ id: v.id, pos: spot.pos, dim });
      features.push({ type: 'Feature', properties: { id: v.id, bearing: spot.bearing, moving, dim, stale: wall - v.fix.time > STALE_S }, geometry: { type: 'Point', coordinates: spot.pos } });
    }
    this.diagram.draw(features);
  }

  draw(fleet: Fleet, now: number) {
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
    for (const { v, moving, pos: centre, bearing, path, along } of fleet.frame(now)) {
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

  /** Fade everything except these routes. Null shows the whole network. */
  highlight(routeIds: string[] | null, stops: Stop[] = [], bigStop: number | null = null, vehicle: string | null = null, station: number | null = null) {
    this.diagram.highlight(routeIds, station);
    this.focus = routeIds;
    this.selected = vehicle;
    this.following = null;
    const filter: any = routeIds ? ['in', ['get', 'r'], ['literal', routeIds]] : ['boolean', false];
    this.gl.setFilter('route-focus', filter);
    this.gl.setFilter('route-focus-casing', filter);
    for (const [id] of SHIELDS) this.gl.setFilter(id, routeIds ? ['all', ['==', ['get', 'shield'], id], filter] : ['==', ['get', 'shield'], id]);
    this.gl.setPaintProperty('route', 'line-color', routeIds ? paleColor : lineColor);
    this.gl.setPaintProperty('building-3d', 'fill-extrusion-opacity', routeIds ? 0.35 : 0.7);
    this.gl.setPaintProperty('route-casing', 'line-opacity', routeIds ? 0 : 0.7);
    (this.gl.getSource('focus-stops') as GeoJSONSource).setData(fc(stops.map((s) => ({ type: 'Feature', properties: { ix: s.ix, big: s.ix === bigStop }, geometry: { type: 'Point', coordinates: s.pos } }))));
  }

  setMode(mode: Mode, move = true) {
    const was = this.mode;
    this.mode = mode;
    const on = this.tilted, { gl } = this;
    const flip = (was === 'diagram') !== (mode === 'diagram') || !this.started;
    if (flip) {
      const show = (ids: string[], yes: boolean) => { for (const id of ids) gl.setLayoutProperty(id, 'visibility', yes ? 'visible' : 'none'); };
      show(this.mapLayers, mode !== 'diagram');
      show(this.diagram.layers, mode === 'diagram');
      this.started = true;
    }
    if (mode === 'diagram') {
      this.following = null;
      gl.dragRotate.disable();
      gl.touchZoomRotate.disableRotation();
      gl.touchPitch.disable();
      this.onMode(mode);
      gl.setMaxZoom(12.6);
      gl.jumpTo({ pitch: 0, bearing: 0 });
      if (move) this.fitDiagram();
      return;
    }
    gl.setMaxZoom(20);
    gl.dragRotate.enable();
    gl.touchZoomRotate.enableRotation();
    gl.touchPitch.enable();
    // The drawing isn't to scale, so its camera position means nothing on the real map.
    if (flip && move && mode !== 'orbit') gl.jumpTo({ center: DOWNTOWN, zoom: mode === 'map' ? 12.6 : 14.6 });
    for (const [id] of SHIELDS) gl.setLayoutProperty(id, 'visibility', on ? 'none' : 'visible');
    gl.setLayoutProperty('pill', 'visibility', on ? 'visible' : 'none');
    // In Orbit the vehicles are big enough to show their own direction, so skip the arrows.
    gl.setLayoutProperty('arrow-3d', 'visibility', mode === '3d' ? 'visible' : 'none');
    for (const id of ['icon', 'arrow']) gl.setLayoutProperty(id, 'visibility', on ? 'none' : 'visible');
    gl.setLayoutProperty('building-3d', 'visibility', on ? 'visible' : 'none');
    gl.setLayoutProperty('building', 'visibility', on ? 'none' : 'visible');
    // Orbit is for looking, so drop the small print.
    for (const id of ['stop', 'road-name']) gl.setLayoutProperty(id, 'visibility', mode === 'orbit' ? 'none' : 'visible');
    if (mode === 'orbit') this.following = null;
    this.followFrom = performance.now() + 1450;
    this.onMode(mode);
    if (!move) {
      gl.stop();
      return;
    }
    const none = { top: 0, right: 0, bottom: 0, left: 0 };
    const duration = motionOk() ? 1400 : 0;
    this.orbitFrom = performance.now() + duration + 50; // let the camera arrive before it turns
    if (mode === 'orbit') gl.easeTo({ center: DOWNTOWN, zoom: innerWidth <= 720 ? 14.7 : 15.1, pitch: 71, bearing: gl.getBearing() || -20, padding: none, duration });
    else if (mode === '3d') gl.easeTo({ pitch: 58, bearing: gl.getBearing() || -18, zoom: Math.max(gl.getZoom(), 14.6), duration });
    else gl.easeTo({ pitch: 0, bearing: 0, zoom: Math.min(gl.getZoom(), 12.9), duration });
  }

  /** Frame the whole drawing, or just some of its lines. */
  fitDiagram(routes?: string[]) {
    const b = new LngLatBounds();
    for (const p of this.diagram.points(routes)) b.extend(p);
    this.gl.fitBounds(b, { padding: this.padding(34), duration: this.started && motionOk() ? 600 : 0 });
  }

  goStation(ix: number) {
    const [a, b] = STATIONS[ix].bar;
    this.go([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], 11.6);
  }

  /** Can this view show that route? */
  covers(route: string) {
    return this.mode !== 'diagram' || inDiagram(route);
  }

  fit(patterns: Pattern[]) {
    const b = new LngLatBounds();
    for (const p of patterns) for (const c of this.net.paths[p.s].line) b.extend(c);
    if (!b.isEmpty()) this.gl.fitBounds(b, { pitch: 0, bearing: 0, padding: this.padding(40), maxZoom: 14, duration: motionOk() ? 800 : 0 });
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

  /** Keep whatever we're showing clear of the panel. */
  private padding(p: number) {
    return innerWidth <= 720 ? { top: p, left: p, right: p, bottom: p + (document.body.dataset.view === 'home' ? 120 : innerHeight * 0.45) } : { top: p, right: p, bottom: p, left: p + 380 };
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
