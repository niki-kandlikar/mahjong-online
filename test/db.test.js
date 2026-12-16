'use strict';
// Accounts, match recording and the HTTP API, against real Postgres (PGlite) with no server needed.
const test = require('node:test');
const assert = require('node:assert');
const { PGlite } = require('@electric-sql/pglite');
const { Store } = require('../db');
const { Room } = require('../room');
const { createServer } = require('../server');

async function freshStore() {
  return new Store(new PGlite()).init();
}

test('register, login and sessions', async () => {
  const store = await freshStore();
  const { player, token } = await store.register('Niki_K', 'correct horse');
  assert.strictEqual(player.username, 'Niki_K');
  assert.deepStrictEqual(await store.playerForToken(token), { id: player.id, username: 'Niki_K' });

  await assert.rejects(store.register('niki_k', 'another password'), /taken/, 'usernames are case-insensitive');
  await assert.rejects(store.register('ab', 'long enough'), /3–20/);
  await assert.rejects(store.register('validname', 'short'), /8 characters/);
  await assert.rejects(store.login('Niki_K', 'wrong password'), /Wrong username or password/);
  await assert.rejects(store.login('nobody', 'whatever1'), /Wrong username or password/);

  const again = await store.login('NIKI_k', 'correct horse');
  assert.strictEqual(again.player.id, player.id);
  assert.notStrictEqual(again.token, token, 'each login gets its own session');

  const { rows } = await store.q('SELECT password_hash FROM players');
  assert.match(rows[0].password_hash, /^scrypt\$/);
  assert(!rows[0].password_hash.includes('correct horse'));

  await store.logout(token);
  assert.strictEqual(await store.playerForToken(token), null);
  assert(await store.playerForToken(again.token), 'logging out one session keeps the other');
  assert.strictEqual(await store.playerForToken('not-a-real-token'), null);
});

function playRecordedMatch(store, playerId) {
  return new Promise((resolve) => {
    const room = new Room('DBTST');
    room.db = store;
    room.botDelay = 0;
    // Seat 0 is a signed-in player who is offline, so autoplay acts for them.
    room.seats[0] = { token: 'human', name: 'Niki_K', isBot: false, connected: false, score: 0, playerId };
    for (let i = 1; i < 4; i++) room.seats[i] = { token: `b${i}`, name: `Bot ${i}`, isBot: true, level: ['easy', 'medium', 'hard'][i - 1], connected: true, score: 0 };
    const orig = room.finishMatch.bind(room);
    room.finishMatch = (early) => {
      orig(early);
      room.dbQueue.then(() => {
        room.destroy();
        resolve(room);
      });
    };
    room.newMatch();
  });
}

test('a finished match is recorded with every hand and final placements', async () => {
  const store = await freshStore();
  const { player } = await store.register('Niki_K', 'correct horse');
  const room = await playRecordedMatch(store, player.id);

  const { rows: matches } = await store.q('SELECT * FROM matches');
  assert.strictEqual(matches.length, 1);
  const m = matches[0];
  assert.strictEqual(m.room_code, 'DBTST');
  assert(m.ended_at, 'match has an end time');
  assert.strictEqual(m.ended_early, false);
  assert.strictEqual(m.hands_played, room.match.handNo);

  const { rows: hands } = await store.q('SELECT * FROM hands WHERE match_id = $1 ORDER BY hand_no', [m.id]);
  assert.deepStrictEqual(hands.map((h) => h.hand_no), Array.from({ length: room.match.handNo }, (_, i) => i + 1));
  for (const h of hands.filter((x) => x.outcome === 'win')) {
    assert(h.points > 0, 'the winner gains points');
    assert.strictEqual(h.patterns.length > 0, h.fan > 0, 'a 0-fan win (allowed with no minimum) has no patterns');
  }

  const { rows: seats } = await store.q('SELECT * FROM match_players WHERE match_id = $1 ORDER BY seat', [m.id]);
  assert.deepStrictEqual(seats.map((x) => x.final_score), room.seats.map((x) => x.score));
  assert.deepStrictEqual(seats.map((x) => x.bot_level), [null, 'easy', 'medium', 'hard']);
  assert.strictEqual(seats[0].player_id, player.id);
  const best = Math.max(...room.seats.map((x) => x.score));
  for (const x of seats) assert.strictEqual(x.placement === 1, x.final_score === best);

  const stats = await store.playerStats(player.id);
  assert.strictEqual(stats.matches, 1);
  assert.strictEqual(stats.total_points, room.seats[0].score);
  assert.strictEqual(stats.hands_won, hands.filter((h) => h.winner_seat === 0).length);

  const recent = await store.recentMatches(player.id);
  assert.strictEqual(recent.length, 1);
  assert.strictEqual(recent[0].players.length, 4);

  const board = await store.leaderboard();
  assert.deepStrictEqual(board.map((r) => r.username), ['Niki_K'], 'only signed-in players are ranked');
});

test('ending a match early is recorded as ended early', async () => {
  const store = await freshStore();
  const room = new Room('EARLY');
  room.db = store;
  room.botDelay = 60000; // bots never get to move; the host ends the match straight away
  for (let i = 0; i < 4; i++) room.seats[i] = { token: `b${i}`, name: `Bot ${i}`, isBot: true, level: 'medium', connected: true, score: 0 };
  room.newMatch();
  room.endMatch('Host');
  await room.dbQueue;
  room.destroy();
  const { rows } = await store.q('SELECT ended_early, hands_played, ended_at FROM matches');
  assert.strictEqual(rows[0].ended_early, true);
  assert.strictEqual(rows[0].hands_played, 0);
  assert(rows[0].ended_at);
});

test('a match ended before any hand finished does not count toward stats', async () => {
  const store = await freshStore();
  const { player } = await store.register('Quitter', 'password123');
  const room = new Room('ZERO1');
  room.db = store;
  room.botDelay = 60000;
  room.seats[0] = { token: 'h', name: 'Quitter', isBot: false, connected: true, score: 0, playerId: player.id };
  for (let i = 1; i < 4; i++) room.seats[i] = { token: `b${i}`, name: `Bot ${i}`, isBot: true, level: 'easy', connected: true, score: 0 };
  room.newMatch();
  room.endMatch('Quitter');
  await room.dbQueue;
  room.destroy();
  assert.strictEqual((await store.playerStats(player.id)).wins, 0, 'a 0–0 tie is not a first place');
  assert.strictEqual((await store.recentMatches(player.id)).length, 0);
  assert.strictEqual((await store.leaderboard()).length, 0);
});

test('HTTP API: register, me, login errors, leaderboard', async () => {
  const store = await freshStore();
  const { server } = createServer({ store });
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const post = (p, body, token) =>
    fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  try {
    assert.deepStrictEqual(await (await fetch(`${base}/api/health`)).json(), { ok: true, accounts: true, rooms: 0 });

    const reg = await post('/api/register', { username: 'Goonkita', password: 'mahjong4ever' });
    assert.strictEqual(reg.status, 200);
    const { token } = await reg.json();

    const me = await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${token}` } });
    assert.strictEqual(me.status, 200);
    const body = await me.json();
    assert.strictEqual(body.player.username, 'Goonkita');
    assert.strictEqual(body.stats.matches, 0);

    assert.strictEqual((await fetch(`${base}/api/me`)).status, 401);
    const bad = await post('/api/login', { username: 'Goonkita', password: 'nope-nope' });
    assert.strictEqual(bad.status, 400);
    assert.match((await bad.json()).error, /Wrong username or password/);
    assert.strictEqual((await post('/api/register', { username: 'Goonkita', password: 'mahjong4ever' })).status, 400);

    assert.strictEqual((await fetch(`${base}/api/leaderboard`)).status, 200);
    assert.strictEqual((await post('/api/logout', {}, token)).status, 200);
    assert.strictEqual((await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${token}` } })).status, 401);
  } finally {
    server.close();
  }
});

test('without a database the API says accounts are off and the game still serves', async () => {
  const { server } = createServer({ store: null });
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  try {
    assert.strictEqual((await (await fetch(`${base}/api/health`)).json()).accounts, false);
    assert.strictEqual((await fetch(`${base}/api/leaderboard`)).status, 503);
    assert.strictEqual((await fetch(`${base}/`)).status, 200);
  } finally {
    server.close();
  }
});
