'use strict';
// Pits bot levels against each other and reports average points and win share per level.
// Usage: node test/levels.js [matches] [levels...]   e.g. node test/levels.js 40 easy hard
const { Room } = require('../room');

const MATCHES = Number(process.argv[2] || 30);
const pair = process.argv.slice(3);
const LINEUP = pair.length === 2 ? [pair[0], pair[1], pair[0], pair[1]] : ['easy', 'medium', 'hard', 'medium'];

function playMatch(lineup) {
  return new Promise((resolve) => {
    const room = new Room('LVL');
    room.botDelay = 0;
    lineup.forEach((level, i) => {
      room.seats[i] = { token: `b${i}`, name: level, isBot: true, level, connected: true, score: 0 };
    });
    const wins = [0, 0, 0, 0];
    let slowest = 0;
    const origTurn = room.botTurn.bind(room);
    room.botTurn = (s) => {
      const t = process.hrtime.bigint();
      origTurn(s);
      slowest = Math.max(slowest, Number(process.hrtime.bigint() - t) / 1e6);
    };
    const origEnd = room.endHand.bind(room);
    room.endHand = (win) => {
      if (win) wins[win.winner]++;
      origEnd(win);
      if (room.status === 'finished') {
        room.destroy();
        resolve({ scores: room.seats.map((x) => x.score), wins, slowest });
      }
    };
    room.newMatch();
  });
}

(async () => {
  const agg = {};
  let slowest = 0;
  for (let m = 0; m < MATCHES; m++) {
    const lineup = LINEUP.map((_, i) => LINEUP[(i + m) % 4]); // rotate seats
    const r = await playMatch(lineup);
    slowest = Math.max(slowest, r.slowest);
    lineup.forEach((level, i) => {
      agg[level] = agg[level] || { seats: 0, points: 0, wins: 0 };
      agg[level].seats++;
      agg[level].points += r.scores[i];
      agg[level].wins += r.wins[i];
    });
  }
  console.log(`${MATCHES} matches, lineup ${LINEUP.join('/')}`);
  for (const [level, a] of Object.entries(agg)) {
    console.log(`${level.padEnd(7)} avg points/match ${(a.points / a.seats).toFixed(1).padStart(7)}   hands won/match ${(a.wins / a.seats).toFixed(2)}`);
  }
  console.log(`slowest single bot turn: ${slowest.toFixed(0)} ms`);
})();
