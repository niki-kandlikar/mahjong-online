# Mahjong 麻將 — online

Four-player Hong Kong–style mahjong you play in the browser. Create a room, share the link, and fill empty seats with bots.

## Run it

```bash
npm install
npm start          # http://localhost:3000
```

Anyone on the same Wi-Fi can join at `http://<your-computer's-IP>:3000`.

## Play with friends over the internet

The server is a single Node process (HTTP + WebSocket on one port, no database), so any Node host works:

- **Render / Railway / Fly.io**: point it at this folder. Build command `npm install`, start command `npm start`. The `PORT` env var is respected.
- **Quick tunnel from your laptop**: `npx cloudflared tunnel --url http://localhost:3000` gives you a public https link to send around.

Rooms are kept in memory, so restarting the server ends any games in progress.

## Features

- Rooms with 5-letter codes and invite links. Extra visitors join as spectators.
- Bots to fill seats, each set to Easy, Medium or Hard in the lobby:
  - **Easy** makes random discards about 40% of the time, often skips useful claims, and sometimes misses a win on a discard.
  - **Medium** discards whatever keeps it fewest tiles from a winning hand (shanten) and claims melds that bring it closer.
  - **Hard** also counts how many useful tiles are still unseen, chases bigger hands (flushes, dragon and wind pungs), stays concealed early, and plays safe tiles when an opponent looks close to winning.
  - Bot speed is a room setting: Quick (about 1 s per move), Relaxed (1.5 s, default) or Slow (2.5 s).
- Server-authoritative game: clients only see their own hand.
- Full turn flow: draw, discard, chow (from the player on your left only), pung, exposed, concealed and added kongs with replacement draws, win on discard or self-draw. Claim priority: win > pung/kong > chow, and when two players can win, the next in turn order takes it.
- Flowers and seasons are set aside automatically and replaced.
- Turn timer and claim window. Disconnected players are auto-played and get their seat back on reconnect (same browser).
- Dealer rotation and prevailing-wind rounds; the match can be East only, East+South, or all four winds.
- Game log, chat, sound cue on your turn.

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

## Code

- `server.js`: static file server and WebSocket routing
- `room.js`: rooms, seats, the game state machine, timers, bot turns, per-player views
- `game.js`: tiles, wall, win detection, fan scoring, bot heuristics
- `public/`: the browser client (plain HTML/CSS/JS, no build step)
- `test/sim.js`: runs bot-only matches and checks invariants (`npm test`)
- `test/levels.js`: pits bot levels against each other, e.g. `node test/levels.js 100 medium hard`
