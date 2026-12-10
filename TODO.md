# MagSwoop improvements — December 2026

- [x] Longer, gentler Sky Patrol: a six-minute default game with quieter crowd intervals, slower cruise, more forgiving nest defence and longer combo windows. Keep the original 2:30 Arcade and premium Endless challenge available without mixing new casual scores into their leaderboards.
- [x] Free Flight: untimed exploration without egg loss, optional swooping, and a clear finish-flight action.
- [x] New activities: follow eight-ring flight trails, gather three nest supplies and return them to the nest to restore an egg. Add an explicit rest/launch control, route guidance and a small radar.
- [x] Field journal: persist flight time, scares, songs, trail rings and nest deliveries with milestone badges, independent of purchases and login.
- [x] Graphics: richer Australian park and beach scenery, improved magpie detail, natural morning-to-afternoon light, soft animated atmosphere and mobile-friendly detail levels.
- [x] Preserve the existing guest purchase/restore flow, Stripe live/test handling, paid skins and Season+ beach/Endless entitlements; preserve home-screen/offline play.

## Evidence

TypeScript checking and all 74 automated tests pass. Production builds pass at 1.09 MB compressed transfer (0.21 MB JavaScript, 0.08 MB fonts). A fresh source checkout builds successfully; all three registered images also restore from their locked Storage addresses into a candidate with no image copies, and its build passes. The actual managed Preview boots, starts Sky Patrol and displays its radar without page errors.

The browser playthrough passes flight/swoop/song/switch, six-minute default, repeated eight-hoop trail, three supplies, automatic rest-to-nest delivery and egg repair, journal recording, gamepad-menu edge cleanup, bounded nine-second combo meter, untimed Free Flight and its immediate Finish Flight action, premium beach/Endless, offline relaunch and installation prompt. Desktop, landscape phone, short landscape and portrait UI/radar/journal were inspected; scene, time-of-day and quality changes produced no browser errors.

The read-only integration review's confirmed defects were corrected: journal cloud payload, resting deliveries, preserving bonus eggs during repair, stale controller menu actions, old results callbacks, obsolete threat bookkeeping and casual combo normalization. Real cloud journal round trips and live Stripe transactions were deliberately not executed. Purchase-state browser requests were isolated from the shared production database; no test purchases or database mutations were performed.
