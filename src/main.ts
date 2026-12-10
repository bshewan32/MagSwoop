import './styles/main.css'
import { Audio } from './engine/audio'
import { I18n } from './engine/i18n'
import { Input } from './engine/input'
import { GameLoop } from './engine/loop'
import { SAVE_KEY, SaveStore, mergeSave, type SaveData } from './engine/save'
import type { Game } from './game/game'
import { SKINS, skinById } from './game/magpies'
import { isCasual, type RunState } from './game/rules'
import { recordFlight } from './game/progression'
import { Online, type BoardId } from './online/online'
import { homeScreen } from './pwa/pwa'
import { TouchControls } from './ui/touch'
import { Ui } from './ui/ui'

async function boot(): Promise<void> {
  const canvas = document.querySelector<HTMLCanvasElement>('#game')!
  const firstRun = safeGet(SAVE_KEY) === null
  const save = new SaveStore()

  const i18n = new I18n()
  const input = new Input(canvas)
  const audio = new Audio()
  const online = new Online()
  let game: Game | undefined
  let ticket: Promise<{ runId: string } | null> = Promise.resolve(null)
  let runBoard: BoardId = 'season-v1'
  let lockLostAt = 0

  const applySettings = (d: SaveData) => {
    input.sensitivity = d.sensitivity
    input.invertY = d.invertY
    audio.setVolumes(d.musicVolume, d.sfxVolume, d.callsVolume, d.muted)
    if (game) game.reducedMotion = d.reducedMotion
  }

  /** Equip saved skins, but only ones this player currently owns (a lapsed club skin shows natural). */
  const applySkins = () => game?.setSkins(save.data.skins.map(id => (id && online.owns(id) ? skinById(id) : null)))
  const startRun = async (tutorial: boolean) => {
    if (!game) return
    audio.unlock()
    const plus = online.seasonPlus
    if (!plus && (save.data.mode === 'endless' || save.data.location !== 'park')) {
      // Season+ content is chosen but not owned: send the player to the shop instead.
      ui.banner('setup.locked', 'bad')
      ui.push('shop')
      return
    }
    const mode = save.data.mode
    runBoard = mode === 'endless' ? 'endless-v1' : 'season-v1'
    const bonus = ui.wantsBonusEgg && !tutorial ? await online.useBonusEgg() : false
    ui.wantsBonusEgg = false
    audio.startAmbience()
    game.start({ tutorial, mode, location: save.data.location, bonusEggs: bonus ? 1 : 0 })
    ticket = !tutorial && !isCasual(mode) && online.signedIn ? online.beginRun(runBoard) : Promise.resolve(null)
    ui.show('hud')
    loop.resetAccumulator()
    input.lockPointer()
  }
  const submitRun = async (run: RunState) => {
    const t = await ticket
    ticket = Promise.resolve(null)
    if (!t || run.unranked || run.score <= 0) {
      if (online.signedIn && !run.unranked) ui.onlineSubmitted(t ? { ok: true, feathers: 0 } : null)
      return
    }
    const r = await online.submitRun(runBoard, t, run.score, Math.round(run.elapsed * 1000))
    ui.onlineSubmitted(r)
  }
  const pause = () => {
    if (game?.mode !== 'playing') return
    game.pause()
    ui.show('pause')
    input.unlockPointer()
  }
  const resume = () => {
    if (game?.mode !== 'paused') return
    game.resume()
    ui.show('hud')
    loop.resetAccumulator()
    input.lockPointer()
  }

  // Offline/home-screen support; a new version only reloads the page from the title screen.
  homeScreen.init(() => document.getElementById('ui')?.dataset.activeScreen === 'title' && (!game || game.mode !== 'playing'))
  const ui = new Ui(i18n, save, audio, input, {
    play: () => void startRun(!save.data.tutorialDone),
    restart: () => void startRun(false),
    finishFlight: () => { game?.finishFlight(); input.unlockPointer() },
    resume,
    quit: () => {
      game?.toTitle()
      ui.show('title')
      input.unlockPointer()
      homeScreen.safePoint()
    },
    settings: patch => {
      const qualityChanged = patch.quality !== undefined && patch.quality !== save.data.quality
      save.update(patch)
      applySettings(save.data)
      if (qualityChanged) game?.setQuality(save.data.quality)
    },
    skins: skins => {
      save.update({ skins })
      applySkins()
    },
  }, online)
  save.onUpdate = data => online.pushSave(data)
  // Session first (never assumed), then the cloud save and any Stripe Checkout return.
  const onlineReady = online.prepare().then(async () => {
    if (online.signedIn) {
      const cloud = await online.pullSave()
      if (cloud) {
        save.update(mergeSave(save.data, cloud))
        applySettings(save.data)
        ui.refreshSettings()
      } else online.pushSave(save.data)
    }
  }).catch(() => undefined)
  let synced = online.signedIn
  online.addEventListener('change', () => {
    applySkins()
    if (online.signedIn && !synced) {
      synced = true
      void online.pullSave().then(cloud => {
        if (cloud) {
          save.update(mergeSave(save.data, cloud))
          applySettings(save.data)
          ui.refreshSettings()
          applySkins()
        } else online.pushSave(save.data)
      })
    }
    if (!online.signedIn) synced = false
  })
  ui.show('boot')
  applySettings(save.data)

  // Boot: the UI above is already on screen; three.js and the game load as a
  // separate chunk behind the progress bar. Preload models/textures here too (engine/assets.ts).
  let loaded = 0
  const track = <T>(p: Promise<T>): Promise<T> => p.then(v => (ui.setBootProgress(0.1 + (++loaded / 3) * 0.9), v))
  ui.setBootProgress(0.1)
  const [{ Game }, { Renderer, suggestQuality }] = await Promise.all([
    track(import('./game/game')),
    track(import('./engine/renderer')),
    track(document.fonts.ready),
  ])
  if (firstRun) {
    save.update({ quality: suggestQuality() })
    ui.refreshSettings()
  }

  const renderer = new Renderer(canvas, save.data.quality)
  game = new Game(renderer, input, audio, {
    t: (key, vars) => i18n.t(key, vars),
    popup: (text, at, kind) => ui.popup(text, at, kind),
    banner: (key, tone) => ui.banner(key, tone),
    eggLost: () => ui.hurt(),
    hint: hint => ui.hint(hint),
    tutorialDone: () => save.update({ tutorialDone: true }),
    end: run => {
      save.update({ journal: recordFlight(save.data.journal, run) })
      input.unlockPointer()
      const presentResults = () => {
        if (game?.mode !== 'ended' || game.run !== run) return
        ui.showResults(run)
        void submitRun(run)
      }
      if (run.mode === 'explore') presentResults()
      else window.setTimeout(presentResults, run.phase === 'won' || run.mode === 'endless' ? 1400 : 900)
    },
  }, save.data.quality)
  game.reducedMotion = save.data.reducedMotion
  if (import.meta.env.DEV) {
    const [{ registerGameTuning }, { tuning }] = await Promise.all([
      import('../scripts/manus-tuning/adapter.js'), import('./game/tuning'),
    ])
    await registerGameTuning(tuning)
  }
  const g = game

  const loop = new GameLoop({
    step: dt => g.step(dt),
    render: (alpha, frameSeconds) => {
      input.update()
      if (input.consume('pause') && performance.now() - lockLostAt > 300) {
        if (g.mode === 'playing') pause()
        else if (g.mode === 'paused' && ui.screen === 'pause') resume()
      }
      ui.frame(frameSeconds)
      loop.paused = g.mode === 'paused'
      g.render(alpha, frameSeconds)
      if (g.mode === 'playing' || g.mode === 'ended') ui.updateHud(g.run, g.hud())
    },
  })
  loop.start()

  document.addEventListener('pointerlockchange', () => {
    // Browsers release pointer lock on Escape without delivering the key: treat that as pause.
    if (!document.pointerLockElement && g.mode === 'playing' && input.method === 'keyboard') {
      lockLostAt = performance.now()
      pause()
    }
  })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pause()
  })
  window.addEventListener('game:pause', pause)
  canvas.addEventListener('click', () => {
    if (g.mode === 'playing') input.lockPointer()
  })
  new TouchControls(document.getElementById('ui')!, input, () => g.mode === 'playing')

  applySkins()
  window.setTimeout(() => {
    ui.show('title')
    void onlineReady.then(async () => {
      synced = online.signedIn
      applySkins()
      const ret = online.takeCheckoutReturn()
      if (!ret) return
      if (ret.kind === 'cancel') {
        ui.checkoutReturned('cancel')
        return
      }
      ui.checkoutReturned('waiting')
      const status = ret.sessionId ? await online.awaitOrder(ret.sessionId) : 'processing'
      ui.checkoutReturned(status)
      applySkins()
    })
  }, 250)
  // Debug/test hook (read-only use): smoke tests inspect run state through it.
  ;(window as unknown as { __game: unknown }).__game = { game: g, ui, input, save, online, skins: SKINS }
}

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

boot().catch(err => {
  console.error(err)
  const el = document.getElementById('ui')
  if (el) el.innerHTML = `<div class="fatal">Failed to start: ${String((err as Error)?.message ?? err).replace(/[<>&]/g, '')}</div>`
})
