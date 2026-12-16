'use strict';
(() => {
  // ---------------------------------------------------------------- tiles
  const NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const HON = { E: '東', S: '南', W: '西', N: '北', C: '中', F: '發' };
  const BON = { h1: '梅', h2: '蘭', h3: '菊', h4: '竹', h5: '春', h6: '夏', h7: '秋', h8: '冬' };
  const WIND_CH = ['東', '南', '西', '北'];
  const WIND_EN = ['East', 'South', 'West', 'North'];
  const LEVELS = [['easy', 'Easy bot'], ['medium', 'Medium bot'], ['hard', 'Hard bot']];
  const LEVEL_NAME = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };
  const NAMES = {
    E: 'East Wind', S: 'South Wind', W: 'West Wind', N: 'North Wind', C: 'Red Dragon', F: 'Green Dragon', P: 'White Dragon',
    h1: 'Plum (flower 1)', h2: 'Orchid (flower 2)', h3: 'Chrysanthemum (flower 3)', h4: 'Bamboo (flower 4)',
    h5: 'Spring (season 1)', h6: 'Summer (season 2)', h7: 'Autumn (season 3)', h8: 'Winter (season 4)',
  };
  const tileName = (t) => NAMES[t] || `${t[1]} ${{ m: 'Characters', p: 'Dots', s: 'Bamboo' }[t[0]]}`;

  function face(t) {
    const k = t[0];
    const n = Number(t[1]);
    if (k === 'm') return `<span class="n">${NUM[n - 1]}</span><span class="s red">萬</span>`;
    if (k === 'p') return `<span class="n blue">${n}</span><span class="s blue">筒</span>`;
    if (k === 's') return `<span class="n green">${n}</span><span class="s green">索</span>`;
    if (k === 'h') return `<span class="h ${n <= 4 ? 'red' : 'blue'}">${BON[t]}</span><span class="corner">${((n - 1) % 4) + 1}</span>`;
    if (t === 'P') return '<span class="wd"></span>';
    return `<span class="h ${t === 'C' ? 'red' : t === 'F' ? 'green' : ''}">${HON[t]}</span>`;
  }
  function tileHTML(t, cls = '', attrs = '') {
    if (t === 'x') return `<div class="tile back ${cls}"></div>`;
    return `<div class="tile ${cls}" title="${tileName(t)}" ${attrs}>${face(t)}</div>`;
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const withTiles = (text) => esc(text).replace(/\[([mps][1-9]|h[1-8]|[ESWNCFP])\]/g, (_, t) => tileHTML(t, 'xs'));

  // ---------------------------------------------------------------- connection
  const app = document.getElementById('app');
  const rid = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));
  let token = localStorage.getItem('mj_token');
  if (!token) localStorage.setItem('mj_token', (token = rid()));
  let myName = localStorage.getItem('mj_name') || '';
  let roomCode = (new URLSearchParams(location.search).get('room') || '').toUpperCase();
  let ws = null;
  let S = null;
  let mode = null;
  let selected = null;
  let deadlineAt = null;
  let lastOptType = null;
  let homeError = '';
  // Accounts (only when the server has a database)
  let authToken = localStorage.getItem('mj_auth') || '';
  let me = null; // { player, stats, matches }
  let accountsOn = false;
  const queue = [];

  function send(o) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(o));
    else queue.push(o);
  }
  function connect() {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
    ws.onopen = () => {
      if (roomCode && (myName || authToken)) send({ type: 'join', code: roomCode, name: myName, token, auth: authToken });
      while (queue.length) ws.send(JSON.stringify(queue.shift()));
      if (!S) render();
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'state') {
        S = m.state;
        if (roomCode !== S.code) {
          roomCode = S.code;
          history.replaceState(null, '', `?room=${roomCode}`);
        }
        deadlineAt = S.game && S.game.deadlineIn != null ? Date.now() + S.game.deadlineIn : null;
        const ot = S.game && S.game.options ? S.game.options.type : null;
        if (ot !== 'turn') selected = null;
        if ((ot === 'turn' || ot === 'claim') && ot !== lastOptType) ding(ot === 'turn' ? 660 : 880);
        lastOptType = ot;
        render();
      } else if (m.type === 'left') {
        S = null;
        roomCode = '';
        homeError = '';
        selected = null;
        history.replaceState(null, '', '/');
        mode = null;
        render();
      } else if (m.type === 'error') {
        if (m.code === 'noroom') {
          const failedRoom = roomCode;
          roomCode = '';
          S = null;
          history.replaceState(null, '', '/');
          homeError = m.message;
          if (mode === 'home') {
            const codeEl = document.getElementById('code');
            if (codeEl.value.trim().toUpperCase() === failedRoom) codeEl.value = '';
            app.querySelector('.err').textContent = homeError;
          } else {
            render();
          }
        } else toast(m.message);
      }
    };
    ws.onclose = () => setTimeout(connect, 1500);
  }

  let actx;
  function ding(freq) {
    try {
      actx = actx || new AudioContext();
      const o = actx.createOscillator();
      const g = actx.createGain();
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.06, actx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + 0.3);
      o.connect(g).connect(actx.destination);
      o.start();
      o.stop(actx.currentTime + 0.3);
    } catch {}
  }
  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => el.classList.remove('show'), 2500);
  }
  const inviteLink = () => `${location.origin}/?room=${S.code}`;
  function copyInvite() {
    const link = inviteLink();
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(link).then(() => toast('Invite link copied'));
    else window.prompt('Copy this invite link:', link);
  }

  // ---------------------------------------------------------------- render
  function render() {
    const want = !S ? 'home' : 'room';
    if (want !== mode) {
      mode = want;
      if (mode === 'home') return renderHome();
      buildRoom();
    }
    if (mode === 'room') {
      renderMain();
      renderSide();
    }
  }

  function renderHome() {
    app.innerHTML = `
      <div class="home">
        <div class="hero">
          <div class="logo">${tileHTML('C', 'lg')}${tileHTML('F', 'lg')}${tileHTML('P', 'lg')}</div>
          <h1>Mahjong <span>麻將</span></h1>
          <p>Classic four-player Hong Kong mahjong. Create a room, send the link to three friends, and fill any empty seats with bots.</p>
        </div>
        <div class="card">
          <label>Your name<input id="name" maxlength="20" value="${esc(myName)}" placeholder="Your name" autocomplete="nickname"></label>
          <button class="primary" id="create">Create a room</button>
          <div class="or"><span>or join a friend</span></div>
          <div class="row"><input id="code" maxlength="5" placeholder="ROOM CODE" value="${esc(roomCode)}"><button id="join">Join</button></div>
          <div class="err">${esc(homeError)}</div>
        </div>
        <div id="account"></div>
        <div id="leaderboard"></div>
      </div>`;
    const nameEl = document.getElementById('name');
    const codeEl = document.getElementById('code');
    const getName = () => {
      const n = nameEl.value.trim();
      if (!n) {
        homeError = 'Enter a name first.';
        document.querySelector('.err').textContent = homeError;
        nameEl.focus();
        return null;
      }
      localStorage.setItem('mj_name', (myName = n));
      return n;
    };
    document.getElementById('create').onclick = () => {
      const n = getName();
      if (n) send({ type: 'create', name: n, token, auth: authToken });
    };
    const join = () => {
      const n = getName();
      const c = codeEl.value.trim().toUpperCase();
      if (!n) return;
      if (!c) return codeEl.focus();
      roomCode = c;
      send({ type: 'join', code: c, name: n, token, auth: authToken });
    };
    document.getElementById('join').onclick = join;
    // Block-bodied handlers: an on* handler that returns false cancels the key press.
    codeEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') join();
    });
    nameEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      if (codeEl.value.trim()) join();
      else document.getElementById('create').click();
    });
    (myName ? codeEl : nameEl).focus();
    loadAccount();
  }

  // ---------------------------------------------------------------- accounts
  async function api(path, opts = {}) {
    const res = await fetch(path, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) },
    });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body };
  }

  // Fill in the account and leaderboard panels without redrawing the form above them.
  async function loadAccount() {
    try {
      accountsOn = (await api('/api/health')).body.accounts === true;
    } catch {
      accountsOn = false;
    }
    if (!accountsOn || mode !== 'home') return;
    me = null;
    if (authToken) {
      const r = await api('/api/me');
      if (r.status === 200) me = r.body;
      else if (r.status === 401) setAuth('');
    }
    const lb = await api('/api/leaderboard');
    if (mode !== 'home') return;
    applyNameLock();
    renderAccount();
    renderLeaderboard(lb.status === 200 ? lb.body.players : []);
  }

  function setAuth(t) {
    authToken = t;
    if (t) localStorage.setItem('mj_auth', t);
    else localStorage.removeItem('mj_auth');
  }

  // Signed-in players always play under their account name.
  function applyNameLock() {
    const nameEl = document.getElementById('name');
    if (!nameEl) return;
    if (me) {
      nameEl.value = me.player.username;
      nameEl.readOnly = true;
      nameEl.title = 'You are signed in, so you play under your account name.';
      localStorage.setItem('mj_name', (myName = me.player.username));
    } else {
      nameEl.readOnly = false;
      nameEl.title = '';
    }
  }

  const MEDAL = ['', '🥇', '🥈', '🥉', '4th'];

  function renderAccount(error = '') {
    const box = document.getElementById('account');
    if (!box) return;
    if (!me) {
      box.innerHTML = `<form class="card account" id="authf">
        <h3>Save your games</h3>
        <p class="muted">Sign in to keep your match history and appear on the leaderboard. Guests can still play.</p>
        <input id="au" maxlength="20" placeholder="Username" autocomplete="username">
        <input id="ap" type="password" maxlength="200" placeholder="Password (8+ characters)" autocomplete="current-password">
        <div class="row"><button class="primary" data-mode="login">Sign in</button><button data-mode="register">Create account</button></div>
        <div class="err">${esc(error)}</div>
      </form>`;
      let modeBtn = 'login';
      box.querySelectorAll('button[data-mode]').forEach((b) => b.addEventListener('click', () => (modeBtn = b.dataset.mode)));
      document.getElementById('authf').addEventListener('submit', async (e) => {
        e.preventDefault();
        const username = document.getElementById('au').value.trim();
        const password = document.getElementById('ap').value;
        const r = await api(modeBtn === 'register' ? '/api/register' : '/api/login', { method: 'POST', body: JSON.stringify({ username, password }) });
        if (r.status !== 200) return renderAccount(r.body.error || 'Could not sign in.');
        setAuth(r.body.token);
        loadAccount();
      });
      return;
    }
    const st = me.stats;
    const rows = me.matches
      .map((m) => {
        const others = m.players.map((p) => `${esc(p.name)}${p.bot ? ` <span class="level-tag">${p.bot}</span>` : ''} ${p.score}`).join(' · ');
        return `<tr><td>${MEDAL[m.placement] || ''}</td><td class="${m.score > 0 ? 'pos' : m.score < 0 ? 'neg' : ''}">${m.score > 0 ? '+' : ''}${m.score}</td>
          <td>${m.hands_played} hands${m.ended_early ? ' (ended early)' : ''}<div class="muted small">${others}</div></td>
          <td class="muted small">${new Date(m.ended_at).toLocaleDateString()}</td></tr>`;
      })
      .join('');
    box.innerHTML = `<div class="card account">
      <div class="acct-head"><h3>${esc(me.player.username)}</h3><button class="small ghost" id="signout">Sign out</button></div>
      <div class="stats">
        <div><b>${st.matches}</b><span>matches</span></div>
        <div><b>${st.wins}</b><span>1st places</span></div>
        <div><b>${st.hands_won}</b><span>hands won</span></div>
        <div><b>${st.best_fan}</b><span>best fan</span></div>
        <div><b>${st.avg_points}</b><span>avg points</span></div>
      </div>
      <h4>Recent matches</h4>
      ${rows ? `<table class="history">${rows}</table>` : '<p class="muted">Finish a match to see it here.</p>'}
    </div>`;
    document.getElementById('signout').addEventListener('click', async () => {
      await api('/api/logout', { method: 'POST' });
      setAuth('');
      me = null;
      loadAccount();
    });
  }

  function renderLeaderboard(players) {
    const box = document.getElementById('leaderboard');
    if (!box) return;
    box.innerHTML = `<div class="card account">
      <h3>Leaderboard</h3>
      ${players.length
        ? `<table class="history"><tr class="muted small"><td></td><td>Player</td><td>1st</td><td>Matches</td><td>Points</td></tr>${players
            .map((p, i) => `<tr><td>${i + 1}</td><td>${esc(p.username)}</td><td>${p.wins}</td><td>${p.matches}</td><td>${p.total_points}</td></tr>`)
            .join('')}</table>`
        : '<p class="muted">No finished matches by signed-in players yet.</p>'}
    </div>`;
  }

  let main;
  function buildRoom() {
    app.innerHTML = `
      <div class="layout">
        <main id="main"></main>
        <aside id="side">
          <div class="side-head">
            <div>Room <b id="rc"></b> <span id="spec" class="muted"></span></div>
            <div class="side-btns">
              <button class="small" id="copy">Copy invite link</button>
              <button class="small ghost" id="endMatch" hidden>End match</button>
              <button class="small ghost" id="leave">Leave room</button>
            </div>
          </div>
          <div class="side-title">Game log</div>
          <div id="log" class="log"></div>
          <div class="side-title">Chat</div>
          <div id="chat" class="log chat"></div>
          <form id="chatf"><input id="chatin" maxlength="300" placeholder="Say something…" autocomplete="off"><button class="small">Send</button></form>
        </aside>
      </div>`;
    main = document.getElementById('main');
    document.getElementById('copy').onclick = copyInvite;
    document.getElementById('endMatch').onclick = () => {
      if (confirm('End the match for everyone? The scores so far become the final standings.')) send({ type: 'endMatch' });
    };
    document.getElementById('leave').onclick = () => {
      const playing = S && S.status === 'playing' && S.mySeat >= 0;
      if (!playing || confirm('Leave the room? A bot will play your seat until you come back.')) send({ type: 'leave' });
    };
    document.getElementById('chatf').onsubmit = (e) => {
      e.preventDefault();
      const el = document.getElementById('chatin');
      if (el.value.trim()) send({ type: 'chat', text: el.value });
      el.value = '';
    };
    main.addEventListener('click', onMainClick);
    main.addEventListener('dblclick', onMainDblClick);
    main.addEventListener('change', onMainChange);
  }

  function fillList(id, html) {
    const el = document.getElementById(id);
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    el.innerHTML = html;
    if (atBottom) el.scrollTop = el.scrollHeight;
  }
  function renderSide() {
    document.getElementById('rc').textContent = S.code;
    document.getElementById('endMatch').hidden = !(S.isHost && S.status === 'playing');
    document.getElementById('spec').textContent = S.spectators ? `· ${S.spectators} watching` : '';
    fillList('log', S.log.map((l) => `<div>${withTiles(l.text)}</div>`).join(''));
    fillList('chat', S.chat.length ? S.chat.map((c) => `<div><b>${esc(c.name)}:</b> ${esc(c.text)}</div>`).join('') : '<div class="muted">No messages yet.</div>');
  }

  function renderMain() {
    main.innerHTML = S.status === 'lobby' || !S.game ? lobbyHTML() : gameHTML();
  }

  // ---------------------------------------------------------------- lobby
  function lobbyHTML() {
    const host = S.isHost;
    const st = S.settings;
    const seat = (x, i) => {
      if (x) {
        return `<div class="seat-card">
          <div class="seat-n">Seat ${i + 1}</div>
          <div class="seat-name">${x.isBot ? '🤖 ' : ''}${esc(x.name)}${x.account ? ' <span class="acct" title="Signed in: this match is saved to their history">✓</span>' : ''}${i === S.mySeat ? ' <span class="you">you</span>' : ''}</div>
          ${!x.connected ? '<div class="off">offline</div>' : ''}
          ${x.isBot ? botLevelHTML(x, i, host) : ''}
          ${host && i !== S.mySeat ? `<button class="small ghost" data-act="kick" data-seat="${i}">Remove</button>` : ''}
          ${i === S.mySeat ? '<button class="small ghost" data-act="stand">Stand up</button>' : ''}
        </div>`;
      }
      return `<div class="seat-card empty">
        <div class="seat-n">Seat ${i + 1}</div>
        <div class="seat-name muted">Empty</div>
        ${S.mySeat < 0 ? `<button class="small" data-act="sit" data-seat="${i}">Sit here</button>` : ''}
        ${host ? '<button class="small ghost" data-act="addBot">Add bot</button>' : ''}
      </div>`;
    };
    const botLevelHTML = (x, i, canEdit) =>
      canEdit
        ? `<select class="level-pick" data-botlevel="${i}">${LEVELS.map(([v, l]) => `<option value="${v}" ${x.level === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`
        : `<span class="level-tag">${LEVEL_NAME[x.level] || 'Medium'}</span>`;
    const sel = (key, opts, label) => `<label>${label}<select data-setting="${key}" ${host ? '' : 'disabled'}>${opts
      .map(([v, l]) => `<option value="${v}" ${st[key] === v ? 'selected' : ''}>${l}</option>`)
      .join('')}</select></label>`;
    const full = S.seats.every(Boolean);
    return `<div class="lobby">
      <h2>Room ${esc(S.code)}</h2>
      <div class="invite">Invite friends with this link: <code>${esc(inviteLink())}</code> <button class="small" data-act="copy">Copy</button></div>
      <div class="seats">${S.seats.map(seat).join('')}</div>
      <div class="settings">
        ${sel('rounds', [[1, 'East round only (≈4+ hands)'], [2, 'East + South (≈8+ hands)'], [4, 'Full game, all 4 winds']], 'Match length')}
        ${sel('minFan', [[0, 'No minimum'], [1, '1 fan'], [3, '3 fan (HK standard)']], 'Minimum fan to win')}
        ${sel('turnSeconds', [[15, '15 s'], [30, '30 s'], [60, '60 s'], [120, '2 min']], 'Turn timer')}
        ${sel('claimSeconds', [[5, '5 s'], [10, '10 s'], [20, '20 s']], 'Claim window')}
        ${sel('botSpeed', [[1, 'Quick (about 1 s per move)'], [1.5, 'Relaxed (about 1.5 s)'], [2.5, 'Slow (about 2.5 s)']], 'Bot speed')}
      </div>
      ${host
        ? `<button class="primary big" data-act="start" ${full ? '' : 'disabled'}>${full ? 'Start match' : 'Waiting for 4 players — add bots to fill seats'}</button>`
        : `<p class="muted">Waiting for the host to start the match…</p>`}
      ${rulesHTML()}
    </div>`;
  }

  function rulesHTML() {
    return `<details class="rules"><summary>How to play</summary>
      <p>Build a hand of <b>four sets and a pair</b> (14 tiles). A set is a <b>chow</b> (run of three in one suit, e.g. ${tileHTML('s3', 'xs')}${tileHTML('s4', 'xs')}${tileHTML('s5', 'xs')}), a <b>pung</b> (three alike) or a <b>kong</b> (four alike, draws a replacement tile). Seven pairs and thirteen orphans also win.</p>
      <p>On your turn you draw, then discard. When someone discards you may claim it: <b>Win</b> beats <b>Pung/Kong</b>, which beats <b>Chow</b>; only the next player may chow. Flowers and seasons are set aside automatically and replaced.</p>
      <p><b>Scoring (fan):</b> self-drawn 1, concealed hand 1, no bonus tiles 1, own flower/season 1 each, all chows 1, dragon pung 1, seat/prevailing wind pung 1, all pungs 3, half flush 3, seven pairs 4, small three dragons 5, full flush 7, great three dragons 8, all honours 10, small four winds 10, thirteen orphans / great four winds 13 (limit).</p>
      <p><b>Payment:</b> a hand is worth 1, 2, 4, 8, 16, 24, 32, 48… points by fan. Self-draw: each opponent pays that. Win on a discard: the discarder pays double. The dealer keeps the deal on a win or draw.</p>
    </details>`;
  }

  // ---------------------------------------------------------------- game
  const nm = (s) => (S.seats[s] ? S.seats[s].name : `Seat ${s + 1}`);

  function meldHTML(m, size) {
    return `<div class="meld">${m.tiles
      .map((t, k) => {
        if (m.type === 'kong' && m.concealed && (k === 0 || k === 3)) return tileHTML('x', size);
        return tileHTML(t, size + (m.claimed && t === m.claimed ? ' claimed' : ''));
      })
      .join('')}</div>`;
  }

  function plateHTML(s, g) {
    const p = g.players[s];
    const x = S.seats[s];
    const active = (g.phase === 'discard' && g.turn === s) || (g.phase === 'claim' && g.lastDiscard && g.lastDiscard.from === s);
    return `<div class="plate ${g.phase === 'discard' && g.turn === s ? 'active' : ''}">
      <span class="wind" title="${WIND_EN[p.seatWind]} seat">${WIND_CH[p.seatWind]}</span>
      <span class="pname">${x.isBot ? '🤖 ' : ''}${esc(x.name)}${s === S.mySeat ? ' <span class="you">you</span>' : ''}</span>
      ${x.isBot ? `<span class="level-tag">${LEVEL_NAME[x.level] || 'Medium'}</span>` : ''}
      ${s === g.dealer ? '<span class="badge" title="Dealer">莊</span>' : ''}
      ${!x.connected && !x.isBot ? '<span class="off">offline · auto</span>' : ''}
      <span class="score ${x.score > 0 ? 'pos' : x.score < 0 ? 'neg' : ''}">${x.score}</span>
      ${active && g.phase === 'discard' ? '<span class="thinking">●</span>' : ''}
    </div>`;
  }

  function opponentHTML(s, pos, g) {
    const p = g.players[s];
    const hidden = p.hand ? p.hand.map((t) => tileHTML(t, 'sm')).join('') : Array.from({ length: p.count }, () => tileHTML('x', pos === 'top' ? 'xs' : 'side')).join('');
    return `<section class="seat seat-${pos}">
      ${plateHTML(s, g)}
      <div class="flowers">${p.flowers.map((t) => tileHTML(t, 'xs')).join('')}</div>
      <div class="melds">${p.melds.map((m) => meldHTML(m, 'xs')).join('')}</div>
      <div class="hidden-hand">${hidden}</div>
    </section>`;
  }

  function myAreaHTML(s, g) {
    const p = g.players[s];
    const o = g.options;
    const canDiscard = o && o.type === 'turn';
    const hand = p.hand
      .map((t, i) => {
        const key = `h${i}`;
        return tileHTML(t, `lg ${canDiscard ? 'pick' : ''} ${selected === key ? 'sel' : ''}`, `data-act="tile" data-key="${key}" data-t="${t}"`);
      })
      .join('');
    const drawn = p.drawn ? `<span class="gap"></span>${tileHTML(p.drawn, `lg drawn ${canDiscard ? 'pick' : ''} ${selected === 'd' ? 'sel' : ''}`, `data-act="tile" data-key="d" data-t="${p.drawn}"`)}` : '';
    return `<section class="seat seat-bottom">
      <div class="actions">${actionsHTML(g)}</div>
      <div class="my-row">
        <div class="my-melds">${p.melds.map((m) => meldHTML(m, 'sm')).join('')}${p.flowers.map((t) => tileHTML(t, 'sm flower')).join('')}</div>
        <div class="my-hand">${hand}${drawn}</div>
      </div>
      ${plateHTML(s, g)}
    </section>`;
  }

  function timerHTML() {
    return deadlineAt ? '<span class="timer" data-timer></span>' : '';
  }

  function actionsHTML(g) {
    const o = g.options;
    if (!o) {
      if (S.mySeat < 0) return '<span class="muted">You are watching this game.</span>';
      if (g.phase === 'discard') return `<span class="muted">Waiting for ${esc(nm(g.turn))}…</span>`;
      if (g.phase === 'claim') return `<span class="muted">Others may claim the discard…</span>`;
      return '';
    }
    if (o.type === 'turn') {
      let h = `<span class="prompt">Your turn — click a tile to select, click again to discard</span>${timerHTML()}`;
      if (selected) h += `<button class="primary" data-act="discard">Discard</button>`;
      if (o.tsumo) h += `<button class="win" data-act="tsumo">自摸 Win (${o.tsumo.fan} fan)</button>`;
      for (const k of o.kongs) h += `<button data-act="kong" data-tile="${k.tile}">槓 Kong ${tileHTML(k.tile, 'xs')}</button>`;
      return h;
    }
    if (o.type === 'claim') {
      let h = `<span class="prompt">${esc(nm(o.from))} discarded ${tileHTML(o.tile, 'sm')}</span>${timerHTML()}`;
      if (o.win) h += `<button class="win" data-act="claim" data-action="win">食糊 Win (${o.win.fan} fan)</button>`;
      if (o.kong) h += `<button data-act="claim" data-action="kong">槓 Kong</button>`;
      if (o.pung) h += `<button data-act="claim" data-action="pung">碰 Pung</button>`;
      for (const ch of o.chows) h += `<button data-act="claim" data-action="chow" data-tiles="${ch.join(',')}">吃 Chow ${ch.map((t) => tileHTML(t, 'xs')).join('')}</button>`;
      h += `<button class="ghost" data-act="claim" data-action="pass">Pass</button>`;
      return h;
    }
    if (o.type === 'waiting') return '<span class="muted">Waiting for other players to decide…</span>';
    return '';
  }

  function gameHTML() {
    const g = S.game;
    const me = S.mySeat;
    const base = me >= 0 ? me : 0;
    const posOf = (s) => ['bottom', 'right', 'top', 'left'][(s - base + 4) % 4];
    let seats = '';
    for (let s = 0; s < 4; s++) {
      const pos = posOf(s);
      seats += pos === 'bottom' && me >= 0 ? myAreaHTML(s, g) : pos === 'bottom' ? opponentHTML(s, 'bottom', g) : opponentHTML(s, pos, g);
    }
    let ponds = '';
    for (let s = 0; s < 4; s++) {
      const p = g.players[s];
      const last = g.lastDiscard && g.lastDiscard.from === s;
      ponds += `<div class="pond pond-${posOf(s)} ${g.phase === 'discard' && g.turn === s ? 'turn' : ''}">${p.discards
        .map((t, k) => tileHTML(t, `sm ${last && k === p.discards.length - 1 ? 'last' : ''}`))
        .join('')}</div>`;
    }
    const info = `<div class="info">
      <div class="round">${WIND_CH[g.roundWind]}<small>${WIND_EN[g.roundWind]} round</small></div>
      <div>Hand ${g.handNo}</div>
      <div class="wall">${g.wall} tiles left</div>
      ${g.phase !== 'ended' ? timerHTML() : ''}
    </div>`;
    return `<div class="board">${seats}<div class="center">${ponds}${info}</div></div>${g.phase === 'ended' ? resultHTML(g) : ''}`;
  }

  function resultHTML(g) {
    const r = g.result;
    let h = '<div class="overlay"><div class="modal">';
    if (r.type === 'stopped') {
      h += `<h2>Match ended</h2><p class="muted">${esc(g.endedBy || 'The host')} ended the match before this hand finished. Scores from completed hands stand.</p>`;
    } else if (r.type === 'draw') {
      h += '<h2>Draw game 流局</h2><p class="muted">The wall ran out with no winner. The dealer keeps the deal.</p>';
    } else {
      const w = r.winner;
      const p = g.players[w];
      let marked = false;
      const handTiles = p.hand
        .map((t) => {
          const isWin = !marked && t === r.tile;
          if (isWin) marked = true;
          return tileHTML(t, `sm ${isWin ? 'winning' : ''}`);
        })
        .join('');
      h += `<h2>${esc(nm(w))} wins! <span class="how">${r.selfDraw ? '自摸 self-drawn' : `食糊 off ${esc(nm(r.from))}'s discard`}</span></h2>
        <div class="win-hand">${p.melds.map((m) => meldHTML(m, 'sm')).join('')}<div class="meld">${handTiles}</div>${p.flowers.length ? `<div class="meld">${p.flowers.map((t) => tileHTML(t, 'xs')).join('')}</div>` : ''}</div>
        <table class="fan">${r.items.map((it) => `<tr><td>${esc(it.name)}</td><td>${it.fan}</td></tr>`).join('')}
          <tr class="total"><td>Total${r.limit ? ' (limit hand)' : ''}</td><td>${r.fan} fan</td></tr></table>
        <div class="pays">${r.pay
          .map((v, i) => `<div><span>${esc(nm(i))}</span><b class="${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${v > 0 ? '+' : ''}${v}</b></div>`)
          .join('')}</div>`;
    }
    h += `<details class="others"><summary>Show everyone's hands</summary>${[0, 1, 2, 3]
      .filter((i) => r.type !== 'win' || i !== r.winner)
      .map((i) => `<div class="other-hand"><span>${esc(nm(i))}</span>${g.players[i].melds.map((m) => meldHTML(m, 'xs')).join('')}<div class="meld">${g.players[i].hand.map((t) => tileHTML(t, 'xs')).join('')}</div></div>`)
      .join('')}</details>`;

    if (S.status === 'finished') {
      const rank = [0, 1, 2, 3].sort((a, b) => S.seats[b].score - S.seats[a].score);
      const medal = ['🥇', '🥈', '🥉', '4th'];
      if (g.endedBy && r.type !== 'stopped') h += `<p class="muted">${esc(g.endedBy)} ended the match after this hand.</p>`;
      h += `<h3>Final standings</h3><div class="standings">${rank
        .map((i, k) => `<div><span>${medal[k]} ${esc(nm(i))}</span><b class="${S.seats[i].score > 0 ? 'pos' : S.seats[i].score < 0 ? 'neg' : ''}">${S.seats[i].score}</b></div>`)
        .join('')}</div>`;
      h += S.isHost
        ? '<div class="btns"><button class="primary" data-act="rematch">Play again</button><button class="ghost" data-act="toLobby">Back to lobby</button></div>'
        : '<div class="btns"><span class="muted">Waiting for the host to start a rematch…</span><button class="ghost" data-act="leave">Leave room</button></div>';
    } else {
      const readyN = g.ready.filter(Boolean).length;
      const o = g.options;
      h += `<div class="btns">${o && o.type === 'next' ? '<button class="primary" data-act="next">Next hand</button>' : ''}<span class="muted">${readyN}/4 ready · next hand starts automatically ${timerHTML()}</span></div>`;
    }
    return h + '</div></div>';
  }

  // ---------------------------------------------------------------- input
  function onMainClick(e) {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const a = el.dataset.act;
    switch (a) {
      case 'copy':
        return copyInvite();
      case 'sit':
      case 'kick':
        return send({ type: a, seat: Number(el.dataset.seat) });
      case 'addBot':
      case 'start':
      case 'stand':
      case 'tsumo':
      case 'next':
      case 'rematch':
      case 'toLobby':
      case 'leave':
        return send({ type: a });
      case 'kong':
        return send({ type: 'kong', tile: el.dataset.tile });
      case 'claim':
        return send({ type: 'claim', action: el.dataset.action, tiles: el.dataset.tiles ? el.dataset.tiles.split(',') : undefined });
      case 'discard': {
        const t = selectedTile();
        if (t) send({ type: 'discard', tile: t });
        selected = null;
        return;
      }
      case 'tile': {
        const o = S.game && S.game.options;
        if (!o || o.type !== 'turn') return;
        if (selected === el.dataset.key) {
          send({ type: 'discard', tile: el.dataset.t });
          selected = null;
        } else {
          selected = el.dataset.key;
          renderMain();
        }
      }
    }
  }
  function onMainDblClick(e) {
    const el = e.target.closest('[data-act="tile"]');
    const o = S && S.game && S.game.options;
    if (el && o && o.type === 'turn') {
      send({ type: 'discard', tile: el.dataset.t });
      selected = null;
    }
  }
  function selectedTile() {
    const el = main.querySelector(`[data-act="tile"][data-key="${selected}"]`);
    return el && el.dataset.t;
  }
  function onMainChange(e) {
    const lv = e.target.closest('[data-botlevel]');
    if (lv) return send({ type: 'botLevel', seat: Number(lv.dataset.botlevel), level: lv.value });
    const el = e.target.closest('[data-setting]');
    if (el) send({ type: 'settings', settings: { [el.dataset.setting]: Number(el.value) } });
  }
  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    const o = S && S.game && S.game.options;
    if (!o) return;
    if (e.key === 'Escape' && selected) {
      selected = null;
      renderMain();
    }
    if (o.type === 'claim' && (e.key === 'p' || e.key === ' ')) {
      e.preventDefault();
      send({ type: 'claim', action: 'pass' });
    }
  });

  setInterval(() => {
    const left = deadlineAt ? Math.max(0, Math.ceil((deadlineAt - Date.now()) / 1000)) : null;
    document.querySelectorAll('[data-timer]').forEach((el) => {
      el.textContent = left == null ? '' : `${left}s`;
      el.classList.toggle('urgent', left != null && left <= 5);
    });
  }, 250);

  render();
  connect();
})();
