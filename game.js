'use strict';
// Rules engine: tiles, wall, win detection, Hong Kong style fan scoring, and bot heuristics.
//
// Tile codes:  m1-m9 characters (萬), p1-p9 dots (筒), s1-s9 bamboo (索),
//              E S W N winds, C red dragon (中), F green dragon (發), P white dragon (白),
//              h1-h4 flowers (梅蘭菊竹), h5-h8 seasons (春夏秋冬).
const crypto = require('crypto');

const HONORS = ['E', 'S', 'W', 'N', 'C', 'F', 'P'];
const KINDS = [];
for (const s of ['m', 'p', 's']) for (let n = 1; n <= 9; n++) KINDS.push(s + n);
KINDS.push(...HONORS);
const IDX = Object.fromEntries(KINDS.map((t, i) => [t, i]));
const BONUS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7', 'h8'];
const ORPHANS = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];
const MAX_FAN = 13;
// Points paid per fan (index = fan, capped at the 13-fan limit).
const FAN_POINTS = [1, 2, 4, 8, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384];

const isBonus = (t) => typeof t === 'string' && t[0] === 'h';
const isTile = (t) => typeof t === 'string' && (IDX[t] !== undefined || BONUS.includes(t));
const order = (t) => (isBonus(t) ? 100 + Number(t[1]) : IDX[t]);
const sortTiles = (ts) => ts.slice().sort((a, b) => order(a) - order(b));

function buildWall() {
  const wall = [];
  for (const t of KINDS) for (let k = 0; k < 4; k++) wall.push(t);
  wall.push(...BONUS);
  for (let i = wall.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [wall[i], wall[j]] = [wall[j], wall[i]];
  }
  return wall;
}

function counts(tiles) {
  const c = new Array(34).fill(0);
  for (const t of tiles) if (!isBonus(t)) c[IDX[t]]++;
  return c;
}

function hasTiles(hand, tiles) {
  const c = counts(hand);
  for (const t of tiles) if (IDX[t] === undefined || --c[IDX[t]] < 0) return false;
  return true;
}

function removeTiles(hand, tiles) {
  for (const t of tiles) hand.splice(hand.indexOf(t), 1);
}

function chowOptions(hand, tile) {
  const i = IDX[tile];
  if (i === undefined || i >= 27) return [];
  const n = i % 9;
  const base = i - n;
  const c = counts(hand);
  const out = [];
  for (const [a, b] of [[-2, -1], [-1, 1], [1, 2]]) {
    const x = n + a;
    const y = n + b;
    if (x < 0 || y > 8) continue;
    if (c[base + x] > 0 && c[base + y] > 0) out.push(sortTiles([KINDS[base + x], KINDS[base + y], tile]));
  }
  return out;
}

// Every way to split the concealed counts into one pair plus sets (chows/pungs).
function decompositions(c) {
  const out = [];
  const sets = [];
  function rec(i, pair) {
    while (i < 34 && c[i] === 0) i++;
    if (i === 34) {
      out.push({ pair, sets: sets.slice() });
      return;
    }
    if (c[i] >= 3) {
      c[i] -= 3;
      sets.push({ type: 'pung', i });
      rec(i, pair);
      sets.pop();
      c[i] += 3;
    }
    if (i < 27 && i % 9 <= 6 && c[i + 1] > 0 && c[i + 2] > 0) {
      c[i]--; c[i + 1]--; c[i + 2]--;
      sets.push({ type: 'chow', i });
      rec(i, pair);
      sets.pop();
      c[i]++; c[i + 1]++; c[i + 2]++;
    }
  }
  for (let p = 0; p < 34; p++) {
    if (c[p] >= 2) {
      c[p] -= 2;
      rec(0, p);
      c[p] += 2;
    }
  }
  return out;
}

function isThirteenOrphans(c) {
  let total = 0;
  for (let i = 0; i < 34; i++) {
    if (ORPHANS.includes(i)) {
      if (c[i] < 1) return false;
    } else if (c[i]) return false;
    total += c[i];
  }
  return total === 14;
}

function isSevenPairs(c) {
  let pairs = 0;
  for (const v of c) {
    if (v % 2) return false;
    pairs += v / 2;
  }
  return pairs === 7;
}

/**
 * Score a complete hand. Returns null if it is not a winning hand.
 * p = { concealed, melds, flowers, seatWind (0-3), roundWind (0-3), selfDraw, replacement, lastTile }
 */
function scoreHand(p) {
  const c = counts(p.concealed);
  const n = c.reduce((a, b) => a + b, 0);
  if (n % 3 !== 2 || n + 3 * p.melds.length !== 14) return null;

  const exposed = p.melds.some((m) => !m.concealed);
  const common = [];
  if (p.selfDraw) common.push(['Self-drawn 自摸', 1]);
  if (!exposed) common.push(['Concealed hand 門前清', 1]);
  if (!p.flowers.length) common.push(['No bonus tiles 無花', 1]);
  for (const f of p.flowers) {
    const k = Number(f[1]);
    if (k === p.seatWind + 1 || k === p.seatWind + 5) common.push(['Own flower/season 正花', 1]);
  }
  const fl = new Set(p.flowers);
  if (['h1', 'h2', 'h3', 'h4'].every((f) => fl.has(f))) common.push(['All four flowers 一台花', 2]);
  if (['h5', 'h6', 'h7', 'h8'].every((f) => fl.has(f))) common.push(['All four seasons 一台季', 2]);
  if (p.selfDraw && p.replacement) common.push(['Win on replacement tile 槓上開花', 1]);
  if (p.lastTile) common.push([p.selfDraw ? 'Last tile of the wall 海底撈月' : 'Last discard 河底撈魚', 1]);

  const kinds = [];
  c.forEach((v, i) => v && kinds.push(i));
  for (const m of p.melds) kinds.push(IDX[m.tiles[0]]);
  const suits = new Set(kinds.filter((i) => i < 27).map((i) => Math.floor(i / 9)));
  const honors = kinds.some((i) => i >= 27);
  const suitItems = [];
  if (suits.size === 0) suitItems.push(['All honours 字一色', 10]);
  else if (suits.size === 1 && !honors) suitItems.push(['Full flush 清一色', 7]);
  else if (suits.size === 1) suitItems.push(['Half flush 混一色', 3]);

  const cands = [];
  if (!p.melds.length && isThirteenOrphans(c)) cands.push([['Thirteen orphans 十三么', MAX_FAN]]);
  if (!p.melds.length && isSevenPairs(c)) cands.push([['Seven pairs 七對子', 4], ...suitItems, ...common]);

  const meldSets = p.melds.map((m) => ({ type: m.type === 'chow' ? 'chow' : 'pung', i: IDX[sortTiles(m.tiles)[0]] }));
  for (const d of decompositions(c)) {
    const sets = d.sets.concat(meldSets);
    const items = [...common, ...suitItems];
    const pungs = sets.filter((s) => s.type === 'pung').map((s) => s.i);
    if (!sets.some((s) => s.type === 'chow')) items.push(['All pungs 對對糊', 3]);
    if (!pungs.length) items.push(['All chows 平糊', 1]);

    const dragons = pungs.filter((i) => i >= 31).length;
    if (dragons === 3) items.push(['Great three dragons 大三元', 8]);
    else if (dragons === 2 && d.pair >= 31) items.push(['Small three dragons 小三元', 5]);
    else for (let k = 0; k < dragons; k++) items.push(['Dragon pung 三元牌', 1]);

    const winds = pungs.filter((i) => i >= 27 && i <= 30);
    const pairWind = d.pair >= 27 && d.pair <= 30;
    if (winds.length === 4) items.push(['Great four winds 大四喜', MAX_FAN]);
    else if (winds.length === 3 && pairWind) items.push(['Small four winds 小四喜', 10]);
    else {
      if (winds.includes(27 + p.seatWind)) items.push(['Seat wind pung 門風', 1]);
      if (winds.includes(27 + p.roundWind)) items.push(['Prevailing wind pung 圈風', 1]);
    }
    cands.push(items);
  }
  if (!cands.length) return null;

  const total = (it) => it.reduce((a, [, f]) => a + f, 0);
  const best = cands.reduce((a, b) => (total(b) > total(a) ? b : a));
  const raw = total(best);
  return {
    fan: Math.min(raw, MAX_FAN),
    limit: raw >= MAX_FAN,
    items: best.map(([name, fan]) => ({ name, fan })),
  };
}

// ---------------------------------------------------------------- bots

// Shanten: number of tiles away from ready (-1 = complete).
function shanten(c, meldCount) {
  let best = 8;
  const need = 4 - meldCount;
  function rec(i, sets, partials, pair) {
    while (i < 34 && c[i] === 0) i++;
    if (i >= 34) {
      const p = Math.min(partials, need - sets);
      const s = 8 - 2 * (sets + meldCount) - p - pair;
      if (s < best) best = s;
      return;
    }
    const suited = i < 27;
    const n = i % 9;
    if (c[i] >= 3) {
      c[i] -= 3;
      rec(i, sets + 1, partials, pair);
      c[i] += 3;
    }
    if (suited && n <= 6 && c[i + 1] && c[i + 2]) {
      c[i]--; c[i + 1]--; c[i + 2]--;
      rec(i, sets + 1, partials, pair);
      c[i]++; c[i + 1]++; c[i + 2]++;
    }
    if (c[i] >= 2) {
      c[i] -= 2;
      if (!pair) rec(i, sets, partials, 1);
      rec(i, sets, partials + 1, pair);
      c[i] += 2;
    }
    if (suited && n <= 7 && c[i + 1]) {
      c[i]--; c[i + 1]--;
      rec(i, sets, partials + 1, pair);
      c[i]++; c[i + 1]++;
    }
    if (suited && n <= 6 && c[i + 2]) {
      c[i]--; c[i + 2]--;
      rec(i, sets, partials + 1, pair);
      c[i]++; c[i + 2]++;
    }
    c[i]--;
    rec(i, sets, partials, pair);
    c[i]++;
  }
  rec(0, 0, 0, 0);
  if (meldCount === 0) {
    let pairs = 0;
    let kinds = 0;
    for (const v of c) {
      if (v >= 2) pairs++;
      if (v >= 1) kinds++;
    }
    best = Math.min(best, 6 - pairs + Math.max(0, 7 - kinds));
  }
  return best;
}

// How much a tile is worth keeping (higher = keep).
function keepValue(c, i) {
  let v = (c[i] - 1) * 3;
  if (i >= 27) return v + (i >= 31 ? 0.4 : 0);
  const n = i % 9;
  const base = i - n;
  for (const d of [-2, -1, 1, 2]) {
    const j = n + d;
    if (j >= 0 && j <= 8) v += c[base + j] * (Math.abs(d) === 1 ? 2 : 1);
  }
  if (n === 0 || n === 8) v -= 0.3;
  return v + 0.5;
}

function bestDiscard(hand, meldCount) {
  const c = counts(hand);
  let best = null;
  for (let i = 0; i < 34; i++) {
    if (!c[i]) continue;
    c[i]--;
    const s = shanten(c, meldCount);
    c[i]++;
    const v = keepValue(c, i) + Math.random() * 0.2;
    if (!best || s < best.s || (s === best.s && v < best.v)) best = { s, v, tile: KINDS[i] };
  }
  return best;
}

// Would claiming (removing `used` tiles from hand into a meld) get the bot closer to winning?
function claimHelps(hand, meldCount, used, isKong) {
  const now = shanten(counts(hand), meldCount);
  const after = hand.slice();
  removeTiles(after, used);
  if (isKong) return shanten(counts(after), meldCount + 1) <= now;
  const d = bestDiscard(after, meldCount + 1);
  return d && d.s < now;
}

// ---------------------------------------------------------------- bot levels
const BOT_LEVELS = ['easy', 'medium', 'hard'];

// Number of tiles that would lower shanten if drawn, weighted by how many copies are still unseen.
function ukeire(c, meldCount, base, visible) {
  let total = 0;
  for (let j = 0; j < 34; j++) {
    const left = 4 - visible[j];
    if (left <= 0) continue;
    let near = c[j] > 0;
    if (!near && j < 27) {
      const n = j % 9;
      for (let d = -2; d <= 2 && !near; d++) if (d && n + d >= 0 && n + d <= 8 && c[j + d] > 0) near = true;
    }
    if (!near) continue;
    c[j]++;
    if (shanten(c, meldCount) < base) total += left;
    c[j]--;
  }
  return total;
}

// How unlikely a tile is to hand an opponent the win (higher = safer).
function safety(i, ctx) {
  let v = ctx.visible[i];
  if (i >= 27) v += 1;
  else if (i % 9 === 0 || i % 9 === 8) v += 0.5;
  // Tiles every threatening opponent has already thrown away are the safest.
  if (ctx.threatDiscards && ctx.threatDiscards.length && ctx.threatDiscards.every((set) => set.has(i))) v += 4;
  return v;
}

// Suit (0-2) worth chasing a flush in, or -1. Counts hand + melds; honours fit any flush.
function flushSuit(c, melds) {
  const per = [0, 0, 0];
  let honors = 0;
  for (let i = 0; i < 34; i++) {
    if (i < 27) per[Math.floor(i / 9)] += c[i];
    else honors += c[i];
  }
  for (const m of melds || []) {
    const i = IDX[m.tiles[0]];
    if (i < 27) per[Math.floor(i / 9)] += 3;
    else honors += 3;
  }
  // A suit meld elsewhere rules out a flush.
  const meldSuits = new Set((melds || []).map((m) => IDX[m.tiles[0]]).filter((i) => i < 27).map((i) => Math.floor(i / 9)));
  if (meldSuits.size > 1) return -1;
  const best = per.indexOf(Math.max(...per));
  if (meldSuits.size === 1 && !meldSuits.has(best)) return -1;
  return per[best] + honors >= 10 ? best : -1;
}

/**
 * Pick a discard for a bot.
 * ctx = { level, visible (counts of every tile this bot can see), defend (an opponent looks close),
 *         threatDiscards (Sets of tile indices discarded by each threatening opponent),
 *         melds, valueHonors (indices of honours that score as a pung: dragons, seat & round wind) }
 */
function chooseDiscard(hand, meldCount, ctx) {
  const level = ctx.level || 'medium';
  if (level === 'easy' && Math.random() < 0.4) return hand[Math.floor(Math.random() * hand.length)];
  if (level !== 'hard') return bestDiscard(hand, meldCount).tile;

  const c = counts(hand);
  const cands = [];
  for (let i = 0; i < 34; i++) {
    if (!c[i]) continue;
    c[i]--;
    cands.push({ i, s: shanten(c, meldCount) });
    c[i]++;
  }
  const minS = Math.min(...cands.map((x) => x.s));
  // Far from winning while someone else is close: fold and throw the safest tiles.
  if (ctx.defend && minS >= 2) {
    cands.sort((a, b) => safety(b.i, ctx) - safety(a.i, ctx) || a.s - b.s);
    return KINDS[cands[0].i];
  }
  const flush = flushSuit(c, ctx.melds);
  const value = new Set(ctx.valueHonors || []);
  let best = null;
  for (const x of cands) {
    const offSuit = flush >= 0 && x.i < 27 && Math.floor(x.i / 9) !== flush;
    // Allow going one step backwards only to dump an off-suit tile while chasing a flush.
    if (x.s > minS + (offSuit && minS >= 1 ? 1 : 0)) continue;
    c[x.i]--;
    const u = ukeire(c, meldCount, x.s, ctx.visible);
    let keep = keepValue(c, x.i);
    c[x.i]++;
    if (value.has(x.i) && c[x.i] >= 2) keep += 6; // a pair/pung of a scoring honour
    let score = u * 10 - keep * 3 - (x.s - minS) * 60;
    if (offSuit) score += 45;
    if (ctx.defend) score += safety(x.i, ctx) * 4;
    if (!best || score > best.score) best = { score, i: x.i };
  }
  return KINDS[best.i];
}

// Should a bot claim this discard? kind = 'win' | 'kong' | 'pung' | 'chow'
function wantsClaim(hand, meldCount, kind, used, level, valueHonors) {
  if (kind === 'win') return level !== 'easy' || Math.random() < 0.75;
  if (level === 'hard' && kind === 'pung' && (valueHonors || []).includes(IDX[used[0]])) return true;
  const helps = claimHelps(hand, meldCount, used, kind === 'kong');
  if (!helps) return false;
  if (level === 'easy') return Math.random() < 0.4;
  if (level === 'hard' && kind === 'chow') {
    // Hard bots stay concealed early (worth a fan) and only chow once they are close.
    return shanten(counts(hand), meldCount) <= 2;
  }
  return true;
}

module.exports = {
  BOT_LEVELS, chooseDiscard, wantsClaim,
  KINDS, IDX, HONORS, BONUS, FAN_POINTS, MAX_FAN,
  isBonus, isTile, sortTiles, buildWall, counts, hasTiles, removeTiles,
  chowOptions, scoreHand, shanten, bestDiscard, claimHelps,
};
