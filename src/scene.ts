import * as THREE from 'three';
import { Trails, type Trail } from './trails';
import { buildModels, interiorTexture, signAtlas, type ModelName, type Part } from './models';

export interface Placement { model: ModelName; x: number; y: number; heading: number; scale: number; color: string; sign: number; selected: boolean; stale: boolean }

const PARTS: Part[] = ['paint', 'trim', 'metal', 'glass', 'lamp', 'sign'];
const SIZE: Record<ModelName, [number, number]> = { bus: [2.6, 12.2], articFront: [2.6, 10], articRear: [2.6, 7.3], railcar: [2.9, 17.5], railPower: [2.9, 4.3] };

/**
 * The 3D vehicles. Every copy of a part is drawn in one go (instancing), so a few hundred
 * detailed vehicles cost about thirty draw calls.
 */
export class VehicleScene {
  readonly scene = new THREE.Scene();
  private renderer?: THREE.WebGLRenderer;
  private readonly camera = new THREE.PerspectiveCamera();
  private readonly meshes = new Map<ModelName, THREE.InstancedMesh[]>();
  private readonly shadows = new Map<ModelName, THREE.InstancedMesh>();
  private readonly signs = new Map<ModelName, THREE.InstancedBufferAttribute>();
  private readonly atlas: ReturnType<typeof signAtlas>;
  private readonly ground = new THREE.Scene();
  private readonly trails = new Trails();
  private readonly vehicles = new THREE.Group();
  private readonly capacity = 400;

  constructor(signs: [string, string][]) {
    this.atlas = signAtlas(signs);
    const glow = interiorTexture();
    const materials: Record<Part, THREE.Material> = {
      paint: new THREE.MeshPhysicalMaterial({ roughness: 0.38, metalness: 0.1, clearcoat: 0.6, clearcoatRoughness: 0.05, envMapIntensity: 0.6, vertexColors: true }),
      trim: new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0, vertexColors: true }),
      metal: new THREE.MeshStandardMaterial({ roughness: 0.28, metalness: 0.9, vertexColors: true }),
      glass: new THREE.MeshStandardMaterial({ color: '#10151a', roughness: 0.03, metalness: 0.55, emissive: '#dfe9f2', emissiveMap: glow, emissiveIntensity: 0.16 }),
      lamp: new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
      sign: this.signMaterial(),
    };
    for (const m of [materials.paint, materials.trim]) grime(m);
    for (const [name, model] of Object.entries(buildModels()) as [ModelName, ReturnType<typeof buildModels>['bus']][]) {
      const list: THREE.InstancedMesh[] = [];
      for (const part of PARTS) {
        const g = model[part];
        if (!g) continue;
        if (part === 'sign') {
          const a = new THREE.InstancedBufferAttribute(new Float32Array(this.capacity * 2), 2);
          g.setAttribute('cell', a);
          this.signs.set(name, a);
        }
        const m = new THREE.InstancedMesh(g, materials[part], this.capacity);
        if (part === 'paint') m.setColorAt(0, new THREE.Color());
        m.frustumCulled = false;
        list.push(m);
        this.vehicles.add(m);
      }
      this.meshes.set(name, list);
      const [w, l] = SIZE[name];
      const shadow = new THREE.InstancedMesh(new THREE.PlaneGeometry(w + 2.6, l + 2.6).translate(0.25, -0.1, 0.03), softShadow(w, l), this.capacity);
      shadow.setColorAt(0, new THREE.Color());
      shadow.frustumCulled = false;
      shadow.renderOrder = -1;
      this.shadows.set(name, shadow);
      this.vehicles.add(shadow);
    }
    this.scene.add(this.vehicles);
    this.ground.add(this.trails.mesh);
    this.scene.add(new THREE.HemisphereLight('#dfeaf7', '#c4c2bc', 1.3));
    const sun = new THREE.DirectionalLight('#fff3df', 2.9); // mid-afternoon, from the south-west
    sun.position.set(-0.8, -0.75, 1.1);
    this.scene.add(sun);
  }

  init(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.renderer = new THREE.WebGLRenderer({ canvas, context: gl, antialias: true });
    this.renderer.autoClear = false;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(daySky(), 0.01).texture;
    this.scene.environmentIntensity = 1.1;
    pmrem.dispose();
    this.renderer.resetState();
  }

  setTrails(list: Trail[], seconds: number, white: number, withVehicles: boolean) {
    this.vehicles.visible = withVehicles;
    this.trails.white.value = white;
    this.trails.set(list, seconds);
  }

  place(list: Placement[]) {
    const count = new Map<ModelName, number>();
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 0, 1), s = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Color();
    for (const v of list) {
      const i = count.get(v.model) ?? 0;
      if (i >= this.capacity) continue;
      count.set(v.model, i + 1);
      m.compose(p.set(v.x, v.y, 0), q.setFromAxisAngle(up, (-v.heading * Math.PI) / 180), s.setScalar(v.scale));
      for (const mesh of this.meshes.get(v.model)!) {
        mesh.setMatrixAt(i, m);
        if (mesh.instanceColor) mesh.setColorAt(i, c.set(v.color).lerp(GREYED, v.stale ? 0.65 : 0));
      }
      const shadow = this.shadows.get(v.model)!;
      shadow.setMatrixAt(i, m);
      shadow.setColorAt(i, c.set(v.selected ? '#ffb020' : '#20262c'));
      this.signs.get(v.model)?.setXY(i, ...this.atlas.offset(v.sign));
    }
    for (const [name, meshes] of this.meshes) {
      const n = count.get(name) ?? 0, cell = this.signs.get(name);
      if (cell) cell.needsUpdate = true;
      for (const mesh of [...meshes, this.shadows.get(name)!]) {
        mesh.count = n;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  /** toClip maps scene metres to clip space. */
  render(toClip: THREE.Matrix4) {
    if (!this.renderer) return;
    // The map gives one combined matrix. Reflections need to know where the eye is, which is
    // the one point that projects to nowhere, so recover it and split the matrix in two.
    const eye = new THREE.Vector4(0, 0, 1, 0).applyMatrix4(toClip.clone().invert());
    const at = new THREE.Vector3(eye.x / eye.w, eye.y / eye.w, eye.z / eye.w);
    this.camera.matrixAutoUpdate = false;
    this.camera.matrix.makeTranslation(at);
    this.camera.matrixWorld.copy(this.camera.matrix);
    this.camera.matrixWorldInverse.copy(this.camera.matrix).invert();
    this.camera.matrixWorldAutoUpdate = false;
    this.camera.projectionMatrix.multiplyMatrices(toClip, this.camera.matrix);
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
    this.renderer.resetState();
    this.renderer.render(this.ground, this.camera); // first, so everything else sits on top
    if (this.vehicles.visible) this.renderer.render(this.scene, this.camera);
    this.renderer.resetState();
  }

  private signMaterial() {
    return new THREE.ShaderMaterial({
      uniforms: { map: { value: this.atlas.texture }, scale: { value: this.atlas.scale } },
      vertexShader: `attribute vec2 cell; uniform vec2 scale; varying vec2 vUv;
        void main() { vUv = cell + clamp(uv, 0.01, 0.99) * scale; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform sampler2D map; varying vec2 vUv;
        void main() { gl_FragColor = vec4(texture2D(map, vUv).rgb * 1.5, 1.0);
#include <colorspace_fragment>
        }`,
    });
  }
}

/** Road film: everything near the ground is a little darker and duller. */
function grime(m: THREE.Material) {
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vLocal;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvLocal = position;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLocal;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float streak = 0.5 + 0.25 * sin(vLocal.y * 9.0) + 0.25 * sin(vLocal.y * 23.0 + 1.7);
        float dirt = (1.0 - smoothstep(0.3, 1.25, vLocal.z)) * (0.18 + 0.14 * streak);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.20, 0.185, 0.165), dirt);`);
  };
}

const GREYED = new THREE.Color('#8b8792');

function softShadow(w: number, l: number) {
  const c = document.createElement('canvas').getContext('2d')!;
  const px = 24, W = (w + 2.6) * px, L = (l + 2.6) * px;
  c.canvas.width = W;
  c.canvas.height = L;
  c.filter = `blur(${0.5 * px}px)`;
  c.fillStyle = 'rgba(255,255,255,.72)';
  c.beginPath();
  c.roundRect(1.2 * px, 1.2 * px, (w + 0.2) * px, (l + 0.2) * px, 0.5 * px);
  c.fill();
  return new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c.canvas), transparent: true, depthWrite: false, toneMapped: false });
}

/** Something for the paint and glass to reflect: blue sky, some cloud, a pale street, a skyline. */
function daySky() {
  const s = new THREE.Scene();
  s.add(new THREE.Mesh(new THREE.SphereGeometry(50, 48, 32), new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: 'varying vec3 d; void main() { d = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec3 d;
      void main() {
        vec3 n = normalize(d);
        float a = atan(n.y, n.x);
        vec3 sky = mix(vec3(1.25, 1.35, 1.45), vec3(0.28, 0.50, 0.95), smoothstep(0.0, 0.7, n.z));
        float cloud = smoothstep(0.35, 0.9, sin(a * 3.0 + n.z * 7.0) * sin(a * 5.0 - n.z * 11.0 + 2.0) + 0.45) * smoothstep(0.12, 0.3, n.z) * (1.0 - smoothstep(0.6, 0.9, n.z));
        sky = mix(sky, vec3(1.7), cloud * 0.8);
        float roof = 0.07 + 0.08 * step(0.0, sin(a * 9.0)) + 0.07 * step(0.35, sin(a * 23.0 + 1.0));
        vec3 block = mix(vec3(0.34, 0.36, 0.40), vec3(0.62, 0.60, 0.57), step(0.0, sin(a * 14.0)));
        vec3 ground = mix(vec3(0.36, 0.36, 0.37), vec3(0.55, 0.55, 0.56), smoothstep(-0.5, 0.0, n.z));
        vec3 col = n.z < 0.0 ? ground : (n.z < roof ? block : sky);
        float sun = pow(max(dot(n, normalize(vec3(-0.8, -0.75, 1.1))), 0.0), 400.0);
        gl_FragColor = vec4(col + vec3(22.0, 20.0, 17.0) * sun, 1.0);
      }`,
  })));
  return s;
}
