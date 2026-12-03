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

module.exports = {
  KINDS, IDX, HONORS, BONUS, FAN_POINTS, MAX_FAN,
  isBonus, isTile, sortTiles, buildWall, counts, hasTiles, removeTiles,
  chowOptions, scoreHand, shanten, bestDiscard, claimHelps,
};
