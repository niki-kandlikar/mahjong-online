'use strict';
// PostgreSQL persistence: player accounts, sessions, match history and a leaderboard.
//
// The game runs fine without a database. Set DATABASE_URL to turn these features on.
// Any client with a pg-style `query(text, params) -> { rows }` works, which lets the
// tests run against PGlite (Postgres compiled to WebAssembly) with no server.
const crypto = require('crypto');

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS players (
     id            SERIAL PRIMARY KEY,
     username      TEXT NOT NULL,
     username_key  TEXT NOT NULL UNIQUE,          -- lower-cased, for case-insensitive login
     password_hash TEXT NOT NULL,
     created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS sessions (
     token_hash TEXT PRIMARY KEY,                  -- sha256 of the bearer token; the token itself is never stored
     player_id  INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     expires_at TIMESTAMPTZ NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS sessions_player_idx ON sessions(player_id)`,
  `CREATE TABLE IF NOT EXISTS matches (
     id           SERIAL PRIMARY KEY,
     room_code    TEXT NOT NULL,
     rounds       SMALLINT NOT NULL,
     min_fan      SMALLINT NOT NULL,
     started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
     ended_at     TIMESTAMPTZ,                     -- null while in progress or if the server stopped mid-match
     ended_early  BOOLEAN NOT NULL DEFAULT false,
     hands_played INTEGER NOT NULL DEFAULT 0
   )`,
  `CREATE TABLE IF NOT EXISTS match_players (
     match_id     INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
     seat         SMALLINT NOT NULL CHECK (seat BETWEEN 0 AND 3),
     player_id    INTEGER REFERENCES players(id) ON DELETE SET NULL,   -- null for guests and bots
     display_name TEXT NOT NULL,
     bot_level    TEXT CHECK (bot_level IN ('easy', 'medium', 'hard')),
     final_score  INTEGER,
     placement    SMALLINT,
     PRIMARY KEY (match_id, seat)
   )`,
  `CREATE INDEX IF NOT EXISTS match_players_player_idx ON match_players(player_id)`,
  `CREATE TABLE IF NOT EXISTS hands (
     id             SERIAL PRIMARY KEY,
     match_id       INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
     hand_no        INTEGER NOT NULL,
     round_wind     SMALLINT NOT NULL,
     dealer_seat    SMALLINT NOT NULL,
     outcome        TEXT NOT NULL CHECK (outcome IN ('win', 'draw')),
     winner_seat    SMALLINT,
     discarder_seat SMALLINT,
     self_drawn     BOOLEAN,
     fan            SMALLINT,
     points         INTEGER,
     patterns       TEXT[] NOT NULL DEFAULT '{}',
     played_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
     UNIQUE (match_id, hand_no)
   )`,
];

const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const SESSION_DAYS = 30;

class AuthError extends Error {}

// scrypt runs on libuv's thread pool, so hashing never blocks game traffic.
const scrypt = (password, salt, len) =>
  new Promise((resolve, reject) => crypto.scrypt(password, salt, len, (err, key) => (err ? reject(err) : resolve(key))));

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 32);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

async function checkPassword(password, stored) {
  const [scheme, salt, hash] = String(stored).split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(password, Buffer.from(salt, 'base64'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

class Store {
  constructor(client) {
    this.client = client;
  }

  q(text, params) {
    return this.client.query(text, params);
  }

  async init() {
    for (const stmt of SCHEMA) await this.q(stmt);
    return this;
  }

  // ------------------------------------------------------------ accounts
  async register(username, password) {
    username = String(username || '').trim();
    password = String(password || '');
    if (!USERNAME_RE.test(username)) throw new AuthError('Usernames are 3–20 letters, numbers or underscores.');
    if (password.length < 8) throw new AuthError('Passwords need at least 8 characters.');
    if (password.length > 200) throw new AuthError('That password is too long.');
    const { rows } = await this.q(
      `INSERT INTO players (username, username_key, password_hash) VALUES ($1, $2, $3)
       ON CONFLICT (username_key) DO NOTHING RETURNING id, username`,
      [username, username.toLowerCase(), await hashPassword(password)],
    );
    if (!rows.length) throw new AuthError('That username is taken.');
    return { player: rows[0], token: await this.createSession(rows[0].id) };
  }

  async login(username, password) {
    const { rows } = await this.q('SELECT id, username, password_hash FROM players WHERE username_key = $1', [
      String(username || '').trim().toLowerCase(),
    ]);
    // Same error either way so the response doesn't reveal which usernames exist.
    if (!rows.length || !(await checkPassword(String(password || ''), rows[0].password_hash))) {
      throw new AuthError('Wrong username or password.');
    }
    const { id, username: name } = rows[0];
    return { player: { id, username: name }, token: await this.createSession(id) };
  }

  async createSession(playerId) {
    const token = crypto.randomBytes(32).toString('base64url');
    await this.q(
      `INSERT INTO sessions (token_hash, player_id, expires_at) VALUES ($1, $2, now() + interval '${SESSION_DAYS} days')`,
      [sha256(token), playerId],
    );
    return token;
  }

  async playerForToken(token) {
    if (!token || typeof token !== 'string' || token.length > 100) return null;
    const { rows } = await this.q(
      `SELECT p.id, p.username FROM sessions s JOIN players p ON p.id = s.player_id
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [sha256(token)],
    );
    return rows[0] || null;
  }

  async logout(token) {
    if (typeof token === 'string') await this.q('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
  }

  // ------------------------------------------------------------ match recording
  // seats: [{ playerId, name, botLevel }] in seat order
  async startMatch(roomCode, settings, seats) {
    const { rows } = await this.q(
      'INSERT INTO matches (room_code, rounds, min_fan) VALUES ($1, $2, $3) RETURNING id',
      [roomCode, settings.rounds, settings.minFan],
    );
    const id = rows[0].id;
    for (let seat = 0; seat < seats.length; seat++) {
      const x = seats[seat];
      await this.q(
        'INSERT INTO match_players (match_id, seat, player_id, display_name, bot_level) VALUES ($1, $2, $3, $4, $5)',
        [id, seat, x.playerId || null, x.name, x.botLevel || null],
      );
    }
    return id;
  }

  // h: { handNo, roundWind, dealer, outcome, winner, discarder, selfDrawn, fan, points, patterns }
  async recordHand(matchId, h) {
    await this.q(
      `INSERT INTO hands (match_id, hand_no, round_wind, dealer_seat, outcome, winner_seat, discarder_seat,
                          self_drawn, fan, points, patterns)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [matchId, h.handNo, h.roundWind, h.dealer, h.outcome, h.winner ?? null, h.discarder ?? null,
        h.selfDrawn ?? null, h.fan ?? null, h.points ?? null, h.patterns || []],
    );
    await this.q('UPDATE matches SET hands_played = hands_played + 1 WHERE id = $1', [matchId]);
  }

  // scores: final score per seat. Placement is 1 + number of seats with a strictly higher score.
  async finishMatch(matchId, scores, endedEarly) {
    await this.q('UPDATE matches SET ended_at = now(), ended_early = $2 WHERE id = $1', [matchId, !!endedEarly]);
    for (let seat = 0; seat < scores.length; seat++) {
      const placement = 1 + scores.filter((s) => s > scores[seat]).length;
      await this.q('UPDATE match_players SET final_score = $3, placement = $4 WHERE match_id = $1 AND seat = $2', [
        matchId, seat, scores[seat], placement,
      ]);
    }
  }

  // ------------------------------------------------------------ queries
  async playerStats(playerId) {
    const { rows } = await this.q(
      `SELECT count(*)::int AS matches,
              count(*) FILTER (WHERE mp.placement = 1)::int AS wins,
              coalesce(sum(mp.final_score), 0)::int AS total_points,
              coalesce(round(avg(mp.final_score), 1), 0)::float AS avg_points,
              (SELECT count(*)::int FROM hands h JOIN match_players me
                 ON me.match_id = h.match_id AND me.seat = h.winner_seat
               WHERE me.player_id = $1) AS hands_won,
              coalesce((SELECT max(h.fan) FROM hands h JOIN match_players me
                 ON me.match_id = h.match_id AND me.seat = h.winner_seat
               WHERE me.player_id = $1), 0)::int AS best_fan
       FROM match_players mp JOIN matches m ON m.id = mp.match_id
       WHERE mp.player_id = $1 AND m.ended_at IS NOT NULL AND m.hands_played > 0`,
      [playerId],
    );
    return rows[0];
  }

  async recentMatches(playerId, limit = 10) {
    const { rows } = await this.q(
      `SELECT m.id, m.room_code, m.ended_at, m.ended_early, m.hands_played,
              me.final_score AS score, me.placement,
              (SELECT json_agg(json_build_object('name', o.display_name, 'score', o.final_score,
                                                 'bot', o.bot_level, 'placement', o.placement) ORDER BY o.seat)
                 FROM match_players o WHERE o.match_id = m.id) AS players
       FROM match_players me JOIN matches m ON m.id = me.match_id
       WHERE me.player_id = $1 AND m.ended_at IS NOT NULL AND m.hands_played > 0
       ORDER BY m.ended_at DESC
       LIMIT $2`,
      [playerId, limit],
    );
    return rows;
  }

  async leaderboard(limit = 20) {
    const { rows } = await this.q(
      `SELECT p.username,
              count(*)::int AS matches,
              count(*) FILTER (WHERE mp.placement = 1)::int AS wins,
              sum(mp.final_score)::int AS total_points
       FROM match_players mp
       JOIN matches m ON m.id = mp.match_id AND m.ended_at IS NOT NULL AND m.hands_played > 0
       JOIN players p ON p.id = mp.player_id
       GROUP BY p.id, p.username
       ORDER BY wins DESC, total_points DESC, matches ASC, p.username
       LIMIT $1`,
      [limit],
    );
    return rows;
  }
}

// Connect to DATABASE_URL with node-postgres. Returns null when no database is configured.
async function connectFromEnv(url = process.env.DATABASE_URL) {
  if (!url && process.env.PGLITE_DIR) {
    // Local development: embedded Postgres stored in a folder, no server to install.
    const { PGlite } = require('@electric-sql/pglite');
    return new Store(new PGlite(process.env.PGLITE_DIR)).init();
  }
  if (!url) return null;
  const { Pool } = require('pg');
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
  const pool = new Pool({ connectionString: url, max: 5, ssl: local ? false : { rejectUnauthorized: false } });
  return new Store(pool).init();
}

module.exports = { Store, AuthError, connectFromEnv, hashPassword, checkPassword };
