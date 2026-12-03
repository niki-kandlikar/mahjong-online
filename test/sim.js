'use strict';
// Plays full bot-only matches at top speed and checks invariants after every state change.
const assert = require('assert');
const { Room } = require('../room');

const MATCHES = Number(process.argv[2] || 20);

function playMatch() {
  return new Promise((resolve, reject) => {
    const room = new Room('TEST');
    room.botDelay = 0;
    room.settings.rounds = 1;
    for (let i = 0; i < 4; i++) room.seats[i] = { token: `b${i}`, name: `B${i}`, isBot: true, connected: true, score: 0 };
    const stats = { hands: 0, wins: 0, selfDraws: 0, draws: 0, maxFan: 0, fanNames: {} };
    const origBroadcast = room.broadcast.bind(room);
    room.broadcast = () => {
      try {
        const g = room.g;
        if (g) {
          let total = g.wall.length;
          for (let s = 0; s < 4; s++) {
            total += g.hands[s].length + g.flowers[s].length + g.discards[s].length;
            total += g.melds[s].reduce((a, m) => a + m.tiles.length, 0);
            assert(!g.hands[s].some((t) => t[0] === 'h'), 'bonus tile in hand');
            const expect = 13 - 3 * g.melds[s].length + (g.phase === 'discard' && g.turn === s ? 1 : 0);
            if (g.phase !== 'ended' && g.phase !== 'deal') {
              assert.strictEqual(g.hands[s].length, expect, `seat ${s} has ${g.hands[s].length} tiles, expected ${expect} (${g.phase})`);
            }
          }
          assert.strictEqual(total, 144, `tile count ${total}`);
          room.view('b0'); // views must not throw
        }
        origBroadcast();
      } catch (e) {
        room.destroy();
        reject(e);
      }
    };
    const origEnd = room.endHand.bind(room);
    room.endHand = (win) => {
      stats.hands++;
      if (!win) stats.draws++;
      else {
        stats.wins++;
        if (win.selfDraw) stats.selfDraws++;
      }
      origEnd(win);
      const r = room.g.result;
      if (r.type === 'win') {
        stats.maxFan = Math.max(stats.maxFan, r.fan);
        for (const it of r.items) stats.fanNames[it.name] = (stats.fanNames[it.name] || 0) + 1;
        assert.strictEqual(r.pay.reduce((a, b) => a + b, 0), 0, 'payments not zero-sum');
      }
      if (room.status === 'finished') {
        room.destroy();
        resolve({ stats, scores: room.seats.map((s) => s.score) });
      }
    };
    room.newMatch();
  });
}

(async () => {
  const agg = { hands: 0, wins: 0, selfDraws: 0, draws: 0, maxFan: 0, fanNames: {} };
  const t0 = Date.now();
  for (let i = 0; i < MATCHES; i++) {
    const { stats } = await playMatch();
    for (const k of ['hands', 'wins', 'selfDraws', 'draws']) agg[k] += stats[k];
    agg.maxFan = Math.max(agg.maxFan, stats.maxFan);
    for (const [k, v] of Object.entries(stats.fanNames)) agg.fanNames[k] = (agg.fanNames[k] || 0) + v;
  }
  console.log(`${MATCHES} matches, ${agg.hands} hands in ${Date.now() - t0} ms`);
  console.log(`wins ${agg.wins} (self-drawn ${agg.selfDraws}), draws ${agg.draws}, max fan ${agg.maxFan}`);
  console.log('fan patterns seen:', agg.fanNames);
  console.log('OK');
})().catch((e) => {
  console.error('FAILED:', e);
  process.exit(1);
});
