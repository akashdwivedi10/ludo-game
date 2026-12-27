/*
 * Text and voice chat for online games. Messages show up beside the name of
 * whoever sent them, in the waiting room and in the game.
 */
const Chat = (() => {
  const VOICE_KEY = 'ludo-voice'; // this tab's choice: 'on', 'muted' or 'off'
  const MESSAGES_SHOWN = 2;
  const byId = (id) => document.getElementById(id);
  const composer = byId('composer');
  const input = byId('chat-input');
  const joinButtons = document.querySelectorAll('.voice-toggle');
  const muteButtons = document.querySelectorAll('.mute-toggle');

  const MIC = '<path d="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"/><path d="M6 11a6 6 0 0 0 12 0M12 17v4"/>';
  const micSvg = (off) => `<svg viewBox="0 0 24 24" aria-hidden="true">${MIC}${off ? '<path d="M4 4l16 16"/>' : ''}</svg>`;

  const said = new Map(); // player tag -> recent messages, newest last
  let voices = []; // { seat, peer, muted }
  let speaking = []; // connection ids of whoever is talking
  let noticeTimer = null;

  const inGame = () => document.body.dataset.screen === 'game';
  const players = () => (inGame() ? game.players : lobby);

  /** Call after the screen or the list of players changes. */
  function refresh() {
    const { active } = Online;
    document.body.classList.toggle('online', active);
    byId('game-composer').hidden = !active;
    const slot = byId(inGame() ? 'game-composer' : 'lobby-composer');
    if (composer.parentElement !== slot) {
      const typing = document.activeElement === input;
      slot.append(composer);
      if (typing) input.focus();
    }
    renderVoiceButtons();
    renderPlayers();
  }

  /** Draws the mic and messages beside every name on screen. */
  function renderPlayers() {
    document.querySelectorAll('[data-tag]').forEach((el) => {
      const tag = Number(el.dataset.tag);
      const seat = players().findIndex((p) => p.tag === tag);

      const mic = el.querySelector('.mic');
      const voice = voices.find((v) => v.seat === seat);
      mic.hidden = !voice;
      mic.dataset.peer = voice ? voice.peer : '';
      mic.innerHTML = voice ? micSvg(voice.muted) : '';
      mic.setAttribute('aria-label', voice && voice.muted ? 'In voice chat, muted' : 'In voice chat');

      const says = el.querySelector('.says');
      says.replaceChildren(...(said.get(tag) || []).map((message) => {
        const bubble = document.createElement('span');
        bubble.textContent = message.text;
        return bubble;
      }));
    });
    renderSpeaking();
  }
  function renderSpeaking() {
    document.querySelectorAll('.mic').forEach((el) => el.classList.toggle('speaking', speaking.includes(el.dataset.peer)));
  }

  /* ---------- Text ---------- */

  function receive({ tag, name, text }) {
    const message = { text };
    said.set(tag, [...(said.get(tag) || []), message].slice(-MESSAGES_SHOWN));
    renderPlayers();
    // On small screens a message covers part of the board, so it goes sooner.
    const time = (matchMedia('(min-width: 860px)').matches ? 20000 : 9000) + text.length * 40;
    setTimeout(() => {
      if (!said.has(tag)) return;
      said.set(tag, said.get(tag).filter((m) => m !== message));
      renderPlayers();
    }, time);

    const me = players()[Online.seat];
    if (me && me.tag === tag) return;
    beep(880, 0.12, 'sine', 0.06);
    const line = document.createElement('p');
    line.textContent = `${name}: ${text}`;
    byId('chat-live').replaceChildren(line);
  }

  function sendMessage() {
    const text = input.value.trim();
    if (!text) return;
    if (Online.sendChat(text)) input.value = '';
    else notify('Message not sent. Try again once you are reconnected.');
  }

  /* ---------- Voice ---------- */

  const VOICE_ERRORS = {
    NotAllowedError: 'Your microphone is blocked, so voice chat is off. Allow it for this page in your browser settings, then choose Join voice.',
    NotFoundError: 'No microphone found, so voice chat is off. Connect one, then choose Join voice.',
    NotReadableError: 'Another app is using your microphone, so voice chat is off. Close that app, then choose Join voice.',
    insecure: 'Voice chat is off, because it needs the game to be opened from an https:// address.',
  };

  async function joinVoice(muted = false) {
    byId('notice').hidden = true;
    try {
      await Voice.join(muted);
    } catch (error) {
      notify(VOICE_ERRORS[error.name] || VOICE_ERRORS[error.message] || 'Could not start your microphone. Choose Join voice to try again.');
    }
  }

  /** Voice is on unless this player turned it off earlier in this game. */
  function startVoice() {
    let choice = null;
    try { choice = sessionStorage.getItem(VOICE_KEY); } catch { /* ignore */ }
    if (choice !== 'off') joinVoice(choice === 'muted');
  }
  function choose(choice) {
    try {
      if (choice) sessionStorage.setItem(VOICE_KEY, choice);
      else sessionStorage.removeItem(VOICE_KEY);
    } catch { /* a reload will go back to voice on */ }
  }

  function renderVoiceButtons() {
    const { state, muted } = Voice;
    joinButtons.forEach((button) => {
      button.hidden = !Online.active;
      button.disabled = state === 'joining';
      button.textContent = { off: 'Join voice', joining: 'Joining', on: 'Leave voice' }[state];
    });
    muteButtons.forEach((button) => {
      button.hidden = state !== 'on';
      button.textContent = muted ? 'Unmute' : 'Mute';
      button.classList.toggle('live', !muted);
    });
  }

  function notify(text) {
    byId('notice').textContent = text;
    byId('notice').hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { byId('notice').hidden = true; }, 10000);
  }

  /* ---------- Wiring ---------- */

  Object.assign(Online.handlers, {
    chat: receive,
    voice(list) {
      voices = list;
      Voice.update(Online.peer, Online.room, list.map((v) => v.peer));
      renderPlayers();
    },
    call: (call) => Voice.answer(call, Online.room),
    closed() {
      Voice.leave();
      Voice.update(null, '', []);
      choose(null);
      said.clear();
      voices = [];
      input.value = '';
      refresh();
    },
  });
  Voice.handlers.change = () => {
    Online.setVoice(Voice.state === 'on' ? { muted: Voice.muted } : null);
    renderVoiceButtons();
  };
  Voice.handlers.speaking = (ids) => {
    speaking = ids;
    renderSpeaking();
  };

  byId('chat-send').addEventListener('click', sendMessage);
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault(); // in the waiting room, Enter would press Start game
    sendMessage();
  });
  joinButtons.forEach((button) => button.addEventListener('click', () => {
    if (Voice.state === 'on') {
      choose('off');
      Voice.leave();
    } else {
      choose('on');
      joinVoice();
    }
  }));
  muteButtons.forEach((button) => button.addEventListener('click', () => {
    choose(Voice.muted ? 'on' : 'muted');
    Voice.setMuted(!Voice.muted);
  }));

  return { refresh, startVoice };
})();
