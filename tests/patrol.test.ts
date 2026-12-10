import { describe, expect, it, afterEach } from 'vitest'
import * as THREE from 'three'
import { CONFIG } from '../src/game/config'
import { awardActivity, carol, createRun, finishFlight, isCalm, loseEgg, pressure, scorePerson, stars, tick } from '../src/game/rules'
import { Activities, planTrail, sweptDistance } from '../src/game/activities'
import { defaultSave, mergeSave, parseSave } from '../src/engine/save'
import { recordFlight } from '../src/game/progression'
import { setLocation } from '../src/game/park'

afterEach(() => setLocation('park'))

describe('slower, longer casual play', () => {
  it('has a six-minute patrol while the ranked arcade remains 2:30', () => {
    expect(createRun('patrol').timeLeft).toBe(360)
    expect(createRun('patrol').unranked).toBe(true)
    expect(createRun('classic').timeLeft).toBe(150)
    expect(createRun('classic').unranked).toBe(false)
    expect(tick(createRun('patrol'), 150).phase).toBe('playing')
    expect(tick(createRun('patrol'), 360).phase).toBe('won')
  })
  it('cycles between calm periods and busier short intervals', () => {
    const s = createRun('patrol')
    expect(isCalm(s)).toBe(true)
    expect(pressure(s)).toBe(0)
    expect(isCalm({ ...s, elapsed: 60 })).toBe(false)
    expect(pressure({ ...s, elapsed: 60 })).toBeGreaterThan(0)
    expect(isCalm({ ...s, elapsed: 95 })).toBe(true)
  })
  it('free flight has no time limit or egg loss and finishes on request', () => {
    let s = createRun('explore')
    s = tick(s, 3600)
    s = loseEgg(s)
    expect(s.phase).toBe('playing')
    expect(s.eggs).toBe(CONFIG.run.eggs)
    expect(s.timeLeft).toBe(Infinity)
    expect(finishFlight(s).phase).toBe('won')
    expect(finishFlight(createRun('classic')).phase).toBe('playing')
  })
  it('a song protects the nest temporarily, without changing ranked defence', () => {
    const r = carol(createRun('patrol')).state
    expect(r.calls).toBe(1)
    expect(r.nestShield).toBe(8)
    expect(loseEgg(r).eggs).toBe(CONFIG.run.eggs)
    expect(loseEgg(tick(r, 9)).eggs).toBe(CONFIG.run.eggs - 1)
    expect(carol(createRun('classic')).state.nestShield).toBe(0)
  })
  it('allows a longer combo window and repairs eggs through nest care', () => {
    let s = scorePerson(createRun('patrol'), 'runner', 'scare').state
    s = tick(s, 6)
    s = scorePerson(s, 'runner', 'scare').state
    expect(s.combo).toBe(2)
    s = loseEgg(s)
    s = awardActivity(s, 'delivery')
    expect(s.eggs).toBe(CONFIG.run.eggs)
    expect(s.deliveries).toBe(1)
    expect(awardActivity(s, 'delivery').eggs).toBe(CONFIG.run.eggs)
    expect(awardActivity(createRun('classic'), 'ring').score).toBe(0)
    expect(awardActivity({ ...s, phase: 'won' }, 'ring').rings).toBe(s.rings)
    expect(stars({ ...s, phase: 'won', rings: 8 })).toBe(3)
  })
  it('preserves purchased bonus eggs when a full nest receives supplies', () => {
    const s = createRun('patrol', 1)
    expect(s.eggs).toBe(4)
    expect(awardActivity(s, 'delivery').eggs).toBe(4)
    expect(awardActivity({ ...s, eggs: 2 }, 'delivery').eggs).toBe(3)
  })
})

describe('flight activities', () => {
  it('creates deterministic, reachable trails in each location', () => {
    for (const location of ['park', 'beach'] as const) {
      expect(planTrail(location)).toEqual(planTrail(location))
      const trail = planTrail(location)
      expect(trail).toHaveLength(8)
      for (const p of trail) {
        expect(Math.hypot(p.x, p.z)).toBeLessThan(CONFIG.flight.territory - 10)
        expect(p.y).toBeGreaterThan(15)
        expect(p.y).toBeLessThan(CONFIG.flight.maxHeight)
      }
    }
    expect(planTrail('park', 1)).not.toEqual(planTrail('park'))
  })
  it('uses swept collection, not just frame endpoints', () => {
    expect(sweptDistance(new THREE.Vector3(0, 0, 0), new THREE.Vector3(-8, 0, 0), new THREE.Vector3(8, 0, 0))).toBe(0)
    expect(sweptDistance(new THREE.Vector3(0, 5, 0), new THREE.Vector3(), new THREE.Vector3())).toBe(5)
  })
  it('collects an entire trail, rolls over and prevents duplicate collection', () => {
    const a = new Activities()
    a.reset('park', true)
    const first = a.trail[0]
    const p = new THREE.Vector3(first.x, first.y, first.z)
    expect(a.step(p, p)).toContain('ring')
    expect(a.step(p, p)).not.toContain('ring')
    for (let i = 1; i < 8; i++) {
      const q = a.trail[i]
      const point = new THREE.Vector3(q.x, q.y, q.z)
      const events = a.step(point, point)
      expect(events).toContain('ring')
      if (i === 7) expect(events).toContain('trail')
    }
    expect(a.ringIndex).toBe(0)
    expect(a.trail[0]).not.toEqual(first)
  })
  it('carries three supplies, guides home, delivers and replenishes supply locations', () => {
    for (const location of ['park', 'beach'] as const) {
      setLocation(location)
      const a = new Activities()
      a.reset(location, true)
      const supplies = a.markers().filter(m => m.kind === 'supply')
      expect(supplies).toHaveLength(6)
      for (const m of supplies.slice(0, 3)) {
        const p = new THREE.Vector3(m.x, m.y, m.z)
        expect(a.step(p, p)).toContain('supply')
      }
      expect(a.carrying).toBe(3)
      expect(a.status(new THREE.Vector3(), true, false).next?.kind).toBe('nest')
      const nest = a.markers().find(m => m.kind === 'nest')!
      const p = new THREE.Vector3(nest.x, nest.y, nest.z)
      expect(a.step(p, p)).toContain('delivery')
      expect(a.carrying).toBe(0)
      expect(a.deliveries).toBe(1)
      expect(a.markers().filter(m => m.kind === 'supply')).toHaveLength(6)
    }
  })
  it('has no activity bonuses in the legacy modes', () => {
    const a = new Activities()
    a.reset('park', false)
    expect(a.root.visible).toBe(false)
    expect(a.step(new THREE.Vector3(), new THREE.Vector3())).toEqual([])
    expect(a.markers()).toEqual([])
  })
})

describe('field journal', () => {
  it('defaults to patrol and migrates old saves without losing purchases or settings', () => {
    expect(defaultSave().mode).toBe('patrol')
    const s = parseSave(JSON.stringify({ version: 1, mode: 'endless', skins: ['skin_golden'], muted: true }))
    expect(s.mode).toBe('endless')
    expect(s.skins[0]).toBe('skin_golden')
    expect(s.muted).toBe(true)
    expect(s.journal.runs).toBe(0)
  })
  it('records a completed flight and survives a local-save round trip', () => {
    const s = defaultSave()
    s.journal = recordFlight(s.journal, { ...createRun('patrol'), elapsed: 360, scares: 5, calls: 6, deliveries: 1, rings: 8, score: 1500 })
    expect(parseSave(JSON.stringify(s)).journal).toEqual(s.journal)
    expect(s.journal.runs).toBe(1)
    expect(s.journal.seconds).toBe(360)
    expect(s.journal.rings).toBe(8)
    expect(recordFlight(s.journal, { ...createRun(), score: 100 }).bestScore).toBe(1500)
  })
  it('retains the better local journal on a cloud merge and rejects invalid values', () => {
    const s = defaultSave()
    s.journal.rings = 8
    const merged = mergeSave(s, { ...defaultSave(), journal: { rings: 2, deliveries: 3 } })
    expect(merged.journal.rings).toBe(8)
    expect(merged.journal.deliveries).toBe(3)
    const parsed = parseSave(JSON.stringify({ version: 1, journal: { rings: -5, calls: 'no', seconds: 1e30 } }))
    expect(parsed.journal.rings).toBe(0)
    expect(parsed.journal.calls).toBe(0)
    expect(parsed.journal.seconds).toBe(1e9)
  })
})
