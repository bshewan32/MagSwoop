/**
 * Versioned local save. Everything the player keeps between sessions lives in one JSON record so
 * it is easy to migrate. Corrupt or foreign data falls back to defaults instead of crashing.
 */
/** The game ships in English only. */
export type Locale = 'en'
export type Quality = 'low' | 'medium' | 'high'

export type ScoreEntry = { name: string; score: number; seconds: number; at: number }
export type SavedLocation = 'park' | 'beach'
export type SavedMode = 'patrol' | 'explore' | 'classic' | 'endless'
export type Journal = { runs: number; seconds: number; scares: number; hits: number; rings: number; deliveries: number; calls: number; bestScore: number }
export const emptyJournal = (): Journal => ({ runs: 0, seconds: 0, scares: 0, hits: 0, rings: 0, deliveries: 0, calls: 0, bestScore: 0 })

export type SaveData = {
  version: 1
  /** Kept for save compatibility; the game is English-only. */
  locale: Locale | ''
  /** Ambience (breeze, pad and distant magpies). */
  musicVolume: number
  sfxVolume: number
  /** Magpie songs and calls. */
  callsVolume: number
  muted: boolean
  sensitivity: number
  invertY: boolean
  quality: Quality
  reducedMotion: boolean
  tutorialDone: boolean
  playerName: string
  leaderboard: ScoreEntry[]
  /** Equipped skin id per flock bird (pied, mottled, black); null = natural plumage. */
  skins: (string | null)[]
  /** Last chosen location and mode (Season+ options fall back if not owned). */
  location: SavedLocation
  mode: SavedMode
  journal: Journal
}

export const SAVE_KEY = 'magswoop.save'
export const LEADERBOARD_SIZE = 10

export function defaultSave(): SaveData {
  return {
    version: 1,
    locale: '',
    musicVolume: 0.6,
    sfxVolume: 0.8,
    callsVolume: 0.9,
    muted: false,
    sensitivity: 1,
    invertY: false,
    quality: 'high',
    reducedMotion: false,
    tutorialDone: false,
    playerName: 'PLAYER',
    leaderboard: [],
    skins: [null, null, null],
    location: 'park',
    mode: 'patrol',
    journal: emptyJournal(),
  }
}

export function parseJournal(raw: unknown): Journal {
  const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  return Object.fromEntries(Object.entries(emptyJournal()).map(([k]) => [k, typeof data[k] === 'number' && Number.isFinite(data[k]) ? Math.min(1e9, Math.max(0, data[k] as number)) : 0])) as Journal
}

const clamp01 = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback)

/** Parse untrusted stored JSON into a valid SaveData (pure; unit tested). */
export function parseSave(raw: string | null): SaveData {
  const base = defaultSave()
  if (!raw) return base
  let data: Record<string, unknown>
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return base
    data = parsed as Record<string, unknown>
  } catch {
    return base
  }
  if (data.version !== 1) return base
  const board = Array.isArray(data.leaderboard) ? data.leaderboard : []
  return {
    version: 1,
    locale: data.locale === 'en' ? data.locale : '',
    musicVolume: clamp01(data.musicVolume, base.musicVolume),
    sfxVolume: clamp01(data.sfxVolume, base.sfxVolume),
    callsVolume: clamp01(data.callsVolume, base.callsVolume),
    muted: data.muted === true,
    sensitivity: typeof data.sensitivity === 'number' && data.sensitivity >= 0.2 && data.sensitivity <= 3 ? data.sensitivity : base.sensitivity,
    invertY: data.invertY === true,
    quality: data.quality === 'low' || data.quality === 'medium' || data.quality === 'high' ? data.quality : base.quality,
    reducedMotion: data.reducedMotion === true,
    tutorialDone: data.tutorialDone === true,
    playerName: typeof data.playerName === 'string' && data.playerName.trim() ? data.playerName.trim().slice(0, 16) : base.playerName,
    leaderboard: board
      .filter((e): e is ScoreEntry => !!e && typeof e === 'object' && typeof (e as ScoreEntry).name === 'string' && Number.isFinite((e as ScoreEntry).score))
      .map(e => ({ name: e.name.slice(0, 16), score: Math.max(0, Math.floor(e.score)), seconds: Number.isFinite(e.seconds) ? e.seconds : 0, at: Number.isFinite(e.at) ? e.at : 0 }))
      .slice(0, LEADERBOARD_SIZE),
    skins: [0, 1, 2].map(i => {
      const v = Array.isArray(data.skins) ? data.skins[i] : null
      return typeof v === 'string' && /^skin_[a-z]+$/.test(v) ? v : null
    }),
    location: data.location === 'beach' ? 'beach' : 'park',
    mode: ['classic', 'endless', 'patrol', 'explore'].includes(String(data.mode)) ? data.mode as SavedMode : 'patrol',
    journal: parseJournal(data.journal),
  }
}

/**
 * Merge a cloud save into the local one after login: the cloud copy wins for settings and
 * equipped skins, local high scores are kept alongside cloud ones, and a finished tutorial stays
 * finished. Untrusted cloud JSON goes through parseSave like local storage does.
 */
export function mergeSave(local: SaveData, cloud: unknown): SaveData {
  const remote = parseSave(JSON.stringify({ ...(cloud && typeof cloud === 'object' ? cloud : {}), version: 1 }))
  let board = remote.leaderboard
  for (const e of local.leaderboard) {
    if (!board.some(b => b.score === e.score && b.at === e.at && b.name === e.name)) board = insertScore(board, e).board
  }
  return {
    ...local,
    ...remote,
    quality: local.quality,
    locale: local.locale,
    tutorialDone: local.tutorialDone || remote.tutorialDone,
    leaderboard: board,
    journal: Object.fromEntries(Object.keys(emptyJournal()).map(k => [k, Math.max(local.journal[k as keyof Journal], remote.journal[k as keyof Journal])])) as Journal,
  }
}

/** Insert a run into a bounded, deterministically ordered leaderboard (higher score, then faster, then earlier). */
export function insertScore(board: ScoreEntry[], entry: ScoreEntry): { board: ScoreEntry[]; rank: number } {
  const next = [...board, entry].sort((a, b) => b.score - a.score || a.seconds - b.seconds || a.at - b.at).slice(0, LEADERBOARD_SIZE)
  return { board: next, rank: next.indexOf(entry) }
}

export class SaveStore {
  data: SaveData
  /** Called after every update (cloud sync hooks in here). */
  onUpdate: ((data: SaveData) => void) | null = null

  constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.localStorage) {
    let raw: string | null = null
    try {
      raw = this.storage?.getItem(SAVE_KEY) ?? null
    } catch {
      raw = null
    }
    this.data = parseSave(raw)
  }

  update(patch: Partial<SaveData>): void {
    this.data = { ...this.data, ...patch }
    try {
      this.storage?.setItem(SAVE_KEY, JSON.stringify(this.data))
    } catch {
      // Private browsing or quota: the game keeps working with in-memory settings.
    }
    this.onUpdate?.(this.data)
  }
}
