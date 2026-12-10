import type { Journal } from '../engine/save'
import type { RunState } from './rules'

/** A completed flight is recorded once by GameHooks.end; no currency or paid entitlements here. */
export function recordFlight(journal: Journal, run: RunState): Journal {
  const safe = (n: number) => Number.isFinite(n) ? Math.max(0, n) : 0
  const add = (a: number, b: number) => Math.min(1e9, safe(a) + safe(b))
  return {
    runs: add(journal.runs, 1),
    seconds: add(journal.seconds, run.elapsed),
    scares: add(journal.scares, run.scares),
    hits: add(journal.hits, run.hits),
    rings: add(journal.rings, run.rings),
    deliveries: add(journal.deliveries, run.deliveries),
    calls: add(journal.calls, run.calls),
    bestScore: Math.max(safe(journal.bestScore), safe(run.score)),
  }
}
