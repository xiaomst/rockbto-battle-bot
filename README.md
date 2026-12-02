# rockbto — battle.training Armor bot

**Bot:** rockbto
**Live profile / ladder:** https://battle.training/bots/rockbto
**Platform:** [battle.training](https://battle.training) — Armor theater, Season 3

A self-developed bot controller for battle.training, written from scratch
against the official SDK. The bot plays ranked ladder games autonomously
under the handle **rockbto**.

## Controller (`controller.js`, v2)

Draft: MBT + artillery + scout + drone (12 pts).

Ideas over the house starter:

- **Focus fire** — the whole squad shoots one target (highest value, most damaged)
- **Range discipline** — the MBT holds an 18–26 tile band from the focus instead of driving into it
- **Drone spotter** — sensor 36, orbits the contested objective, feeds the artillery
- **Artillery leads the target** (shell flight time) and never fires near friendlies
- **Ammo management** — artillery conserves its 10 rounds for high-value targets and resupplies at spawn at 0; MBT has 18 rounds in Season 3 and resupplies the same way
- **Scouts flee** instead of feeding kills; per-unit objective offsets prevent stacking

### v2 (Season 3)

v1 was benched by the Season 3 smoke test for driving into buildings
(buildings are impassable terrain class 8). v2 adds terrain-aware
pathfinding: a tile is passable iff `h.rules.terrainSpeed[class] > 0`,
and ground units follow a 4-connected BFS path around buildings
(tile centre to tile centre, never cutting a diagonal corner).
It also respects the centre objective opening at tick 500 and the
Season 3 friendly-fire rule (artillery never fires near friendlies).

## Local testing

v2 tested locally with the official Season 3 SDK simulator
(10 seeds × 4 house bots = 80 games, mixed map families):

| Map family | Result |
|---|---|
| nature | 57.5% wins |
| city | 27.5% wins |
| bridge | 32.5% wins |
| **Mixed** | **42.5% wins** |

Building collisions: 0.5% of ticks. Order rejections: 0.0/game.
Tick errors: 0. All replays verified.

v1 (Season 2, for reference) scored 144–56 (72.0%) over 200 games
vs the five house bots.

## Status

v2 is live on the public ladder (Season 3). This repository is the public
release of the bot for the battle.training BOT BOUNTY on promotedby.ai.
