/* Interface: draws the board, runs the turn loop, animates moves. */

const COLOR_NAMES = ['Red', 'Green', 'Yellow', 'Blue'];
const SAVE_KEY = 'ludo-game';
const SOUND_KEY = 'ludo-sound';

// Each colour also has its own shape, so pieces can be told apart without colour.
const SHAPES = [
  '<path d="M10 0 20 10 10 20 0 10z"/>',
  '<path d="M10 1 20 19H0z"/>',
  '<circle cx="10" cy="10" r="9"/>',
  '<rect x="1.5" y="1.5" width="17" height="17" rx="2"/>',
];
const shapeSvg = (color) => `<svg viewBox="0 0 20 20" aria-hidden="true">${SHAPES[color]}</svg>`;

const $ = (selector) => document.querySelector(selector);
const boardEl = $('#board');
const statusEl = $('#status');
const setupEl = $('#setup');
const resultsEl = $('#results');
const panelFor = (color) => $(`.panel[data-seat="${color}"]`);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/* ---------- Board geometry (15 x 15 squares) ---------- */

// The 52 shared squares as [column, row], clockwise from red's start.
const TRACK = (() => {
  const cells = [];
  const line = (x, y, dx, dy, n) => {
    for (let i = 0; i < n; i++) cells.push([x + dx * i, y + dy * i]);
  };
  line(1, 6, 1, 0, 5);
  line(6, 5, 0, -1, 6);
  line(7, 0, 0, 0, 1);
  line(8, 0, 0, 1, 6);
  line(9, 6, 1, 0, 6);
  line(14, 7, 0, 0, 1);
  line(14, 8, -1, 0, 6);
  line(8, 9, 0, 1, 6);
  line(7, 14, 0, 0, 1);
  line(6, 14, 0, -1, 6);
  line(5, 8, -1, 0, 6);
  line(0, 7, 0, 0, 1);
  line(0, 6, 0, 0, 1);
  return cells;
})();

const HOME_COLUMN = [
  (i) => [1 + i, 7],
  (i) => [7, 1 + i],
  (i) => [13 - i, 7],
  (i) => [7, 13 - i],
];
const BASE_ORIGIN = [[0, 0], [9, 0], [9, 9], [0, 9]];
const BASE_SLOTS = [[2, 2], [4, 2], [2, 4], [4, 4]];
const HOME_SPOT = [
  { x: 6.5, y: 7.5, dx: 0, dy: 1 },
  { x: 7.5, y: 6.5, dx: 1, dy: 0 },
  { x: 8.5, y: 7.5, dx: 0, dy: 1 },
  { x: 7.5, y: 8.5, dx: 1, dy: 0 },
];

function drawBoard() {
  const fill = ['var(--red)', 'var(--green)', 'var(--yellow)', 'var(--blue)'];
  const square = ([x, y], color) =>
    `<rect x="${x}" y="${y}" width="1" height="1" fill="${color}" stroke="var(--line)" stroke-width=".04"/>`;
  const star = ([x, y]) => {
    const points = Array.from({ length: 10 }, (_, i) => {
      const r = i % 2 ? 0.16 : 0.36;
      const a = (Math.PI / 5) * i - Math.PI / 2;
      return `${(x + 0.5 + r * Math.cos(a)).toFixed(3)},${(y + 0.52 + r * Math.sin(a)).toFixed(3)}`;
    });
    return `<polygon points="${points.join(' ')}" fill="#8b92a8"/>`;
  };

  let svg = '<rect width="15" height="15" rx=".5" fill="#fff"/>';
  TRACK.forEach((cell, i) => {
    const owner = Ludo.START.indexOf(i);
    svg += square(cell, owner >= 0 ? fill[owner] : '#fff');
    if (owner < 0 && Ludo.SAFE.has(i)) svg += star(cell);
  });
  HOME_COLUMN.forEach((column, color) => {
    for (let i = 0; i < 5; i++) svg += square(column(i), fill[color]);
  });

  // Arrows on each start square point the way pieces leave.
  Ludo.START.forEach((index, color) => {
    const [x, y] = TRACK[index];
    svg += `<path d="M-.2-.22 .12 0-.2 .22" transform="translate(${x + 0.5} ${y + 0.5}) rotate(${color * 90})"
      fill="none" stroke="${color === 2 ? 'var(--ink)' : '#fff'}" stroke-width=".13" stroke-linecap="round" stroke-linejoin="round"/>`;
  });

  BASE_ORIGIN.forEach(([x, y], color) => {
    svg += `<rect x="${x}" y="${y}" width="6" height="6" rx=".5" fill="${fill[color]}"/>
      <rect x="${x + 0.9}" y="${y + 0.9}" width="4.2" height="4.2" rx=".7" fill="#fff"/>`;
    BASE_SLOTS.forEach(([sx, sy]) => {
      svg += `<circle cx="${x + sx}" cy="${y + sy}" r=".62" fill="${fill[color]}" fill-opacity=".28"/>`;
    });
  });

  ['6,6 7.5,7.5 6,9', '6,6 9,6 7.5,7.5', '9,6 9,9 7.5,7.5', '6,9 9,9 7.5,7.5'].forEach((points, color) => {
    svg += `<polygon points="${points}" fill="${fill[color]}" stroke="#fff" stroke-width=".06" stroke-linejoin="round"/>`;
  });
  boardEl.innerHTML = `<svg viewBox="0 0 15 15" aria-hidden="true">${svg}</svg>`;
}

/** Centre of a piece's square, in board units. */
function spot(color, token, progress) {
  if (progress === Ludo.BASE) {
    return { x: BASE_ORIGIN[color][0] + BASE_SLOTS[token][0], y: BASE_ORIGIN[color][1] + BASE_SLOTS[token][1] };
  }
  if (progress === Ludo.HOME) return { x: HOME_SPOT[color].x, y: HOME_SPOT[color].y };
  const [x, y] = progress > Ludo.LAST_TRACK
    ? HOME_COLUMN[color](progress - Ludo.LAST_TRACK - 1)
    : TRACK[Ludo.trackCell(color, progress)];
  return { x: x + 0.5, y: y + 0.5 };
}

/* ---------- Pieces ---------- */

let tokenEls = []; // tokenEls[player][token]
let tokenSpots = []; // where each piece is drawn, for tap targeting

function createTokens(players) {
  boardEl.querySelectorAll('.token, .target').forEach((el) => el.remove());
  tokenEls = players.map((player, p) => [0, 1, 2, 3].map((t) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'token';
    el.dataset.color = player.color;
    el.dataset.player = p;
    el.dataset.token = t;
    el.innerHTML = `<span class="token-face">${shapeSvg(player.color)}</span>`;
    boardEl.append(el);
    return el;
  }));
  tokenSpots = players.map(() => []);
}

/** Places every piece, sharing out squares that hold more than one. */
function layoutTokens(players, tokens, moving = null) {
  const groups = new Map();
  tokens.forEach((list, p) => list.forEach((progress, t) => {
    const isMoving = moving && moving.player === p && moving.token === t;
    const { x, y } = spot(players[p].color, t, progress);
    const key = isMoving ? 'moving' : `${x},${y}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ p, t, x, y, progress });
  }));

  groups.forEach((group) => group.forEach((item, i) => {
    let { x, y } = item;
    let scale = 1;
    const n = group.length;
    if (item.progress === Ludo.HOME) {
      const home = HOME_SPOT[players[item.p].color];
      const offset = (i - (n - 1) / 2) * 0.46;
      x += home.dx * offset;
      y += home.dy * offset;
      scale = 0.5;
    } else if (n > 1) {
      const columns = n <= 4 ? 2 : Math.ceil(Math.sqrt(n));
      const rows = Math.ceil(n / columns);
      const gap = 0.92 / columns;
      x += ((i % columns) - (columns - 1) / 2) * gap;
      y += (Math.floor(i / columns) - (rows - 1) / 2) * gap;
      scale = n === 2 ? 0.62 : 1.06 / columns;
    }
    const el = tokenEls[item.p][item.t];
    el.style.left = `${(x / 15) * 100}%`;
    el.style.top = `${(y / 15) * 100}%`;
    el.style.setProperty('--s', scale);
    tokenSpots[item.p][item.t] = { x, y };
  }));
}

function describe(color, token, progress) {
  let place = `${Ludo.HOME - progress} steps from home`;
  if (progress === Ludo.BASE) place = 'in base';
  if (progress === Ludo.HOME) place = 'home';
  return `${COLOR_NAMES[color]} piece ${token + 1}, ${place}`;
}

function setMovable(movable) {
  tokenEls.forEach((list, p) => list.forEach((el, t) => {
    const on = p === game.turn && movable.includes(t);
    el.classList.toggle('movable', on);
    el.tabIndex = on ? 0 : -1;
    el.setAttribute('aria-disabled', String(!on));
    el.setAttribute('aria-label', describe(game.players[p].color, t, game.tokens[p][t]));
  }));
  if (!movable.length) showTarget(null);
}

const targetEl = document.createElement('div');
targetEl.className = 'target';

/** Marks where a piece would land. */
function showTarget(token) {
  if (token === null) return targetEl.remove();
  const progress = Ludo.destination(game.tokens[game.turn][token], game.die);
  const { x, y } = spot(game.players[game.turn].color, token, progress);
  targetEl.style.left = `${(x / 15) * 100}%`;
  targetEl.style.top = `${(y / 15) * 100}%`;
  boardEl.append(targetEl);
}

/* ---------- Die ---------- */

const PIPS = { 1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };
const FACE_ANGLE = { 1: [0, 0], 2: [-90, 0], 3: [0, -90], 4: [0, 90], 5: [90, 0], 6: [0, 180] };

const dieEl = document.createElement('button');
dieEl.type = 'button';
dieEl.className = 'die';
dieEl.innerHTML = `<span class="cube">${Object.entries(PIPS).map(([n, pips]) =>
  `<span class="face" data-n="${n}">${pips.map((c) =>
    `<i style="grid-area:${Math.ceil(c / 3)}/${((c - 1) % 3) + 1}"></i>`).join('')}</span>`).join('')}</span>`;
const cubeEl = dieEl.firstElementChild;
let spins = 0;

function showDie(value) {
  const [x, y] = FACE_ANGLE[value];
  cubeEl.style.transform = `rotateX(${x + spins * 360}deg) rotateY(${y + spins * 360}deg)`;
}

async function animateDie(value) {
  dieEl.setAttribute('aria-label', `Die showing ${value}`);
  spins += 1;
  showDie(value);
  if (!reducedMotion.matches) for (let i = 0; i < 4; i++) setTimeout(() => beep(170 + i * 25, 0.04, 'square', 0.03), i * 110);
  await wait(reducedMotion.matches ? 250 : 820);
}

/* ---------- Sound ---------- */

let soundOn = readStore(SOUND_KEY) !== false;
let audio = null;

function beep(frequency, seconds, type = 'sine', volume = 0.08, delay = 0) {
  if (!soundOn) return;
  try {
    audio = audio || new AudioContext();
    if (audio.state === 'suspended') audio.resume();
    const start = audio.currentTime + delay;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.value = frequency;
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + seconds);
    osc.connect(gain).connect(audio.destination);
    osc.start(start);
    osc.stop(start + seconds);
  } catch { /* no audio available: play silently */ }
}
const tune = (notes, gap = 0.1) => notes.forEach((f, i) => beep(f, 0.22, 'triangle', 0.1, i * gap));

/* ---------- Storage (may be blocked, the game still works without it) ---------- */

function readStore(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function writeStore(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* ignore */ }
}

/* ---------- Turn loop ---------- */

let game = null;
let runId = 0; // changes when a game is left, which stops the old loop
let onRoll = null; // set while waiting for a person to roll
let onPick = null; // set while waiting for a person to choose a piece

/** The person at this screen: the only human vs the computer, or your own seat online. */
const isYou = (player) => (Online.active ? game.players[Online.seat] === player : player.name === 'You');
const nameOf = (player) => (isYou(player) ? 'You' : player.name);
const saveGame = (state) => (Online.active ? Online.save(state) : writeStore(SAVE_KEY, state));
const say = (text) => { statusEl.textContent = text; };

function renderPanels() {
  game.players.forEach((player, p) => {
    const panel = panelFor(player.color);
    const home = game.tokens[p].filter((x) => x === Ludo.HOME).length;
    const place = game.ranks.indexOf(p);
    const active = p === game.turn && game.phase !== 'over';
    panel.classList.toggle('active', active);
    panel.querySelector('.homecount').textContent =
      place >= 0 ? `Finished ${['1st', '2nd', '3rd', '4th'][place]}` : Online.isAway(p) ? 'Disconnected' : `${home}/4 home`;
    panel.classList.toggle('away', Online.isAway(p));
    if (active && dieEl.parentElement !== panel.querySelector('.slot')) panel.querySelector('.slot').append(dieEl);
  });
  const color = game.players[game.turn].color;
  document.body.dataset.room = color;
  dieEl.dataset.color = color;
}

function askForRoll() {
  dieEl.disabled = false;
  dieEl.classList.add('ready');
  dieEl.setAttribute('aria-label', 'Roll the die');
  if (!document.activeElement || document.activeElement === document.body || boardEl.contains(document.activeElement)) {
    dieEl.focus({ preventScroll: true });
  }
  return new Promise((done) => { onRoll = done; }).finally(() => { onRoll = null; });
}

function lockDie() {
  dieEl.disabled = true;
  dieEl.classList.remove('ready');
}

function askForPiece(moves) {
  setMovable(moves);
  return new Promise((done) => { onPick = done; }).finally(() => { onPick = null; });
}

async function animateMove(before, result) {
  const { player, token, path, captured } = result;
  const shown = before.map((list) => [...list]);
  const el = tokenEls[player][token];
  el.classList.add('moving');
  const pause = reducedMotion.matches ? 60 : 170;
  for (const progress of path) {
    shown[player][token] = progress;
    layoutTokens(game.players, shown, { player, token });
    beep(420 + progress * 4, 0.06, 'triangle', 0.06);
    await wait(pause);
  }
  if (captured.length) {
    captured.forEach((c) => {
      shown[c.player][c.token] = Ludo.BASE;
      tokenEls[c.player][c.token].classList.add('returning');
    });
    layoutTokens(game.players, shown, { player, token });
    tune([330, 247, 165], 0.09);
    await wait(500);
    captured.forEach((c) => tokenEls[c.player][c.token].classList.remove('returning'));
  }
  if (result.reachedHome) tune([523, 659, 784]);
  el.classList.remove('moving');
}

function moveSummary(result) {
  const mover = nameOf(game.players[result.player]);
  if (result.captured.length) {
    const names = [...new Set(result.captured.map((c) => nameOf(game.players[c.player])))];
    const victim = names.length === 1 && names[0] === 'You' ? 'your piece' : `${names.join(' and ')}’s piece`;
    return `${mover} sent ${victim} back`;
  }
  if (result.finished) return `${mover} got all four home`;
  if (result.reachedHome) return `${mover} got a piece home`;
  return '';
}

async function runGame() {
  const id = ++runId;
  const stopped = () => id !== runId;

  while (game.phase !== 'over') {
    const player = game.players[game.turn];
    renderPanels();
    layoutTokens(game.players, game.tokens);
    setMovable([]);
    lockDie();
    if (game.die) showDie(game.die);

    if (game.phase === 'roll') {
      if (player.bot) {
        say(`${player.name} is rolling`);
        await wait(550);
      } else if (Online.active && !isYou(player)) {
        say(`${player.name}’s turn`);
      } else {
        const again = game.sixes > 0 ? 'roll again' : 'roll the die';
        say(isYou(player) ? `Your turn, ${again}` : `${player.name}, ${again}`);
        await askForRoll();
      }
      if (stopped()) return;
      lockDie();
      const value = Online.active ? await Online.roll(game) : 1 + Math.floor(Math.random() * 6);
      if (stopped()) return;
      Ludo.roll(game, value);
      saveGame(game); // saved before the die lands, so reloading can't change a roll
      await animateDie(value);
      if (stopped()) return;

    } else if (game.phase === 'pass') {
      if (game.forfeit) say('Three 6s in a row, turn over');
      else say(`${nameOf(player)} rolled ${game.die}, no move`);
      await wait(1100);
      if (stopped()) return;
      Ludo.pass(game);
      saveGame(game);

    } else {
      const moves = Ludo.legalMoves(game);
      const spots = new Set(moves.map((t) => game.tokens[game.turn][t]));
      let token = moves[0];
      if (player.bot) {
        say(`${player.name} rolled ${game.die}`);
        token = Ludo.chooseMove(game);
        await wait(300);
      } else if (spots.size > 1) {
        if (Online.active && !isYou(player)) {
          say(`${player.name} rolled ${game.die}`);
        } else {
          say(`${nameOf(player)} rolled ${game.die}, pick a piece`);
          token = await askForPiece(moves);
          if (stopped()) return;
          setMovable([]);
        }
        if (Online.active) token = await Online.move(game, token);
      } else {
        say(`${nameOf(player)} rolled ${game.die}`); // only one real choice, so play it
        await wait(250);
      }
      if (stopped()) return;
      setMovable([]);
      const before = game.tokens.map((list) => [...list]);
      const result = Ludo.move(game, token);
      saveGame(game.phase === 'over' && !Online.active ? null : game);
      await animateMove(before, result);
      if (stopped()) return;
      const summary = moveSummary(result);
      if (summary) {
        say(summary);
        layoutTokens(game.players, game.tokens);
        await wait(900);
        if (stopped()) return;
      }
    }
  }

  renderPanels();
  layoutTokens(game.players, game.tokens);
  setMovable([]);
  lockDie();
  showResults();
}

/* ---------- Screens ---------- */

function openGame(state) {
  game = state;
  if (resultsEl.open) resultsEl.close();
  document.body.dataset.screen = 'game';
  document.querySelectorAll('.panel').forEach((panel) => { panel.hidden = true; });
  game.players.forEach((player) => {
    const panel = panelFor(player.color);
    panel.hidden = false;
    panel.dataset.color = player.color;
    if (Online.active) panel.dataset.tag = player.tag;
    else delete panel.dataset.tag;
    panel.setAttribute('aria-label', nameOf(player));
    panel.innerHTML = `
      <div class="who"><span class="badge">${shapeSvg(player.color)}</span><span class="name"></span></div>
      <div class="meta"><span class="homecount"></span><span class="mic" role="img" hidden></span></div>
      <div class="says"></div>
      <div class="slot"></div>`;
    panel.querySelector('.name').textContent = nameOf(player);
  });
  createTokens(game.players);
  Chat.refresh();
  runGame();
}

const VIEWS = {
  home: {},
  computer: { title: 'Vs computer', go: 'Start game' },
  multi: { title: 'Multiplayer', go: 'Start game' },
  online: { title: 'Play online', go: 'Create link' },
  join: { title: 'Join online game', go: 'Join game' },
  lobby: { title: 'Play online', go: 'Start game' },
};
let view = 'home';
let invitedTo = null; // room code from the link that opened this page
let lobby = [];

/** Leaves any running game and shows one step of the start screen. */
function showSetup(next = 'home', message = '') {
  runId++;
  onRoll = onPick = null;
  view = next;
  document.body.dataset.screen = 'setup';
  const { title, go } = VIEWS[view];
  // Joining and creating use the same fields.
  const shown = view === 'join' ? 'online' : view;
  setupEl.querySelectorAll('.view').forEach((el) => { el.hidden = el.dataset.view !== shown; });
  $('#back-btn').hidden = view === 'home';
  $('#back-btn').textContent = view === 'lobby' ? 'Leave' : 'Back';
  $('#view-title').hidden = view === 'home';
  $('#view-title').textContent = title || '';
  $('#online-intro').textContent = view === 'join'
    ? 'You have been invited to a game of Ludo.'
    : 'You get a link to send. Anyone who opens it joins your game.';
  $('#go-btn').hidden = view === 'home';
  $('#go-btn').textContent = go || '';
  $('#go-btn').disabled = false;
  $('#resume-btn').hidden = !readStore(SAVE_KEY);
  showMessage(message);
  updateSetup();
}

function showMessage(text) {
  $('#message').textContent = text;
  $('#message').hidden = !text;
}

function showResults() {
  const winner = game.players[game.ranks[0]];
  document.body.dataset.room = winner.color;
  say('Game over');
  $('#results-title').textContent = isYou(winner) ? 'You win!' : `${winner.name} wins!`;
  $('#results-list').replaceChildren(...game.ranks.map((p, i) => {
    const player = game.players[p];
    const home = game.tokens[p].filter((x) => x === Ludo.HOME).length;
    const li = document.createElement('li');
    li.dataset.color = player.color;
    li.innerHTML = `<b>${i + 1}</b><span class="badge">${shapeSvg(player.color)}</span><span class="name"></span><small>${home} of 4 home</small>`;
    li.querySelector('.name').textContent = nameOf(player);
    return li;
  }));
  const guest = Online.active && !Online.isHost;
  $('#again-btn').hidden = guest;
  $('#again-note').hidden = !guest;
  tune(winner.bot ? [392, 330, 262] : [523, 659, 784, 1047], 0.14);
  // Online, people can keep chatting under the results, and keep the cursor if they are typing.
  if (!Online.active) return resultsEl.showModal();
  const typing = document.activeElement.closest('#composer') ? document.activeElement : null;
  resultsEl.show();
  if (typing) typing.focus();
}

/** Turns the setup form into a list of players in turn order. */
function playersFromForm() {
  const form = new FormData(setupEl);
  if (view === 'lobby') return lobby;
  if (view === 'multi') {
    const colors = { 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 3] }[form.get('players')];
    return colors.map((color, i) => ({
      color,
      name: (form.get(`name-${color}`) || '').trim() || `Player ${i + 1}`,
      bot: null,
    }));
  }
  const mine = Number(form.get('color'));
  const steps = { 1: [2], 2: [1, 2], 3: [1, 2, 3] }[form.get('opponents')];
  return [
    { color: mine, name: (form.get('solo-name') || '').trim() || 'You', bot: null },
    ...steps.map((step, i) => ({
      color: (mine + step) % 4,
      name: steps.length === 1 ? 'Computer' : `Computer ${i + 1}`,
      bot: form.get('level'),
    })),
  ];
}

/** Keeps the form and the board preview in step with the chosen options. */
function updateSetup() {
  const players = playersFromForm();
  document.querySelectorAll('#names label').forEach((label) => {
    const index = players.findIndex((p) => p.color === Number(label.dataset.color));
    label.hidden = index < 0;
    label.querySelector('input').placeholder = `Player ${index + 1}`;
  });
  document.body.dataset.room = view === 'lobby' ? players[Online.seat].color : view === 'multi' ? 0 : players[0].color;
  createTokens(players);
  layoutTokens(players, players.map(() => [-1, -1, -1, -1]));
  boardEl.querySelectorAll('.token').forEach((el) => { el.tabIndex = -1; el.setAttribute('aria-hidden', 'true'); });
}

/* ---------- Online ---------- */

const ONLINE_ERRORS = {
  offline: 'Could not load online play. Check your internet connection and try again.',
  full: 'That game is already full.',
  'peer-unavailable': 'That game is not open. Ask your friend to keep their page open, or to send a new link.',
  timeout: 'Could not reach the other player. One of your networks may be blocking the connection, so try another one, such as mobile data.',
};
const onlineError = (error) =>
  ONLINE_ERRORS[error.type || error.message] || 'Could not connect. Check your internet connection and try again.';

async function goOnline(connect, label) {
  const from = view;
  showMessage('');
  $('#go-btn').disabled = true;
  $('#go-btn').textContent = label;
  try {
    await connect();
    Chat.startVoice();
  } catch (error) {
    Online.close();
    if (view === from) showSetup(from, onlineError(error));
  }
}

function showLobby(players, seat) {
  lobby = players;
  if (view !== 'lobby' || document.body.dataset.screen !== 'setup') showSetup('lobby');
  else updateSetup();
  const isHost = Online.isHost;
  $('#invite').hidden = !isHost;
  if (isHost) $('#link').value = Online.link();
  $('#local-note').hidden = !(location.protocol === 'file:' || /^(localhost|127\.|\[::1\])/.test(location.hostname));
  $('#share-btn').hidden = !navigator.share;

  const rows = players.map((player, i) => {
    const li = document.createElement('li');
    li.dataset.color = player.color;
    li.dataset.tag = player.tag;
    li.innerHTML = `<span class="badge">${shapeSvg(player.color)}</span><span class="name"></span>
      <span class="mic" role="img" hidden></span><span class="says"></span>`;
    li.querySelector('.name').textContent = i === seat ? `${player.name} (you)` : player.name;
    return li;
  });
  if (players.length < 2) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'Waiting for a friend to join';
    rows.push(li);
  }
  $('#seats').replaceChildren(...rows);
  Chat.refresh();
  $('#go-btn').disabled = !isHost || players.length < 2;
  $('#go-btn').textContent = isHost ? 'Start game' : `Waiting for ${players[0].name} to start`;
}

function leaveOnline() {
  Online.leave();
  invitedTo = null;
}

Object.assign(Online.handlers, {
  lobby: showLobby,
  start: openGame,
  presence() { if (document.body.dataset.screen === 'game') renderPanels(); },
  lost() {
    // Stop here. The host sends the current game again once reconnected.
    runId++;
    onRoll = onPick = null;
    if (document.body.dataset.screen === 'game') {
      lockDie();
      setMovable([]);
      say('Connection lost, reconnecting');
    } else {
      showMessage('Connection lost, reconnecting');
    }
  },
  ended() {
    invitedTo = null;
    if (resultsEl.open) resultsEl.close();
    showSetup('home', 'The host ended the online game.');
  },
});

$('#copy-btn').addEventListener('click', async () => {
  const input = $('#link');
  input.select();
  let copied = true;
  try {
    await navigator.clipboard.writeText(input.value);
  } catch {
    copied = document.execCommand('copy'); // pages without https have no clipboard access
  }
  $('#copy-btn').textContent = copied ? 'Copied' : 'Press Ctrl+C or ⌘C';
  setTimeout(() => { $('#copy-btn').textContent = 'Copy link'; }, 2000);
});
$('#share-btn').addEventListener('click', () => {
  navigator.share({ title: 'Ludo', text: 'Play Ludo with me', url: $('#link').value }).catch(() => {});
});

/* ---------- Events ---------- */

function movableAt(event) {
  const direct = event.target.closest('.token.movable');
  if (direct) return Number(direct.dataset.token);
  // Pieces get small on phones, so accept a tap near one that can move.
  const box = boardEl.getBoundingClientRect();
  const x = ((event.clientX - box.left) / box.width) * 15;
  const y = ((event.clientY - box.top) / box.height) * 15;
  let best = null;
  let bestDistance = 0.9;
  boardEl.querySelectorAll('.token.movable').forEach((el) => {
    const at = tokenSpots[el.dataset.player][el.dataset.token];
    const distance = Math.hypot(at.x - x, at.y - y);
    if (distance < bestDistance) [best, bestDistance] = [Number(el.dataset.token), distance];
  });
  return best;
}

boardEl.addEventListener('click', (event) => {
  if (!onPick) return;
  const token = movableAt(event);
  if (token !== null) onPick(token);
});
['pointerover', 'focusin'].forEach((type) => boardEl.addEventListener(type, (event) => {
  if (!onPick) return;
  const el = event.target.closest('.token.movable');
  showTarget(el ? Number(el.dataset.token) : null);
}));

dieEl.addEventListener('click', () => onRoll && onRoll());
document.addEventListener('keydown', (event) => {
  // Space rolls from anywhere, unless a control that uses Space has focus.
  if (event.code !== 'Space' || event.repeat || !onRoll || event.target.closest('button, input, summary, dialog')) return;
  event.preventDefault();
  onRoll();
});

setupEl.addEventListener('change', updateSetup);
setupEl.addEventListener('submit', (event) => {
  event.preventDefault();
  const name = setupEl.elements['online-name'].value;
  if (view === 'online') goOnline(() => Online.host(name), 'Creating link');
  else if (view === 'join') goOnline(() => Online.join(invitedTo, name), 'Joining');
  else if (view === 'lobby') { if (Online.isHost) Online.startGame(); }
  else if (view !== 'home') openGame(Ludo.create(playersFromForm()));
});
$('#resume-btn').addEventListener('click', () => openGame(readStore(SAVE_KEY)));
document.querySelectorAll('[data-go]').forEach((button) => {
  button.addEventListener('click', () => showSetup(button.dataset.go));
});
$('#back-btn').addEventListener('click', () => {
  leaveOnline();
  showSetup();
});
$('#menu-btn').addEventListener('click', () => {
  if (Online.active) {
    const warning = Online.isHost ? 'Leave the online game? This ends it for everyone.' : 'Leave the online game?';
    if (!confirm(warning)) return;
    leaveOnline();
  }
  showSetup();
});
$('#again-btn').addEventListener('click', () => {
  if (Online.active) Online.startGame();
  else openGame(Ludo.create(game.players));
});
$('#results-menu-btn').addEventListener('click', () => { resultsEl.close(); leaveOnline(); showSetup(); });
resultsEl.addEventListener('cancel', () => { leaveOnline(); showSetup(); });

function renderSound() {
  $('#sound-btn').textContent = soundOn ? 'Sound on' : 'Sound off';
}
$('#sound-btn').addEventListener('click', () => {
  soundOn = !soundOn;
  writeStore(SOUND_KEY, soundOn);
  renderSound();
});

/* ---------- Start ---------- */

document.querySelectorAll('.swatches [data-color]').forEach((el) => { el.innerHTML = shapeSvg(el.dataset.color); });
[0, 1, 2, 3].forEach((color) => {
  const label = document.createElement('label');
  label.dataset.color = color;
  label.innerHTML = `<span class="badge">${shapeSvg(color)}</span>
    <input type="text" name="name-${color}" maxlength="14" aria-label="${COLOR_NAMES[color]} player’s name">`;
  $('#names').append(label);
});
drawBoard();
renderSound();

const startup = Online.startup();
if (startup.action === 'resume') {
  showSetup(startup.saved.role === 'host' ? 'online' : 'join');
  invitedTo = startup.saved.room;
  goOnline(() => Online.resume(startup.saved), 'Reconnecting');
} else if (startup.action === 'invited') {
  invitedTo = startup.room;
  showSetup('join');
} else {
  showSetup();
}
