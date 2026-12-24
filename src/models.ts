import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/*
 * The vehicles, built in code at real-world size. One unit is a metre; +y is forward, +x is the
 * right-hand (door) side, +z is up, and the origin is on the ground under the middle.
 *
 * They're generic types (low-floor city bus, articulated bus, diesel railcar), not copies of a
 * manufacturer's product, and carry no agency logo: the data licence doesn't allow one.
 */
export type Part = 'paint' | 'trim' | 'metal' | 'glass' | 'lamp' | 'sign';
export type ModelName = 'bus' | 'articFront' | 'articRear' | 'railcar' | 'railPower' | 'arrowMoving' | 'arrowStopped';
export type Model = Partial<Record<Part, THREE.BufferGeometry>>;

const WHITE = '#e9eaec', RUBBER = '#141416', GREY = '#85898f', STEEL = '#b9bdc3';
type Vec = [number, number, number];
type Side = 'right' | 'left' | 'front' | 'rear' | 'top';

/** Flat panels are drawn facing the viewer, then stood up on one side of the vehicle. */
const FACE: Record<Side, [Vec, Vec, Vec]> = {
  right: [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
  left: [[0, -1, 0], [0, 0, 1], [-1, 0, 0]],
  front: [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
  rear: [[1, 0, 0], [0, 0, 1], [0, -1, 0]],
  top: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
};

function roundRect(x0: number, y0: number, x1: number, y1: number, r: number | [number, number]) {
  const [top, bottom] = typeof r === 'number' ? [r, r] : r;
  const s = new THREE.Shape();
  s.moveTo(x0 + bottom, y0);
  s.lineTo(x1 - bottom, y0);
  s.quadraticCurveTo(x1, y0, x1, y0 + bottom);
  s.lineTo(x1, y1 - top);
  s.quadraticCurveTo(x1, y1, x1 - top, y1);
  s.lineTo(x0 + top, y1);
  s.quadraticCurveTo(x0, y1, x0, y1 - top);
  s.lineTo(x0, y0 + bottom);
  s.quadraticCurveTo(x0, y0, x0 + bottom, y0);
  return s;
}

class Builder {
  private parts = new Map<Part, THREE.BufferGeometry[]>();

  add(part: Part, g: THREE.BufferGeometry, color = '#ffffff') {
    const geo = g.index ? g.toNonIndexed() : g;
    const n = geo.attributes.position.count, c = new THREE.Color(color), rgb = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.toArray(rgb, i * 3);
    geo.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
    if (!this.parts.has(part)) this.parts.set(part, []);
    this.parts.get(part)!.push(geo);
    return this;
  }

  /** A rounded tube running front to back: bus bodies, roof pods, bellows. */
  body(part: Part, w: number, z0: number, z1: number, y0: number, y1: number, radius: [number, number], bevel: number, color?: string) {
    const g = new THREE.ExtrudeGeometry(roundRect(-w / 2 + bevel, z0 + bevel, w / 2 - bevel, z1 - bevel, radius), { depth: y1 - y0 - 2 * bevel, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: bevel > 0.06 ? 3 : 1, curveSegments: bevel > 0.06 ? 4 : 2 });
    g.rotateX(Math.PI / 2).translate(0, y1 - bevel, 0); // extrude axis -> -y, shape up -> +z
    return this.add(part, toCreasedNormals(g, 0.7), color);
  }

  /** A side outline pushed across the width: lets the railcar have a raked nose. */
  profile(part: Part, w: number, outline: [number, number][], bevel: number, color?: string) {
    const s = new THREE.Shape(outline.map(([y, z]) => new THREE.Vector2(y, z)));
    const g = new THREE.ExtrudeGeometry(s, { depth: w - 2 * bevel, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3 });
    g.applyMatrix4(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0))).translate(-w / 2 + bevel, 0, 0);
    return this.add(part, toCreasedNormals(g, 0.5), color);
  }

  /** A thin panel standing `off` metres out on one side. u runs along the side, v is height. */
  panel(part: Part, side: Side, off: number, u0: number, u1: number, v0: number, v1: number, r: number, color?: string, uv?: (u: number, v: number) => [number, number]) {
    const g = new THREE.ShapeGeometry(roundRect(u0, v0, u1, v1, r), r > 0.03 ? 3 : 1);
    const [u, v, n] = FACE[side].map((a) => new THREE.Vector3(...a));
    // Callers give real y (or x) positions; flip where the side runs the other way.
    const sign = side === 'left' || side === 'front' ? -1 : 1;
    const p = g.attributes.position, t = g.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      const a = p.getX(i), b = p.getY(i);
      if (uv) t.setXY(i, ...uv(a, b));
      p.setXYZ(i, u.x * a * sign + v.x * b + n.x * off, u.y * a * sign + v.y * b + n.y * off, u.z * a * sign + v.z * b + n.z * off);
      g.attributes.normal.setXYZ(i, n.x, n.y, n.z);
    }
    if (sign < 0) flip(g); // mirroring turns the triangles inside out
    return this.add(part, g, color);
  }

  box(part: Part, x: number, y: number, z: number, w: number, l: number, h: number, color?: string) {
    return this.add(part, new THREE.BoxGeometry(w, l, h).translate(x, y, z), color);
  }

  rod(part: Part, x: number, y: number, z: number, r: number, len: number, axis: 'x' | 'y' | 'z', color?: string, seg = 10) {
    const g = new THREE.CylinderGeometry(r, r, len, seg);
    if (axis === 'x') g.rotateZ(Math.PI / 2);
    if (axis === 'z') g.rotateX(Math.PI / 2);
    return this.add(part, g.translate(x, y, z), color);
  }

  wheel(y: number, half: number, dual = false) {
    for (const s of [-1, 1]) {
      const side: Side = s > 0 ? 'right' : 'left';
      this.panel('trim', side, half + 0.008, y - 0.64, y + 0.64, 0.3, 1.13, 0.4, '#08080a');
      this.rod('trim', s * (half - 0.13), y, 0.49, 0.49, 0.32, 'x', RUBBER, 20);
      this.rod('metal', s * (half + 0.028), y, 0.49, 0.29, 0.012, 'x', dual ? '#8e9298' : STEEL, 16);
      this.rod('trim', s * (half + 0.036), y, 0.49, 0.17, 0.012, 'x', '#33353a', 12);
      this.rod('metal', s * (half + 0.06), y, 0.49, 0.085, 0.07, 'x', STEEL, 8);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        this.rod('metal', s * (half + 0.04), y + Math.cos(a) * 0.22, 0.49 + Math.sin(a) * 0.22, 0.022, 0.03, 'x', '#e8eaee', 4);
      }
    }
    return this;
  }

  build(): Model {
    const out: Model = {};
    for (const [part, list] of this.parts) out[part] = mergeGeometries(list)!;
    return out;
  }
}

function flip(g: THREE.BufferGeometry) {
  const ix = g.index!;
  for (let i = 0; i < ix.count; i += 3) {
    const a = ix.getX(i);
    ix.setX(i, ix.getX(i + 2));
    ix.setX(i + 2, a);
  }
}

/* The glass texture: lit side windows in the top half, windscreen in the bottom left. */
const sideUV = (span: number, v0: number, v1: number) => (u: number, v: number): [number, number] => [u / span + 0.5, 0.5 + (0.5 * (v - v0)) / (v1 - v0)];
const screenUV = (w: number, v0: number, v1: number) => (u: number, v: number): [number, number] => [0.25 + (u / w) * 0.48, 0.02 + (0.46 * (v - v0)) / (v1 - v0)];
const blankUV = (): [number, number] => [0.9, 0.2];

/** Windows, doors and seams shared by every bus section. Doors are on the right. */
function busSides(b: Builder, half: number, y0: number, y1: number, doors: number[], wheels: number[]) {
  const V0 = 1.32, V1 = 2.55, uv = sideUV(14, V0, V1);
  for (const side of ['right', 'left'] as const) {
    b.panel('trim', side, half + 0.006, y0, y1, V0 - 0.08, V1 + 0.09, 0.12, '#0c0d10');
    const gaps = side === 'right' ? doors : [];
    let y = y0 + 0.09;
    while (y < y1 - 0.4) {
      const door = gaps.find((d) => y < d + 0.72 && y + 1.42 > d - 0.72);
      let end = Math.min(y + 1.42, y1 - 0.09);
      if (door !== undefined) end = Math.min(end, door - 0.72);
      if (end - y > 0.3) {
        b.panel('glass', side, half + 0.014, y, end, V0, V1, 0.07, undefined, uv);
        b.panel('trim', side, half + 0.018, y + 0.05, end - 0.05, V1 - 0.36, V1 - 0.335, 0.005, '#15161a'); // opening transom
      }
      y = door !== undefined ? Math.max(end, door + 0.72) + 0.05 : end + 0.055;
    }
    // Skirt: lower dark sill, panel joints, amber side markers.
    b.panel('trim', side, half + 0.005, y0 - 0.1, y1 + 0.1, 0.33, 0.44, 0.02, '#24262b');
    for (let s = y0 + 0.7; s < y1; s += 1.35) {
      if (!wheels.some((w) => Math.abs(w - s) < 0.75)) b.panel('trim', side, half + 0.004, s, s + 0.014, 0.44, 1.2, 0.002, '#26282d');
    }
    b.panel('trim', side, half + 0.004, y0, y1, 1.195, 1.21, 0.002, '#26282d');
    for (const s of [y0 + 0.35, (y0 + y1) / 2, y1 - 0.35]) b.panel('lamp', side, half + 0.02, s, s + 0.13, 1.03, 1.09, 0.02, '#ff9a1f');
  }
  for (const d of doors) {
    b.panel('trim', 'right', half + 0.02, d - 0.7, d + 0.7, 0.36, 2.62, 0.05, '#101114');
    for (const s of [-1, 1]) {
      const a = d + s * 0.34;
      b.panel('glass', 'right', half + 0.03, a - 0.29, a + 0.29, 0.48, 2.52, 0.05, undefined, (u, v) => [u / 14 + 0.5, 0.5 + 0.5 * Math.max(0.02, Math.min(1, (v - 0.9) / 1.65))]);
      b.rod('metal', half + 0.06, d + s * 0.09, 1.35, 0.016, 0.9, 'z', '#e0b93a', 6);
    }
  }
}

function busFront(b: Builder, half: number, y: number) {
  b.panel('trim', 'front', y + 0.008, -half + 0.13, half - 0.13, 1.06, 3.0, 0.2, '#0a0b0d');
  b.panel('glass', 'front', y + 0.016, -half + 0.2, half - 0.2, 1.14, 2.5, 0.14, undefined, screenUV(2.2, 1.14, 2.5));
  b.panel('sign', 'front', y + 0.02, -0.92, 0.92, 2.6, 2.86, 0.02, undefined, (u, v) => [0.5 - u / 1.84, (v - 2.6) / 0.26]);
  for (const s of [-1, 1]) {
    // Lamp cluster: dark housing, two bright lenses, an indicator.
    b.panel('trim', 'front', y + 0.012, ...order(s * (half - 0.72), s * (half - 0.14)), 0.7, 0.95, 0.09, '#15171b');
    for (const d of [0.27, 0.48]) {
      b.rod('metal', s * (half - d), y + 0.02, 0.825, 0.092, 0.02, 'y', '#d8dce2', 12);
      b.rod('lamp', s * (half - d), y + 0.028, 0.825, 0.07, 0.02, 'y', '#fff4dc', 12);
    }
    b.panel('lamp', 'front', y + 0.02, ...order(s * (half - 0.7), s * (half - 0.61)), 0.75, 0.9, 0.03, '#ff9a1f');
    // Wiper and mirror
    b.box('trim', s * 0.42, y + 0.035, 1.42, 0.022, 0.02, 0.62, RUBBER);
    b.rod('trim', s * (half + 0.1), y + 0.02, 2.66, 0.02, 0.34, 'x', RUBBER, 8);
    b.body('trim', 0.2, 0, 0.42, 0, 0.12, [0.03, 0.03], 0.02, RUBBER);
    last(b, 'trim').translate(s * (half + 0.24), y - 0.04, 2.24);
  }
  b.body('trim', half * 2 - 0.06, 0.32, 0.62, y - 0.1, y + 0.09, [0.05, 0.05], 0.04, '#1b1d21');
  // Bike rack, folded up against the front, as they usually are.
  for (const x of [-0.72, -0.24, 0.24, 0.72]) b.rod('metal', x, y + 0.2, 0.78, 0.018, 0.62, 'z', '#5d6168', 6);
  for (const z of [0.5, 0.78, 1.08]) b.rod('metal', 0, y + 0.2, z, 0.02, 1.5, 'x', '#5d6168', 6);
}

function busRear(b: Builder, half: number, y: number) {
  const off = -y; // panels measure outward from the origin
  b.panel('trim', 'rear', off + 0.008, -half + 0.3, half - 0.3, 0.74, 1.62, 0.05, '#141518');
  for (let z = 0.8; z < 1.58; z += 0.075) b.box('trim', 0, y - 0.012, z, half * 2 - 0.72, 0.02, 0.028, '#3a3d43');
  b.panel('glass', 'rear', off + 0.012, -half + 0.32, half - 0.32, 1.85, 2.6, 0.1, undefined, blankUV);
  b.panel('sign', 'rear', off + 0.016, -0.15, 0.15, 2.68, 2.86, 0.02, undefined, (u, v) => [0.005 + (0.5 + u / 0.3) * 0.215, (v - 2.68) / 0.18]);
  for (const s of [-1, 1]) {
    for (const [z, c] of [[1.95, '#ff2a1c'], [1.72, '#ff2a1c'], [1.49, '#ff8a1a'], [1.26, '#c9c4bd']] as const) {
      b.rod('metal', s * (half - 0.17), y - 0.012, z, 0.1, 0.02, 'y', '#2a2c30', 12);
      b.rod('lamp', s * (half - 0.17), y - 0.022, z, 0.082, 0.02, 'y', c, 12);
    }
    b.panel('lamp', 'rear', off + 0.01, ...order(s * 0.25, s * 0.42), 2.95, 3.0, 0.02, '#ff2a1c');
  }
  b.body('trim', half * 2 - 0.06, 0.34, 0.66, y - 0.07, y + 0.1, [0.05, 0.05], 0.04, '#1b1d21');
}

const order = (a: number, b: number): [number, number] => (a < b ? [a, b] : [b, a]);
const last = (b: Builder, part: Part) => ((b as any).parts.get(part) as THREE.BufferGeometry[]).at(-1)!;

function busRoof(b: Builder, half: number, pods: [number, number, number][]) {
  for (const [y0, y1, h] of pods) {
    b.body('trim', half * 2 - 0.5, 3.0, 3.1 + h, y0, y1, [0.12, 0.02], 0.05, '#d9dbde');
    for (let y = y0 + 0.35; y < y1 - 0.5; y += 0.7) {
      b.rod('trim', 0, y + 0.1, 3.1 + h + 0.004, 0.24, 0.02, 'z', '#3c3f45', 14); // cooling fans
      b.rod('metal', 0, y + 0.1, 3.1 + h + 0.012, 0.06, 0.02, 'z', GREY, 10);
    }
  }
}

function shell(b: Builder, w: number, y0: number, y1: number) {
  b.body('paint', w, 0.34, 3.0, y0, y1, [0.24, 0.05], 0.09);
  b.body('paint', w - 0.05, 2.7, 3.09, y0 + 0.06, y1 - 0.06, [0.18, 0.02], 0.1); // coloured roof: it's most of what you see from above
  b.box('trim', 0, (y0 + y1) / 2, 0.36, w - 0.3, y1 - y0 - 0.5, 0.2, '#0b0b0d');
}

function bus(): Model {
  const b = new Builder(), H = 1.29, L = 6.1;
  shell(b, H * 2, -L, L);
  busSides(b, H, -L + 0.45, L - 0.28, [L - 0.98, -0.35], [3.35, -3.0]);
  busFront(b, H, L);
  busRear(b, H, -L);
  b.wheel(3.35, H).wheel(-3.0, H, true);
  busRoof(b, H, [[-5.3, -2.7, 0.26], [-1.4, 2.6, 0.2]]);
  return b.build();
}

/** Accordion joint, seen from outside as black pleats. */
function bellows(b: Builder, w: number, z0: number, z1: number, y0: number, y1: number) {
  for (let y = y0; y < y1 - 0.02; y += 0.18) {
    b.body('trim', w, z0, z1, y, y + 0.16, [0.15, 0.08], 0.035, '#1c1d20');
  }
}

function articFront(): Model {
  const b = new Builder(), H = 1.29, L = 5.0;
  shell(b, H * 2, -L, L);
  busSides(b, H, -L + 0.12, L - 0.28, [L - 0.98, -0.2], [2.25, -3.3]);
  busFront(b, H, L);
  b.wheel(2.25, H).wheel(-3.3, H, true);
  bellows(b, 2.4, 0.5, 2.98, -L - 0.72, -L + 0.02);
  busRoof(b, H, [[-3.6, 1.8, 0.24]]);
  return b.build();
}

function articRear(): Model {
  const b = new Builder(), H = 1.29, L = 3.65;
  shell(b, H * 2, -L, L);
  busSides(b, H, -L + 0.45, L - 0.12, [1.7], [-0.75]);
  busRear(b, H, -L);
  b.wheel(-0.75, H, true);
  busRoof(b, H, [[-3.0, 0.4, 0.28]]);
  return b.build();
}

/** One passenger car. The nose is at +y; the other car in the train is this one turned round. */
function railcar(): Model {
  const b = new Builder(), H = 1.46, L = 8.75;
  const nose: [number, number][] = [[-L, 0.62], [L - 0.35, 0.62], [L - 0.05, 1.0], [L - 0.1, 1.5], [L - 1.15, 3.35], [L - 1.75, 3.72], [-L, 3.72]];
  b.profile('paint', H * 2, nose, 0.13);
  b.body('paint', H * 2 - 0.25, 3.55, 3.98, -L + 0.1, L - 2.1, [0.2, 0.05], 0.1);
  for (const [y0, y1] of [[-6.9, -3.6], [1.4, 4.7]]) {
    b.body('trim', 1.9, 3.9, 4.22, y0, y1, [0.1, 0.02], 0.05, '#c3c7cc');
    for (let y = y0 + 0.6; y < y1; y += 0.85) b.rod('trim', 0, y, 4.23, 0.3, 0.02, 'z', '#33363b', 14);
  }
  const V0 = 1.85, V1 = 2.95, uv = sideUV(20, V0, V1);
  for (const side of ['right', 'left'] as const) {
    b.panel('trim', side, H + 0.004, -L + 0.2, L - 1.35, V0 - 0.1, V1 + 0.1, 0.15, '#0c0d10');
    b.panel('trim', side, H + 0.003, -L + 0.1, L - 0.4, 0.5, 0.82, 0.02, '#4a4e55');
    for (let y = -L + 0.35; y < L - 1.9; y += 1.72) {
      const door = Math.abs(y - -L - 5.51) < 0.9 || Math.abs(y - -L - 12.39) < 0.9;
      if (door) {
        b.panel('trim', side, H + 0.012, y, y + 1.62, 0.66, 3.12, 0.06, '#c9ccd1');
        for (const o of [0.06, 0.84]) b.panel('glass', side, H + 0.024, y + o, y + o + 0.72, 0.95, 3.0, 0.08, undefined, (u, v) => [u / 20 + 0.5, 0.5 + 0.5 * Math.max(0.02, Math.min(1, (v - 1.4) / 1.65))]);
      } else b.panel('glass', side, H + 0.012, y, y + 1.64, V0, V1, 0.12, undefined, uv);
    }
    b.panel('trim', side, H + 0.003, -L + 0.1, L - 0.6, 1.48, 1.62, 0.01, WHITE);
  }
  // Windscreen, laid along the raked nose.
  const tilt = Math.atan2(1.05, 1.85), n = new Builder();
  n.panel('trim', 'front', 0, -1.2, 1.2, 0, 2.02, 0.22, '#0a0b0d');
  n.panel('glass', 'front', 0.012, -1.1, 1.1, 0.08, 1.52, 0.16, undefined, screenUV(2.3, 0.08, 1.52));
  n.panel('sign', 'front', 0.016, -0.72, 0.72, 1.62, 1.85, 0.02, undefined, (u, v) => [0.5 - u / 1.44, (v - 1.62) / 0.23]);
  const lean = new THREE.Matrix4().makeRotationX(tilt).setPosition(0, L + 0.075, 1.52);
  for (const [part, g] of Object.entries(n.build()) as [Part, THREE.BufferGeometry][]) {
    g.applyMatrix4(lean);
    const list = (b as any).parts;
    if (!list.has(part)) list.set(part, []);
    list.get(part).push(g);
  }
  for (const s of [-1, 1]) {
    b.panel('trim', 'front', L + 0.09, ...order(s * 0.62, s * 1.25), 1.12, 1.36, 0.1, '#15171b');
    b.rod('lamp', s * 1.08, L + 0.1, 1.24, 0.08, 0.02, 'y', '#fff4dc', 12);
    b.rod('lamp', s * 0.82, L + 0.1, 1.24, 0.07, 0.02, 'y', '#fff4dc', 12);
  }
  b.rod('metal', 0, L + 0.2, 0.86, 0.1, 0.5, 'y', '#2c2e33', 12); // coupler
  b.body('trim', 2.5, 0.22, 0.72, L - 0.7, L + 0.08, [0.05, 0.05], 0.05, '#23252a');
  bogie(b, 4.9);
  b.box('trim', 0, -1.2, 0.56, 2.5, 8.5, 0.42, '#2a2c31');
  return b.build();
}

function bogie(b: Builder, y: number) {
  b.box('trim', 0, y, 0.5, 2.3, 3.0, 0.22, '#1f2125');
  for (const d of [-0.95, 0.95]) for (const s of [-1, 1]) {
    b.rod('metal', s * 0.78, y + d, 0.43, 0.43, 0.13, 'x', '#6d7177', 16);
    b.rod('trim', s * 1.12, y + d, 0.43, 0.16, 0.16, 'x', '#34373c', 14);
  }
}

/** The short engine section between the two passenger cars. */
function railPower(): Model {
  const b = new Builder(), H = 1.46, L = 2.15;
  b.body('paint', H * 2, 0.62, 3.85, -L, L, [0.3, 0.05], 0.1);
  for (const side of ['right', 'left'] as const) {
    for (const [u0, u1] of [[-1.85, -0.1], [0.1, 1.85]]) {
      b.panel('trim', side, H + 0.006, u0, u1, 1.0, 2.9, 0.05, '#17191c');
      for (let z = 1.08; z < 2.85; z += 0.11) b.box('metal', (side === 'right' ? 1 : -1) * (H + 0.016), (u0 + u1) / 2, z, 0.02, u1 - u0 - 0.12, 0.04, '#5b5f66');
    }
  }
  b.body('trim', 2.3, 3.75, 4.2, -L + 0.2, L - 0.2, [0.12, 0.02], 0.06, '#c3c7cc');
  for (const y of [-1.1, 0, 1.1]) b.rod('trim', 0, y, 4.21, 0.42, 0.02, 'z', '#2d3035', 16);
  bogie(b, 0);
  bellows(b, 2.6, 0.8, 3.65, L - 0.02, L + 0.4);
  bellows(b, 2.6, 0.8, 3.65, -L - 0.4, -L + 0.02);
  return b.build();
}

/** Lies on the road ahead of a vehicle: solid when it's moving, hollow when it's stopped. */
function arrow(moving: boolean): Model {
  const b = new Builder();
  const layer = (grow: number, z: number, color: string) => {
    const s = new THREE.Shape([[0, 3.2 + grow * 1.5], [2.7 + grow * 1.25, -1.6 - grow], [0, -0.3 - grow * 0.9], [-2.7 - grow * 1.25, -1.6 - grow]].map(([x, y]) => new THREE.Vector2(x, y)));
    b.add('lamp', new THREE.ExtrudeGeometry(s, { depth: 0.25, bevelEnabled: false }).translate(0, 0, z), color);
  };
  layer(0.5, 0.05, '#ffffff');
  layer(0, 0.3, '#202124');
  if (!moving) layer(-0.55, 0.55, '#ffffff');
  return b.build();
}

export const buildModels = (): Record<ModelName, Model> => ({ bus: bus(), articFront: articFront(), articRear: articRear(), railcar: railcar(), railPower: railPower(), arrowMoving: arrow(true), arrowStopped: arrow(false) });

/**
 * What each kind of vehicle is made of. `joints` are the ends and hinges, in metres ahead of the
 * middle, front to back; each section spans the gap between two of them, so it can't come apart.
 */
export const TRAINSETS: Record<'bus' | 'artic' | 'rail', { joints: number[]; sections: { model: ModelName; turned?: boolean }[] }> = {
  bus: { joints: [6.1, -6.1], sections: [{ model: 'bus' }] },
  artic: { joints: [9.35, -1, -8.65], sections: [{ model: 'articFront' }, { model: 'articRear' }] },
  rail: { joints: [20.05, 2.35, -2.35, -20.05], sections: [{ model: 'railcar' }, { model: 'railPower' }, { model: 'railcar', turned: true }] },
};

/** Lit interiors behind the glass: ceiling lights, seats, poles and a few passengers. */
export function interiorTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas').getContext('2d')!;
  c.canvas.width = 2048;
  c.canvas.height = 256;
  c.fillStyle = '#05060a';
  c.fillRect(0, 0, 2048, 256);
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const g = c.createLinearGradient(0, 0, 0, 128);
  g.addColorStop(0, '#fff3d6');
  g.addColorStop(0.1, '#d9bd8b');
  g.addColorStop(0.45, '#8c7250');
  g.addColorStop(1, '#2b2320');
  c.fillStyle = g;
  c.fillRect(0, 0, 2048, 128);
  c.fillStyle = '#fffdf4';
  for (let x = 0; x < 2048; x += 170) c.fillRect(x + 12, 6, 140, 8);
  // The far-side windows, darker than the walls
  for (let x = 0; x < 2048; x += 205) {
    c.fillStyle = 'rgba(38,40,66,.62)';
    c.fillRect(x + 8, 30, 188, 62);
  }
  for (let x = 20; x < 2048; x += 74) {
    if (rnd() < 0.42) {
      const h = 58 + rnd() * 10, tone = 18 + rnd() * 26;
      c.fillStyle = `rgb(${tone + 14},${tone + 4},${tone})`;
      c.beginPath();
      c.ellipse(x + 24, h, 10, 13, 0, 0, 7);
      c.fill();
      c.fillStyle = ['#2c3a55', '#4a2a32', '#35463a', '#23232b', '#5b4a35'][Math.floor(rnd() * 5)];
      c.beginPath();
      c.ellipse(x + 24, h + 42, 23, 30, 0, 0, 7);
      c.fill();
    }
    c.fillStyle = '#1b2348';
    c.beginPath();
    c.roundRect(x, 84, 44, 60, 9);
    c.fill();
    c.fillStyle = '#33407a';
    c.fillRect(x + 5, 88, 34, 4);
  }
  c.fillStyle = '#e8c25a';
  for (let x = 60; x < 2048; x += 230) c.fillRect(x, 14, 4, 114);
  // Windscreen: a dim cab, the driver, a glint off the dash
  const f = c.createLinearGradient(0, 128, 0, 256);
  f.addColorStop(0, '#3a3543');
  f.addColorStop(0.5, '#1d1b26');
  f.addColorStop(1, '#0b0b10');
  c.fillStyle = f;
  c.fillRect(0, 128, 1024, 128);
  c.fillStyle = 'rgba(255,226,170,.5)';
  c.fillRect(330, 140, 360, 7);
  c.fillStyle = '#0a0a0e';
  c.beginPath();
  c.ellipse(700, 186, 30, 24, 0, 0, 7);
  c.ellipse(700, 238, 78, 36, 0, 0, 7);
  c.fill();
  const t = new THREE.CanvasTexture(c.canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

const COLS = 4, CELL_W = 512, CELL_H = 72;

/** Every route's destination sign, as amber LEDs, packed into one texture. */
export function signAtlas(signs: [string, string][]) {
  const rows = Math.ceil(signs.length / COLS);
  const c = document.createElement('canvas').getContext('2d')!;
  c.canvas.width = COLS * CELL_W;
  c.canvas.height = rows * CELL_H;
  c.fillStyle = '#090704';
  c.fillRect(0, 0, c.canvas.width, c.canvas.height);
  c.textBaseline = 'middle';
  c.fillStyle = '#ffab2e';
  signs.forEach(([short, dest], i) => {
    const x = (i % COLS) * CELL_W, y = Math.floor(i / COLS) * CELL_H;
    c.save();
    c.beginPath();
    c.rect(x, y, CELL_W, CELL_H);
    c.clip();
    c.font = '600 62px "Barlow Semi Condensed", sans-serif';
    c.fillText(short, x + 12, y + 39);
    const at = Math.max(122, 12 + c.measureText(short).width + 20), room = CELL_W - at - 10;
    c.font = '600 42px "Barlow Semi Condensed", sans-serif';
    c.fillText(dest, x + at, y + 39, room);
    c.restore();
  });
  // Dark grid over the lettering, so it reads as individual LEDs up close
  c.fillStyle = 'rgba(9,7,4,.5)';
  for (let x = 0; x < c.canvas.width; x += 4) c.fillRect(x, 0, 1, c.canvas.height);
  for (let y = 0; y < c.canvas.height; y += 4) c.fillRect(0, y, c.canvas.width, 1);
  const texture = new THREE.CanvasTexture(c.canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return { texture, scale: new THREE.Vector2(1 / COLS, 1 / rows), offset: (i: number): [number, number] => [(i % COLS) / COLS, 1 - (Math.floor(i / COLS) + 1) / rows] };
}
