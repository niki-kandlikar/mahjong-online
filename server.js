'use strict';
// HTTP (static files + JSON API) and WebSocket (game traffic) on one port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { Room } = require('./room');
const { AuthError, connectFromEnv } = require('./db');

const PUBLIC = path.join(__dirname, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.gif': 'image/gif',
};
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const send = (ws, obj) => ws.readyState === 1 && ws.send(JSON.stringify(obj));

// Fixed-window limiter for login/register attempts, per client IP.
function rateLimiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const h = hits.get(key);
    if (!h || now > h.reset) {
      hits.set(key, { count: 1, reset: now + windowMs });
      return true;
    }
    h.count++;
    if (hits.size > 10000) for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
    return h.count <= max;
  };
}

function readJson(req, limit = 10 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new Error('bad json'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Build the server. `store` is a db.js Store, or null to run without accounts/history.
 */
function createServer({ store = null } = {}) {
  const rooms = new Map();
  const allowAuthAttempt = rateLimiter(20, 15 * 60 * 1000);

  function newCode() {
    let c;
    do {
      c = Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
    } while (rooms.has(c));
    return c;
  }

  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const bearer = (req) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    return m ? m[1] : null;
  };
  const clientIp = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;

  async function api(req, res, route) {
    if (route === '/api/health') return json(res, 200, { ok: true, accounts: !!store, rooms: rooms.size });
    if (!store) return json(res, 503, { error: 'Accounts are not enabled on this server.' });

    if (req.method === 'POST' && (route === '/api/register' || route === '/api/login')) {
      if (!allowAuthAttempt(clientIp(req))) return json(res, 429, { error: 'Too many attempts. Try again in a few minutes.' });
      const body = await readJson(req);
      const out = route === '/api/register' ? await store.register(body.username, body.password) : await store.login(body.username, body.password);
      return json(res, 200, out);
    }
    if (req.method === 'POST' && route === '/api/logout') {
      await store.logout(bearer(req));
      return json(res, 200, { ok: true });
    }
    if (req.method === 'GET' && route === '/api/leaderboard') return json(res, 200, { players: await store.leaderboard(20) });
    if (req.method === 'GET' && route === '/api/me') {
      const player = await store.playerForToken(bearer(req));
      if (!player) return json(res, 401, { error: 'Not signed in.' });
      const [stats, matches] = await Promise.all([store.playerStats(player.id), store.recentMatches(player.id, 10)]);
      return json(res, 200, { player, stats, matches });
    }
    return json(res, 404, { error: 'Not found' });
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      return api(req, res, url.pathname).catch((e) => {
        if (e instanceof AuthError) return json(res, 400, { error: e.message });
        if (e.message === 'bad json' || e.message === 'too large') return json(res, 400, { error: 'Bad request.' });
        console.error('[api]', e);
        json(res, 500, { error: 'Something went wrong.' });
      });
    }
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const file = path.normalize(path.join(PUBLIC, p));
    if (!file.startsWith(PUBLIC + path.sep)) {
      res.writeHead(403);
      return res.end();
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404);
        return res.end('Not found');
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  });

  async function onMessage(ws, msg) {
    if (msg.type === 'create' || msg.type === 'join') {
      const token = String(msg.token || '').slice(0, 64);
      // A valid session token signs the seat in, and the account name is used.
      const player = store && msg.auth ? await store.playerForToken(String(msg.auth)) : null;
      const name = player ? player.username : String(msg.name || '').trim().slice(0, 20);
      if (!token || !name) return send(ws, { type: 'error', message: 'Enter a name first.' });
      let room;
      if (msg.type === 'create') {
        room = new Room(newCode());
        room.db = store;
        rooms.set(room.code, room);
      } else {
        room = rooms.get(String(msg.code || '').toUpperCase().trim());
        if (!room) return send(ws, { type: 'error', code: 'noroom', message: 'Room not found. Check the code or create a new room.' });
      }
      if (ws.room && ws.room !== room) ws.room.leave(ws);
      ws.room = room;
      room.join(ws, token, name, player);
      return;
    }
    if (msg.type === 'leave') {
      if (ws.room) ws.room.leave(ws);
      ws.room = null;
      return send(ws, { type: 'left' });
    }
    if (ws.room) ws.room.handle(ws, msg);
  }

  const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });
  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.chain = Promise.resolve(); // handle each socket's messages strictly in order, even across awaits
    ws.on('pong', () => (ws.isAlive = true));
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      ws.chain = ws.chain.then(() => onMessage(ws, msg)).catch((e) => console.error('[ws]', e));
    });
    ws.on('close', () => {
      ws.chain = ws.chain.then(() => ws.room && ws.room.leave(ws));
    });
  });

  const sweep = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
    const now = Date.now();
    for (const [code, room] of rooms) {
      if (room.clients.size === 0 && now - room.lastActive > 30 * 60 * 1000) {
        room.destroy();
        rooms.delete(code);
      }
    }
  }, 30000);
  server.on('close', () => clearInterval(sweep));

  return { server, wss, rooms };
}

module.exports = { createServer };

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  connectFromEnv()
    .catch((e) => {
      console.error('Could not connect to DATABASE_URL — running without accounts:', e.message);
      return null;
    })
    .then((store) => {
      const { server } = createServer({ store });
      server.listen(PORT, () =>
        console.log(`Mahjong server running at http://localhost:${PORT} (accounts ${store ? 'on' : 'off'})`),
      );
    });
}
