import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { CONFIG } from './config'
import type { Obstacles } from './bird'
import { FURNITURE, LOCATION, NEST_TREE, PERCHES, Route, TREES, rng, type Furniture, type LocationDef, type ParkBounds, type TreeDef } from './park'

/** Australian spring colours. Geometry uses broad, interpolated colour fields, not triangle noise. */
export const PALETTE = {
  skyTop: new THREE.Color('#72acd9'), horizon: new THREE.Color('#e6eee5'),
  grass: ['#8ba963', '#819e58', '#9ab36d', '#779552'], dryGrass: '#b7b47b',
  bark: ['#e6dfcf', '#cfbea5', '#bca789', '#f1eadc'], barkDark: '#8f7c63',
  leaves: ['#6c8560', '#81976d', '#5f7959', '#9baa7c', '#799479'],
  asphalt: '#60666a', gravel: '#d0b18b', concrete: '#d5d1bf', boardwalk: '#b4936b',
  sandPath: '#dfc99b', sand: '#eddbb4', wetSand: '#cfbf9d', water: '#4999af',
  pine: ['#3e6b53', '#47745a', '#365c4c'],
}

type Paint = string | ((x: number, y: number, z: number) => string | THREE.Color)

/** Primitives are baked into a handful of meshes; smooth normals and colour interpolation remain. */
class Batch {
  private parts: THREE.BufferGeometry[] = []
  add(geometry: THREE.BufferGeometry, color: Paint, matrix?: THREE.Matrix4): void {
    const g = geometry.index ? geometry.toNonIndexed() : geometry
    if (g !== geometry) geometry.dispose()
    g.deleteAttribute('uv')
    if (matrix) g.applyMatrix4(matrix)
    const pos = g.attributes.position
    const colors = new Float32Array(pos.count * 3)
    const c = new THREE.Color()
    for (let i = 0; i < pos.count; i += 1) {
      const value = typeof color === 'string' ? color : color(pos.getX(i), pos.getY(i), pos.getZ(i))
      c.set(value).toArray(colors, i * 3)
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    if (!g.attributes.normal) g.computeVertexNormals()
    this.parts.push(g)
  }
  build(material: THREE.Material, shadows = true): THREE.Mesh {
    const merged = this.parts.length ? mergeGeometries(this.parts, false)! : new THREE.BufferGeometry()
    for (const p of this.parts) p.dispose()
    this.parts = []
    const mesh = new THREE.Mesh(merged, material)
    mesh.castShadow = shadows
    mesh.receiveShadow = shadows
    return mesh
  }
}

const M = new THREE.Matrix4()
const Q = new THREE.Quaternion()
const V = new THREE.Vector3()
const S = new THREE.Vector3()
const E = new THREE.Euler()
function trs(x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): THREE.Matrix4 {
  return M.compose(V.set(x, y, z), Q.setFromEuler(E.set(rx, ry, rz)), S.set(sx, sy, sz)).clone()
}
function limbMatrix(a: THREE.Vector3, b: THREE.Vector3): THREE.Matrix4 {
  return new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5),
    new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()), new THREE.Vector3(1, 1, 1))
}
/** Smooth, deterministic variation, continuous even across adjacent primitive boundaries. */
const field = (x: number, y: number, z: number) => Math.sin(x * 0.37 + z * 0.21) * 0.45 + Math.sin(z * 0.63 - y * 0.41 + x * 0.18) * 0.3
const tint = (a: THREE.Color, b: THREE.Color, t: number) => a.clone().lerp(b, THREE.MathUtils.clamp(t, 0, 1))

type Butterfly = { x: number; z: number; phase: number; radius: number }
const DAYLIGHT = [
  { at: 0, top: '#799fbd', horizon: '#f3d9b9', sun: '#ffd4a0', sky: '#dce7ee', ground: '#a68e69', cloud: '#fff0df', power: 1.8, x: 64, y: 29, z: 28 },
  { at: 0.28, top: '#72acd9', horizon: '#e6eee5', sun: '#fff0d2', sky: '#dcecff', ground: '#829466', cloud: '#fffaf0', power: 2.2, x: 34, y: 58, z: 22 },
  { at: 0.6, top: '#6cace0', horizon: '#e2edf0', sun: '#fff7e5', sky: '#deefff', ground: '#82956c', cloud: '#ffffff', power: 2.35, x: -6, y: 75, z: 20 },
  { at: 1, top: '#81a8c6', horizon: '#f1d5b6', sun: '#ffd49e', sky: '#e4e7ed', ground: '#a18b65', cloud: '#fff0de', power: 1.95, x: -58, y: 35, z: 24 },
]

export class World {
  readonly scene = new THREE.Scene()
  readonly sun: THREE.DirectionalLight
  readonly obstacles: Obstacles = { trunks: [], blobs: [] }
  readonly eggs: THREE.Mesh[] = []
  readonly nestPosition: THREE.Vector3
  readonly location: LocationDef
  private readonly bounds: ParkBounds
  private readonly routes: Route[]
  private readonly trees: TreeDef[]
  private readonly furnishings: Furniture[]
  private readonly beach: boolean
  private readonly lowDetail: boolean
  private readonly hemisphere = new THREE.HemisphereLight('#dcecff', '#829466', 1.35)
  private readonly skyMaterial: THREE.ShaderMaterial
  private readonly cloudMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, color: '#fffaf0', fog: false })
  private readonly sunOffset = new THREE.Vector3(34, 58, 22)
  private readonly waveTime = { value: 0 }
  private readonly clouds: THREE.Object3D[] = []
  private readonly butterflies: Butterfly[] = []
  private butterflyMesh: THREE.InstancedMesh | null = null
  private readonly beds: { x: number; z: number; r: number }[] = []
  private readonly ring: THREE.Mesh
  private readonly ringMat: THREE.MeshBasicMaterial
  private alert = 0
  private time = 0

  constructor(shadowMapSize: number, lowDetail = false, location: LocationDef = LOCATION) {
    this.location = location
    this.lowDetail = lowDetail
    this.beach = location.id === 'beach'
    // Nothing in update reads mutable park module bindings. Cached worlds keep their own layout.
    this.bounds = { ...location.bounds, nest: { ...location.bounds.nest } }
    this.nestPosition = new THREE.Vector3(this.bounds.nest.x, this.bounds.nestHeight, this.bounds.nest.z)
    this.routes = location.routes.map(def => new Route(def))
    this.trees = location.id === LOCATION.id ? TREES.map(t => ({ ...t })) : this.planLocalTrees()
    this.furnishings = location.id === LOCATION.id ? FURNITURE.map(f => ({ ...f })) : this.planLocalFurniture()
    this.scene.background = PALETTE.horizon.clone()
    this.scene.fog = new THREE.Fog(PALETTE.horizon, 86, 310)
    const sky = this.makeSky()
    this.skyMaterial = sky.material as THREE.ShaderMaterial
    this.scene.add(sky, this.hemisphere)
    this.sun = new THREE.DirectionalLight('#fff0d2', 2.2)
    this.sun.castShadow = true
    this.sun.shadow.mapSize.set(shadowMapSize, shadowMapSize)
    const cam = this.sun.shadow.camera
    cam.left = cam.bottom = -38
    cam.right = cam.top = 38
    cam.near = 1
    cam.far = 180
    this.sun.shadow.bias = -0.0004
    this.sun.shadow.normalBias = 0.055
    this.sun.shadow.radius = 3
    this.scene.add(this.sun, this.sun.target)

    const solid = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 })
    this.scene.add(this.makeGround(), this.makePaths(), this.makeBackdrop())
    const trunks = new Batch()
    const leaves = new Batch()
    const random = rng(31)
    for (const [i, t] of this.trees.entries()) {
      if (this.beach && i % 2 === 0) this.norfolkPine(t, trunks, leaves, true)
      else this.gumTree(t, trunks, leaves, random, true)
    }
    this.nestTree(trunks, leaves)
    const outside = rng(57)
    for (let i = 0; i < (lowDetail ? 25 : 45); i += 1) {
      const a = outside() * Math.PI * 2
      const r = 94 + outside() * 57
      if (this.beach && Math.cos(a) * r > -12) {
        if (i % 3 === 0) this.norfolkPine({ x: -20 - outside() * 10, z: Math.sin(a) * r, height: 14, trunk: 0.4, crown: 3, lean: 0, seed: i }, trunks, leaves, false)
        continue
      }
      this.gumTree({ x: Math.cos(a) * r, z: Math.sin(a) * r, height: 8 + outside() * 7, trunk: 0.4, crown: 3.5 + outside() * 2, lean: 0.05, seed: i }, trunks, leaves, outside, false)
    }
    this.scene.add(trunks.build(solid), leaves.build(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 })))
    const props = new Batch()
    this.fence(props)
    this.furniture(props)
    this.houses(props)
    this.pavilion(props)
    this.gardenBeds(props)
    if (this.beach) this.beachProps(props)
    this.scene.add(props.build(solid))
    if (this.beach) this.makeWater()
    this.scene.add(this.makeNest())
    this.ringMat = new THREE.MeshBasicMaterial({ color: '#fff7e0', transparent: true, opacity: 0.3, depthWrite: false })
    this.ring = new THREE.Mesh(new THREE.RingGeometry(CONFIG.run.nestRadius - 0.35, CONFIG.run.nestRadius, lowDetail ? 64 : 96), this.ringMat)
    this.ring.rotation.x = -Math.PI / 2
    this.ring.position.set(this.bounds.nest.x, 0.06, this.bounds.nest.z)
    this.scene.add(this.ring, this.makeTufts())
    this.makeClouds()
    this.makeButterflies()
    this.setDayProgress(0.28)
    this.sun.position.copy(this.nestPosition).add(this.sunOffset)
    this.sun.target.position.set(this.nestPosition.x, 0, this.nestPosition.z)
  }

  private clearance(x: number, z: number): number {
    let best = Infinity
    for (const r of this.routes) best = Math.min(best, r.distanceTo(x, z) - r.def.width / 2)
    return best
  }

  /** Explicit location construction also works without changing the active gameplay location. */
  private planLocalTrees(): TreeDef[] {
    const random = rng(2024)
    const out: TreeDef[] = []
    for (let guard = 0; out.length < this.location.treeCount && guard < 5000; guard += 1) {
      const a = random() * Math.PI * 2
      const r = 14 + Math.sqrt(random()) * 56
      const x = Math.cos(a) * r
      const z = Math.sin(a) * r
      if (this.clearance(x, z) < 4.5 || !this.location.treeAllowed(x, z) || out.some(t => Math.hypot(t.x - x, t.z - z) < 9)) continue
      out.push({ x, z, height: 7 + random() * 5, trunk: 0.32 + random() * 0.18, crown: 3 + random() * 1.6, lean: (random() - 0.5) * 0.25, seed: Math.floor(random() * 1e9) })
    }
    return out
  }

  private planLocalFurniture(): Furniture[] {
    const random = rng(99)
    const out: Furniture[] = []
    for (const route of this.routes) {
      for (let s = 14; s < route.length - 14; s += 13 + random() * 9) {
        const p = route.sample(s)
        if (Math.hypot(p.x, p.z) > this.bounds.fence - 6 || (this.location.waterX !== undefined && p.x > this.location.waterX - 6)) continue
        const side = random() < 0.5 ? -1 : 1
        const nx = -p.tz * side
        const nz = p.tx * side
        const roll = random()
        const kind = roll < 0.45 ? 'lamp' : roll < 0.8 ? 'bench' : 'bin'
        const off = route.def.width / 2 + (kind === 'lamp' ? 0.9 : 1.6)
        const x = p.x + nx * off
        const z = p.z + nz * off
        if (this.clearance(x, z) < 0.5 || out.some(f => Math.hypot(f.x - x, f.z - z) < 6)) continue
        out.push({ kind, x, z, yaw: Math.atan2(nx, nz) })
      }
    }
    return out
  }

  private makeSky(): THREE.Mesh {
    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: PALETTE.skyTop.clone() }, horizon: { value: PALETTE.horizon.clone() }, sunTint: { value: new THREE.Color('#fff0d2') }, sunDirection: { value: this.sunOffset.clone().normalize() } },
      vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform vec3 top; uniform vec3 horizon; uniform vec3 sunTint; uniform vec3 sunDirection; varying vec3 vDir;
        void main() { vec3 dir = normalize(vDir); float h = max(dir.y, 0.0);
          vec3 c = mix(horizon, top, smoothstep(0.0, 0.8, pow(h, 0.65)));
          float glow = pow(max(dot(dir, sunDirection), 0.0), 18.0) * 0.065;
          c = mix(c, sunTint, glow); gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    })
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(440, 32, 16), material)
    mesh.renderOrder = -100
    mesh.frustumCulled = false
    return mesh
  }

  private makeGround(): THREE.Mesh {
    const detail = this.lowDetail ? 78 : 112
    const g = new THREE.PlaneGeometry(600, 600, detail, detail)
    g.rotateX(-Math.PI / 2)
    const pos = g.attributes.position
    const colors = new Float32Array(pos.count * 3)
    const green = new THREE.Color('#829f5e')
    const gold = new THREE.Color('#b3b17b')
    const dark = new THREE.Color('#739052')
    const sand = new THREE.Color(PALETTE.sand)
    const wet = new THREE.Color(PALETTE.wetSand)
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i)
      const z = pos.getZ(i)
      const r = Math.hypot(x, z)
      const n = Math.sin(x * 0.055) * Math.cos(z * 0.061) * 0.5 + Math.sin((x + z) * 0.024) * 0.28
      let c: THREE.Color
      const sx = this.location.sandX ?? 22
      const wx = this.location.waterX ?? 52
      if (this.beach && x > sx + Math.sin(z * 0.065) * 1.8) {
        pos.setY(i, x < wx ? -THREE.MathUtils.clamp((x - sx) / Math.max(1, wx - sx), 0, 1) * 0.35 : -0.35 - Math.min(1.2, (x - wx) * 0.05))
        c = sand.clone().lerp(wet, THREE.MathUtils.smoothstep(x, wx - 9, wx + 3)).offsetHSL(0, 0, n * 0.025)
      } else {
        if (r > 154) pos.setY(i, (r - 154) * 0.12 + Math.sin(x * 0.035) * Math.cos(z * 0.027) * Math.min(9, (r - 154) * 0.14))
        c = green.clone().lerp(n > 0 ? gold : dark, Math.abs(n) * 0.62)
        if (r > this.bounds.fence) c.lerp(new THREE.Color('#8fa478'), THREE.MathUtils.smoothstep(r, 90, 250) * 0.65)
      }
      c.toArray(colors, i * 3)
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    g.computeVertexNormals()
    const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }))
    mesh.receiveShadow = true
    return mesh
  }

  /** Three quiet hill silhouettes behind the suburb; the ocean-facing horizon stays open. */
  private makeBackdrop(): THREE.Group {
    const group = new THREE.Group()
    for (let layer = 0; layer < 3; layer += 1) {
      const positions: number[] = []
      const colors: number[] = []
      const steps = this.lowDetail ? 64 : 100
      const radius = 194 + layer * 47
      const base = new THREE.Color(['#90a087', '#a7b8aa', '#bdcbc5'][layer])
      for (let i = 0; i < steps; i += 1) {
        const a = i / steps * Math.PI * 2
        const b = (i + 1) / steps * Math.PI * 2
        if (this.beach && (Math.cos(a) > -0.16 || Math.cos(b) > -0.16)) continue
        const height = (angle: number) => 19 + layer * 5 + Math.sin(angle * 3 + layer * 1.3) * 8 + Math.cos(angle * 7 + layer) * 3
        const ax = Math.cos(a) * radius, az = Math.sin(a) * radius
        const bx = Math.cos(b) * radius, bz = Math.sin(b) * radius
        positions.push(ax, 0, az, bx, 0, bz, bx, height(b), bz, ax, 0, az, bx, height(b), bz, ax, height(a), az)
        for (const y of [0, 0, 1, 0, 1, 1]) base.clone().lerp(new THREE.Color('#d6dfd7'), y * 0.14).toArray(colors, colors.length)
      }
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
      const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }))
      group.add(mesh)
    }
    return group
  }

  private makePaths(): THREE.Group {
    const group = new THREE.Group()
    const ribbon = (pts: { x: number; z: number }[], width: number, y: number, color: string, dashed = false) => {
      const positions: number[] = []
      const colors: number[] = []
      const base = new THREE.Color(color)
      for (let i = 0; i < pts.length - 1; i += 1) {
        if (dashed && i % 4 >= 2) continue
        const a = pts[i], b = pts[i + 1]
        const dx = b.x - a.x, dz = b.z - a.z
        const len = Math.hypot(dx, dz) || 1
        const nx = -dz / len * width * 0.5, nz = dx / len * width * 0.5
        const verts = [a.x + nx, y, a.z + nz, b.x + nx, y, b.z + nz, b.x - nx, y, b.z - nz, a.x + nx, y, a.z + nz, b.x - nx, y, b.z - nz, a.x - nx, y, a.z - nz]
        positions.push(...verts)
        for (let k = 0; k < verts.length; k += 3) base.clone().offsetHSL(0, 0, Math.sin(verts[k] * 0.17 + verts[k + 2] * 0.11) * 0.016).toArray(colors, colors.length)
      }
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
      const normals = new Float32Array(positions.length)
      for (let i = 1; i < normals.length; i += 3) normals[i] = 1
      g.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
      const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1 - y * 10 }))
      mesh.receiveShadow = true
      group.add(mesh)
    }
    const road = new THREE.Mesh(this.beach ? new THREE.PlaneGeometry(8, 300) : new THREE.RingGeometry(80, 87, 128), new THREE.MeshStandardMaterial({ color: '#555e63', roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 }))
    road.rotation.x = -Math.PI / 2
    road.position.y = 0.02
    if (this.beach) road.position.x = -44
    road.receiveShadow = true
    group.add(road)
    for (const route of this.routes) {
      const sf = route.def.surface
      const color = sf === 'asphalt' ? PALETTE.asphalt : sf === 'gravel' ? PALETTE.gravel : sf === 'boardwalk' ? PALETTE.boardwalk : sf === 'sand' ? PALETTE.sandPath : PALETTE.concrete
      if (sf !== 'sand') ribbon(route.pts, route.def.width + 0.45, 0.03, '#b2ab8e')
      ribbon(route.pts, route.def.width, sf === 'sand' ? 0.02 : 0.05, color)
      if (sf === 'asphalt') ribbon(route.pts, 0.12, 0.075, '#f1eee0', true)
      // Boardwalk joins are geometry, not a noisy painted surface.
      if (sf === 'boardwalk') {
        for (let s = 0; s < route.length; s += this.lowDetail ? 2.4 : 1.2) {
          const p = route.sample(s)
          const cross = [{ x: p.x - p.tz * route.def.width / 2, z: p.z + p.tx * route.def.width / 2 }, { x: p.x + p.tz * route.def.width / 2, z: p.z - p.tx * route.def.width / 2 }]
          ribbon(cross, 0.025, 0.075, '#8b7356')
        }
      }
    }
    // Merge the many plank seams into one draw call.
    const seams = group.children.filter(o => o instanceof THREE.Mesh && (o.material as THREE.MeshStandardMaterial).polygonOffsetFactor === -1.75) as THREE.Mesh[]
    if (seams.length > 1) {
      const g = mergeGeometries(seams.map(m => m.geometry))!
      const merged = new THREE.Mesh(g, seams[0].material)
      merged.receiveShadow = true
      group.add(merged)
      seams.forEach((m, i) => { group.remove(m); m.geometry.dispose(); if (i) (m.material as THREE.Material).dispose() })
    }
    return group
  }

  private barkPaint(x: number, y: number, z: number): THREE.Color {
    const pale = new THREE.Color('#e9e2d2'), tan = new THREE.Color('#b39d81')
    const ribbon = Math.sin(x * 4.8 + z * 3.4 + Math.sin(y * 0.6) * 0.8)
    return pale.lerp(tan, THREE.MathUtils.smoothstep(ribbon, 0.15, 0.95) * 0.7).offsetHSL(0, 0, Math.sin(y * 1.2 + z) * 0.025)
  }

  private gumTree(t: TreeDef, trunks: Batch, leaves: Batch, random: () => number, collide: boolean): void {
    const h0 = t.height * 0.55
    const base = new THREE.Vector3(t.x, 0, t.z)
    const elbow = new THREE.Vector3(t.x + Math.sin(t.lean) * h0 * 0.3, h0 * 0.52, t.z + Math.cos(t.seed) * 0.2)
    const top = new THREE.Vector3(t.x + Math.sin(t.lean) * h0, h0, t.z)
    const bark: Paint = (x, y, z) => this.barkPaint(x, y, z)
    trunks.add(new THREE.CylinderGeometry(t.trunk * 0.86, t.trunk * 1.2, base.distanceTo(elbow), 8, 3), bark, limbMatrix(base, elbow))
    trunks.add(new THREE.CylinderGeometry(t.trunk * 0.58, t.trunk * 0.88, elbow.distanceTo(top), 8, 3), bark, limbMatrix(elbow, top))
    if (collide) this.obstacles.trunks.push({ x: t.x, z: t.z, r: t.trunk * 1.1, top: h0 + 0.5 })
    // Buttress roots and a few long peeling ribbons give pale gum trunks a distinct silhouette.
    for (let k = 0; k < (collide ? 4 : 2); k += 1) {
      const a = k * Math.PI / 2 + t.seed
      const end = new THREE.Vector3(t.x + Math.cos(a) * t.trunk * 2.2, 0.06, t.z + Math.sin(a) * t.trunk * 2.2)
      trunks.add(new THREE.CylinderGeometry(0.03, t.trunk * 0.38, end.distanceTo(new THREE.Vector3(t.x, 0.6, t.z)), 5), bark, limbMatrix(end, new THREE.Vector3(t.x, 0.6, t.z)))
    }
    const limbs = 3 + Math.floor(random() * 2)
    for (let i = 0; i < limbs; i += 1) {
      const a = i / limbs * Math.PI * 2 + random() * 0.8
      const out = t.crown * (0.55 + random() * 0.35)
      const tip = new THREE.Vector3(top.x + Math.cos(a) * out, h0 + t.height * (0.28 + random() * 0.2), top.z + Math.sin(a) * out)
      const fork = top.clone().lerp(tip, 0.52).add(new THREE.Vector3(Math.sin(a) * 0.3, -0.3, Math.cos(a) * 0.3))
      trunks.add(new THREE.CylinderGeometry(t.trunk * 0.3, t.trunk * 0.49, top.distanceTo(fork), 6), bark, limbMatrix(top, fork))
      trunks.add(new THREE.CylinderGeometry(t.trunk * 0.11, t.trunk * 0.3, fork.distanceTo(tip), 5), bark, limbMatrix(fork, tip))
      const twig = tip.clone().add(new THREE.Vector3(Math.sin(a) * 0.6, 0.55, Math.cos(a) * 0.6))
      trunks.add(new THREE.CylinderGeometry(0.025, t.trunk * 0.13, tip.distanceTo(twig), 4), bark, limbMatrix(tip, twig))
      this.canopy(tip.x, tip.y + 0.6, tip.z, t.crown * (0.5 + random() * 0.25), leaves, random, collide)
    }
    this.canopy(top.x, t.height, top.z, t.crown * 0.6, leaves, random, collide)
  }

  private canopy(x: number, y: number, z: number, r: number, leaves: Batch, random: () => number, collide: boolean): void {
    const base = new THREE.Color(PALETTE.leaves[Math.floor(random() * PALETTE.leaves.length)])
    const lit = new THREE.Color('#a4b48a'), shade = new THREE.Color('#526e57')
    const leafPaint: Paint = (px, py, pz) => {
      const light = (py - y) / Math.max(r, 0.1) * 0.35 + field(px, py, pz) * 0.14
      return tint(base, light > 0 ? lit : shade, Math.abs(light))
    }
    const detailed = collide && !this.lowDetail
    leaves.add(new THREE.SphereGeometry(r, detailed ? 10 : 8, detailed ? 7 : 5), leafPaint, trs(x, y, z, 0.1, random() * 3, 0.08, 1.1, 0.59, 0.91))
    const lobes = detailed ? 3 : 2
    for (let i = 0; i < lobes; i += 1) {
      const a = random() * Math.PI * 2
      leaves.add(new THREE.IcosahedronGeometry(r * (0.5 + random() * 0.14), detailed ? 1 : 0), leafPaint,
        trs(x + Math.cos(a) * r * 0.68, y - r * (0.12 + random() * 0.13), z + Math.sin(a) * r * 0.64, 0, a, 0.12, 1, 0.65, 0.88))
    }
    if (collide) {
      // Pendant spear-shaped leaf bunches around an airy, irregular crown edge.
      for (let i = 0; i < (this.lowDetail ? 3 : 8); i += 1) {
        const a = random() * Math.PI * 2
        leaves.add(new THREE.IcosahedronGeometry(1, 0), leafPaint,
          trs(x + Math.cos(a) * r * 0.95, y - r * 0.32, z + Math.sin(a) * r * 0.85, 0.15, a, 0.25, r * 0.11, r * 0.34, r * 0.075))
      }
      this.obstacles.blobs.push({ x, y, z, r: r * 0.8 })
    }
  }

  private nestTree(trunks: Batch, leaves: Batch): void {
    const t = { ...NEST_TREE, x: this.bounds.nest.x, z: this.bounds.nest.z }
    const h0 = this.bounds.nestHeight - 0.2
    const random = rng(t.seed)
    const bark: Paint = (x, y, z) => this.barkPaint(x, y, z)
    const base = new THREE.Vector3(t.x, 0, t.z), top = new THREE.Vector3(t.x, h0, t.z)
    trunks.add(new THREE.CylinderGeometry(t.trunk * 0.7, t.trunk * 1.3, h0, 10, 6), bark, limbMatrix(base, top))
    this.obstacles.trunks.push({ x: t.x, z: t.z, r: t.trunk * 1.2, top: h0 })
    // Perch tips and the space immediately around the nest are unchanged.
    for (const p of PERCHES) {
      const tip = new THREE.Vector3(p.x, p.y - 0.42, p.z)
      trunks.add(new THREE.CylinderGeometry(0.1, 0.24, top.distanceTo(tip), 7), bark, limbMatrix(top, tip))
      const out = new THREE.Vector3(p.x - t.x, 0, p.z - t.z).normalize()
      this.canopy(p.x + out.x * 2.2, p.y + 2.2, p.z + out.z * 2.2, 2.5, leaves, random, true)
    }
    for (let i = 0; i < 3; i += 1) {
      const a = i / 3 * Math.PI * 2 + 0.9
      const tip = new THREE.Vector3(t.x + Math.cos(a) * 3.4, h0 + 3.4, t.z + Math.sin(a) * 3.4)
      trunks.add(new THREE.CylinderGeometry(0.1, 0.22, top.distanceTo(tip), 7), bark, limbMatrix(top, tip))
      this.canopy(tip.x, tip.y + 0.8, tip.z, 2.8, leaves, random, true)
    }
    this.canopy(t.x, h0 + 5, t.z, 3.2, leaves, random, true)
  }

  private norfolkPine(t: TreeDef, trunks: Batch, leaves: Batch, collide: boolean): void {
    const h = t.height * 1.35
    trunks.add(new THREE.CylinderGeometry(t.trunk * 0.25, t.trunk, h, 7), '#796b56', trs(t.x, h / 2, t.z))
    if (collide) this.obstacles.trunks.push({ x: t.x, z: t.z, r: t.trunk, top: h })
    for (let i = 0; i < 6; i += 1) {
      const y = h * (0.35 + i / 6 * 0.62), r = t.crown * (1.05 - i / 6 * 0.8)
      leaves.add(new THREE.ConeGeometry(r, 1.9, 10), PALETTE.pine[i % 3], trs(t.x, y, t.z, 0, i * 0.7, 0, 1, 0.65, 1))
      if (!this.lowDetail) {
        for (let k = 0; k < 5; k += 1) {
          const a = k / 5 * Math.PI * 2 + i * 0.6
          leaves.add(new THREE.IcosahedronGeometry(1, 0), PALETTE.pine[(i + 1) % 3], trs(t.x + Math.cos(a) * r * 0.7, y - 0.35, t.z + Math.sin(a) * r * 0.7, 0, -a, 0, r * 0.6, 0.22, r * 0.26))
        }
      }
      if (collide) this.obstacles.blobs.push({ x: t.x, y, z: t.z, r: r * 0.7 })
    }
  }

  /** Clear, bounded site selection for new features. No feature can occupy a path or nest zone. */
  private freeSite(x: number, z: number, radius: number): boolean {
    return Math.hypot(x, z) < this.bounds.fence - radius - 4
      && Math.hypot(x - this.bounds.nest.x, z - this.bounds.nest.z) > CONFIG.run.nestRadius + radius + 5
      && this.clearance(x, z) > radius + 1
      && (!this.beach || x + radius < (this.location.sandX ?? 22) - 1)
      && !this.trees.some(t => Math.hypot(t.x - x, t.z - z) < radius + t.trunk + 2)
      && !this.furnishings.some(f => Math.hypot(f.x - x, f.z - z) < radius + 2)
      && !this.obstacles.trunks.some(t => t.r > 1 && Math.hypot(t.x - x, t.z - z) < radius + t.r + 2)
  }

  private pavilion(props: Batch): void {
    const random = rng(730)
    const candidates = [{ x: -40, z: 22 }, { x: -42, z: -39 }, { x: 34, z: 21 }, { x: -16, z: 51 }]
    for (let i = 0; i < 100; i += 1) candidates.push({ x: -55 + random() * (this.beach ? 65 : 110), z: -55 + random() * 110 })
    const site = candidates.find(p => this.freeSite(p.x, p.z, 5.2))
    if (!site) return
    const { x, z } = site
    props.add(new THREE.CylinderGeometry(4.5, 4.65, 0.24, 6), '#b5b3a2', trs(x, 0.12, z))
    props.add(new THREE.CylinderGeometry(4.25, 4.25, 0.12, 6), '#c2a77e', trs(x, 0.28, z))
    props.add(new THREE.ConeGeometry(5.2, 2.2, 6), '#668478', trs(x, 4.5, z))
    props.add(new THREE.CylinderGeometry(5.22, 5.22, 0.16, 6), '#e2dbc4', trs(x, 3.42, z))
    props.add(new THREE.SphereGeometry(0.16, 8, 6), '#d4c8a8', trs(x, 5.64, z))
    for (let i = 0; i < 6; i += 1) {
      const a = i / 6 * Math.PI * 2
      const px = x + Math.sin(a) * 3.8, pz = z + Math.cos(a) * 3.8
      props.add(new THREE.BoxGeometry(0.2, 3.05, 0.2), '#e7dfc7', trs(px, 1.86, pz))
      props.add(new THREE.BoxGeometry(0.35, 0.14, 0.35), '#ae9270', trs(px, 0.46, pz))
      props.add(new THREE.BoxGeometry(0.37, 0.16, 0.37), '#e7dfc7', trs(px, 3.24, pz))
      const ridge = new THREE.Vector3(x + Math.sin(a) * 5.12, 3.48, z + Math.cos(a) * 5.12)
      const apex = new THREE.Vector3(x, 5.61, z)
      props.add(new THREE.CylinderGeometry(0.035, 0.035, ridge.distanceTo(apex), 4), '#47685e', limbMatrix(ridge, apex))
      if (i === 0 || i === 3) continue // Two broad entrances.
      const b = a + Math.PI / 3
      const next = new THREE.Vector3(x + Math.sin(b) * 3.8, 1.1, z + Math.cos(b) * 3.8)
      const here = new THREE.Vector3(px, 1.1, pz)
      props.add(new THREE.CylinderGeometry(0.065, 0.065, here.distanceTo(next), 4), '#e7dfc7', limbMatrix(here, next))
      for (let k = 1; k <= 5; k += 1) {
        const p = here.clone().lerp(next, k / 6)
        props.add(new THREE.BoxGeometry(0.065, 0.73, 0.065), '#c9bda2', trs(p.x, 0.75, p.z))
      }
    }
    // Picnic table and benches are all part of the same static prop batch.
    props.add(new THREE.BoxGeometry(2.7, 0.13, 1.05), '#a8865c', trs(x, 1.13, z))
    for (const side of [-1, 1]) {
      props.add(new THREE.BoxGeometry(2.7, 0.12, 0.4), '#b7986a', trs(x, 0.77, z + side * 0.9))
      for (const end of [-0.92, 0.92]) props.add(new THREE.BoxGeometry(0.12, 0.8, 1.95), '#5c6254', trs(x + end, 0.7, z, 0, 0, side * 0.2))
    }
    this.obstacles.trunks.push({ x, z, r: 4.65, top: 5.6 })
    // A stone bird bath in a separate quiet lawn pocket.
    const bath = candidates.find(p => Math.hypot(p.x - x, p.z - z) > 13 && this.freeSite(p.x, p.z, 1.5))
    if (bath) {
      props.add(new THREE.CylinderGeometry(0.62, 0.85, 0.16, 10), '#b9b8a7', trs(bath.x, 0.08, bath.z))
      props.add(new THREE.CylinderGeometry(0.18, 0.32, 1.12, 10), '#d2cdb9', trs(bath.x, 0.7, bath.z))
      props.add(new THREE.CylinderGeometry(0.8, 0.34, 0.22, 12), '#dcd6c2', trs(bath.x, 1.35, bath.z))
      props.add(new THREE.TorusGeometry(0.72, 0.1, 5, 16), '#e4decd', trs(bath.x, 1.48, bath.z, Math.PI / 2))
      props.add(new THREE.CircleGeometry(0.68, 16), '#97bec0', trs(bath.x, 1.47, bath.z, -Math.PI / 2))
      this.obstacles.trunks.push({ x: bath.x, z: bath.z, r: 0.8, top: 1.55 })
    }
  }

  private gardenBeds(props: Batch): void {
    const random = rng(167)
    const foliage = new Batch()
    const buds: { x: number; y: number; z: number; s: number; color: string }[] = []
    const target = this.lowDetail ? 12 : 23
    for (let guard = 0; guard < 350 && this.beds.length < target; guard += 1) {
      const a = random() * Math.PI * 2, distance = 21 + random() * 45
      const x = Math.cos(a) * distance, z = Math.sin(a) * distance, r = 1.7 + random() * 1.4
      if (!this.freeSite(x, z, r) || this.beds.some(b => Math.hypot(b.x - x, b.z - z) < b.r + r + 3)) continue
      this.beds.push({ x, z, r })
      props.add(new THREE.CylinderGeometry(r, r * 0.94, 0.05, 14), '#a08e70', trs(x, 0.035, z, 0, random() * 2, 0, 1, 1, 0.7))
      for (let k = 0; k < 5; k += 1) {
        const angle = random() * Math.PI * 2
        const px = x + Math.cos(angle) * r * 0.85, pz = z + Math.sin(angle) * r * 0.59
        const rock = new THREE.Color(k % 2 ? '#b4b2a0' : '#939b8d')
        props.add(new THREE.IcosahedronGeometry(0.3 + random() * 0.3, 1), (_px, py) => rock.clone().offsetHSL(0, 0, py * 0.03), trs(px, 0.16, pz, random(), random(), 0, 1.35, 0.6, 0.9))
      }
      const wattle = this.beds.length % 3 !== 0
      for (let k = 0; k < 4; k += 1) {
        const angle = k * 2.4 + random(), spread = r * 0.48
        const px = x + Math.cos(angle) * spread, pz = z + Math.sin(angle) * spread * 0.65
        const h = 0.7 + random() * 0.9
        props.add(new THREE.CylinderGeometry(0.035, 0.075, h, 4), '#8c7b58', trs(px, h / 2, pz))
        const base = new THREE.Color(wattle ? '#849267' : '#72918a')
        foliage.add(new THREE.IcosahedronGeometry(0.75, 1), (_xx, yy, zz) => base.clone().lerp(new THREE.Color('#b0b883'), THREE.MathUtils.clamp((yy - h * 0.5) * 0.2 + Math.sin(zz) * 0.07, 0, 0.3)), trs(px, h * 0.78, pz, 0, angle, 0, 0.8, h * 0.75, 0.75))
        if (wattle) {
          for (let j = 0; j < (this.lowDetail ? 7 : 15); j += 1) {
            const ba = random() * Math.PI * 2, by = 0.25 + random() * 0.75
            const rr = Math.sqrt(Math.max(0, 1 - (by - 0.55) ** 2)) * 0.52
            buds.push({ x: px + Math.cos(ba) * rr, y: h * 0.55 + by * h * 0.58, z: pz + Math.sin(ba) * rr * 0.8, s: 0.055 + random() * 0.045, color: j % 3 ? '#efc956' : '#f8dfa0' })
          }
        }
      }
      for (let k = 0; k < (this.lowDetail ? 3 : 6); k += 1) {
        const angle = random() * 6.28, px = x + Math.cos(angle) * r * 0.8, pz = z + Math.sin(angle) * r * 0.5
        for (let j = 0; j < 3; j += 1) foliage.add(new THREE.IcosahedronGeometry(1, 0), '#739479', trs(px, 0.3, pz, 0.45 + j * 0.2, angle + j * 2.1, 0, 0.055, 0.48, 0.09))
      }
    }
    this.scene.add(foliage.build(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 })))
    if (buds.length) {
      const mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ roughness: 1 }), buds.length)
      buds.forEach((b, i) => { mesh.setMatrixAt(i, trs(b.x, b.y, b.z, 0, 0, 0, b.s, b.s, b.s)); mesh.setColorAt(i, new THREE.Color(b.color)) })
      mesh.receiveShadow = true
      this.scene.add(mesh)
    }
  }

  private beachProps(props: Batch): void {
    props.add(new THREE.BoxGeometry(7, 4.2, 12), '#efe6d2', trs(46, 2.1, -32))
    props.add(new THREE.BoxGeometry(7.6, 0.4, 12.6), '#b85845', trs(46, 4.4, -32))
    props.add(new THREE.BoxGeometry(0.1, 1.6, 9), '#7194a2', trs(42.45, 2.4, -32))
    for (let z = -37; z <= -27; z += 2.5) props.add(new THREE.BoxGeometry(0.22, 1.8, 0.09), '#e2dac6', trs(42.35, 2.4, z))
    this.obstacles.trunks.push({ x: 46, z: -32, r: 6, top: 4.6 })
    for (const z of [-6, 14]) {
      props.add(new THREE.CylinderGeometry(0.05, 0.05, 3, 5), '#ddd9c8', trs(47, 1.4, z))
      props.add(new THREE.BoxGeometry(0.04, 0.8, 1.2), '#dc5141', trs(47, 2.5, z + 0.6))
      props.add(new THREE.BoxGeometry(0.04, 0.4, 1.2), '#f4cf58', trs(47.01, 2.3, z + 0.6))
    }
    const huts = ['#d99396', '#92c5cf', '#e8c97d', '#adc69a', '#b5a9c5', '#eee6d6']
    for (let i = 0; i < 6; i += 1) {
      const z = 58 + i * 4.2
      props.add(new THREE.BoxGeometry(3, 2.6, 3.2), huts[i], trs(25, 1.3, z))
      const roof = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4)
      roof.rotateY(Math.PI / 4)
      props.add(roof, '#ede6d7', trs(25, 3.1, z, 0, 0, 0, 3.4, 1.2, 3.6))
      props.add(new THREE.BoxGeometry(0.06, 1.9, 1), '#f4efdf', trs(23.47, 0.97, z))
      for (let k = 0; k < 6; k += 1) props.add(new THREE.BoxGeometry(0.03, 0.035, 3.17), '#e7dfca', trs(23.48, 0.45 + k * 0.34, z))
      this.obstacles.trunks.push({ x: 25, z, r: 1.8, top: 3.6 })
    }
    const random = rng(4040)
    for (let i = 0; i < 14; i += 1) {
      const x = 40 + random() * 9, z = -70 + random() * 140
      if (Math.abs(z + 32) < 9) continue
      props.add(new THREE.CylinderGeometry(0.03, 0.03, 2.1, 4), '#eee6d6', trs(x, 0.9, z, 0.1, 0, 0.1))
      props.add(new THREE.ConeGeometry(1.2, 0.5, 10), huts[i % huts.length], trs(x + 0.1, 2, z + 0.1))
      props.add(new THREE.BoxGeometry(0.9, 0.025, 1.8), huts[(i + 2) % huts.length], trs(x + 1.4, 0, z, 0, random(), 0))
    }
  }

  /** Shader displacement avoids re-uploading thousands of vertices and recomputing normals per frame. */
  private makeWater(): void {
    const g = new THREE.PlaneGeometry(380, 620, this.lowDetail ? 36 : 54, this.lowDetail ? 40 : 70)
    g.rotateX(-Math.PI / 2)
    const pos = g.attributes.position
    const colors = new Float32Array(pos.count * 3)
    const shallow = new THREE.Color('#74bfc0'), deep = new THREE.Color('#467f9e')
    for (let i = 0; i < pos.count; i += 1) shallow.clone().lerp(deep, THREE.MathUtils.smoothstep(pos.getX(i) + 190, 0, 125)).toArray(colors, i * 3)
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.87, metalness: 0 })
    material.onBeforeCompile = shader => {
      shader.uniforms.uSeaTime = this.waveTime
      shader.vertexShader = 'uniform float uSeaTime; varying vec2 vSea;\n' + shader.vertexShader
      shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        float d = position.x + 190.0; vSea = vec2(d, position.z);
        transformed.y += (sin(d * 0.18 - uSeaTime * 1.4) * 0.11 + sin(position.z * 0.10 + uSeaTime * 0.6) * 0.045) * smoothstep(0.0, 10.0, d);`)
      shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        objectNormal = normalize(vec3(-0.0198 * cos((position.x + 190.0) * 0.18 - uSeaTime * 1.4), 1.0, -0.0045 * cos(position.z * 0.1 + uSeaTime * 0.6)));`)
      shader.fragmentShader = 'uniform float uSeaTime; varying vec2 vSea;\n' + shader.fragmentShader
      shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        float ripple = sin(vSea.x * 0.45 - uSeaTime * 0.85 + sin(vSea.y * 0.14) * 0.6);
        diffuseColor.rgb *= 0.98 + 0.025 * smoothstep(0.6, 1.0, ripple);`)
    }
    material.customProgramCacheKey = () => 'magswoop-soft-sea-v1'
    const water = new THREE.Mesh(g, material)
    water.position.set((this.location.waterX ?? 52) + 190, -0.12, 0)
    this.scene.add(water)
    for (let band = 0; band < 3; band += 1) {
      const distance = [1.1, 7.8, 17.5][band], width = [3.8, 2.7, 1.7][band]
      const foamMaterial = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide,
        uniforms: { uTime: this.waveTime, uPhase: { value: band * 2.1 }, uDistance: { value: distance }, uColor: { value: new THREE.Color('#f7f7e9') } },
        vertexShader: `uniform float uTime; uniform float uPhase; uniform float uDistance; varying vec2 vUv;
          void main() { vUv = uv; vec3 p = position;
            p.x += sin(p.z * 0.095 + uPhase) * 0.55 + sin(uTime * 0.48 + uPhase) * 1.25;
            p.y += sin((p.x + uDistance) * 0.18 - uTime * 1.4) * 0.11 + sin(p.z * 0.1 + uTime * 0.6) * 0.045;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`,
        fragmentShader: `uniform float uTime; uniform float uPhase; uniform vec3 uColor; varying vec2 vUv;
          void main() { float edge = abs(vUv.x - 0.5) * 2.0;
            float lace = sin(vUv.y * 180.0 + sin(vUv.y * 59.0 + uTime * 0.3) * 2.0 + uPhase);
            float alpha = (1.0 - smoothstep(0.2, 1.0, edge)) * (0.18 + 0.3 * smoothstep(-0.65, 0.7, lace));
            alpha *= smoothstep(0.0, 0.025, vUv.y) * smoothstep(0.0, 0.025, 1.0 - vUv.y);
            gl_FragColor = vec4(uColor, alpha);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      })
      const foam = new THREE.Mesh(new THREE.PlaneGeometry(width, 600, 1, this.lowDetail ? 80 : 150).rotateX(-Math.PI / 2), foamMaterial)
      foam.position.set((this.location.waterX ?? 52) + distance, 0.035, 0)
      foam.renderOrder = 2
      // Displacement is bounded by 1.8 metres, and geometry never accumulates or grows.
      foam.geometry.computeBoundingSphere()
      foam.geometry.boundingSphere!.radius += 2
      this.scene.add(foam)
    }
  }

  private makeNest(): THREE.Group {
    const group = new THREE.Group()
    group.position.copy(this.nestPosition)
    const weave = new Batch()
    weave.add(new THREE.TorusGeometry(0.55, 0.23, 7, 18), '#82633e', trs(0, 0, 0, Math.PI / 2, 0, 0, 1, 1, 0.7))
    const random = rng(891)
    for (let i = 0; i < 38; i += 1) {
      const a = random() * Math.PI * 2, r = 0.47 + random() * 0.2
      weave.add(new THREE.CylinderGeometry(0.015, 0.023, 0.36 + random() * 0.24, 4), i % 3 ? '#a08859' : '#605139', trs(Math.cos(a) * r, -0.1 + random() * 0.24, Math.sin(a) * r, Math.PI / 2, -a, 0.3 + random() * 0.4))
    }
    group.add(weave.build(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 })))
    const lining = new THREE.Mesh(new THREE.CircleGeometry(0.5, 18), new THREE.MeshStandardMaterial({ color: '#58452e', roughness: 1 }))
    lining.rotation.x = -Math.PI / 2
    lining.position.y = -0.05
    group.add(lining)
    const eggMat = new THREE.MeshStandardMaterial({ color: '#b6d8c7', roughness: 0.88 })
    for (let i = 0; i < CONFIG.run.eggs; i += 1) {
      const a = i / CONFIG.run.eggs * Math.PI * 2
      const egg = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), eggMat)
      egg.scale.set(1, 1.3, 1)
      egg.position.set(Math.cos(a) * 0.2, 0.08, Math.sin(a) * 0.2)
      egg.rotation.set(0.6, a, 0.3)
      group.add(egg)
      this.eggs.push(egg)
    }
    return group
  }

  private fence(props: Batch): void {
    const R = this.bounds.fence
    const gaps: number[] = []
    for (const route of this.routes) for (const p of route.pts) if (Math.abs(Math.hypot(p.x, p.z) - R) < 0.6) gaps.push(Math.atan2(p.z, p.x))
    const inGap = (a: number) => gaps.some(g => Math.abs(Math.atan2(Math.sin(a - g), Math.cos(a - g))) * R < 3.2)
    const step = 3 / R
    for (let a = 0; a < Math.PI * 2; a += step) {
      if (inGap(a) || (this.beach && Math.cos(a) * R > 18)) continue
      const x = Math.cos(a) * R, z = Math.sin(a) * R
      props.add(new THREE.BoxGeometry(0.16, 1.1, 0.16), '#978269', trs(x, 0.55, z, 0, -a))
      if (inGap(a + step)) continue
      const mx = Math.cos(a + step / 2) * R, mz = Math.sin(a + step / 2) * R
      for (const y of [0.45, 0.9]) props.add(new THREE.BoxGeometry(0.08, 0.1, 3.05), '#ad987a', trs(mx, y, mz, 0, -a - step / 2))
    }
  }

  private furniture(props: Batch): void {
    for (const f of this.furnishings) {
      if (f.kind === 'bench') {
        const at = (dx: number, dz: number) => [f.x + dx * Math.cos(f.yaw) + dz * Math.sin(f.yaw), f.z - dx * Math.sin(f.yaw) + dz * Math.cos(f.yaw)] as const
        for (let k = 0; k < 3; k += 1) {
          const [x, z] = at(0, -0.17 + k * 0.17)
          props.add(new THREE.BoxGeometry(1.7, 0.07, 0.13), k % 2 ? '#b29873' : '#a78a60', trs(x, 0.46, z, 0, f.yaw))
        }
        const [bx, bz] = at(0, -0.24)
        for (let k = 0; k < 2; k += 1) props.add(new THREE.BoxGeometry(1.7, 0.13, 0.06), '#b29873', trs(bx, 0.67 + k * 0.18, bz, -0.15, f.yaw))
        for (const side of [-0.7, 0.7]) {
          const [lx, lz] = at(side, 0)
          props.add(new THREE.BoxGeometry(0.08, 0.46, 0.45), '#55605b', trs(lx, 0.23, lz, 0, f.yaw))
        }
      } else if (f.kind === 'lamp') {
        props.add(new THREE.CylinderGeometry(0.06, 0.09, 4.2, 7), '#586663', trs(f.x, 2.1, f.z))
        props.add(new THREE.BoxGeometry(0.5, 0.18, 0.3), '#485955', trs(f.x, 4.25, f.z, 0, f.yaw))
        props.add(new THREE.BoxGeometry(0.38, 0.035, 0.22), '#efe7c7', trs(f.x, 4.15, f.z, 0, f.yaw))
        this.obstacles.trunks.push({ x: f.x, z: f.z, r: 0.1, top: 4.4 })
      } else {
        props.add(new THREE.BoxGeometry(0.55, 0.9, 0.6), '#5e8064', trs(f.x, 0.45, f.z, 0, f.yaw))
        props.add(new THREE.BoxGeometry(0.6, 0.06, 0.66), '#b57058', trs(f.x, 0.93, f.z, 0, f.yaw))
      }
    }
  }

  private houses(props: Batch): void {
    const random = rng(808)
    const walls = ['#d2bea3', '#e8dec9', '#bb8b73', '#d4d3c1', '#b4c0b1', '#d2ac90']
    const roofs = ['#a7735d', '#7c8985', '#697c80', '#a57769', '#869391']
    for (const ring of (this.lowDetail ? [100] : [100, 126])) {
      const count = Math.floor(Math.PI * 2 * ring / 16)
      for (let i = 0; i < count; i += 1) {
        const a = i / count * Math.PI * 2 + random() * 0.05 + (ring === 126 ? 0.1 : 0)
        const r = ring + random() * 5, x = Math.cos(a) * r, z = Math.sin(a) * r
        if (this.beach && x > -50) continue
        const w = 9 + random() * 3, d = 8 + random() * 3, h = 2.8 + (random() < 0.2 ? 2.6 : 0), yaw = -a + Math.PI / 2
        const at = (dx: number, dz: number) => [x + dx * Math.cos(yaw) + dz * Math.sin(yaw), z - dx * Math.sin(yaw) + dz * Math.cos(yaw)] as const
        props.add(new THREE.BoxGeometry(w, h, d), walls[Math.floor(random() * walls.length)], trs(x, h / 2, z, 0, yaw))
        const roof = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4)
        roof.rotateY(Math.PI / 4)
        props.add(roof, roofs[Math.floor(random() * roofs.length)], trs(x, h + 1.1, z, 0, yaw, 0, w * 1.08, 2.2, d * 1.08))
        for (const offset of [-w * 0.28, w * 0.28]) {
          const [wx, wz] = at(offset, -d * 0.505)
          props.add(new THREE.BoxGeometry(1.55, 1.35, 0.07), '#eee7d4', trs(wx, 1.5, wz, 0, yaw))
          props.add(new THREE.BoxGeometry(1.3, 1.1, 0.09), '#839eaa', trs(wx, 1.5, wz, 0, yaw))
          props.add(new THREE.BoxGeometry(0.045, 1.1, 0.1), '#e4dfcc', trs(wx, 1.5, wz, 0, yaw))
        }
        if (ring === 100) {
          const [vx, vz] = at(0, -d * 0.6)
          props.add(new THREE.BoxGeometry(w * 0.85, 0.13, 2), '#b4bba7', trs(vx, 2.6, vz, -0.12, yaw))
          for (const side of [-w * 0.37, w * 0.37]) {
            const [px, pz] = at(side, -d * 0.68)
            props.add(new THREE.BoxGeometry(0.12, 2.6, 0.12), '#e7ddc4', trs(px, 1.3, pz))
          }
        }
      }
    }
  }

  private makeTufts(): THREE.InstancedMesh {
    const random = rng(5150), count = this.lowDetail ? 420 : 1150
    const mesh = new THREE.InstancedMesh(new THREE.ConeGeometry(0.09, 0.4, 3), new THREE.MeshStandardMaterial({ roughness: 1 }), count)
    let n = 0
    // A fixed attempt budget guarantees init even for custom layouts with no available lawn.
    for (let attempt = 0; n < count && attempt < count * 12; attempt += 1) {
      const a = random() * Math.PI * 2, r = Math.sqrt(random()) * (this.bounds.fence - 1)
      const x = Math.cos(a) * r, z = Math.sin(a) * r
      if (this.clearance(x, z) < 0.55 || (this.beach && x > (this.location.sandX ?? 22) - 2)) continue
      if (Math.hypot(x - this.bounds.nest.x, z - this.bounds.nest.z) < 1.5) continue
      mesh.setMatrixAt(n, trs(x, 0.13, z, 0.1, random() * 3, 0.1, 1, 0.45 + random() * 0.65, 1))
      mesh.setColorAt(n, new THREE.Color(n % 4 ? '#819c5e' : '#a1b476'))
      n += 1
    }
    mesh.count = n
    mesh.receiveShadow = true
    // Small, recognisable flower heads clustered at bed edges rather than random yellow triangles.
    const flowerParts: THREE.BufferGeometry[] = []
    for (let i = 0; i < 5; i += 1) {
      const a = i / 5 * Math.PI * 2
      const petal = new THREE.CircleGeometry(0.075, this.lowDetail ? 5 : 6)
      petal.rotateX(-Math.PI / 2)
      petal.scale(1, 1, 0.75)
      petal.translate(Math.cos(a) * 0.067, 0, Math.sin(a) * 0.067)
      flowerParts.push(petal)
    }
    const flowerGeo = mergeGeometries(flowerParts)!
    flowerParts.forEach(p => p.dispose())
    const flowerCount = this.beds.length * (this.lowDetail ? 7 : 15)
    const flowers = new THREE.InstancedMesh(flowerGeo, new THREE.MeshStandardMaterial({ roughness: 1, side: THREE.DoubleSide }), flowerCount)
    const colours = ['#eee6c8', '#d6b2cd', '#e2c15c', '#b7b1d7']
    let i = 0
    for (const bed of this.beds) {
      for (let k = 0; k < (this.lowDetail ? 7 : 15); k += 1) {
        const a = random() * Math.PI * 2
        flowers.setMatrixAt(i, trs(bed.x + Math.cos(a) * bed.r * 0.85, 0.23 + random() * 0.15, bed.z + Math.sin(a) * bed.r * 0.62, 0.18, a, 0, 1, 1, 1))
        flowers.setColorAt(i++, new THREE.Color(colours[k % colours.length]))
      }
    }
    if (flowerCount) this.scene.add(flowers)
    else { flowerGeo.dispose(); (flowers.material as THREE.Material).dispose() }
    return mesh
  }

  private makeClouds(): void {
    const random = rng(99)
    for (let i = 0; i < (this.lowDetail ? 7 : 11); i += 1) {
      const batch = new Batch()
      for (let k = 0; k < 6; k += 1) {
        const r = 3.8 + random() * 3.5
        batch.add(new THREE.SphereGeometry(r, 10, 7), (_x, y) => new THREE.Color('#fffefa').lerp(new THREE.Color('#c6d7df'), THREE.MathUtils.clamp(-y / 12 + 0.12, 0, 0.32)), trs((k - 2.5) * 4.8 + random() * 2, Math.sin(k * 0.8) * 2, random() * 4, 0, 0, 0, 1.4, 0.65, 0.9))
      }
      const cloud = batch.build(this.cloudMaterial, false)
      const a = random() * Math.PI * 2, r = 95 + random() * 175
      cloud.position.set(Math.cos(a) * r, 68 + random() * 30, Math.sin(a) * r)
      this.scene.add(cloud)
      this.clouds.push(cloud)
    }
  }

  private makeButterflies(): void {
    const count = Math.min(this.beds.length, this.lowDetail ? 4 : 11)
    if (!count) return
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.19, 0, -0.15, 0.27, 0, 0.02, 0, 0, 0, 0.27, 0, 0.02, 0.12, 0, 0.15], 3))
    g.computeVertexNormals()
    const mesh = new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial({ roughness: 1, side: THREE.DoubleSide }), count * 2)
    const random = rng(627)
    for (let i = 0; i < count; i += 1) {
      const b = this.beds[i]
      this.butterflies.push({ x: b.x, z: b.z, phase: random() * 6.28, radius: 1 + random() * 1.3 })
      const color = new THREE.Color(i % 3 === 0 ? '#d6c0dc' : i % 3 === 1 ? '#f0cf73' : '#f3e7c9')
      mesh.setColorAt(i * 2, color)
      mesh.setColorAt(i * 2 + 1, color)
    }
    // Matrices move inside the lawn bounds, not around the origin's initial instance bounds.
    mesh.frustumCulled = false
    this.butterflyMesh = mesh
    this.scene.add(mesh)
    this.animateButterflies()
  }

  private animateButterflies(): void {
    const mesh = this.butterflyMesh
    if (!mesh) return
    this.butterflies.forEach((b, i) => {
      const a = this.time * 0.32 + b.phase
      const x = b.x + Math.cos(a) * b.radius, z = b.z + Math.sin(a * 1.3) * b.radius
      const y = 1.7 + Math.sin(a * 2.1) * 0.45
      const flap = 0.4 + Math.sin(this.time * 7 + b.phase) * 0.7
      for (const side of [-1, 1]) mesh.setMatrixAt(i * 2 + (side === 1 ? 0 : 1), trs(x, y, z, 0, -a, side * flap, side * 0.72, 0.72, 0.72))
    })
    mesh.instanceMatrix.needsUpdate = true
  }

  /** 0 = warm dawn, 1 = late afternoon. The default is a clear, gentle spring morning. */
  setDayProgress(progress: number): void {
    const p = Number.isFinite(progress) ? THREE.MathUtils.clamp(progress, 0, 1) : 0.28
    const index = DAYLIGHT.findIndex(day => day.at >= p)
    const b = DAYLIGHT[Math.max(1, index)], a = DAYLIGHT[Math.max(0, index - 1)]
    const t = THREE.MathUtils.smoothstep(p, a.at, b.at)
    const color = (left: string, right: string) => new THREE.Color(left).lerp(new THREE.Color(right), t)
    const horizon = color(a.horizon, b.horizon)
    ;(this.scene.background as THREE.Color).copy(horizon)
    ;(this.scene.fog as THREE.Fog).color.copy(horizon)
    ;(this.skyMaterial.uniforms.top.value as THREE.Color).copy(color(a.top, b.top))
    ;(this.skyMaterial.uniforms.horizon.value as THREE.Color).copy(horizon)
    ;(this.skyMaterial.uniforms.sunTint.value as THREE.Color).copy(color(a.sun, b.sun))
    this.sun.color.copy(color(a.sun, b.sun))
    this.sun.intensity = THREE.MathUtils.lerp(a.power, b.power, t)
    this.hemisphere.color.copy(color(a.sky, b.sky))
    this.hemisphere.groundColor.copy(color(a.ground, b.ground))
    this.cloudMaterial.color.copy(color(a.cloud, b.cloud))
    this.sunOffset.set(THREE.MathUtils.lerp(a.x, b.x, t), THREE.MathUtils.lerp(a.y, b.y, t), THREE.MathUtils.lerp(a.z, b.z, t))
    ;(this.skyMaterial.uniforms.sunDirection.value as THREE.Vector3).copy(this.sunOffset).normalize()
    this.sun.position.copy(this.sun.target.position).add(this.sunOffset)
  }

  setEggs(count: number): void {
    this.eggs.forEach((egg, i) => (egg.visible = i < count))
  }

  /** 0 = calm, 1 = an intruder is inside the nest zone. */
  setNestAlert(level: number): void { this.alert = level }

  /** Keep soft shadows on the action, drift clouds, and animate only tiny instanced wildlife. */
  update(focus: THREE.Vector3, dt: number): void {
    const step = Number.isFinite(dt) ? THREE.MathUtils.clamp(dt, 0, 0.1) : 0
    this.time = (this.time + step) % 3600
    this.waveTime.value = this.time
    this.sun.position.set(focus.x + this.sunOffset.x, this.sunOffset.y, focus.z + this.sunOffset.z)
    this.sun.target.position.set(focus.x, 0, focus.z)
    for (const c of this.clouds) {
      c.position.x += step * 0.45
      if (c.position.x > 300) c.position.x = -300
    }
    this.animateButterflies()
    this.ringMat.opacity = this.alert > 0 ? 0.45 + 0.3 * Math.sin(this.time * 6) : 0.28
    this.ringMat.color.set(this.alert > 0 ? '#e96e58' : '#fff7e0')
    this.ring.scale.setScalar(1 + (this.alert > 0 ? Math.sin(this.time * 6) * 0.008 : 0))
  }
}
