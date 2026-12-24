import * as THREE from 'three';

export interface Trail { points: [number, number][]; color: string; half: number; strength: number }

const STEPS = 14, MAX = 420;

/**
 * Light trails: a soft ribbon on the ground behind each moving vehicle, following the route it
 * just drove. White-hot down the middle so it shows on top of the route's own colour, with
 * faint glints sliding toward the vehicle. All of them are one mesh and one draw call.
 */
export class Trails {
  readonly mesh: THREE.Mesh;
  private readonly position = new THREE.BufferAttribute(new Float32Array(MAX * STEPS * 6), 3);
  private readonly shape = new THREE.BufferAttribute(new Float32Array(MAX * STEPS * 6), 3); // along 0..1, across -1..1, strength
  private readonly tint = new THREE.BufferAttribute(new Float32Array(MAX * STEPS * 6), 3);
  private readonly time = { value: 0 };
  /** On top of a same-coloured line the middle must be white; on pale ground, colour reads better. */
  readonly white = { value: 0.92 };

  constructor() {
    const g = new THREE.BufferGeometry(), index: number[] = [];
    for (let t = 0; t < MAX; t++) {
      for (let i = 0; i < STEPS - 1; i++) {
        const a = (t * STEPS + i) * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    for (const a of [this.position, this.shape, this.tint]) a.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.position).setAttribute('shape', this.shape).setAttribute('tint', this.tint).setIndex(index);
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: { time: this.time, white: this.white },
      transparent: true,
      depthWrite: false,
      depthTest: false, // flat on the map, where depth is too coarse to sort it
      side: THREE.DoubleSide,
      vertexShader: `attribute vec3 shape; attribute vec3 tint; varying vec3 s; varying vec3 c;
        void main() { s = shape; c = tint; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform float time; uniform float white; varying vec3 s; varying vec3 c;
        void main() {
          float along = s.x, across = abs(s.y);
          float fade = pow(along, 1.15);
          float narrow = across / mix(0.35, 1.0, along); // tapers to a point at the tail
          float halo = exp(-narrow * narrow * 3.6) * (1.0 - smoothstep(0.8, 1.0, across));
          float core = exp(-narrow * narrow * 26.0);
          float glint = pow(0.5 + 0.5 * sin((along * 2.2 - time * 0.55) * 6.2832), 6.0);
          vec3 color = mix(c, vec3(1.0), core * white);
          float alpha = fade * s.z * max(halo * 0.6, core * (0.7 + 0.3 * glint));
          gl_FragColor = vec4(color, alpha);
          #include <colorspace_fragment>
        }`,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -2;
  }

  set(list: Trail[], seconds: number) {
    this.time.value = seconds % 1000;
    const c = new THREE.Color();
    const n = Math.min(MAX, list.length);
    for (let t = 0; t < n; t++) {
      const { points, color, half, strength } = list[t];
      c.set(color);
      for (let i = 0; i < STEPS; i++) {
        const a = points[Math.max(0, i - 1)], b = points[Math.min(STEPS - 1, i + 1)], p = points[i];
        const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
        const nx = (-dy / len) * half, ny = (dx / len) * half;
        for (const side of [0, 1]) {
          const v = (t * STEPS + i) * 2 + side, s = side ? 1 : -1;
          this.position.setXYZ(v, p[0] + nx * s, p[1] + ny * s, 0.02);
          this.shape.setXYZ(v, i / (STEPS - 1), s, strength);
          this.tint.setXYZ(v, c.r, c.g, c.b);
        }
      }
    }
    this.mesh.geometry.setDrawRange(0, n * (STEPS - 1) * 6);
    for (const a of [this.position, this.shape, this.tint]) a.needsUpdate = true;
  }

  static readonly STEPS = STEPS;
}
