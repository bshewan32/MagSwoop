# MagSwoop: Magpie Sky Patrol

A 3D arcade browser game built with three.js. It is swooping season in an Australian suburban park.
You control a flock of three magpies and defend the nest by diving at runners and cyclists. You score
points for scaring them off or hitting them, keep combos going, and switch birds before the one you are
flying gets too tired.

```bash
pnpm install
pnpm dev      # local dev server
pnpm build    # production build + sharing metadata + bundle budget
pnpm test     # unit tests (rules, flight, park layout, songs, save, i18n, tuning)
pnpm smoke    # after build: headless playthrough (fly, swoop, carol, switch, menus) + shots/
```

## How to play

| Action | Keyboard / mouse | Gamepad | Touch |
| --- | --- | --- | --- |
| Steer / climb / dive | WASD or arrows, or the mouse (click to capture) | Left stick | Left drag pad |
| Flap | Space | A | (automatic) |
| Boost | Shift | RB / LT | BOOST |
| Swoop at the locked target | F or left click | X / RT | SWOOP |
| Carol (scares score x1.5 for a few seconds) | E | Y | CAROL |
| Switch magpie | Q, or 1 / 2 / 3 | LB | SWITCH |
| Rest / launch | R | B | REST / LAUNCH (casual modes) |
| Pause | Esc or P | Start | Pause button |

- **Scare** a person by swooping close past them. **Hit** them for more points. Chained swoops build a combo.
- **Intruders** walk into the red ring around the nest tree. If they get through, you lose one of the three
  eggs. Chase them off for a "Nest defended" bonus.
- Each magpie has **stamina**. Resting birds perch, recover, and carol on their own.
- **Sky Patrol** is a relaxed six-minute season with quiet intervals. **Free Flight** is untimed with no egg loss. The original **Arcade** season still lasts 2:30, and Season+ adds **Endless**. Only Arcade and Endless submit to the existing ranked boards.

## Relaxed play and activities

Sky Patrol starts with 55 seconds of quiet skies followed by a 35-second busier interval, repeated over six minutes. Cruise and steering are eased, stamina regenerates more generously, and combos allow nine seconds between swoops. Only selected intruders threaten the nest; there is a grace period, a minimum warning time and a cooldown between egg losses. A carol protects the nest for eight seconds.

Both casual modes include optional elevated eight-hoop trails and floating twig bundles. Fly through three supplies and return near the nest at branch height to deliver them for 500 points and repair one lost egg. A trail awards 150 per hoop and 400 on completion, then offers a new route. Radar shows the nest, next hoop, supplies and people. R sends your bird home to rest; R, Flap or Swoop launches again. Free Flight is finished from Pause → Finish flight.

The Field Journal records completed flights, time, rings, deliveries, songs, scares, hits and a best score, with six local milestone badges. It needs no login, gives no paid currency and merges conservatively with cloud saves. Purchased skins and Season+ content remain unchanged.

Graphics now include more detailed bird plumage, enriched park/beach scenery and gradual morning-to-afternoon light during relaxed play. Low/medium/high quality remain selectable. Bloom is restrained and a finite-colour pass runs before it; location/quality changes dispose the previous render chain.

## The flock

| Magpie | Plumage | Handling | Voice |
| --- | --- | --- | --- |
| **Pied** | White-backed | Balanced all-rounder | Clear, sweet carol |
| **Scruffy** | Mottled grey-brown juvenile | Nimble with the most stamina | Higher, scratchy warble |
| **Blackback** | Mostly black | Fastest dives, biggest hits | Deep, rich song |

## Audio (all synthesised live with Web Audio, no recordings)

- **Magpie carols**: multi-phrase, two-voice warbling songs with per-bird pitch, timbre and tempo.
  The call button plays them, and resting birds also sing them from their perches.
- **Alarm calls and chortles** play when a magpie swoops, scores a hit, or spots an intruder.
- **Swoop whoosh** is filtered noise that follows the bird's dive speed. It is layered with wind rush,
  wing flaps and bill clacks.
- **People and park sounds**: bike bells, yelps and ambient park birdsong.
- There are three volume buses: **Magpie calls**, **Effects** and **Ambience**. You can also mute
  everything in Settings.

## Online, shop and payments

The game is free and fully playable without an account. Buying needs no account: purchases belong to the browser’s private restore code. The Account screen lets players copy or enter it on another device. Manus login is optional for cloud saves and ranked online scores.

| Product | Price (AUD) | What it gives |
|---|---|---|
| Plumage Pack | A$2.99 once | Albino, Golden Wattle and Night Raider skins for any bird |
| Magpie Season+ | A$4.99 once | Beach Esplanade map (surfers, e-scooter riders) and Endless mode with its own board |
| 500 Feathers | A$1.99 each | Soft currency: single skins (250) and bonus eggs (120) |
| Swoop Club | A$2.99 / month | Double feathers per posted run, Crested skin, a monthly skin, member badge |

- **Payments**: Stripe Checkout (the server detects live/test keys and only shows test-card instructions in test mode). Items unlock only from the signed Stripe webhook (`/api/stripe/webhook`), never from the return URL. Members can cancel/resume in Account, or open the Stripe billing portal.
- **Backend** (`server/`): Express + tRPC on the Manus server, MySQL. `server/shop/products.mjs` is the single catalogue; `store.mjs` keeps provider-neutral entitlements (`source` = stripe / steam / grant), wallet + ledger, orders, subscriptions; `stripe.mjs` is the only Stripe-specific module, so a Steam adapter can be added beside it later.
- **Cloud save**: settings, equipped skins, local high scores, setup and the flight journal follow the optional account (`game.save.*`). Guest journals remain on this device.
- **Leaderboards**: Classic (`season-v1`) and Endless (`endless-v1`), all-time and weekly, with club badges. Posted runs earn feathers.
- **Migrations**: `cd server && npm run db:migrate && npm run db:migrate:leaderboard` (finite step; never run at start-up).
- **E2E payment check**: `cd server && node e2e-checkout.mjs skins_pack` (creates a throwaway user, pays with the test card in real Checkout, waits for the webhook, cleans up).
- **Live settings**: use the project’s Stripe integration settings to maintain live keys. Never run the end-to-end payment check against live keys.

## Home screen (install as an app)

- **iPhone/iPad**: Safari → Share → Add to Home Screen. The title screen shows an **Install app** button with these steps (hidden once installed, and inside the Manus preview).
- **Android / desktop Chrome & Edge**: **Install app** opens the browser's own install dialog.
- Opens full screen with its own icon (`public/icons/`, manifest `public/manifest.webmanifest`; the project's PWA mode is `application_owned`).
- **Offline**: `scripts/sw-plugin.mjs` writes `dist/sw.js` at build time from `scripts/sw-template.js`, precaching the exact build. Pages are network-first (so login/checkout returns and new versions arrive), assets cache-first, `/api/*` is never cached. Shop, login and online scores need a connection; the game itself plays offline.
- **Updates** download in the background and apply only from the title screen, never mid-run.
- iOS: the game asks for the "playback" audio session so magpie songs play even with the ringer switch on silent.

## Layout

| Path | Role |
| --- | --- |
| `src/game/park.ts` | Pure park layout: bike loop, gravel paths, trees, furniture, nest and perches |
| `src/game/config.ts` / `tuning.ts` | Flight, swoop, carol, crowd, scoring and camera tuning |
| `src/game/activities.ts`, `src/game/progression.ts` | Swept hoop/supply collection, nest deliveries and persistent flight journal |
| `src/game/rules.ts` | Pure scoring, combos, carol buff, eggs, timer and stars (unit tested) |
| `src/game/magpies.ts` | Three plumage variants and the procedural low-poly magpie model |
| `src/game/bird.ts` | Flight controller: flapping, boost, homing swoops, stamina, AI perching |
| `src/game/people.ts` | Procedural runners and cyclists with path following, startle and flee |
| `src/game/world.ts` | Procedural suburban park scene: sky, gum trees, houses, fence and nest tree |
| `src/game/game.ts` | Orchestrator: flock switching, targeting, scoring, nest defence and audio cues |
| `src/engine/audio.ts` | Magpie song synthesiser and sound-effect engine |
| `src/ui/ui.ts`, `src/ui/touch.ts`, `src/styles/main.css` | DOM menus, HUD, results, high scores and touch controls |
| `src/i18n/en.json` | All player-facing text |
| `game-sharing.json`, `assets/share/` | Share card metadata, cover art and favicon |

## Rules for changes

- **Simulation in `step()`, visuals in `render()`/`animate()`.** Read presses in fixed steps with
  `input.consume(action)`.
- **Rules stay pure.** Scoring and win/lose logic live in `rules.ts` with tests.
- **Every visible string is an i18n key** in `src/i18n/en.json`. A test checks that every key used in code exists.
- Keep `pnpm build` within budget (`scripts/check-size.mjs`) and `pnpm smoke` green.

Core gameplay runs offline after installation. Shop, guest purchase restoration, optional account cloud saves and online leaderboards use the backend; multiplayer is not included.

## Credits

Fonts: ManusCC0 (regular, medium, bold), CC0 1.0. See `public/fonts/ManusCC0-LICENSE.txt`.
Library: three.js (MIT). All 3D models are procedural, and all sounds are synthesised at runtime.

## Preview Tweak

`src/game/tuning.ts` is this game's parameter manager. The Addon panel reads its
catalog; `config.ts` owns source defaults and the active configuration used by gameplay.
When adapting the game, keep only controls with actual gameplay consumers, and preserve
stable IDs for unchanged parameters. Define ranges, units and the correct activation
boundary. Register through `scripts/manus-tuning/adapter.js` only under `import.meta.env.DEV`.
Keep the Vite plugin and `scripts/__manus__/` helpers intact; production builds exclude
the browser adapter and never inject the bridge.

Apply changes preview state only. `LIVE` parameters are read in the next game update;
`NEXT_ACTION` parameters activate at the next swoop start; `NEXT_RUN` parameters
activate in `Game.start`. Model sizes and the park layout are not exposed by this version.
Do not mutate the source defaults or persist Apply to localStorage. Save with Manus
checks the snapshot against the current catalog and edits `DEFAULT_CONFIG`, then uses
the normal Three.js Web build/checkpoint workflow. Keep existing gameplay parameter
managers when extending an older project; do not create a competing store.

For server-authoritative multiplayer, expose local cosmetic controls only until gameplay
parameters have explicit server-side development support. The descriptor's GAMEPLAY flag
is a classification, not server authorization or ranked-score enforcement.

The preview plugin reads the ignored `.manus-webdev/preview-identity.json` v1 projection
written by the Runtime when initializing, attaching or restoring this project. It contains
only the resource ID and canonical project directory; private Host bindings and starter
receipts are not template dependencies. Missing identity disables the bridge.
The manager latches `tuning.unranked` when non-default GAMEPLAY values become active and
resets it only at the next run using that run's active values. `Game` snapshots this onto
`RunState.unranked`; local results cannot save such runs. Preserve this guard when changing
scoring. When adding online leaderboards, skip submissions for unranked runs and enforce
eligibility in the authoritative server too; client flags are not proof of a fair score.
