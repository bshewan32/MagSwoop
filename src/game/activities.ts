import * as THREE from 'three'
import { CONFIG } from './config'
import { PARK, TREES, rng, type LocationId } from './park'

export type ActivityPoint = { x: number; y: number; z: number; kind: 'ring' | 'supply' | 'nest' }
export type ActivityEvent = 'ring' | 'trail' | 'supply' | 'delivery'
export type ActivityStatus = {
  rings: number; totalRings: number; supplies: number; carrying: number; deliveries: number
  next: ActivityPoint | null; calm: boolean; resting: boolean
}

/** Swept collection avoids missing a hoop or supply between fixed updates. */
export function sweptDistance(point: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z
  const length = dx * dx + dy * dy + dz * dz
  const t = length > 1e-8 ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy + (point.z - a.z) * dz) / length)) : 0
  return Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy, point.z - a.z - t * dz)
}

/** Broad, elevated trails stay clear of the tree canopy and are forgiving to fly. */
export function planTrail(location: LocationId, round = 0): ActivityPoint[] {
  const start = -Math.PI / 2 + round * 0.55
  return Array.from({ length: 8 }, (_, i) => {
    const a = start + i * Math.PI / 4
    const r = 32 + Math.sin(i * 1.8 + round) * 5
    return { x: Math.cos(a) * r + (location === 'beach' ? 9 : 0), y: 19 + Math.sin(i * 0.8 + round) * 3, z: Math.sin(a) * r, kind: 'ring' }
  })
}

export class Activities {
  readonly root = new THREE.Group()
  trail: ActivityPoint[] = []
  ringIndex = 0
  carrying = 0
  suppliesCollected = 0
  deliveries = 0
  private round = 0
  private location: LocationId = 'park'
  private rings: THREE.Mesh[] = []
  private supplies: { at: THREE.Vector3; root: THREE.Group; taken: boolean }[] = []
  private readonly nest = new THREE.Vector3()
  private readonly nestMarker: THREE.Mesh
  private enabled = false
  private time = 0
  private readonly ringGeometry = new THREE.TorusGeometry(4.2, 0.1, 6, 48)
  private readonly ringMaterial = new THREE.MeshStandardMaterial({ color: '#ffcc55', roughness: 0.72, emissive: '#ad7419', emissiveIntensity: 0.2 })
  private readonly twigGeometry = new THREE.CylinderGeometry(0.055, 0.075, 1.5, 5)
  private readonly twigMaterial = new THREE.MeshStandardMaterial({ color: '#d6a962', roughness: 1 })
  private readonly haloGeometry = new THREE.TorusGeometry(1.15, 0.055, 4, 20)
  private readonly haloMaterial = new THREE.MeshBasicMaterial({ color: '#aee8cd', transparent: true, opacity: 0.65, depthWrite: false })

  constructor() {
    this.nestMarker = new THREE.Mesh(new THREE.TorusGeometry(3.4, 0.09, 6, 36), new THREE.MeshBasicMaterial({ color: '#aee8cd', transparent: true, opacity: 0.75, depthWrite: false }))
    this.root.add(this.nestMarker)
    this.root.visible = false
  }

  reset(location: LocationId, enabled: boolean): void {
    this.location = location
    this.enabled = enabled
    this.root.visible = enabled
    this.round = 0
    this.carrying = this.deliveries = this.suppliesCollected = 0
    this.nest.set(PARK.nest.x, PARK.nestHeight, PARK.nest.z)
    this.nestMarker.position.copy(this.nest)
    this.newTrail()
    this.newSupplies()
  }

  private newTrail(): void {
    for (const ring of this.rings) ring.removeFromParent()
    this.rings = []
    this.trail = planTrail(this.location, this.round)
    this.ringIndex = 0
    this.trail.forEach((point, i) => {
      const ring = new THREE.Mesh(this.ringGeometry, this.ringMaterial)
      ring.position.set(point.x, point.y, point.z)
      const next = this.trail[(i + 1) % this.trail.length]
      ring.lookAt(next.x, next.y, next.z)
      this.root.add(ring)
      this.rings.push(ring)
    })
    this.refreshVisibility()
  }

  private newSupplies(): void {
    for (const supply of this.supplies) supply.root.removeFromParent()
    this.supplies = []
    const random = rng(918 + this.deliveries * 17)
    let attempts = 0
    while (this.supplies.length < 6 && attempts++ < 400) {
      const a = random() * Math.PI * 2
      const r = 20 + random() * 24
      const x = Math.cos(a) * r, z = Math.sin(a) * r
      if (this.location === 'beach' && x > 35) continue
      if (TREES.some(t => Math.hypot(t.x - x, t.z - z) < t.crown + 2)) continue
      if (this.supplies.some(s => Math.hypot(s.at.x - x, s.at.z - z) < 9)) continue
      const at = new THREE.Vector3(x, 5 + random() * 3, z)
      const root = new THREE.Group()
      root.position.copy(at)
      for (let i = 0; i < 3; i++) {
        const twig = new THREE.Mesh(this.twigGeometry, this.twigMaterial)
        twig.rotation.set(0.4, i * 0.5, 0.7 + i * 0.65)
        root.add(twig)
      }
      const halo = new THREE.Mesh(this.haloGeometry, this.haloMaterial)
      root.add(halo)
      this.root.add(root)
      this.supplies.push({ at, root, taken: false })
    }
    this.refreshVisibility()
  }

  private refreshVisibility(): void {
    this.rings.forEach((ring, i) => {
      ring.visible = i >= this.ringIndex && i <= this.ringIndex + 2
      ring.scale.setScalar(i === this.ringIndex ? 1 : 0.9)
      // The main hoop is gold; the faint look-ahead hoops remain the same shared material.
    })
    this.supplies.forEach(s => { s.root.visible = !s.taken && this.carrying < CONFIG.activities.suppliesPerDelivery })
    this.nestMarker.visible = this.carrying >= CONFIG.activities.suppliesPerDelivery
  }

  step(a: THREE.Vector3, b: THREE.Vector3): ActivityEvent[] {
    if (!this.enabled) return []
    const events: ActivityEvent[] = []
    const next = this.rings[this.ringIndex]
    if (next && sweptDistance(next.position, a, b) < 3.9) {
      this.ringIndex++
      events.push('ring')
      if (this.ringIndex === this.trail.length) {
        events.push('trail')
        this.round++
        this.newTrail()
      }
    }
    if (this.carrying < CONFIG.activities.suppliesPerDelivery) {
      for (const s of this.supplies) {
        if (s.taken || this.carrying >= CONFIG.activities.suppliesPerDelivery) continue
        if (sweptDistance(s.at, a, b) < 2.7) {
          s.taken = true
          this.carrying++
          this.suppliesCollected++
          events.push('supply')
        }
      }
    } else if (sweptDistance(this.nest, a, b) < 6) {
      this.carrying = 0
      this.deliveries++
      events.push('delivery')
      this.newSupplies()
    }
    this.refreshVisibility()
    return events
  }

  update(dt: number): void {
    if (!this.enabled) return
    this.time += dt
    for (const s of this.supplies) {
      if (!s.root.visible) continue
      s.root.rotation.y += dt * 0.45
      s.root.position.y = s.at.y + Math.sin(this.time * 1.5 + s.at.x) * 0.2
    }
    this.nestMarker.rotation.y += dt * 0.25
  }

  markers(): ActivityPoint[] {
    if (!this.enabled) return []
    const result: ActivityPoint[] = []
    if (this.carrying >= CONFIG.activities.suppliesPerDelivery) result.push({ ...this.nest, kind: 'nest' })
    else for (const s of this.supplies) if (!s.taken) result.push({ x: s.at.x, y: s.at.y, z: s.at.z, kind: 'supply' })
    const ring = this.trail[this.ringIndex]
    if (ring) result.push(ring)
    return result
  }

  status(position: THREE.Vector3, calm: boolean, resting: boolean): ActivityStatus {
    const markers = this.markers()
    const nest = markers.find(m => m.kind === 'nest')
    const closest = markers.reduce<ActivityPoint | null>((best, m) => !best || Math.hypot(m.x - position.x, m.y - position.y, m.z - position.z) < Math.hypot(best.x - position.x, best.y - position.y, best.z - position.z) ? m : best, null)
    return { rings: this.ringIndex, totalRings: 8, carrying: this.carrying, supplies: this.suppliesCollected, deliveries: this.deliveries, next: nest ?? closest, calm, resting }
  }
}
