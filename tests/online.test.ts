import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultSave } from '../src/engine/save'

vi.hoisted(() => { vi.stubGlobal('location', { pathname: '/' }) })
vi.mock('../manus-auth.js', () => ({ ManusAuth: { mutate: vi.fn().mockResolvedValue({}) } }))
import { ManusAuth } from '../manus-auth.js'
import { Online } from '../src/online/online'

afterEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('optional cloud journal', () => {
  it('includes the complete journal in the debounced authenticated save', () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', { setTimeout, clearTimeout })
    const online = new Online()
    online.session = { status: 'authenticated', user: { id: 1, name: 'Test' } }
    const save = defaultSave()
    save.journal.runs = 2
    save.journal.rings = 16
    save.journal.deliveries = 3
    online.pushSave(save)
    vi.advanceTimersByTime(1500)
    expect(ManusAuth.mutate).toHaveBeenCalledWith('save.put', {
      data: expect.objectContaining({ version: 1, journal: save.journal }),
    })
  })
  it('does not push any guest journal or purchase state to account APIs', () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', { setTimeout, clearTimeout })
    new Online().pushSave(defaultSave())
    vi.advanceTimersByTime(2000)
    expect(ManusAuth.mutate).not.toHaveBeenCalled()
  })
})
