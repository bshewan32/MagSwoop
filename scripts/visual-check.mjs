import { chromium } from 'playwright'
import { mkdirSync } from 'node:fs'

const origin = process.env.GAME_URL ?? 'http://127.0.0.1:3000/'
mkdirSync('shots', { recursive: true })
const browser = await chromium.launch({ args: ['--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] })
const errors = []
try {
  for (const [name, options] of [
    ['desktop', { viewport: { width: 1440, height: 900 } }],
    ['phone', { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true }],
    ['portrait', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
  ]) {
    const context = await browser.newContext(options)
    // The shared production DB must not acquire test guest rows.
    await context.route('**/api/trpc/game.shop.state**', r => r.fulfill({ json: { result: { data: { json: { owned: [], feathers: 0, bonusEggs: 0, membership: { active: false, status: 'none' }, monthlySkin: 'skin_aurora' } } } } }))
    const page = await context.newPage()
    page.on('pageerror', e => errors.push(String(e)))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    await page.goto(origin)
    await page.waitForSelector('[data-screen="title"].is-active', { timeout: 45000 })
    await page.waitForTimeout(900)
    await page.screenshot({ path: `shots/improved-${name}-title.png` })
    await page.click('[data-action="play"]')
    await page.waitForSelector('[data-screen="hud"].is-active')
    await page.waitForTimeout(1200)
    await page.evaluate(() => {
      const { game, save } = window.__game
      save.update({ tutorialDone: true })
      game['hooks'].hint(null)
      const b = game.bird
      b.pos.set(0, 20, -47); b.prev.copy(b.pos); b.yaw = Math.PI; b.pitch = 0
    })
    await page.waitForTimeout(600)
    await page.screenshot({ path: `shots/improved-${name}-flight.png` })
    console.log(name, await page.evaluate(() => {
      const { game } = window.__game
      const gl = game['renderer'].gl
      return { mode: game.run.mode, seconds: game.run.timeLeft, people: game.crowd.people.length, calls: gl.info.render.calls, triangles: gl.info.render.triangles, memory: gl.info.memory }
    }))
    if (name === 'desktop') {
      await page.evaluate(() => {
        const { game } = window.__game
        game.start({ tutorial: false, mode: 'explore', location: 'beach', bonusEggs: 0 })
        game.bird.pos.set(-5, 18, 10); game.bird.prev.copy(game.bird.pos); game.bird.yaw = -Math.PI / 2; game.bird.pitch = -0.08
      })
      await page.waitForTimeout(700)
      await page.screenshot({ path: 'shots/improved-beach.png' })
      await page.evaluate(() => {
        const { game } = window.__game
        game.run.elapsed = 850
      })
      await page.waitForTimeout(200)
      await page.screenshot({ path: 'shots/improved-afternoon.png' })
      // Exercise both direct and postprocessed render paths and cached scene switches.
      await page.evaluate(() => {
        const { game } = window.__game
        game.setQuality('low'); game.render(1, 1 / 60)
        game.setQuality('high'); game.render(1, 1 / 60)
        game.start({ tutorial: false, mode: 'patrol', location: 'park', bonusEggs: 0 })
        game.render(1, 1 / 60)
        game.finishFlight()
      })
    }
    await page.evaluate(() => {
      const { game, ui } = window.__game
      game.toTitle(); ui.show('title'); ui.push('journal')
    })
    await page.waitForTimeout(300)
    await page.screenshot({ path: `shots/improved-${name}-journal.png` })
    await context.close()
  }
  if (errors.length) throw new Error([...new Set(errors)].join('\n'))
  console.log('visual check OK')
} finally {
  await browser.close()
}
