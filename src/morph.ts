import type { CustomLayerInterface, CustomRenderMethodInput, Map as MapGL } from 'maplibre-gl';
import { Matrix4 } from 'three';
import { ENDS, IDLE, isNight, LINES, NAME_SIZE, PAPER, STATIONS, trace, UNIT_M } from './diagram';
import { type LngLat, metres, Path } from './geo';
import { arrowIcon, ICON_RATIO } from './icons';
import { COLOR, order, PALE, tier, type Kind, type Network, type Pattern } from './network';

/*
 * Turns the diagram into the real map and back.
 *
 * Every line, station, name, badge and bus is one object that knows two places: where it's drawn
 * on the diagram and where it really is. The graphics card slides them all between the two from a
 * single number, k: 0 is the diagram, 1 is the map. At k = 0 this looks exactly like the diagram's
 * own layers and at k = 1 exactly like the map's, so swapping to those at the ends can't be seen.
 *
 * The two directions of a route travel as one line. Only near the end do they part, and only where
 * they really use different streets.
 */
const SAMPLES = 160;
const APART = 280; // metres between the two directions beyond which they aren't "the same street"

type XY = [number, number];
export interface Strand { r: string; night: boolean; pattern: Pattern; order: number; tier: string; kind: Kind; color: string; real: number[]; from: LngLat[]; mid: LngLat[]; to: LngLat[] }
export interface Look { routes: string[] | null; station: number | null; running: string[] | null; night: boolean; names: Set<number>; dots: boolean }
export interface MovingVehicle { r: string; kind: Kind; pattern?: Pattern; along?: number; from: LngLat | null; to: LngLat; fromBearing: number; toBearing: number; moving: boolean; stale: boolean }

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const ramp = (x: number, from: number, to: number) => { const t = clamp((x - from) / (to - from)); return t * t * (3 - 2 * t); };
const blend = (a: number, b: number, k: number) => a + (b - a) * k;
const mix = (a: LngLat, b: LngLat, k: number): LngLat => [blend(a[0], b[0], k), blend(a[1], b[1], k)];
export const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const part = (k: number) => ramp(k, 0.55, 1);
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const tint = (a: number[], b: number[], k: number) => a.map((x, i) => blend(x, b[i], k));
const steps = (z: number, stops: [number, number][]) => {
  let i = 1;
  while (i < stops.length - 1 && stops[i][0] < z) i++;
  const [a, b] = [stops[i - 1], stops[i]];
  return blend(a[1], b[1], clamp((z - a[0]) / (b[0] - a[0])));
};

/** Look up one column of a rising table from the other. Holds steady past the ends. */
function lookup(table: [number, number][], x: number): number {
  let i = 1;
  while (i < table.length - 1 && table[i][0] < x) i++;
  const [a, b] = [table[i - 1], table[i]];
  return b[0] === a[0] ? a[1] : a[1] + (b[1] - a[1]) * clamp((x - a[0]) / (b[0] - a[0]));
}

/**
 * Points along one version of a route: a direction, or a branch. `leads` are the versions already
 * done. Wherever this one is close to one of them, it starts out and travels exactly on top of it.
 */
interface Version { table: [number, number][]; drawn: Path; real: Path }
export function strand({ table, drawn, real }: Version, leads: Version[] = []) {
  const at = new Set([0, real.length, ...real.cum, ...table.map((t) => t[0])]);
  for (let i = 1; i < SAMPLES; i++) at.add((real.length * i) / SAMPLES);
  // Corners of the drawing, found on the real line, so it starts out drawn exactly
  const back = table.map(([a, b]) => [b, a] as [number, number]);
  if (back[0][0] > back[back.length - 1][0]) back.reverse();
  for (const c of drawn.cum) if (c > back[0][0] && c < back[back.length - 1][0]) at.add(lookup(back, c));

  const guides = leads.map((lead) => ({ ...lead, inverse: lead.table.map(([a, b]) => [b, a] as [number, number]).sort((a, b) => a[0] - b[0]) }));
  // Turn where they turn, too
  for (const g of guides) {
    for (const c of g.drawn.cum) {
      const d = real.locate(g.real.at(lookup(g.inverse, c)).pos, lookup(back, c), APART);
      if (d !== null) at.add(d);
    }
  }

  const out = { real: [] as number[], from: [] as LngLat[], mid: [] as LngLat[], to: [] as LngLat[] };
  const add = (d: number, from: LngLat, mid: LngLat, to: LngLat) => { out.real.push(d); out.from.push(from); out.mid.push(mid); out.to.push(to); };
  let last: { d: number; path: Path; c: number; mid: LngLat; to: LngLat } | null = null;
  /** Add a point `c` along a drawn path, following the path's bends to get there from the last one. */
  const put = (d: number, path: Path, c: number, mid: LngLat, to: LngLat) => {
    if (last) {
      const a = last.path === path ? last.c : path.locate(last.path.at(last.c).pos, c, 5);
      // On a loop, the two ends are neighbours, and going all the way round would be silly
      const loop = a !== null && Math.abs(c - a) > 3 * metres(path.at(a).pos, path.at(c).pos) + 800;
      const bends = a === null || loop ? [] : path.cum.filter((x) => x > Math.min(a, c) + 1 && x < Math.max(a, c) - 1);
      if (a !== null && a > c) bends.reverse();
      for (const x of bends) {
        const t = (x - a!) / (c - a!);
        add(blend(last.d, d, t), path.at(x).pos, mix(last.mid, mid, t), mix(last.to, to, t));
      }
    }
    add(d, path.at(c).pos, mid, to);
    last = { d, path, c, mid, to };
  };
  const forward = table[table.length - 1][1] > table[0][1];
  // The drawing can run a little past the outermost matched stations. Fold that onto the ends.
  const tail = (tip: number, joint: number, d: number, first: boolean) => {
    if (Math.abs(tip - joint) < 1) return;
    const p = real.at(d).pos;
    for (const c of first ? [tip, joint] : [joint, tip]) put(d, drawn, c, p, p);
  };
  const n = table.length - 1;
  tail(forward ? 0 : drawn.length, table[0][1], 0, true);
  let prior = -Infinity;
  for (const d of [...at].sort((a, b) => a - b)) {
    if (d - prior < 10 && d < real.length) continue; // no eye could tell
    prior = d;
    const to = real.at(d).pos;
    const from = drawn.at(lookup(table, d)).pos;
    let path = drawn, c = lookup(table, d), mid = to;
    for (const g of guides) {
      // Where along the other version we'd expect to be, by way of the drawing
      const near = g.real.locate(to, lookup(g.inverse, g.drawn.locate(from, lookup(table, d), 40) ?? lookup(table, d)), APART);
      if (near === null) continue;
      const there = lookup(g.table, near);
      if (metres(g.drawn.at(there).pos, from) > 1200) continue;
      [path, c, mid] = [g.drawn, there, g.real.at(near).pos];
      break;
    }
    put(d, path, c, mid, to);
  }
  tail(forward ? drawn.length : 0, table[n][1], real.length, false);
  return out;
}

/*
 * Lines are drawn a piece at a time, and pieces overlap at the joints. Soft edges laid on top of
 * each other add up to a hard, fat one, so a line is drawn in two passes: its solid middle, then
 * its soft edge, where each joint is split so only one piece draws each spot. The stencil stops
 * the same route's other versions from drawing over a spot that's already done.
 */
const LINE_VS = `#version 300 es
in vec2 corner; in vec2 f0, m0, t0, f1, m1, t1, f2, m2, t2, f3, m3, t3;
uniform mat4 view; uniform float k, part, radius, soft;
out vec2 at; out float len; flat out vec2 cutA, cutB;
vec2 place(vec2 f, vec2 m, vec2 t) { return mix(f, mix(m, t, part), k); }
void main() {
  vec2 z = place(f0, m0, t0), a = place(f1, m1, t1), b = place(f2, m2, t2), c = place(f3, m3, t3), d = b - a;
  len = length(d);
  vec2 u = len > .001 ? d / len : vec2(1., 0.), n = vec2(-u.y, u.x);
  // Where this piece meets its neighbours, in its own frame. Zero means a free end.
  vec2 p = a - z, q = c - b;
  p = length(p) > .01 ? normalize(p) + u : vec2(0.);
  q = length(q) > .01 ? normalize(q) + u : vec2(0.);
  cutA = length(p) > .2 ? vec2(dot(p, u), dot(p, n)) : vec2(0.);
  cutB = length(q) > .2 ? vec2(dot(q, u), dot(q, n)) : vec2(0.);
  float r = radius + soft;
  at = vec2(mix(-r, len + r, corner.x), corner.y * r);
  gl_Position = view * vec4(a + u * at.x + n * at.y, 0., 1.);
}`;
const LINE_FS = `#version 300 es
precision highp float;
in vec2 at; in float len; flat in vec2 cutA, cutB; uniform float radius; uniform vec4 color; uniform int stage; out vec4 ink;
void main() {
  float d = length(vec2(at.x - clamp(at.x, 0., len), at.y));
  float a = clamp((radius - d) / max(fwidth(at.y), 1e-6) + .5, 0., 1.);
  if (stage == 1 && a < 1.) discard;
  if (stage == 2 && (dot(at, cutA) < 0. || dot(at - vec2(len, 0.), cutB) > 0.)) discard;
  a *= color.a;
  if (a < .004) discard;
  ink = vec4(color.rgb * a, a);
}`;
const PIC_VS = `#version 300 es
in vec2 anchor, shift, uv; in float alpha; uniform mat4 view; uniform vec2 size; out vec2 at; out float a;
void main() { at = uv; a = alpha; gl_Position = view * vec4(anchor, 0., 1.); gl_Position.xy += shift * vec2(2., -2.) / size * gl_Position.w; }`;
const PIC_FS = `#version 300 es
precision highp float;
in vec2 at; in float a; uniform sampler2D atlas; out vec4 ink; void main() { ink = texture(atlas, at) * a; }`;

interface Picture { x: number; y: number; w: number; h: number; /* css px at scale 1 */ wide: number; high: number }
interface Atlas { texture: WebGLTexture; size: XY; pictures: Map<string, Picture> }
const EM = 34; // pixels per em for names in the atlas

export class Morph {
  /** Where we are between diagram and map. The layer asks at the moment it draws, so it can't lag the camera. */
  clock: (() => { k: number; alpha: number }) | null = null;
  private look: Look = { routes: null, station: null, running: null, night: false, names: new Set(), dots: false };
  private vehicles: MovingVehicle[] = [];
  private strands: (Strand & { vao?: WebGLVertexArrayObject; count: number })[] | null = null;
  private gl!: WebGL2RenderingContext;
  private lines!: Program;
  private pics!: Program;
  private corners!: WebGLBuffer;
  private dynamic!: { vao: WebGLVertexArrayObject; buffer: WebGLBuffer };
  private points!: { vao: WebGLVertexArrayObject; buffer: WebGLBuffer };
  private readonly atlases = new Map<boolean, Atlas>();

  constructor(private readonly map: MapGL, private readonly net: Network, private readonly origin: { x: number; y: number }, private readonly metre: number, private readonly badge: (route: string) => ImageData) {}

  get layer(): CustomLayerInterface {
    return {
      id: 'morph', type: 'custom', renderingMode: '2d',
      onAdd: (_map, gl) => this.init(gl as WebGL2RenderingContext),
      render: (_gl, args) => this.render(args),
    };
  }

  setLook(look: Look) {
    this.look = look;
    if (!this.strands) this.build();
  }

  setVehicles(vehicles: MovingVehicle[]) {
    this.vehicles = vehicles;
  }

  /** The patterns we draw, which the map's own layer should leave to us meanwhile. */
  patterns(night: boolean): Pattern[] {
    if (!this.strands) this.build();
    return this.strands!.filter((s) => s.night === night).map((s) => s.pattern);
  }

  /** Real extent of some lines. */
  extent(routes: string[]): LngLat[] {
    if (!this.strands) this.build();
    return this.strands!.filter((s) => routes.includes(s.r)).flatMap((s) => s.to);
  }

  private build() {
    while (!this.strands) this.buildSome();
  }

  private readonly built: Strand[] = [];
  private readonly todo = [...new Set(LINES.map((l) => l.id))];
  private buildSome() {
    const id = this.todo.shift();
    if (id) this.built.push(...routeStrands(this.net, id));
    else this.strands = this.built.map((s) => ({ ...s, count: s.from.length - 1 }));
  }

  /** Get ready a little at a time while nothing else is going on, so the first morph starts at once. */
  prepare() {
    if (this.strands) {
      this.warm = true;
      this.map.triggerRepaint();
    } else {
      this.buildSome();
      setTimeout(() => this.prepare(), 60);
    }
  }

  private warm = false;
  private upload(night: boolean) {
    for (const s of this.strands!) {
      if (s.night === night) s.vao ??= this.segments(new Float32Array([0, ...s.from.keys(), s.from.length - 1].flatMap((i) => [...this.local(s.from[i]), ...this.local(s.mid[i]), ...this.local(s.to[i])])), 6).vao;
    }
    this.atlas(night);
  }

  private init(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.lines = program(gl, LINE_VS, LINE_FS, ['view', 'k', 'part', 'radius', 'soft', 'color', 'stage'], ['corner', ...[0, 1, 2, 3].flatMap((i) => [`f${i}`, `m${i}`, `t${i}`])]);
    this.pics = program(gl, PIC_VS, PIC_FS, ['view', 'size', 'atlas'], ['anchor', 'shift', 'uv', 'alpha']);
    this.corners = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]), gl.STATIC_DRAW);
    this.points = this.segments(new Float32Array(0), 24);
    const vao = gl.createVertexArray()!, buffer = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    [2, 2, 2, 1].forEach((n, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, n, gl.FLOAT, false, 28, i * 8);
    });
    this.dynamic = { vao, buffer };
    gl.bindVertexArray(null);
  }

  /** One instance per piece: its two ends and the points either side, with each one's three places. `stride` is in floats: 6 to chain points, 24 for loose pieces. */
  private segments(data: Float32Array, stride: number) {
    const { gl } = this, vao = gl.createVertexArray()!, buffer = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    for (let i = 0; i < 12; i++) {
      gl.enableVertexAttribArray(i + 1);
      gl.vertexAttribPointer(i + 1, 2, gl.FLOAT, false, stride * 4, i * 8);
      gl.vertexAttribDivisor(i + 1, 1);
    }
    gl.bindVertexArray(null);
    return { vao, buffer };
  }

  /** Metres from downtown, which keeps numbers small enough for the graphics card to be exact. */
  private local([lon, lat]: LngLat): XY {
    const y = (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
    return [((lon + 180) / 360 - this.origin.x) / this.metre, -(y - this.origin.y) / this.metre];
  }

  private render(args: CustomRenderMethodInput) {
    const now = this.clock?.();
    if (!this.strands || (!now && !this.warm)) return;
    if (!now) {
      this.warm = false;
      this.upload(this.look.night);
      return;
    }
    const { gl, look } = this, { k, alpha } = now, zoom = this.map.getZoom(), P = part(k);
    const px = 1 / (512 * 2 ** zoom * this.metre); // metres per pixel, on this plane
    const unit = UNIT_M / ((156543 * Math.cos(0.528)) / 2 ** zoom / 2); // a grid square of the diagram, in pixels
    const size: XY = [this.map.getCanvas().clientWidth, this.map.getCanvas().clientHeight];
    const view = new Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[])
      .multiply(new Matrix4().makeTranslation(this.origin.x, this.origin.y, 0).scale({ x: this.metre, y: -this.metre, z: this.metre } as any));
    const lit = (r: string) => !look.routes || look.routes.includes(r);
    const on = (r: string) => !look.running || look.running.includes(r);

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    // --- Lines ---
    const { u } = this.lines;
    gl.useProgram(this.lines.program);
    gl.uniformMatrix4fv(u.view, false, view.elements);
    gl.uniform1f(u.soft, px * 1.5);
    const stroke = (vao: WebGLVertexArrayObject, count: number, width: number, color: number[], a: number, stage = 0) => {
      if (!count || a <= 0) return;
      gl.bindVertexArray(vao);
      gl.uniform1i(u.stage, stage);
      gl.uniform1f(u.radius, (width / 2) * px);
      gl.uniform4f(u.color, color[0], color[1], color[2], a * alpha);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    };
    gl.enable(gl.STENCIL_TEST);
    gl.stencilMask(0xff);
    gl.clearStencil(0);
    gl.clear(gl.STENCIL_BUFFER_BIT);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
    let turn = 0;
    /** Several versions of a line, drawn as one shape. */
    const together = (group: typeof this.strands & {}, width: (s: Strand) => number, color: (s: Strand) => number[], a: number) => {
      gl.stencilFunc(gl.NOTEQUAL, ++turn, 0xff);
      for (const stage of [1, 2]) for (const s of group) stroke(s.vao!, s.count, width(s), color(s), a, stage);
    };
    gl.uniform1f(u.k, k);
    gl.uniform1f(u.part, P);
    // The same widths as the map's own route layers
    const width = (t: string, scale: number, edge: number) => {
      const top = t === 'top';
      return steps(zoom, [[10, scale * (top ? 2.8 : 1.7) + edge], [13, scale * (top ? 5 : 3.2) + edge * 1.3], [16, scale * (top ? 8 : 5.5) + edge * 1.6]]);
    };
    const paper = rgb(PAPER[Number(look.night)]);
    const mine = this.strands.filter((s) => s.night === look.night).sort((a, b) => a.order + (on(a.r) ? 20 : 0) - b.order - (on(b.r) ? 20 : 0));
    this.upload(look.night);
    const sketch = (units: number) => blend(unit * units, Math.min(unit * units, 14), ramp(k, 0, 0.3));
    const base = (s: Strand) => blend(sketch(0.28), width(s.tier, 1, 0), k);
    const white = () => [1, 1, 1];
    const byRoute = [...new Set(mine.map((s) => s.r))].map((r) => mine.filter((s) => s.r === r));
    if (!look.routes) together(mine, (s) => base(s) + blend(0, width(s.tier, 0, 1.4), k), white, 0.7 * ramp(k, 0.4, 1));
    for (const g of byRoute) {
      const [s] = g;
      const drawn = look.routes ? tint(paper, rgb(s.color), 0.13) : rgb(on(s.r) ? s.color : IDLE[Number(look.night)]);
      const real = rgb(look.routes ? PALE[s.kind] : on(s.r) ? COLOR[s.kind] : '#dcdfe3');
      together(g, base, () => tint(drawn, real, k), 1);
    }
    if (look.routes) {
      const wide = (s: Strand) => blend(sketch(0.36), width(s.tier, 1.5, 1), k);
      together(mine.filter((s) => lit(s.r)), (s) => wide(s) + blend(0, width(s.tier, 0, 2.5), k), white, ramp(k, 0.4, 1));
      for (const g of byRoute) if (lit(g[0].r)) together(g, wide, (s) => tint(rgb(s.color), rgb(COLOR[s.kind]), k), 1);
    }
    gl.disable(gl.STENCIL_TEST);

    // --- Stations: a bar across several lines closes up into a dot ---
    const stations = STATIONS.map((s, ix) => ({ s, ix })).filter(({ s }) => s.night === look.night);
    const show = (s: (typeof STATIONS)[number], ix: number) => (look.routes ? (ix === look.station || s.lines.some(lit) ? 1 : 0.12) : s.lines.some(on) ? 1 : 0.4);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.points.buffer);
    const dot = (s: (typeof STATIONS)[number]) => metres(...s.bar) < 5;
    for (const bars of [true, false]) {
      for (const level of [0.12, 0.4, 1]) {
        for (const chosen of [false, true]) {
          const group = stations.filter(({ s, ix }) => dot(s) !== bars && show(s, ix) === level && (ix === look.station) === chosen);
          if (!group.length) continue;
          gl.bindBuffer(gl.ARRAY_BUFFER, this.points.buffer);
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(group.flatMap(({ s }) => { const at = this.local(s.at); const [a, b] = s.bar.map((p) => [...this.local(p), ...at, ...at]); return [...a, ...a, ...b, ...b]; })), gl.DYNAMIC_DRAW);
          const a = level * (chosen ? 1 : 1 - ramp(k, 0.8, 1));
          const [edge, fill] = bars ? [0.36, 0.22] : [0.43, 0.29], thin = bars ? 0 : 0.7 * (1 - k); // the map draws its circles a touch small
          stroke(this.points.vao, group.length, blend(sketch(edge), chosen ? 15 : 7, k) - thin, rgb('#202124'), a);
          stroke(this.points.vao, group.length, blend(sketch(fill), chosen ? 11 : 4.5, k) - thin, chosen ? rgb('#ffb938') : [1, 1, 1], a);
        }
      }
    }

    // --- Vehicles ---
    const quads: number[] = [];
    const atlas = this.atlas(look.night);
    const add = (name: string, at: LngLat, scale: number, a: number, turn = 0, nudge: XY = [0, 0], pin: XY = [0.5, 0.5]) => {
      const p = atlas.pictures.get(name);
      if (!p || a <= 0.004) return;
      const [x, y] = this.local(at), c = Math.cos(turn), s = Math.sin(turn), w = p.wide * scale, h = p.high * scale;
      for (const [i, j] of [[0, 0], [1, 0], [0, 1], [0, 1], [1, 0], [1, 1]]) {
        const dx = (i - pin[0]) * w, dy = (j - pin[1]) * h;
        quads.push(x, y, nudge[0] + dx * c - dy * s, nudge[1] + dx * s + dy * c, (p.x + i * p.w) / atlas.size[0], (p.y + j * p.h) / atlas.size[1], a * alpha);
      }
    };
    const turned = this.map.getBearing();
    const arrow = blend(steps(zoom, [[9.2, 0.38], [10.2, 0.52], [11, 0.8], [12.6, 1.25]]), 0.6, k);
    const spots = this.vehicles.filter((v) => lit(v.r)).map((v) => ({ v, at: v.from ? this.where(v, k, P) : v.to }));
    if (look.dots) {
      // On the map from a distance, vehicles are dots in their route's colour
      const a = ramp(k, 0.75, 1), r = steps(zoom, [[9, 2.6], [11, 4], [14.7, 6.5]]), edge = steps(zoom, [[9, 1], [12, 1.8]]);
      for (const kind of new Set(spots.map(({ v }) => v.kind))) {
        const group = spots.filter(({ v }) => v.kind === kind && !v.stale);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.points.buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(group.flatMap(({ at }) => { const p = this.local(at); return Array(12).fill(p).flat(); })), gl.DYNAMIC_DRAW);
        stroke(this.points.vao, group.length, 2 * (r + edge), [1, 1, 1], a);
        stroke(this.points.vao, group.length, 2 * r, rgb(COLOR[kind]), a);
      }
    }
    for (const { v, at } of spots) {
      if (!v.from) continue;
      const turn = ((v.toBearing - v.fromBearing + 540) % 360) - 180;
      add(v.moving ? 'moving' : 'stopped', at, arrow, (v.stale ? 0.45 : 1) * (1 - ramp(k, 0.72, 0.97)), ((v.fromBearing + turn * k - turned) * Math.PI) / 180);
    }

    // --- Names ride along with their stations, then fade before they'd crowd each other ---
    const text = blend(unit * NAME_SIZE, Math.min(unit * NAME_SIZE, 13), ramp(k, 0, 0.3));
    for (const { s, ix } of stations) {
      if (!look.names.has(ix)) continue;
      const mid = mix(s.bar[0], s.bar[1], 0.5), { side } = s.label;
      const nudge: XY = [((s.label.at[0] - mid[0]) * 96150 * text) / (UNIT_M * NAME_SIZE), (-(s.label.at[1] - mid[1]) * 110850 * text) / (UNIT_M * NAME_SIZE)];
      const pin: XY = [side.includes('left') ? 0 : side.includes('right') ? 1 : 0.5, side.includes('top') ? 0 : side.includes('bottom') ? 1 : 0.5];
      add(`name-${ix}`, mix(mid, s.at, k), text / EM, show(s, ix) * (ix === look.station ? 1 - ramp(k, 0.9, 1) : 1 - ramp(k, 0.12, look.routes ? 0.6 : 0.42)), 0, nudge, pin);
    }
    // --- Route numbers stay with the ends of their lines ---
    for (const e of ENDS) {
      if (e.night !== look.night) continue;
      const tip = this.tip(e.r, e.at as LngLat);
      if (!tip) continue;
      const far = metres(e.at as LngLat, tip.from) || 1, reach = blend((far / UNIT_M) * unit, 20, k);
      const dir: XY = [((e.at[0] - tip.from[0]) * 96150) / far, (-(e.at[1] - tip.from[1]) * 110850) / far];
      add(`badge-${e.r}`, mix(tip.from, tip.to, k), blend(unit / 21, 0.8, k), (look.routes ? (lit(e.r) ? 1 : 0.15) : on(e.r) ? 1 : 0.35) * (1 - ramp(k, 0.6, 0.95)), 0, [dir[0] * reach, dir[1] * reach]);
    }
    if (quads.length) {
      gl.useProgram(this.pics.program);
      gl.uniformMatrix4fv(this.pics.u.view, false, view.elements);
      gl.uniform2f(this.pics.u.size, ...size);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
      gl.uniform1i(this.pics.u.atlas, 0);
      gl.bindVertexArray(this.dynamic.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dynamic.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(quads), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, quads.length / 7);
    }
    gl.bindVertexArray(null);
    this.map.triggerRepaint();
  }

  /** Vehicles stay on their line as it bends. */
  private where(v: MovingVehicle, k: number, P: number): LngLat {
    const plain = mix(v.from!, v.to, k), s = this.strands!.find((x) => x.pattern === v.pattern);
    if (!s || v.along === undefined) return plain;
    let lo = 0, hi = s.real.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s.real[m] <= v.along) lo = m; else hi = m; }
    const t = s.real[hi] > s.real[lo] ? clamp((v.along - s.real[lo]) / (s.real[hi] - s.real[lo])) : 0;
    const on = (g: number) => mix(s.from[g], mix(s.mid[g], s.to[g], P), k);
    const here = mix(on(lo), on(hi), t), start = mix(s.from[lo], s.from[hi], t);
    // The line starts from a slightly different idea of where this is, so ease that difference away
    return [here[0] + (v.from![0] - start[0]) * (1 - k), here[1] + (v.from![1] - start[1]) * (1 - k)];
  }

  private readonly tips = new Map<string, { from: LngLat; to: LngLat } | null>();
  private tip(r: string, at: LngLat) {
    const key = `${r}|${at}`;
    if (!this.tips.has(key)) {
      const all = this.strands!.filter((s) => s.r === r).flatMap((s) => s.from.map((from, i) => ({ from, to: s.to[i], off: metres(from, at) })));
      this.tips.set(key, all.sort((a, b) => a.off - b.off)[0] ?? null);
    }
    return this.tips.get(key);
  }

  /** Every name, badge and arrow for one sheet, painted once into a single picture. */
  private atlas(night: boolean): Atlas {
    const had = this.atlases.get(night);
    if (had) return had;
    const { gl } = this, size: XY = [2048, 2048], pictures = new Map<string, Picture>();
    const c = document.createElement('canvas').getContext('2d')!;
    [c.canvas.width, c.canvas.height] = size;
    let x = 0, y = 0, row = 0;
    const room = (w: number, h: number): XY => {
      if (x + w > size[0]) [x, y, row] = [0, y + row + 4, 0];
      const at: XY = [x, y];
      x += w + 4;
      row = Math.max(row, h);
      return at;
    };
    const image = (name: string, d: ImageData, ratio: number) => {
      const [ax, ay] = room(d.width, d.height);
      c.putImageData(d, ax, ay);
      pictures.set(name, { x: ax, y: ay, w: d.width, h: d.height, wide: d.width / ratio, high: d.height / ratio });
    };
    image('moving', arrowIcon(true), ICON_RATIO);
    image('stopped', arrowIcon(false), ICON_RATIO);
    for (const id of new Set(LINES.filter((l) => l.night === night).map((l) => l.id))) image(`badge-${id}`, this.badge(id), 2);
    c.textBaseline = 'alphabetic';
    c.lineJoin = 'round';
    const halo = Math.ceil(EM * 0.16);
    STATIONS.forEach((s, ix) => {
      if (s.night !== night) return;
      const rows = s.label.text.split('\n'), { side } = s.label;
      c.font = `${s.main ? 700 : 400} ${EM}px "Noto Sans"`;
      const wide = Math.ceil(Math.max(...rows.map((t) => c.measureText(t).width))), high = Math.ceil(EM * 1.1 * rows.length);
      const [ax, ay] = room(wide + halo * 2, high + halo * 2);
      c.textAlign = side.includes('left') ? 'left' : side.includes('right') ? 'right' : 'center';
      const tx = ax + halo + (c.textAlign === 'left' ? 0 : c.textAlign === 'right' ? wide : wide / 2);
      const paint = (how: 'strokeText' | 'fillText') => rows.forEach((t, i) => c[how](t, tx, ay + halo + EM * (1.1 * (i + 0.5) + 0.36)));
      c.strokeStyle = night ? 'rgba(23,26,33,.9)' : 'rgba(255,255,255,.9)';
      c.lineWidth = halo * 1.7;
      paint('strokeText');
      c.fillStyle = night ? '#e8eaed' : '#202124';
      paint('fillText');
      pictures.set(`name-${ix}`, { x: ax + halo, y: ay + halo, w: wide, h: high, wide, high });
    });
    const texture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c.canvas);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const atlas = { texture, size, pictures };
    this.atlases.set(night, atlas);
    return atlas;
  }
}

export function routeStrands(net: Network, id: string): Strand[] {
  const route = net.routes.get(id);
  if (!route) return [];
  const leads: Version[] = [], main = net.mainPatterns(id);
  // Every version the map draws, main ones first
  const all = [...main, ...net.patterns.filter((p) => p.r === id && !main.includes(p) && net.isUsual(p))];
  return all.flatMap((pattern) => {
    const found = trace(net, pattern);
    if (!found) return [];
    const real = net.paths[pattern.s], me = { table: found.table, drawn: found.path, real };
    const points = strand(me, leads);
    leads.push(me);
    return [{ r: id, night: isNight(id), pattern, order: order(route), tier: tier(route), kind: route.kind, color: LINES.find((l) => l.id === id)!.color, ...points }];
  });
}

interface Program { program: WebGLProgram; u: Record<string, WebGLUniformLocation> }
function program(gl: WebGL2RenderingContext, vs: string, fs: string, uniforms: string[], attributes: string[]): Program {
  const p = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`Morph shader: ${gl.getShaderInfoLog(s)}`);
    gl.attachShader(p, s);
  }
  attributes.forEach((a, i) => gl.bindAttribLocation(p, i, a));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`Morph program: ${gl.getProgramInfoLog(p)}`);
  return { program: p, u: Object.fromEntries(uniforms.map((n) => [n, gl.getUniformLocation(p, n)!])) };
}
