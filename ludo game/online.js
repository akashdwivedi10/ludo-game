/*
 * Online play. Browsers talk to each other directly (WebRTC); the free PeerJS
 * service is only used to introduce them to each other through the room code.
 *
 * The player who makes the link is the host. The host rolls every die and
 * passes on every move, and all players run the same turn loop on the results.
 * So the only things sent during a game are numbered events:
 *   { t: 'roll', n, value }   and   { t: 'move', n, token }
 * Text messages and the list of who is in voice chat go through the host too.
 */
const Online = (() => {
  const LIBRARY = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js';
  const LIBRARY_HASH = 'sha256-dgTYwxvsTxNLDRXC2AsdCV6hivAFNU9DnxQpH817QWg=';
  const ID_PREFIX = 'ludo-live-';
  const SESSION_KEY = 'ludo-online'; // per tab, so a reload rejoins the same game
  const MAX_PLAYERS = 4;
  const CHAT_LENGTH = 120; // characters per message
  const SEAT_COLORS = { 1: [0], 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 3] };

  const PING_EVERY = 3000;
  const SILENT_AFTER = 12000; // no message for this long means the player is gone
  const COVER_AFTER = 20000; // then the computer plays their turns until they return
  const RETRY_AFTER = 3000;
  const CONNECT_TIMEOUT = 15000;

  // Set by script.js.
  const handlers = {
    lobby() {}, start() {}, lost() {}, ended() {}, presence() {},
    chat() {}, voice() {}, call() {}, closed() {},
  };

  let s = null; // the current session, or null when not online

  /* ---------- Helpers ---------- */

  function randomCode() {
    const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
    return Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => letters[b % letters.length]).join('');
  }
  const isRoom = (text) => /^[a-z0-9]{10}$/.test(text || '');
  const cleanName = (text, fallback) => String(text || '').trim().slice(0, 14) || fallback;

  const cleanText = (text) => (typeof text === 'string' ? text.trim().slice(0, CHAT_LENGTH) : '');

  function loadLibrary() {
    if (window.Peer) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = LIBRARY;
      script.integrity = LIBRARY_HASH;
      script.crossOrigin = 'anonymous';
      script.onload = resolve;
      script.onerror = () => { script.remove(); reject(new Error('offline')); };
      document.head.append(script);
    });
  }

  function remember() {
    const { role, room, client, name, n, state } = s;
    const clients = role === 'host' ? s.clients.map(({ id, tag, name: who }) => ({ id, tag, name: who })) : undefined;
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ role, room, client, name, n, state, clients }));
    } catch { /* reloading will not rejoin, nothing else breaks */ }
  }
  function remembered() {
    try { return JSON.parse(sessionStorage.getItem(SESSION_KEY)); } catch { return null; }
  }

  function send(conn, message) {
    if (!conn || !conn.open) return false;
    try {
      conn.send(message);
      return true;
    } catch { return false; } // the heartbeat will notice
  }

  /** Room links keep the current address and add the room code to it. */
  function link(room = s.room) {
    const url = new URL(location.href);
    url.search = `?room=${room}`;
    url.hash = '';
    return url.href;
  }
  function setAddress(room) {
    try { history.replaceState(null, '', room ? `?room=${room}` : location.pathname); } catch { /* file:// */ }
  }

  function begin(session) {
    close();
    s = { n: 0, state: null, seat: 0, voice: null, waiting: null, timers: [], ...session };
    setAddress(s.room);
    return s;
  }

  function close() {
    if (!s) return;
    s.timers.forEach(clearInterval);
    clearTimeout(s.retry);
    if (s.peer) s.peer.destroy();
    s = null;
    handlers.closed();
  }

  /* ---------- Host ---------- */

  async function host(name, saved = null) {
    const me = begin({
      role: 'host',
      room: saved ? saved.room : randomCode(),
      name: saved ? saved.name : cleanName(name, 'Player 1'),
      n: saved ? saved.n : 0,
      state: saved ? saved.state : null,
      clients: saved ? saved.clients.map((c) => ({ ...c, conn: null, since: Date.now(), request: null, voice: null })) : [],
    });
    me.nextTag = 1 + Math.max(0, ...me.clients.map((c) => c.tag)); // tags stay the same when seats shift
    await loadLibrary();
    if (s !== me) return;
    await openRoom(me, Boolean(saved));
    if (s !== me) return;
    me.timers.push(setInterval(hostTick, 1000));
    remember();
    if (me.state) {
      me.online = presence();
      handlers.start(me.state, 0);
    } else announceLobby();
  }

  /** Claims the room code. After a reload the old claim can linger, so keep trying. */
  function openRoom(me, patient) {
    return new Promise((resolve, reject) => {
      const attempt = () => {
        if (s !== me) return;
        const peer = new Peer(ID_PREFIX + me.room);
        me.peer = peer;
        let opened = false;
        peer.on('open', () => { opened = true; resolve(); });
        peer.on('connection', (conn) => { if (s === me) greet(conn); });
        peer.on('call', (call) => { if (s === me) handlers.call(call); });
        peer.on('disconnected', () => {
          // Lost the introduction service. Players already connected are unaffected.
          if (opened) setTimeout(() => { if (s === me && !peer.destroyed && peer.disconnected) peer.reconnect(); }, RETRY_AFTER);
        });
        peer.on('error', (error) => {
          if (opened) return;
          peer.destroy();
          if (patient) me.retry = setTimeout(attempt, RETRY_AFTER);
          else reject(error);
        });
      };
      attempt();
    });
  }

  function greet(conn) {
    let client = null;
    conn.on('data', (message) => {
      if (!s || s.role !== 'host' || !message || typeof message !== 'object') return;
      if (!client) {
        if (message.t === 'hello') client = admit(conn, message);
        return;
      }
      if (client.conn !== conn) return; // replaced by a newer connection
      client.seen = Date.now();
      if (message.t === 'request') { client.request = message; answerWaiting(); }
      if (message.t === 'resync') sync(client);
      if (message.t === 'chat') relayChat(client.tag, message.text);
      if (message.t === 'voice') {
        client.voice = message.voice ? { muted: Boolean(message.voice.muted) } : null;
        announceVoice();
      }
      if (message.t === 'bye') drop(client, message.left);
    });
    conn.on('close', () => { if (client && client.conn === conn) drop(client); });
  }

  function admit(conn, hello) {
    const id = String(hello.client).slice(0, 40);
    let client = s.clients.find((c) => c.id === id);
    // Someone who closed the tab and opened the link again gets the empty seat back.
    if (!client && s.state) client = s.clients.find((c) => !c.conn);
    if (!client && (s.state || s.clients.length >= MAX_PLAYERS - 1)) {
      send(conn, { t: 'full' });
      return null;
    }
    if (!client) {
      client = { name: '', tag: s.nextTag++ };
      s.clients.push(client);
    }
    if (client.conn) client.conn.close();
    if (!s.state) client.name = cleanName(hello.name, '');
    Object.assign(client, { id, conn, seen: Date.now(), request: null, left: false, voice: null });
    remember();
    if (s.state) { sync(client); announcePresence(); }
    else announceLobby();
    announceVoice();
    return client;
  }

  function drop(client, left = false) {
    if (!s || !client.conn) return;
    const { conn } = client;
    client.conn = null;
    client.since = Date.now();
    client.left = Boolean(left);
    client.voice = null;
    conn.close();
    if (s.state) announcePresence();
    else {
      s.clients = s.clients.filter((c) => c !== client);
      announceLobby();
    }
    announceVoice();
    remember();
  }

  function hostTick() {
    const now = Date.now();
    s.tick = (s.tick || 0) + 1;
    [...s.clients].forEach((client) => {
      if (client.conn && now - client.seen > SILENT_AFTER) drop(client);
      else if (s.tick % (PING_EVERY / 1000) === 0) send(client.conn, { t: 'ping' });
    });
    answerWaiting();
  }

  const broadcast = (message) => s.clients.forEach((c) => send(c.conn, message));
  const sync = (client) =>
    send(client.conn, { t: 'sync', state: s.state, n: s.n, seat: s.clients.indexOf(client) + 1, online: presence() });
  const presence = () => [true, ...s.clients.map((c) => Boolean(c.conn))];

  function announcePresence() {
    s.online = presence();
    broadcast({ t: 'presence', online: s.online });
    handlers.presence();
  }

  function lobbyPlayers() {
    const people = [{ name: s.name, tag: 0 }, ...s.clients];
    return people.map(({ name, tag }, i) => ({
      color: SEAT_COLORS[people.length][i], name: name || `Player ${i + 1}`, bot: null, tag,
    }));
  }
  function announceLobby() {
    const players = lobbyPlayers();
    s.clients.forEach((c, i) => send(c.conn, { t: 'lobby', players, seat: i + 1 }));
    handlers.lobby(players, 0);
  }

  function relayChat(tag, text) {
    text = cleanText(text);
    if (!text) return;
    const { name } = (s.state ? s.state.players : lobbyPlayers()).find((p) => p.tag === tag);
    const message = { tag, name, text };
    broadcast({ t: 'chat', message });
    handlers.chat(message);
  }

  function announceVoice() {
    if (!s.peer || !s.peer.id) return;
    const list = [{ voice: s.voice, conn: { peer: s.peer.id } }, ...s.clients]
      .map(({ voice, conn }, seat) => voice && conn && { seat, peer: conn.peer, muted: voice.muted })
      .filter(Boolean);
    broadcast({ t: 'voice', list });
    handlers.voice(list);
  }

  /** Starts a new game with everyone in the room. */
  function startGame() {
    const players = s.state ? s.state.players : lobbyPlayers();
    s.state = Ludo.create(players);
    s.n = 0;
    s.waiting = null;
    s.online = presence();
    s.clients.forEach((c) => { c.request = null; sync(c); });
    remember();
    handlers.start(s.state, 0);
  }

  /** Waits for a player's request, or covers for them once they have been gone a while. */
  function waitForRequest(action, player) {
    return new Promise((resolve) => {
      s.waiting = { action, client: s.clients[player - 1], resolve };
      answerWaiting();
    });
  }
  function answerWaiting() {
    const w = s.waiting;
    if (!w) return;
    const { client } = w;
    const { request } = client;
    if (request && request.n === s.n + 1 && request.action === w.action) {
      client.request = null;
      s.waiting = null;
      w.resolve(request.token);
    } else if (!client.conn && (client.left || Date.now() - client.since > COVER_AFTER)) {
      s.waiting = null;
      w.resolve(null);
    }
  }

  /* ---------- Guest ---------- */

  async function join(room, name, saved = null) {
    const me = begin({
      role: 'guest',
      room,
      client: saved ? saved.client : randomCode(),
      name: saved ? saved.name : cleanName(name, ''),
      queue: [],
      joined: false,
      patient: Boolean(saved),
    });
    await loadLibrary();
    if (s !== me) return;
    me.timers.push(setInterval(guestTick, PING_EVERY));
    await connect(me);
  }

  /** Resolves once in the room. Only the first try can fail; after that it keeps retrying. */
  function connect(me) {
    return new Promise((resolve, reject) => {
      const peer = new Peer();
      let over = false;
      me.peer = peer;
      me.conn = null;
      me.greeted = false;

      const fail = (reason) => {
        if (over || s !== me) return;
        over = true;
        clearTimeout(timer);
        peer.destroy();
        me.conn = null;
        if (!me.joined && !me.patient) return reject(new Error(reason));
        handlers.lost();
        me.retry = setTimeout(() => { if (s === me) connect(me).then(resolve, reject); }, RETRY_AFTER);
      };
      const timer = setTimeout(() => fail('timeout'), CONNECT_TIMEOUT);
      me.fail = fail;

      // Once connected to the host, trouble with the introduction service doesn't matter.
      peer.on('error', (error) => { if (!(me.conn && me.conn.open)) fail(error.type); });
      peer.on('disconnected', () => {
        // Calls are set up through the introduction service, so get back to it.
        setTimeout(() => { if (s === me && me.peer === peer && !peer.destroyed && peer.disconnected) peer.reconnect(); }, RETRY_AFTER);
      });
      peer.on('call', (call) => { if (s === me) handlers.call(call); });
      peer.on('open', () => {
        if (me.conn) return; // back on the introduction service, still connected to the host
        if (s !== me) return peer.destroy();
        const conn = peer.connect(ID_PREFIX + me.room, { reliable: true, serialization: 'json' });
        me.conn = conn;
        conn.on('open', () => send(conn, { t: 'hello', client: me.client, name: me.name }));
        conn.on('close', () => fail('closed'));
        conn.on('error', () => fail('closed'));
        conn.on('data', (message) => {
          if (s !== me || me.conn !== conn || !message || typeof message !== 'object') return;
          clearTimeout(timer);
          me.seen = Date.now();
          if (message.t === 'full') {
            close();
            setAddress(null);
            forget();
            reject(new Error('full'));
            return;
          }
          if (!me.joined) { me.joined = true; remember(); }
          resolve();
          if (!me.greeted) {
            me.greeted = true;
            if (me.voice) send(conn, { t: 'voice', voice: me.voice }); // still in voice after reconnecting
          }
          receive(message);
        });
      });
    });
  }

  function receive(message) {
    if (message.t === 'lobby') {
      s.seat = Number(message.seat);
      handlers.lobby(cleanPlayers(message.players), s.seat);
    } else if (message.t === 'sync') {
      const state = cleanState(message.state);
      if (!state) return;
      Object.assign(s, { seat: Number(message.seat), n: Number(message.n), online: message.online, queue: [], waiting: null });
      handlers.start(state, s.seat);
    } else if (message.t === 'presence') {
      s.online = message.online;
      handlers.presence();
    } else if (message.t === 'roll' || message.t === 'move') {
      s.queue.push(message);
      nextEvent();
    } else if (message.t === 'chat') {
      const { tag, name, text } = message.message || {};
      const clean = { tag: Number(tag) || 0, name: cleanName(name, 'Player'), text: cleanText(text) };
      if (clean.text) handlers.chat(clean);
    } else if (message.t === 'voice') {
      handlers.voice((Array.isArray(message.list) ? message.list : [])
        .filter((v) => v && Number.isInteger(v.seat) && typeof v.peer === 'string')
        .map((v) => ({ seat: v.seat, peer: v.peer, muted: Boolean(v.muted) })));
    } else if (message.t === 'ended') {
      leave();
      handlers.ended();
    }
  }

  function guestTick() {
    if (!s.conn || !s.joined) return;
    if (Date.now() - s.seen > SILENT_AFTER) s.fail('silent');
    else send(s.conn, { t: 'ping' });
  }

  /** Hands the next event to the turn loop, in order. Asks for a fresh copy if one is off. */
  function nextEvent() {
    if (!s.waiting || !s.queue.length) return;
    const { type, isValid, resolve } = s.waiting;
    const event = s.queue.shift();
    if (event.t !== type || event.n !== s.n + 1 || !isValid(event)) {
      send(s.conn, { t: 'resync' });
      return;
    }
    s.waiting = null;
    s.n = event.n;
    resolve(event);
  }
  function waitForEvent(type, isValid) {
    return new Promise((resolve) => {
      s.waiting = { type, isValid, resolve };
      nextEvent();
    });
  }

  function cleanPlayers(players) {
    return (Array.isArray(players) ? players : []).slice(0, MAX_PLAYERS).map((p, i) => ({
      color: Number(p.color) & 3,
      name: cleanName(p.name, `Player ${i + 1}`),
      bot: null,
      tag: Number(p.tag) || 0,
    }));
  }
  function cleanState(state) {
    const players = cleanPlayers(state && state.players);
    const inRange = (x, low, high) => Number.isInteger(x) && x >= low && x <= high;
    const ok = players.length >= 2
      && new Set(players.map((p) => p.color)).size === players.length
      && Array.isArray(state.tokens) && state.tokens.length === players.length
      && state.tokens.every((list) => Array.isArray(list) && list.length === 4 && list.every((p) => inRange(p, Ludo.BASE, Ludo.HOME)))
      && inRange(state.turn, 0, players.length - 1)
      && ['roll', 'move', 'pass', 'over'].includes(state.phase)
      && (state.die === null || inRange(state.die, 1, 6))
      && Array.isArray(state.ranks) && state.ranks.every((p) => inRange(p, 0, players.length - 1));
    if (!ok) return null;
    return { ...state, players, sixes: Number(state.sixes) || 0, forfeit: Boolean(state.forfeit) };
  }

  /* ---------- Used by the turn loop ---------- */

  /** Gets the die value for this turn. Guests ask the host for it. */
  async function roll(state) {
    if (s.role === 'host') {
      if (state.turn !== s.seat) await waitForRequest('roll', state.turn);
      const value = 1 + Math.floor(Math.random() * 6);
      s.n += 1;
      broadcast({ t: 'roll', n: s.n, value });
      return value;
    }
    if (state.turn === s.seat) send(s.conn, { t: 'request', action: 'roll', n: s.n + 1 });
    const event = await waitForEvent('roll', (e) => Number.isInteger(e.value) && e.value >= 1 && e.value <= 6);
    return event.value;
  }

  /** Settles which piece moves. `token` is this player's own choice, if it is their turn. */
  async function move(state, token) {
    const legal = Ludo.legalMoves(state);
    if (s.role === 'host') {
      if (state.turn !== s.seat) {
        token = await waitForRequest('move', state.turn);
        if (!legal.includes(token)) token = Ludo.chooseMove(state);
      }
      s.n += 1;
      broadcast({ t: 'move', n: s.n, token });
      return token;
    }
    if (state.turn === s.seat) send(s.conn, { t: 'request', action: 'move', n: s.n + 1, token });
    const event = await waitForEvent('move', (e) => legal.includes(e.token));
    return event.token;
  }

  /** Keeps the host's copy, so a reload can carry on with the same game. */
  function save(state) {
    if (s.role !== 'host') return;
    s.state = state;
    remember();
  }

  /* ---------- Chat ---------- */

  /** Returns false if the message could not be sent. */
  function sendChat(text) {
    if (!s) return false;
    if (s.role === 'guest') return send(s.conn, { t: 'chat', text });
    relayChat(0, text);
    return true;
  }

  /** Tells everyone whether this player is in voice: null, or { muted }. */
  function setVoice(voice) {
    if (!s) return;
    s.voice = voice;
    if (s.role === 'host') announceVoice();
    else send(s.conn, { t: 'voice', voice });
  }

  /* ---------- Leaving and coming back ---------- */

  function forget() {
    try { sessionStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
  }

  function leave() {
    if (!s) return;
    const old = s;
    if (old.role === 'host') broadcast({ t: 'ended' });
    else send(old.conn, { t: 'bye', left: true });
    old.timers.forEach(clearInterval);
    clearTimeout(old.retry);
    s = null;
    setTimeout(() => old.peer && old.peer.destroy(), 500); // let the goodbye go out first
    forget();
    setAddress(null);
    handlers.closed();
  }

  /** What the address and this tab's memory say to do on load. */
  function startup() {
    const room = new URLSearchParams(location.search).get('room');
    if (!isRoom(room)) return { action: 'none' };
    const saved = remembered();
    if (saved && saved.room === room) return { action: 'resume', saved };
    return { action: 'invited', room };
  }
  const resume = (saved) => (saved.role === 'host' ? host(saved.name, saved) : join(saved.room, saved.name, saved));

  window.addEventListener('pagehide', () => {
    if (s && s.role === 'guest') send(s.conn, { t: 'bye' });
  });

  return {
    handlers, host, join, resume, startup, startGame, leave, close, link, roll, move, save, sendChat, setVoice,
    get active() { return Boolean(s); },
    get isHost() { return Boolean(s) && s.role === 'host'; },
    get peer() { return s ? s.peer : null; },
    get room() { return s ? s.room : ''; },
    get seat() { return s ? s.seat : -1; },
    isAway: (player) => Boolean(s && s.online && s.online[player] === false),
  };
})();
