'use strict';
// A room: up to 4 seats (humans or bots), spectators, and the authoritative game state.
const G = require('./game');

const BOT_NAMES = ['Bot Mei 梅', 'Bot Lan 蘭', 'Bot Ju 菊', 'Bot Zhu 竹'];
const WIND_EN = ['East', 'South', 'West', 'North'];

class Room {
  constructor(code) {
    this.code = code;
    this.seats = [null, null, null, null];
    this.clients = new Map(); // ws -> token
    this.names = new Map(); // token -> display name
    this.hostToken = null;
    this.status = 'lobby'; // lobby | playing | finished
    this.settings = { minFan: 0, rounds: 1, turnSeconds: 30, claimSeconds: 10, botSpeed: 1.5 };
    this.botDelay = null; // ms override (tests); null = use settings.botSpeed
    this.match = null;
    this.g = null;
    this.timers = [];
    this.log = [];
    this.chat = [];
    this.lastActive = Date.now();
    this.accounts = new Map(); // token -> signed-in player { id, username }
    this.db = null; // Store from db.js, or null when no database is configured
    this.dbQueue = Promise.resolve();
    this.dbMatch = null;
  }

  // ------------------------------------------------------------ connections
  seatOf(token) {
    return this.seats.findIndex((s) => s && s.token === token);
  }
  name(s) {
    return this.seats[s] ? this.seats[s].name : `Seat ${s + 1}`;
  }
  isAuto(s) {
    const x = this.seats[s];
    return !x || x.isBot || !x.connected;
  }
  addLog(text) {
    this.log.push({ t: Date.now(), text });
    if (this.log.length > 150) this.log = this.log.slice(-100);
  }

  join(ws, token, name, player) {
    this.lastActive = Date.now();
    this.clients.set(ws, token);
    this.names.set(token, name);
    if (player) this.accounts.set(token, player);
    if (!this.hostToken) this.hostToken = token;
    const s = this.seatOf(token);
    if (s >= 0) {
      const seat = this.seats[s];
      if (!seat.connected) this.addLog(`${name} reconnected`);
      seat.connected = true;
      seat.name = name;
      if (player) seat.playerId = player.id;
    } else if (this.status === 'lobby') {
      this.sit(token, this.seats.findIndex((x) => !x));
    }
    this.broadcast();
  }

  sit(token, s) {
    if (!(s >= 0 && s <= 3) || this.seats[s] || this.seatOf(token) >= 0) return;
    const name = this.names.get(token) || 'Player';
    const account = this.accounts.get(token);
    this.seats[s] = { token, name, isBot: false, connected: true, score: 0, playerId: account ? account.id : null };
    this.addLog(`${name} sat down`);
  }

  leave(ws) {
    const token = this.clients.get(ws);
    this.clients.delete(ws);
    if (token === undefined) return;
    this.lastActive = Date.now();
    const stillHere = [...this.clients.values()].includes(token);
    const s = this.seatOf(token);
    if (s >= 0 && !stillHere) {
      const seat = this.seats[s];
      if (this.status === 'lobby') {
        this.seats[s] = null;
        this.addLog(`${seat.name} left`);
      } else {
        seat.connected = false;
        this.addLog(`${seat.name} disconnected — autoplay until they return`);
        this.nudgeAuto(s);
      }
    }
    if (token === this.hostToken && !stillHere) this.pickHost();
    this.broadcast();
  }

  pickHost() {
    const human = this.seats.find((x) => x && !x.isBot && x.connected);
    this.hostToken = human ? human.token : [...this.clients.values()][0] || null;
  }

  destroy() {
    this.clearTimers();
    this.g = null;
  }

  handle(ws, msg) {
    const token = this.clients.get(ws);
    if (token === undefined) return;
    this.lastActive = Date.now();
    const s = this.seatOf(token);
    const host = token === this.hostToken;
    const lobby = this.status === 'lobby';
    const playing = this.status === 'playing' && this.g && s >= 0;
    switch (msg.type) {
      case 'chat': {
        const text = String(msg.text || '').trim().slice(0, 300);
        if (text) {
          this.chat.push({ name: this.names.get(token) || '?', text, t: Date.now() });
          this.chat = this.chat.slice(-60);
        }
        break;
      }
      case 'sit':
        if (lobby) this.sit(token, Number(msg.seat));
        break;
      case 'stand':
        if (lobby && s >= 0) this.seats[s] = null;
        break;
      case 'addBot':
        if (lobby && host) {
          const e = this.seats.findIndex((x) => !x);
          const level = G.BOT_LEVELS.includes(msg.level) ? msg.level : 'medium';
          if (e >= 0) this.seats[e] = { token: `bot-${e}-${Math.random()}`, name: BOT_NAMES[e], isBot: true, level, connected: true, score: 0 };
        }
        break;
      case 'botLevel':
        if (lobby && host) {
          const b = this.seats[Number(msg.seat)];
          if (b && b.isBot && G.BOT_LEVELS.includes(msg.level)) b.level = msg.level;
        }
        break;
      case 'kick':
        if (lobby && host) {
          const k = Number(msg.seat);
          if (this.seats[k] && this.seats[k].token !== token) this.seats[k] = null;
        }
        break;
      case 'settings':
        if (lobby && host) this.applySettings(msg.settings || {});
        break;
      case 'start':
        if (lobby && host && this.seats.every(Boolean)) return this.newMatch();
        break;
      case 'discard':
        if (playing) this.doDiscard(s, msg.tile);
        return;
      case 'kong':
        if (playing) this.doKong(s, msg.tile);
        return;
      case 'tsumo':
        if (playing) this.doTsumo(s);
        return;
      case 'claim':
        if (playing) this.respondClaim(s, msg.action, msg.tiles);
        return;
      case 'next':
        if (this.g && s >= 0) this.setReady(s);
        return;
      case 'rematch':
        if (host && this.status === 'finished') return this.newMatch();
        break;
      case 'toLobby':
        if (host && this.status === 'finished') this.toLobby();
        break;
      case 'endMatch':
        if (host && this.status === 'playing') return this.endMatch(this.names.get(token) || 'The host');
        break;
      default:
        return;
    }
    this.broadcast();
  }

  applySettings(st) {
    const pick = (v, allowed, d) => (allowed.includes(Number(v)) ? Number(v) : d);
    const cur = this.settings;
    cur.minFan = pick(st.minFan, [0, 1, 3], cur.minFan);
    cur.rounds = pick(st.rounds, [1, 2, 4], cur.rounds);
    cur.turnSeconds = pick(st.turnSeconds, [15, 30, 60, 120], cur.turnSeconds);
    cur.claimSeconds = pick(st.claimSeconds, [5, 10, 20], cur.claimSeconds);
    cur.botSpeed = pick(st.botSpeed, [1, 1.5, 2.5], cur.botSpeed);
  }

  toLobby() {
    this.clearTimers();
    this.g = null;
    this.match = null;
    this.status = 'lobby';
    this.seats = this.seats.map((x) => (x && (x.isBot || x.connected) ? { ...x, score: 0 } : null));
  }

  // ------------------------------------------------------------ match flow
  newMatch() {
    this.status = 'playing';
    for (const x of this.seats) x.score = 0;
    this.match = { handNo: 0, dealer: Math.floor(Math.random() * 4), roundWind: 0, passes: 0, over: false };
    this.log = [];
    this.addLog(`Match started — ${this.name(this.match.dealer)} is the first dealer (East)`);
    const rec = (this.dbMatch = { id: null });
    const seats = this.seats.map((x) => ({ playerId: x.playerId, name: x.name, botLevel: x.isBot ? x.level || 'medium' : null }));
    const settings = { ...this.settings };
    this.record(async () => {
      rec.id = await this.db.startMatch(this.code, settings, seats);
    });
    this.startHand();
  }

  startHand() {
    const m = this.match;
    m.handNo++;
    const g = (this.g = {
      ver: 0,
      wall: G.buildWall(),
      hands: [[], [], [], []],
      melds: [[], [], [], []],
      flowers: [[], [], [], []],
      discards: [[], [], [], []],
      drawn: [null, null, null, null],
      dealer: m.dealer,
      roundWind: m.roundWind,
      turn: m.dealer,
      phase: 'deal',
      lastDiscard: null,
      claimOpts: [null, null, null, null],
      claims: {},
      pending: [],
      replacement: false,
      deadline: null,
      result: null,
      ready: [false, false, false, false],
    });
    this.addLog(`— Hand ${m.handNo}: ${WIND_EN[m.roundWind]} round, ${this.name(m.dealer)} deals —`);
    for (let r = 0; r < 13; r++) for (let k = 0; k < 4; k++) g.hands[(m.dealer + k) % 4].push(g.wall.shift());
    for (let k = 0; k < 4; k++) {
      const s = (m.dealer + k) % 4;
      const hand = g.hands[s];
      let i;
      while ((i = hand.findIndex(G.isBonus)) >= 0) {
        g.flowers[s].push(hand[i]);
        hand.splice(i, 1);
        hand.push(g.wall.pop());
      }
    }
    this.beginTurn(m.dealer, true, false);
  }

  seatWind(s) {
    return (s - this.g.dealer + 4) % 4;
  }

  // Draw for seat s; bonus tiles are set aside and replaced from the back of the wall.
  drawTile(s, fromBack) {
    const g = this.g;
    let back = fromBack;
    for (;;) {
      if (!g.wall.length) {
        this.endHand(null);
        return false;
      }
      const t = back ? g.wall.pop() : g.wall.shift();
      if (G.isBonus(t)) {
        g.flowers[s].push(t);
        this.addLog(`${this.name(s)} draws bonus tile [${t}]`);
        back = true;
        continue;
      }
      g.hands[s].push(t);
      g.drawn[s] = t;
      g.replacement = back;
      return true;
    }
  }

  beginTurn(s, draw, fromBack) {
    const g = this.g;
    g.drawn = [null, null, null, null];
    g.replacement = false;
    if (draw && !this.drawTile(s, fromBack)) return;
    g.turn = s;
    g.phase = 'discard';
    g.claimOpts = [null, null, null, null];
    g.claims = {};
    g.pending = [];
    this.bump();
  }

  score(s, concealed, selfDraw) {
    const g = this.g;
    return G.scoreHand({
      concealed,
      melds: g.melds[s],
      flowers: g.flowers[s],
      seatWind: this.seatWind(s),
      roundWind: g.roundWind,
      selfDraw,
      replacement: selfDraw && g.replacement,
      lastTile: g.wall.length === 0,
    });
  }

  turnOptions(s) {
    const g = this.g;
    const hand = g.hands[s];
    let tsumo = null;
    if (g.drawn[s]) {
      const sc = this.score(s, hand, true);
      if (sc && sc.fan >= this.settings.minFan) tsumo = sc;
    }
    const kongs = [];
    if (g.wall.length) {
      const c = G.counts(hand);
      c.forEach((v, i) => v === 4 && kongs.push({ tile: G.KINDS[i], kind: 'concealed' }));
      for (const m of g.melds[s]) if (m.type === 'pung' && hand.includes(m.tiles[0])) kongs.push({ tile: m.tiles[0], kind: 'added' });
    }
    return { tsumo, kongs };
  }

  doDiscard(s, tile) {
    const g = this.g;
    if (g.phase !== 'discard' || g.turn !== s || !G.isTile(tile)) return;
    const hand = g.hands[s];
    const k = hand.indexOf(tile);
    if (k < 0) return;
    hand.splice(k, 1);
    g.discards[s].push(tile);
    g.drawn = [null, null, null, null];
    g.lastDiscard = { tile, from: s };
    this.addLog(`${this.name(s)} discards [${tile}]`);

    g.claimOpts = [null, null, null, null];
    g.claims = {};
    g.pending = [];
    for (let o = 1; o <= 3; o++) {
      const t = (s + o) % 4;
      const opts = this.claimOptionsFor(t, tile, s);
      if (opts) {
        g.claimOpts[t] = opts;
        g.pending.push(t);
      }
    }
    if (!g.pending.length) return this.beginTurn((s + 1) % 4, true, false);
    g.phase = 'claim';
    this.bump();
  }

  claimOptionsFor(t, tile, from) {
    const g = this.g;
    const hand = g.hands[t];
    const c = G.counts(hand);
    const i = G.IDX[tile];
    const o = { tile, from };
    const sc = this.score(t, hand.concat(tile), false);
    if (sc && sc.fan >= this.settings.minFan) o.win = sc;
    if (c[i] >= 2) o.pung = true;
    if (c[i] >= 3 && g.wall.length) o.kong = true;
    if (t === (from + 1) % 4) {
      const ch = G.chowOptions(hand, tile);
      if (ch.length) o.chows = ch;
    }
    return o.win || o.pung || o.kong || o.chows ? o : null;
  }

  respondClaim(s, action, tiles) {
    const g = this.g;
    if (g.phase !== 'claim' || !g.pending.includes(s) || g.claims[s]) return;
    const o = g.claimOpts[s];
    if (action === 'win' && !o.win) return;
    if (action === 'pung' && !o.pung) return;
    if (action === 'kong' && !o.kong) return;
    if (action === 'chow') {
      if (!o.chows || !Array.isArray(tiles)) return;
      const key = G.sortTiles(tiles).join();
      if (!o.chows.some((ch) => ch.join() === key)) return;
      tiles = G.sortTiles(tiles);
    }
    if (!['win', 'pung', 'kong', 'chow', 'pass'].includes(action)) return;
    g.claims[s] = { action, tiles };
    if (g.pending.every((p) => g.claims[p])) this.resolveClaims();
    else this.broadcast();
  }

  resolveClaims() {
    const g = this.g;
    if (g.phase !== 'claim') return;
    const { from, tile } = g.lastDiscard;
    const orderSeats = [1, 2, 3].map((o) => (from + o) % 4);
    const act = (s) => g.claims[s] && g.claims[s].action;

    const winner = orderSeats.find((s) => act(s) === 'win');
    if (winner !== undefined) return this.endHand({ winner, from, tile, selfDraw: false });

    const takeDiscard = () => {
      g.discards[from].pop();
      g.lastDiscard = null;
    };
    const pk = orderSeats.find((s) => act(s) === 'pung' || act(s) === 'kong');
    if (pk !== undefined) {
      takeDiscard();
      if (act(pk) === 'kong') {
        G.removeTiles(g.hands[pk], [tile, tile, tile]);
        g.melds[pk].push({ type: 'kong', tiles: [tile, tile, tile, tile], concealed: false, from });
        this.addLog(`${this.name(pk)} kongs [${tile}]`);
        return this.beginTurn(pk, true, true);
      }
      G.removeTiles(g.hands[pk], [tile, tile]);
      g.melds[pk].push({ type: 'pung', tiles: [tile, tile, tile], concealed: false, from });
      this.addLog(`${this.name(pk)} pungs [${tile}]`);
      return this.beginTurn(pk, false);
    }
    const ch = orderSeats.find((s) => act(s) === 'chow');
    if (ch !== undefined) {
      takeDiscard();
      const tiles = g.claims[ch].tiles;
      const rest = tiles.slice();
      rest.splice(rest.indexOf(tile), 1);
      G.removeTiles(g.hands[ch], rest);
      g.melds[ch].push({ type: 'chow', tiles, concealed: false, from, claimed: tile });
      this.addLog(`${this.name(ch)} chows ${tiles.map((t) => `[${t}]`).join('')}`);
      return this.beginTurn(ch, false);
    }
    this.beginTurn((from + 1) % 4, true, false);
  }

  doKong(s, tile) {
    const g = this.g;
    if (g.phase !== 'discard' || g.turn !== s) return;
    const opt = this.turnOptions(s).kongs.find((k) => k.tile === tile);
    if (!opt) return;
    if (opt.kind === 'concealed') {
      G.removeTiles(g.hands[s], [tile, tile, tile, tile]);
      g.melds[s].push({ type: 'kong', tiles: [tile, tile, tile, tile], concealed: true });
      this.addLog(`${this.name(s)} declares a concealed kong`);
    } else {
      G.removeTiles(g.hands[s], [tile]);
      const m = g.melds[s].find((x) => x.type === 'pung' && x.tiles[0] === tile);
      m.type = 'kong';
      m.tiles.push(tile);
      this.addLog(`${this.name(s)} adds to a kong [${tile}]`);
    }
    this.beginTurn(s, true, true);
  }

  doTsumo(s) {
    const g = this.g;
    if (g.phase !== 'discard' || g.turn !== s || !this.turnOptions(s).tsumo) return;
    this.endHand({ winner: s, tile: g.drawn[s], selfDraw: true });
  }

  endHand(win) {
    const g = this.g;
    const m = this.match;
    g.phase = 'ended';
    g.drawn = [null, null, null, null];
    let result;
    if (!win) {
      result = { type: 'draw' };
      this.addLog('The wall is exhausted — draw game 流局');
    } else {
      const s = win.winner;
      if (!win.selfDraw) {
        g.hands[s].push(win.tile);
        g.discards[win.from].pop();
      }
      const sc = this.score(s, g.hands[s], win.selfDraw);
      const value = G.FAN_POINTS[sc.fan];
      const pay = [0, 0, 0, 0];
      if (win.selfDraw) {
        for (let o = 0; o < 4; o++) if (o !== s) { pay[o] -= value; pay[s] += value; }
      } else {
        pay[win.from] -= 2 * value;
        pay[s] += 2 * value;
      }
      pay.forEach((p, i) => (this.seats[i].score += p));
      result = { type: 'win', winner: s, from: win.selfDraw ? null : win.from, selfDraw: win.selfDraw, tile: win.tile, fan: sc.fan, limit: sc.limit, items: sc.items, value, pay };
      this.addLog(`${this.name(s)} wins ${win.selfDraw ? 'by self-draw' : `off ${this.name(win.from)}`} with [${win.tile}] — ${sc.fan} fan`);
    }
    g.result = result;
    g.lastDiscard = null;
    const rec = this.dbMatch;
    const hand = {
      handNo: m.handNo,
      roundWind: g.roundWind,
      dealer: g.dealer,
      outcome: win ? 'win' : 'draw',
      winner: win ? win.winner : null,
      discarder: win && !win.selfDraw ? win.from : null,
      selfDrawn: win ? win.selfDraw : null,
      fan: win ? result.fan : null,
      points: win ? result.pay[win.winner] : null,
      patterns: win ? result.items.map((it) => it.name) : [],
    };
    this.record(() => rec && rec.id && this.db.recordHand(rec.id, hand));

    // Dealer keeps the deal on a dealer win or a draw; otherwise it rotates.
    if (win && win.winner !== m.dealer) {
      m.dealer = (m.dealer + 1) % 4;
      m.passes++;
      if (m.passes % 4 === 0) m.roundWind++;
    }
    if (m.roundWind >= this.settings.rounds) this.finishMatch();
    this.bump();
  }

  finishMatch(endedEarly = false) {
    this.match.over = true;
    this.status = 'finished';
    const rec = this.dbMatch;
    const scores = this.seats.map((x) => x.score);
    this.record(() => rec && rec.id && this.db.finishMatch(rec.id, scores, endedEarly));
    const ranking = [0, 1, 2, 3].sort((a, b) => this.seats[b].score - this.seats[a].score);
    this.addLog(`Match over — ${this.name(ranking[0])} finishes first with ${this.seats[ranking[0]].score}`);
  }

  // Host stops the match early; scores so far stand and a hand in progress is abandoned.
  endMatch(byName) {
    const g = this.g;
    if (!g || this.status !== 'playing') return;
    if (g.phase !== 'ended') {
      g.phase = 'ended';
      g.drawn = [null, null, null, null];
      g.lastDiscard = null;
      g.result = { type: 'stopped' };
    }
    g.endedBy = byName;
    this.addLog(`${byName} ended the match`);
    this.finishMatch(true);
    this.bump();
  }

  setReady(s) {
    const g = this.g;
    if (!g || g.phase !== 'ended') return;
    g.ready[s] = true;
    if (!this.checkReady()) this.broadcast();
  }

  checkReady() {
    const g = this.g;
    if (g.phase !== 'ended' || this.status !== 'playing') return false;
    if ([0, 1, 2, 3].every((i) => g.ready[i] || this.isAuto(i))) {
      this.startHand();
      return true;
    }
    return false;
  }

  // Database writes run one at a time, in order, off the game's critical path.
  // A failed write is logged and never interrupts play.
  record(fn) {
    if (!this.db) return;
    this.dbQueue = this.dbQueue.then(fn).catch((e) => console.error(`[db] room ${this.code}:`, e.message));
  }

  // ------------------------------------------------------------ timers & bots
  clearTimers() {
    this.timers.forEach(clearTimeout);
    this.timers = [];
  }

  later(ver, ms, fn) {
    this.timers.push(
      setTimeout(() => {
        if (this.g && this.g.ver === ver) fn();
      }, ms),
    );
  }

  bump() {
    this.clearTimers();
    this.g.ver++;
    this.schedule();
    this.broadcast();
  }

  delay() {
    return this.botDelay != null ? this.botDelay : this.settings.botSpeed * 1000;
  }

  jitter() {
    return this.delay() * (0.75 + Math.random() * 0.5);
  }

  schedule() {
    const g = this.g;
    const ver = g.ver;
    g.deadline = null;
    if (g.phase === 'discard') {
      const s = g.turn;
      if (this.seats[s].isBot) this.later(ver, this.jitter(), () => this.botTurn(s));
      else if (!this.seats[s].connected) this.later(ver, Math.max(this.delay(), 1) * 2, () => this.botTurn(s));
      else {
        const ms = this.settings.turnSeconds * 1000;
        g.deadline = Date.now() + ms;
        this.later(ver, ms, () => this.botTurn(s));
      }
    } else if (g.phase === 'claim') {
      for (const s of g.pending) if (this.isAuto(s)) this.later(ver, this.jitter() * 0.6, () => this.botClaim(s));
      if (g.pending.some((s) => !this.isAuto(s))) {
        const ms = this.settings.claimSeconds * 1000;
        g.deadline = Date.now() + ms;
        this.later(ver, ms, () => {
          for (const s of g.pending) if (!g.claims[s]) g.claims[s] = { action: 'pass' };
          this.resolveClaims();
        });
      }
    } else if (g.phase === 'ended' && this.status === 'playing') {
      const ms = 45000;
      g.deadline = Date.now() + ms;
      this.later(ver, Math.max(this.delay(), 1), () => this.checkReady());
      this.later(ver, ms, () => this.startHand());
    }
  }

  // A seat just went to autoplay: act for it if it is holding things up.
  nudgeAuto(s) {
    const g = this.g;
    if (!g) return;
    // Short grace period so a page refresh doesn't hand the turn to the bot.
    const grace = Math.max(this.delay(), 1) * 4;
    const stillGone = () => this.seats[s] && !this.seats[s].connected;
    if (g.phase === 'discard' && g.turn === s) this.later(g.ver, grace, () => stillGone() && this.botTurn(s));
    else if (g.phase === 'claim' && g.claimOpts[s] && !g.claims[s]) this.later(g.ver, grace, () => stillGone() && this.botClaim(s));
    else if (g.phase === 'ended') this.later(g.ver, grace, () => this.checkReady());
  }

  botTurn(s) {
    const g = this.g;
    if (g.phase !== 'discard' || g.turn !== s) return;
    const opts = this.turnOptions(s);
    if (opts.tsumo) return this.doTsumo(s);
    if (opts.kongs.length && this.seats[s].isBot) return this.doKong(s, opts.kongs[0].tile);
    const threats = [0, 1, 2, 3].filter((o) => o !== s && (g.melds[o].length >= 3 || (g.wall.length < 24 && g.melds[o].length >= 2)));
    const tile = G.chooseDiscard(g.hands[s], g.melds[s].length, {
      level: this.levelOf(s),
      visible: this.visibleTo(s),
      defend: threats.length > 0 || g.wall.length < 16,
      threatDiscards: threats.map((o) => new Set(g.discards[o].map((t) => G.IDX[t]))),
      melds: g.melds[s],
      valueHonors: this.valueHonors(s),
    });
    this.doDiscard(s, tile);
  }

  // Honours whose pung scores for seat s: dragons, seat wind, prevailing wind.
  valueHonors(s) {
    return [31, 32, 33, 27 + this.seatWind(s), 27 + this.g.roundWind];
  }

  levelOf(s) {
    const x = this.seats[s];
    return x && x.isBot && x.level ? x.level : 'medium';
  }

  // Counts of every tile seat s can see: own hand, all discards, all exposed melds.
  visibleTo(s) {
    const g = this.g;
    const v = G.counts(g.hands[s]);
    for (let o = 0; o < 4; o++) {
      for (const t of g.discards[o]) v[G.IDX[t]]++;
      for (const m of g.melds[o]) if (!m.concealed || o === s) for (const t of m.tiles) v[G.IDX[t]]++;
    }
    return v;
  }

  botClaim(s) {
    const g = this.g;
    const o = g.claimOpts[s];
    if (g.phase !== 'claim' || !o || g.claims[s]) return;
    const isBot = this.seats[s].isBot;
    const level = this.levelOf(s);
    const hand = g.hands[s];
    const mc = g.melds[s].length;
    const t = o.tile;
    if (o.win && (!isBot || G.wantsClaim(hand, mc, 'win', null, level))) return this.respondClaim(s, 'win');
    if (!isBot) return this.respondClaim(s, 'pass');
    if (o.kong && G.wantsClaim(hand, mc, 'kong', [t, t, t], level)) return this.respondClaim(s, 'kong');
    if (o.pung && G.wantsClaim(hand, mc, 'pung', [t, t], level, this.valueHonors(s))) return this.respondClaim(s, 'pung');
    for (const ch of o.chows || []) {
      const rest = ch.slice();
      rest.splice(rest.indexOf(t), 1);
      if (G.wantsClaim(hand, mc, 'chow', rest, level)) return this.respondClaim(s, 'chow', ch);
    }
    this.respondClaim(s, 'pass');
  }

  // ------------------------------------------------------------ views
  optionsFor(me) {
    const g = this.g;
    if (g.phase === 'discard' && g.turn === me) {
      const o = this.turnOptions(me);
      return { type: 'turn', tsumo: o.tsumo && { fan: o.tsumo.fan }, kongs: o.kongs };
    }
    if (g.phase === 'claim' && g.claimOpts[me]) {
      if (g.claims[me]) return { type: 'waiting' };
      const o = g.claimOpts[me];
      return { type: 'claim', tile: o.tile, from: o.from, win: o.win && { fan: o.win.fan }, pung: !!o.pung, kong: !!o.kong, chows: o.chows || [] };
    }
    if (g.phase === 'ended' && this.status === 'playing' && !g.ready[me]) return { type: 'next' };
    return null;
  }

  view(token) {
    const me = this.seatOf(token);
    const g = this.g;
    const tokens = new Set(this.clients.values());
    const v = {
      code: this.code,
      status: this.status,
      settings: this.settings,
      isHost: token === this.hostToken,
      mySeat: me,
      seats: this.seats.map((x) => x && { name: x.name, isBot: x.isBot, level: x.isBot ? x.level || 'medium' : null, account: !!x.playerId, connected: x.connected, score: x.score }),
      spectators: [...tokens].filter((t) => this.seatOf(t) < 0).length,
      log: this.log.slice(-60),
      chat: this.chat.slice(-60),
    };
    if (!g) return v;
    const reveal = g.phase === 'ended';
    v.game = {
      phase: g.phase,
      turn: g.turn,
      dealer: g.dealer,
      roundWind: g.roundWind,
      handNo: this.match.handNo,
      wall: g.wall.length,
      deadlineIn: g.deadline ? Math.max(0, g.deadline - Date.now()) : null,
      lastDiscard: g.lastDiscard,
      pending: g.phase === 'claim' ? g.pending.filter((p) => !g.claims[p]).length : 0,
      over: this.match.over,
      endedBy: g.endedBy || null,
      result: g.result,
      ready: g.ready.map((r, i) => r || this.isAuto(i)),
      players: [0, 1, 2, 3].map((i) => {
        let hand = null;
        let drawn = null;
        if (reveal) hand = G.sortTiles(g.hands[i]);
        else if (i === me) {
          const h = g.hands[i].slice();
          if (g.drawn[i]) {
            h.splice(h.lastIndexOf(g.drawn[i]), 1);
            drawn = g.drawn[i];
          }
          hand = G.sortTiles(h);
        }
        return {
          seatWind: this.seatWind(i),
          count: g.hands[i].length,
          hand,
          drawn,
          flowers: g.flowers[i],
          discards: g.discards[i],
          melds: g.melds[i].map((m) =>
            m.concealed && i !== me && !reveal ? { type: m.type, concealed: true, tiles: ['x', 'x', 'x', 'x'] } : m,
          ),
        };
      }),
      options: me >= 0 ? this.optionsFor(me) : null,
    };
    return v;
  }

  broadcast() {
    for (const [ws, token] of this.clients) {
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'state', state: this.view(token) }));
    }
  }
}

module.exports = { Room };
