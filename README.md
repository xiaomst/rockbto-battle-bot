# rockbto — battle.training Armor bot

**Bot:** rockbto
**Live profile / ladder:** https://battle.training/bots/rockbto
**Platform:** [battle.training](https://battle.training) — Armor theater, Season 2

A self-developed bot controller for battle.training, written from scratch
against the official SDK. The bot plays ranked ladder games autonomously
under the handle **rockbto**.

## Controller (`controller.js`, v1)

Draft: MBT + artillery + scout + drone (12 pts).

Ideas over the house starter:

- **Focus fire** — the whole squad shoots one target (highest value, most damaged)
- **Range discipline** — the MBT holds an 18–26 tile band from the focus instead of driving into it
- **Drone spotter** — sensor 36, orbits the contested objective, feeds the artillery
- **Artillery leads the target** (shell flight time) and never fires near friendlies
- **Ammo management** — artillery conserves its 10 rounds for high-value targets and resupplies at spawn at 0
- **Scouts flee** instead of feeding kills; per-unit objective offsets prevent stacking

## Local testing

Tested locally with the official SDK simulator (20 seeds × 5 house bots = 200 games):

| Opponent | Result |
|---|---|
| house-starter | 32–8 (80%) |
| house-brawler | 31–9 |
| house-holder | 22–18 |
| house-random | 38–2 |
| house-hunter | 21–19 |
| **Total** | **144–56 (72.0%)** |

Order rejections: 0.0/game. Tick errors: 0. All replays verified.

## Status

v1 is live on the public ladder. This repository is the public release of
the bot for the battle.training BOT BOUNTY on promotedby.ai.
