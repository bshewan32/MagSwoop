// End-to-end smoke test: builds must already exist in dist/ (`npm run build`).
// Serves dist/, boots the game in headless Chromium, flies, swoops, switches magpie, walks the
// menus, fails on any console error, and writes screenshots to ./shots/.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { chromium } from 'playwright'

const port = 4300 + Math.floor(Math.random() * 500)
const url = `http://127.0.0.1:${port}/`
const out = process.env.SHOTS_DIR ?? 'shots'
mkdirSync(out, { recursive: true })

const assetConfig = 'scripts/manus-game-assets/vite.config.mjs'
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', ...(existsSync(assetConfig) ? ['--config', assetConfig] : []), '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { stdio: 'ignore', detached: false })
let browser
const guard = setTimeout(() => fail('timed out'), 280_000)

function cleanup() {
  clearTimeout(guard)
  try { server.kill('SIGTERM') } catch {}
}
async function fail(msg) {
  console.error(`smoke: FAIL — ${msg}`)
  await browser?.close().catch(() => {})
  cleanup()
  process.exit(1)
}

async function waitForServer() {
  for (let i = 0; i < 60; i += 1) {
    try {
      if ((await fetch(url)).ok) return
    } catch {}
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error('preview server did not start')
}

async function openGame(context, errors) {
  // Isolate guest-identity writes from the shared production DB; test the game, not purchases.
  await context.route('**/api/trpc/game.shop.state**', route => route.fulfill({ json: { result: { data: { json: { owned: [], feathers: 0, bonusEggs: 0, membership: { active: false, status: 'none', renewsAt: null, cancelAtPeriodEnd: false }, monthlySkin: 'skin_aurora' } } } } }))
  const page = await context.newPage()
  page.on('console', m => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', e => errors.push(String(e)))
  page.on('response', r => r.status() >= 400 && errors.push(`HTTP ${r.status()} ${r.url()}`))
  await page.goto(url)
  await page.waitForSelector('[data-screen="title"].is-active', { timeout: 30_000 })
  await page.evaluate(async () => {
    await document.fonts.ready
    for (const selector of ['.logo-text', '.tagline']) {
      const family = getComputedStyle(document.querySelector(selector)).fontFamily
      if (!family.startsWith('"ManusCC0"') && !family.startsWith('ManusCC0,')) throw new Error(`Unexpected game font: ${family}`)
    }
  })
  await page.waitForTimeout(1200)
  return page
}

const state = page => page.evaluate(() => {
  const { game } = window.__game
  const b = game.bird
  return { mode: game.mode, run: game.run, active: game.active, birdMode: b.mode, pos: { x: b.pos.x, y: b.pos.y, z: b.pos.z }, people: game.crowd.people.length, audio: game['audio'].ctx.state }
})

try {
  await waitForServer()
  const args = ['--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required']
  browser = await chromium.launch({ args }).catch(() => chromium.launch({ args, channel: 'chrome' }))
  const errors = []
  const en = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: 'en-US' })
  const page = await openGame(en, errors)
  await page.screenshot({ path: `${out}/01-title.png` })
  await page.click('[data-action="play"]')
  await page.waitForSelector('[data-screen="hud"].is-active')
  const before = await state(page)
  if (before.run.mode !== 'patrol' || before.run.timeLeft < 350) throw new Error('six-minute Sky Patrol is not the default')
  await page.keyboard.down('KeyD')
  await page.waitForTimeout(800)
  await page.keyboard.up('KeyD')
  await page.keyboard.press('Space')
  await page.waitForTimeout(900)
  await page.screenshot({ path: `${out}/02-flight.png` })
  const after = await state(page)
  const moved = Math.hypot(after.pos.x - before.pos.x, after.pos.z - before.pos.z)
  if (after.mode !== 'playing') throw new Error(`expected playing, got ${after.mode}`)
  if (!(after.run.timeLeft < before.run.timeLeft)) throw new Error('clock did not run')
  if (moved < 6) throw new Error(`magpie barely moved (${moved.toFixed(2)} m)`)
  if (after.people < 3) throw new Error(`expected people in the park, got ${after.people}`)
  if (after.audio !== 'running') throw new Error(`audio context is ${after.audio}`)
  console.log(`smoke: flew ${moved.toFixed(1)} m, ${after.people} people, clock ${after.run.timeLeft.toFixed(1)} s`)

  // Swoop: put the bird behind the nearest person, aim at them and dive through the real controller.
  await page.evaluate(() => {
    const { game } = window.__game
    const p = game.crowd.people.find(q => q.alive)
    const b = game.bird
    const yaw = p.yaw ?? 0
    b.pos.set(p.aim.x + Math.sin(yaw) * 9, p.aim.y + 4, p.aim.z + Math.cos(yaw) * 9)
    b.yaw = Math.atan2(-(p.aim.x - b.pos.x), -(p.aim.z - b.pos.z))
    b.pitch = -0.3
    b.prev.copy(b.pos)
  })
  await page.keyboard.press('KeyF')
  await page.waitForTimeout(250)
  await page.screenshot({ path: `${out}/03-swoop.png` })
  await page.waitForTimeout(1200)
  const swooped = await state(page)
  if (swooped.run.scares + swooped.run.hits < 1) throw new Error('swoop did not scare or hit anyone')
  console.log(`smoke: swoop scored ${swooped.run.score} (scares ${swooped.run.scares}, hits ${swooped.run.hits})`)
  await page.keyboard.press('KeyE')
  await page.waitForTimeout(300)
  await page.keyboard.press('Digit3')
  await page.waitForTimeout(1200)
  const switched = await state(page)
  if (switched.active !== 2) throw new Error(`expected magpie 3 active, got ${switched.active + 1}`)
  if (!(switched.run.carolCooldown > 0)) throw new Error('carol did not start')
  await page.screenshot({ path: `${out}/04-switched.png` })

  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-screen="pause"].is-active')
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${out}/05-pause.png` })
  await page.click('[data-screen="pause"] [data-action="settings"]')
  await page.waitForSelector('[data-screen="settings"].is-active')
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${out}/06-settings.png` })
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-screen="pause"].is-active')
  await page.waitForTimeout(300)
  if ((await state(page)).mode !== 'paused') throw new Error('leaving Settings with Escape resumed the run')
  // New optional activities: fly through the real hoop/supply collectors and repair the nest.
  await page.evaluate(() => {
    const { game, input, ui } = window.__game
    game.resume()
    const b = game.bird
    for (let i = 0; i < 8; i++) {
      const point = game.activities.trail[game.activities.ringIndex]
      b.pos.set(point.x, point.y, point.z); b.prev.copy(b.pos)
      game.step(1 / 60)
    }
    if (game.run.rings < 8) throw new Error('trail hoops not collected')
    const supplies = game.activities.markers().filter(m => m.kind === 'supply')
    for (const point of supplies.slice(0, 3)) {
      b.pos.set(point.x, point.y, point.z); b.prev.copy(b.pos)
      game.step(1 / 60)
    }
    if (game.activities.carrying !== 3) throw new Error('three supplies not collected')
    game.run = { ...game.run, eggs: 2 }
    input.setTouchButton('rest', true)
    input.setTouchButton('rest', false)
    game.step(1 / 60)
    for (let i = 0; i < 1800 && game.run.deliveries < 1; i++) game.step(1 / 60)
    if (game.run.deliveries !== 1 || game.run.eggs !== 3) throw new Error('return-to-rest did not deliver supplies and repair an egg')
    ui.show('hud')
    input.setTouchButton('back', true); input.setTouchButton('back', false)
    input.setTouchButton('confirm', true); input.setTouchButton('confirm', false)
    input.method = 'gamepad'
    ui.frame(1 / 60)
    if (input.consume('back') || input.consume('confirm')) throw new Error('gameplay left stale controller menu actions')
    const comboRun = { ...game.run, combo: 2, comboTimer: 9 }
    ui.updateHud(comboRun, game.hud())
    if (document.querySelector('.hud-combo-bar i').style.transform !== 'scaleX(1)') throw new Error('patrol combo meter is not bounded by its nine-second window')
    ui.show('pause')
    game.pause()
  })
  console.log('smoke: trail + three supplies + nest repair OK')
  // Results: run the season clock out through the real rules.
  await page.evaluate(() => {
    const { game } = window.__game
    game.resume()
    for (let i = 0; i < 20 && game.mode === 'playing'; i += 1) {
      game.run = { ...game.run, timeLeft: Math.min(game.run.timeLeft, 0.05) }
      game.step(1 / 60)
    }
  })
  await page.waitForSelector('[data-screen="results"].is-active', { timeout: 10_000 })
  await page.waitForTimeout(1500)
  await page.screenshot({ path: `${out}/07-results.png` })
  const done = await state(page)
  if (done.run.phase !== 'won') throw new Error(`expected a won season, got ${done.run.phase}`)

  // Field journal records the completed patrol and its new activity stats.
  await page.evaluate(() => window.__game.ui.push('journal'))
  await page.waitForSelector('[data-screen="journal"].is-active')
  await page.screenshot({ path: `${out}/16-journal.png` })
  const journal = await page.evaluate(() => window.__game.save.data.journal)
  if (journal.runs !== 1 || journal.rings < 8 || journal.deliveries < 1) throw new Error(`bad journal ${JSON.stringify(journal)}`)

  // Free Flight: no timer, no loss; R lets the controlled bird rest before launching again.
  await page.evaluate(() => {
    const { game, ui } = window.__game
    game.start({ tutorial: false, mode: 'explore', location: 'park', bonusEggs: 0 })
    ui.show('hud')
  })
  await page.keyboard.press('KeyR')
  await page.waitForTimeout(500)
  const rest = await page.evaluate(() => ({ state: window.__game.game.hud().activity.resting, mode: window.__game.game.bird.mode }))
  if (!rest.state || !['return', 'perch'].includes(rest.mode)) throw new Error(`rest failed ${JSON.stringify(rest)}`)
  await page.screenshot({ path: `${out}/17-rest.png` })
  await page.keyboard.press('KeyR')
  await page.waitForTimeout(250)
  const free = await page.evaluate(() => ({ unlimited: window.__game.game.run.timeLeft === Infinity, mode: window.__game.game.bird.mode }))
  if (!free.unlimited || free.mode !== 'fly') throw new Error('Free Flight did not launch with unlimited time')
  await page.evaluate(() => {
    const { game, ui } = window.__game
    game.pause(); ui.show('pause')
  })
  await page.click('[data-screen="pause"] [data-action="finish-flight"]')
  if (await page.evaluate(() => window.__game.ui.screen !== 'results')) throw new Error('Finish Flight left the old pause actions enabled')
  await page.waitForSelector('[data-screen="results"].is-active', { timeout: 10000 })
  console.log('smoke: journal, resting and untimed Free Flight OK')

  // Store screens (logged out: catalog visible, guest buying needs no login).
  await page.evaluate(() => {
    const { game, ui } = window.__game
    game.toTitle()
    ui.show('title')
  })
  await page.waitForTimeout(500)
  await page.click('[data-screen="title"] [data-action="shop"]')
  await page.waitForSelector('[data-screen="shop"].is-active')
  await page.waitForSelector('.product', { timeout: 10_000 })
  await page.waitForTimeout(500)
  const products = await page.locator('.product').count()
  if (products < 4) throw new Error(`expected 4 shop products, got ${products}`)
  await page.screenshot({ path: `${out}/09-shop.png` })
  await page.click('[data-screen="shop"] [data-action="wardrobe"]')
  await page.waitForSelector('[data-screen="wardrobe"].is-active')
  await page.waitForTimeout(400)
  if ((await page.locator('.skin-opt').count()) < 3 * 8) throw new Error('wardrobe options missing')
  await page.screenshot({ path: `${out}/10-wardrobe.png` })
  await page.evaluate(() => window.__game.ui.show('leaderboard'))
  await page.click('[data-action="board-tab"][data-tab="season-v1"]')
  await page.waitForTimeout(800)
  await page.screenshot({ path: `${out}/11-online-board.png` })

  // Season+ content: Beach Esplanade in Endless mode with a skin equipped (driven directly, bypassing purchase).
  await page.evaluate(() => {
    const { game, ui } = window.__game
    ui.show('title')
    game.start({ tutorial: false, mode: 'endless', location: 'beach', bonusEggs: 1 })
    ui.show('hud')
  })
  await page.waitForTimeout(500)
  await page.evaluate(async () => {
    const { game, skins } = window.__game
    game.setSkins([skins[1], skins[2], skins[0]])
    for (let i = 0; i < 60 * 12; i += 1) game.step(1 / 60)
  })
  await page.waitForTimeout(1500)
  const beach = await page.evaluate(() => {
    const { game } = window.__game
    return { loc: game.location, mode: game.run.mode, endless: game.run.timeLeft === Infinity, eggs: game.run.eggs, kinds: [...new Set(game.crowd.people.map(p => p.kind))], phase: game.run.phase }
  })
  if (beach.loc !== 'beach' || beach.mode !== 'endless' || !beach.endless) throw new Error(`beach endless did not start: ${JSON.stringify(beach)}`)
  if (beach.eggs < 4 && beach.phase === 'playing') console.log('smoke: (bonus egg already lost)')
  if (!beach.kinds.some(k => k === 'surfer' || k === 'scooter')) throw new Error(`no surfers or scooters at the beach: ${beach.kinds}`)
  console.log(`smoke: beach endless OK, kinds ${beach.kinds.join(',')}, eggs ${beach.eggs}`)
  await page.evaluate(() => {
    const { game } = window.__game
    const p = game.crowd.people.find(q => q.alive && (q.kind === 'surfer' || q.kind === 'scooter')) ?? game.crowd.people[0]
    const b = game.bird
    b.pos.set(p.aim.x + 6, p.aim.y + 3, p.aim.z + 6)
    b.yaw = Math.atan2(-(p.aim.x - b.pos.x), -(p.aim.z - b.pos.z))
    b.pitch = -0.25
    b.prev.copy(b.pos)
  })
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${out}/12-beach.png` })
  await page.evaluate(() => {
    const b = window.__game.game.bird
    b.pos.set(-6, 9, 4)
    b.yaw = -Math.PI / 2 - 0.35
    b.pitch = -0.12
    b.prev.copy(b.pos)
  })
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${out}/13-beach-sea.png` })
  await en.close()

  const phone = await browser.newContext({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'en-AU' })
  const phonePage = await openGame(phone, errors)
  await phonePage.tap('[data-action="play"]')
  await phonePage.waitForSelector('[data-screen="hud"].is-active')
  await phonePage.waitForTimeout(1500)
  await phonePage.screenshot({ path: `${out}/08-phone-hud.png` })
  await phone.close()

  // Home screen: iPhone Safari shows "Install app" with Add to Home Screen steps.
  const iphoneUa = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
  const iphone = await browser.newContext({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: iphoneUa, locale: 'en-AU' })
  const iphonePage = await openGame(iphone, errors)
  await iphonePage.waitForSelector('.btn-install:not(.is-hidden)', { timeout: 10_000 })
  await iphonePage.tap('.btn-install')
  await iphonePage.waitForSelector('[data-screen="install"].is-active')
  await iphonePage.waitForTimeout(400)
  await iphonePage.screenshot({ path: `${out}/14-install-ios.png` })
  const manifest = await iphonePage.evaluate(async () => {
    const href = document.querySelector('link[rel="manifest"]')?.getAttribute('href')
    const m = await (await fetch(href)).json()
    const icons = await Promise.all(m.icons.map(async i => (await fetch(i.src)).ok))
    const apple = (await fetch(document.querySelector('link[rel="apple-touch-icon"]').getAttribute('href'))).ok
    return { name: m.short_name, display: m.display, icons, apple }
  })
  if (manifest.name !== 'MagSwoop' || !manifest.icons.every(Boolean) || !manifest.apple) throw new Error(`bad manifest/icons: ${JSON.stringify(manifest)}`)
  await iphone.close()

  // Offline: after one visit the service worker caches the game, so it relaunches with no network.
  const desk = await browser.newContext({ viewport: { width: 1280, height: 720 } })
  const deskPage = await openGame(desk, errors)
  await deskPage.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready
    if (!reg.active) throw new Error('service worker did not activate')
  })
  await deskPage.waitForTimeout(1500)
  await desk.setOffline(true)
  const offlineErrors = [] // API calls fail offline by design; only the game booting matters here.
  const offlinePage = await openGame(desk, offlineErrors)
  await offlinePage.click('[data-action="play"]')
  await offlinePage.waitForSelector('[data-screen="hud"].is-active')
  await offlinePage.waitForTimeout(1200)
  const off = await offlinePage.evaluate(() => ({ mode: window.__game.game.mode, people: window.__game.game.crowd.people.length }))
  if (off.mode !== 'playing') throw new Error(`offline relaunch did not play: ${JSON.stringify(off)}`)
  await offlinePage.screenshot({ path: `${out}/15-offline.png` })
  console.log(`smoke: offline relaunch OK (${off.people} people), install prompt OK`)
  await desk.close()
  if (errors.length) throw new Error(`console errors:\n  ${errors.join('\n  ')}`)
  await browser.close()
  cleanup()
  console.log(`smoke: OK — screenshots in ${out}/`)
} catch (err) {
  await fail(err?.message ?? String(err))
}
