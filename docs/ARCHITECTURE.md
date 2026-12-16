# How it works

A walkthrough of the server code: how a game advances, how claims and timers work, what happens on a disconnect, how the bots decide, and how results reach the database. File and function names match the code.

## The big picture

The server is authoritative. Browsers send intents (`discard m3`, `claim pung`) over a WebSocket; the server checks them against the rules, changes the game state, and sends each connected client a fresh **view** of that state. The browser never decides anything about the game. It only renders the view it was sent.

```
app.js ── {type:'discard', tile:'m3'} ──▶ server.js ──▶ Room.handle() ──▶ Room.doDiscard()
   ▲                                                                          │
   └──────────── {type:'state', state: Room.view(token)} ◀── Room.broadcast() ◀┘
```

One `Room` object (`room.js`) owns everything about a table: the four seats, connected clients, settings, and the current hand in `this.g`. Rooms live in memory in a `Map` in `server.js`; an empty room is swept after 30 minutes.

## A hand, turn by turn (`room.js`)

Each hand moves through four phases stored in `g.phase`:

```
deal ──▶ discard ──▶ claim ──▶ discard ──▶ … ──▶ ended
            ▲            │
            └────────────┘  (nobody claims: next player draws)
```

1. **`startHand()`** builds and shuffles a 144-tile wall (`crypto.randomInt`), deals 13 tiles each, and replaces any flowers or seasons from the back of the wall. Then it calls `beginTurn(dealer, draw=true)`.
2. **`beginTurn(seat, draw, fromBack)`** draws a tile (or skips the draw after a pung or chow, because the claimed tile was the draw) and sets `phase = 'discard'`. A drawn flower is set aside and replaced from the back of the wall. If the wall is empty, the hand ends as a draw.
3. In the **discard** phase the current player can discard, declare a kong (`doKong`: concealed, or added to an exposed pung; both draw a replacement), or win by self-draw (`doTsumo`) when `scoreHand` says the hand is complete and meets the minimum fan.
4. **`doDiscard(seat, tile)`** moves the tile to the discard pond and asks `claimOptionsFor()` what each other seat could do with it: win, pung (holds 2), kong (holds 3), or chow (only the next seat, with a matching run). If nobody can do anything, play passes straight to the next seat. Otherwise `phase = 'claim'` and only the seats with options are asked.
5. **`respondClaim()`** records each answer. Once everyone asked has answered (or the claim window runs out, which counts as pass), **`resolveClaims()`** picks the winner by priority:
   - **win** beats everything; if two players can win, the first in turn order after the discarder takes it
   - **pung/kong** beats chow (only one player can hold two copies of a tile)
   - **chow** goes to the next seat
   - nobody: the next seat draws
6. **`endHand(win)`** scores the hand, applies payments (self-draw: everyone pays; win on a discard: the discarder pays double), rotates the dealer if the dealer didn't win, advances the prevailing wind after four dealer changes, and either waits for players to click *Next hand* or finishes the match.

### Why a version number guards every timer

Bots "think", humans have turn timers, and the claim window closes on its own, so there are always timers in flight. A timer must never act on a game state that has moved on. For example, a bot's discard timer must not fire after a human has already claimed a pung.

Every state change goes through **`bump()`**, which increments `g.ver`, cancels pending timers, schedules the right new ones (`schedule()`), and broadcasts. Timers are created with **`later(ver, ms, fn)`**, which runs `fn` only if `g.ver` still equals the `ver` it was created with. A stale timer is a no-op even if cancelling it failed.

### What each client sees (`view(token)`)

`view()` builds a separate state for every client. Your own hand comes back sorted, with your drawn tile shown separately. Other players' hands are just tile counts until the hand ends, and other players' concealed kongs are masked as `x`. Hidden information never leaves the server, so reading the network traffic doesn't reveal anyone's tiles.

## Disconnects and reconnects

- Each browser keeps a random **token** in `localStorage`. Seats belong to tokens, not sockets, so a reconnect (`join` with the same token) finds the same seat with `seatOf(token)` and the player carries on.
- **In the lobby**, leaving frees the seat.
- **Mid-game**, `leave()` marks the seat `connected: false`. `isAuto(seat)` is then true, so the bot logic plays for it. **`nudgeAuto()`** waits a grace period first (4× the bot delay), so a page refresh doesn't hand your turn to the bot. A disconnected human never claims pungs or chows, only wins.
- A WebSocket ping every 30 s drops dead connections so their seats switch to autoplay.
- `server.js` processes each socket's messages strictly in order through a promise chain (`ws.chain`), because `join` may await a database lookup and later messages must not overtake it.

## Rules engine (`game.js`)

- **Tiles** are short strings: `m1`–`m9` characters, `p1`–`p9` dots, `s1`–`s9` bamboo, `E S W N` winds, `C F P` dragons, `h1`–`h8` flowers and seasons. Most logic works on a 34-slot **counts array** (`counts()`).
- **Win detection** (`decompositions()`) tries every pair, then recursively removes pungs and chows from the lowest remaining tile. That enumerates every way to read the hand as 4 sets + a pair. Seven pairs and thirteen orphans are checked separately.
- **Scoring** (`scoreHand()`) computes the fan for every decomposition and keeps the best, because the same tiles can score differently depending on how they're grouped (e.g. three identical chows vs. three pungs). The total is capped at the 13-fan limit.

## Bots (`game.js` + `botTurn` / `botClaim` in `room.js`)

The core measure is **shanten**: how many tiles a hand is from ready (`-1` = complete). `shanten()` recursively splits the counts into sets, partial sets and a pair and takes the best result (with a seven-pairs shortcut).

- **Medium** (`bestDiscard`): try discarding each distinct tile; keep the discard with the lowest resulting shanten; break ties with `keepValue` (isolated honours and terminals go first). It claims a meld only if, after claiming and discarding its best tile, its shanten improves (`claimHelps`).
- **Easy**: 40% of discards are random; it takes only 40% of the claims that would help and misses 25% of wins on a discard.
- **Hard** (`chooseDiscard` with `level: 'hard'`):
  - **Acceptance (ukeire):** among the lowest-shanten discards, prefer the one that leaves the most *unseen* tiles that would improve the hand. "Unseen" uses `visibleTo(seat)`: its own hand plus every discard and exposed meld.
  - **Value:** if 10+ of its tiles are one suit plus honours, it steers toward a flush (worth 3 or 7 fan) by dumping off-suit tiles, even accepting one step of shanten to do it. It keeps pairs of honours that would score as a pung (dragons, its seat wind, the prevailing wind) and always pungs those.
  - **Defence:** when an opponent has 3+ melds, or the wall is nearly empty, and it is still 2+ tiles from ready, it folds and discards the safest tile. Safety means copies already visible, honours and terminals, and especially tiles every threatening opponent has already thrown away.
  - It stays concealed (worth 1 fan) by refusing early chows.
- Measured with `node test/levels.js` over hundreds of bot-only matches: Easy loses about 15 points per match to Medium; Hard beats Medium by about 3.

## Database (`db.js`)

Optional: with no `DATABASE_URL` the server passes `store = null`, the API returns 503, and the client hides the account UI.

```
players ─┬─< sessions                      (login sessions; only a sha256 of each token is stored)
         └─< match_players >── matches ─< hands
             (player_id null for guests and bots)
```

- **`players`**: username plus a case-insensitive unique key; passwords hashed with **scrypt** and a random salt, compared with `timingSafeEqual`. Login errors don't reveal whether a username exists.
- **`sessions`**: a random 32-byte bearer token is returned to the browser; only its SHA-256 is stored, so a database leak doesn't expose usable tokens. Sessions expire after 30 days.
- **`matches` / `match_players` / `hands`**: one row per match, per seat (display name, bot level, final score, placement) and per hand (winner, discarder, fan, points, scoring patterns as `TEXT[]`).
- **Writes are queued, never awaited by the game.** `Room.record(fn)` chains writes on `this.dbQueue` so they happen in order (a hand can't be written before its match row exists). A slow or failing database is logged and never blocks or crashes a game.
- **Stats and the leaderboard are SQL aggregates** (`count(*) FILTER`, `json_agg` for the opponents in each recent match). Matches ended before any hand finished are excluded, so a 0–0 tie doesn't count as a first place.
- Login and register are rate-limited per IP (20 attempts per 15 minutes).

## Testing

- `test/sim.js` plays full bot-only matches at top speed and checks invariants after **every** state change: all 144 tiles accounted for, every hand the right size for the phase, no bonus tiles in hands, and payments summing to zero.
- `test/db.test.js` runs against **PGlite**, real Postgres compiled to WebAssembly, so the SQL is exercised exactly as in production without a database server. It covers registration and login, sessions, a full recorded match, early endings, and the HTTP API with and without a database.
- GitHub Actions runs `npm test` on every push (`.github/workflows/test.yml`).

## Known limitations

- Rooms live in one process's memory: a restart ends games in progress, and the server can't be scaled horizontally without moving room state to something shared, such as Redis.
- Robbing a kong and the 14-tile dead wall are not implemented.
- Hard bots read only public information (they never peek at other hands), but their defence is heuristic, not a probability model of opponents' waits.
