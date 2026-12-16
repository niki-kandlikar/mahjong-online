# Mahjong 麻將 — online

[![Tests](https://github.com/niki-kandlikar/mahjong-online/actions/workflows/test.yml/badge.svg)](https://github.com/niki-kandlikar/mahjong-online/actions/workflows/test.yml)

Four-player Hong Kong–style mahjong in the browser. Create a room, send the link to three friends, and fill any empty seats with Easy, Medium or Hard bots. Sign in to keep your match history and appear on the leaderboard.

**▶ Play it live: https://mahjong-online-lzd8.onrender.com/**
(free hosting: if nobody has played for a while, the first load takes up to a minute while the server wakes up)

![Gameplay: a hand from deal to win, with the scoring breakdown](docs/gameplay.gif)

## Features

- **Rooms and invite links.** 5-letter room codes; extra visitors join as spectators. The host can end a match early, start a rematch, or go back to the lobby.
- **Server-authoritative game.** All rules run on the server; each client is sent only its own hand.
- **Full Hong Kong rules.** Draw, discard, chow (from the player on your left only), pung, exposed, concealed and added kongs with replacement draws, flowers and seasons, win on a discard or self-draw, dealer rotation and prevailing-wind rounds. Claim priority is win > pung/kong > chow; when two players can win on the same tile, the next in turn order takes it.
- **Bots at three levels**, set per seat in the lobby:
  - **Easy** makes random discards about 40% of the time, often skips useful claims, and sometimes misses a win on a discard.
  - **Medium** discards whatever keeps it fewest tiles from a winning hand (shanten) and claims melds that bring it closer.
  - **Hard** also counts how many useful tiles are still unseen, chases bigger hands (flushes, dragon and wind pungs), stays concealed early, and throws safe tiles when an opponent looks close to winning.
  - Measured over bot-only matches: Easy loses about 15 points per match against Medium; Hard beats Medium by about 3 points per match (`test/levels.js`).
- **Accounts, match history and a leaderboard** stored in PostgreSQL (optional: the game runs without a database).
- **Disconnect handling.** A dropped player gets a few seconds' grace, then a bot plays their seat until they reconnect from the same browser.
- Turn timer, claim window and bot speed are room settings. Game log, chat, and a sound cue on your turn.

## Run it locally

```bash
npm install
npm start        # http://localhost:3000, no accounts
npm run dev      # same, with accounts stored in an embedded Postgres (PGlite) under .data/
npm test         # bot-simulation invariants + database and API tests
```

Anyone on the same Wi-Fi can join at `http://<your-computer's-IP>:3000`.

## Deploy

The server is one Node process (HTTP and WebSocket on one port). `render.yaml` deploys it to Render's free plan; any Node host works with `npm install` and `npm start`, and the `PORT` environment variable is respected.

To turn on accounts, set `DATABASE_URL` to a PostgreSQL connection string. Tables are created on startup. Without it, the game runs normally and the account features are hidden.

Rooms and games in progress live in memory, so a restart or redeploy ends them. Finished matches are already saved in the database.

## Architecture

```
browser (public/app.js)  ──WebSocket──▶  server.js ──▶ Room (room.js) ──▶ rules engine (game.js)
        │                                    │               │
        └──── fetch /api/* (accounts) ───────┘               └──▶ db.js ──▶ PostgreSQL
```

| File | What it does |
|---|---|
| `server.js` | Static files, the JSON API (`/api/register`, `/api/login`, `/api/me`, `/api/leaderboard`), WebSocket routing, login rate limiting |
| `room.js` | One room: seats, the turn-by-turn state machine, claim resolution, timers, bot turns, disconnects, per-player views |
| `game.js` | Tiles and wall, win detection, fan scoring, shanten, and the Easy/Medium/Hard bot strategies |
| `db.js` | PostgreSQL schema, password hashing (scrypt), sessions, match and hand recording, stats and leaderboard queries |
| `public/` | The browser client: plain HTML/CSS/JS, no build step |
| `test/` | `sim.js` (bot-only matches with invariant checks), `db.test.js` (accounts, recording and API against real Postgres via PGlite), `levels.js` (bot strength comparison) |

[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) walks through how a turn advances, how claims are resolved, how timers and disconnects work, how the bots decide, and the database design.

## Rules and scoring

| Pattern | Fan |
|---|---|
| Self-drawn, concealed hand, no bonus tiles, own flower/season (each), all chows, dragon pung (each), seat wind pung, prevailing wind pung, win on replacement tile, last tile/last discard | 1 |
| All four flowers / all four seasons | 2 |
| All pungs, half flush | 3 |
| Seven pairs | 4 |
| Small three dragons | 5 |
| Full flush | 7 |
| Great three dragons | 8 |
| All honours, small four winds | 10 |
| Thirteen orphans, great four winds (limit) | 13 |

Points by fan: 1, 2, 4, 8, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384 (13 fan is the limit).
Self-draw: each opponent pays that amount. Win on a discard: the discarder pays double.
The host can set a minimum fan to win (0, 1 or 3).

Not implemented: robbing a kong, and the 14-tile dead wall (play continues until the wall is empty).
