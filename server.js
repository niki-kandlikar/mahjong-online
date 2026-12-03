'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { Room } = require('./room');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const rooms = new Map();

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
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
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
});

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() {
  let c;
  do {
    c = Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
  } while (rooms.has(c));
  return c;
}
const send = (ws, obj) => ws.readyState === 1 && ws.send(JSON.stringify(obj));

const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });
wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));
  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'create' || msg.type === 'join') {
      const token = String(msg.token || '').slice(0, 64);
      const name = String(msg.name || '').trim().slice(0, 20);
      if (!token || !name) return send(ws, { type: 'error', message: 'Enter a name first.' });
      let room;
      if (msg.type === 'create') {
        room = new Room(newCode());
        rooms.set(room.code, room);
      } else {
        room = rooms.get(String(msg.code || '').toUpperCase().trim());
        if (!room) return send(ws, { type: 'error', code: 'noroom', message: 'Room not found. Check the code or create a new room.' });
      }
      if (ws.room && ws.room !== room) ws.room.leave(ws);
      ws.room = room;
      room.join(ws, token, name);
      return;
    }
    if (msg.type === 'leave') {
      if (ws.room) ws.room.leave(ws);
      ws.room = null;
      return send(ws, { type: 'left' });
    }
    if (ws.room) ws.room.handle(ws, msg);
  });
  ws.on('close', () => ws.room && ws.room.leave(ws));
});

setInterval(() => {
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

server.listen(PORT, () => console.log(`Mahjong server running at http://localhost:${PORT}`));
