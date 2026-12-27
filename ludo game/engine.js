/*
 * Ludo rules and computer player. No DOM code in here.
 *
 * Every piece has a "progress" number:
 *   -1       waiting in its base
 *   0..50    on the shared track (0 is its own start square)
 *   51..55   in its private home column
 *   56       home
 *
 * Colours are numbered clockwise: 0 red, 1 green, 2 yellow, 3 blue.
 */
const Ludo = (() => {
  const BASE = -1;
  const LAST_TRACK = 50;
  const HOME = 56;
  const TRACK_LENGTH = 52;
  const START = [0, 13, 26, 39];
  const SAFE = new Set([0, 8, 13, 21, 26, 34, 39, 47]);

  /** players: [{ color, name, bot: null | 'easy' | 'hard' }] in turn order */
  function create(players) {
    return {
      players: players.map((p) => ({ ...p })),
      tokens: players.map(() => [BASE, BASE, BASE, BASE]),
      turn: 0,
      phase: 'roll', // 'roll' | 'move' | 'pass' | 'over'
      die: null,
      sixes: 0,
      forfeit: false,
      ranks: [],
    };
  }

  /** Shared-track square for a piece, or null if it is not on the track. */
  function trackCell(color, progress) {
    if (progress < 0 || progress > LAST_TRACK) return null;
    return (START[color] + progress) % TRACK_LENGTH;
  }

  function destination(progress, die) {
    if (progress === BASE) return die === 6 ? 0 : null;
    if (progress === HOME || progress + die > HOME) return null;
    return progress + die;
  }

  function legalMoves(state) {
    return [0, 1, 2, 3].filter(
      (t) => destination(state.tokens[state.turn][t], state.die) !== null
    );
  }

  /** Applies a die roll. Next phase is 'move', or 'pass' when nothing can move. */
  function roll(state, value) {
    state.die = value;
    state.sixes = value === 6 ? state.sixes + 1 : 0;
    state.forfeit = state.sixes === 3;
    state.phase = !state.forfeit && legalMoves(state).length ? 'move' : 'pass';
  }

  /** Ends a roll that produced no move. A six still earns another roll. */
  function pass(state) {
    if (state.die === 6 && !state.forfeit) state.phase = 'roll';
    else nextTurn(state);
  }

  function nextTurn(state) {
    do {
      state.turn = (state.turn + 1) % state.players.length;
    } while (state.ranks.includes(state.turn));
    state.sixes = 0;
    state.forfeit = false;
    state.phase = 'roll';
  }

  function victimsAt(state, player, progress) {
    const cell = trackCell(state.players[player].color, progress);
    if (cell === null || SAFE.has(cell)) return [];
    const found = [];
    state.tokens.forEach((tokens, p) => {
      if (p === player) return;
      tokens.forEach((prog, t) => {
        if (trackCell(state.players[p].color, prog) === cell) found.push({ player: p, token: t });
      });
    });
    return found;
  }

  /** Moves one piece and reports what happened, so the interface can animate it. */
  function move(state, token) {
    const player = state.turn;
    const from = state.tokens[player][token];
    const to = destination(from, state.die);
    if (state.phase !== 'move' || to === null) throw new Error('Illegal move');

    const path = [];
    for (let p = from + 1; p <= to; p++) path.push(p);

    const captured = victimsAt(state, player, to);
    captured.forEach((v) => { state.tokens[v.player][v.token] = BASE; });
    state.tokens[player][token] = to;

    const reachedHome = to === HOME;
    const finished = state.tokens[player].every((p) => p === HOME);
    if (finished) state.ranks.push(player);

    const extraRoll = !finished && (state.die === 6 || captured.length > 0 || reachedHome);
    if (isOver(state)) {
      rankRemaining(state);
      state.phase = 'over';
    } else if (extraRoll) {
      state.phase = 'roll';
    } else {
      nextTurn(state);
    }
    return { player, token, path, captured, reachedHome, finished, extraRoll };
  }

  /** Over when one player is left, or when only computers are still playing. */
  function isOver(state) {
    const left = state.players.filter((_, i) => !state.ranks.includes(i));
    if (left.length <= 1) return true;
    const anyHumans = state.players.some((p) => !p.bot);
    return anyHumans && left.every((p) => p.bot);
  }

  function rankRemaining(state) {
    const total = (i) => state.tokens[i].reduce((sum, p) => sum + p, 0);
    state.players
      .map((_, i) => i)
      .filter((i) => !state.ranks.includes(i))
      .sort((a, b) => total(b) - total(a))
      .forEach((i) => state.ranks.push(i));
  }

  /** How many enemy pieces could hit this square with a single roll. */
  function threats(state, player, progress) {
    const cell = trackCell(state.players[player].color, progress);
    if (cell === null || SAFE.has(cell)) return 0;
    let count = 0;
    state.tokens.forEach((tokens, p) => {
      if (p === player) return;
      tokens.forEach((prog) => {
        const enemy = trackCell(state.players[p].color, prog);
        if (enemy === null) return;
        const gap = (cell - enemy + TRACK_LENGTH) % TRACK_LENGTH;
        if (gap >= 1 && gap <= 6 && prog + gap <= LAST_TRACK) count++;
      });
    });
    return count;
  }

  function chooseMove(state, random = Math.random) {
    const player = state.turn;
    const moves = legalMoves(state);
    const level = state.players[player].bot;
    if (moves.length === 1) return moves[0];
    if (level === 'easy' && random() < 0.7) return moves[Math.floor(random() * moves.length)];

    const color = state.players[player].color;
    const isSafe = (p) => p > LAST_TRACK || SAFE.has(trackCell(color, p));
    const score = (t) => {
      const from = state.tokens[player][t];
      const to = destination(from, state.die);
      let s = to * 0.1;
      victimsAt(state, player, to).forEach((v) => { s += 50 + state.tokens[v.player][v.token]; });
      if (to === HOME) s += 45;
      if (from === BASE) return s + 35;
      if (to > LAST_TRACK && from <= LAST_TRACK) s += 25;
      if (isSafe(to)) s += 8;
      if (isSafe(from)) s -= 6;
      s += threats(state, player, from) * (10 + from * 0.5);
      s -= threats(state, player, to) * (10 + to * 0.5);
      return s;
    };
    return moves.reduce((best, t) => (score(t) > score(best) ? t : best));
  }

  return {
    BASE, HOME, LAST_TRACK, SAFE, START,
    create, trackCell, destination, legalMoves, roll, pass, move, chooseMove,
  };
})();

if (typeof module !== 'undefined') module.exports = Ludo;
