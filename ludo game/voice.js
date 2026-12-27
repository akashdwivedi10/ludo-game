/*
 * Voice chat. Everyone in voice has a direct audio call with everyone else in
 * voice. online.js says who that is; this file handles the microphone and calls.
 */
const Voice = (() => {
  const RETRY_AFTER = 3000;
  const ANSWER_TIMEOUT = 15000;
  const SPEAKING_LEVEL = 0.02;

  // Set by chat.js. `speaking` gets the connection ids of whoever is talking.
  const handlers = { change() {}, speaking() {} };

  let state = 'off'; // 'off' | 'joining' | 'on'
  let muted = false;
  let mic = null;
  let micMeter = null;
  let context = null;
  let meterTimer = null;
  let lastSpeaking = '';
  let attempt = 0;
  let network = { peer: null, room: '', ids: [] };
  const calls = new Map(); // connection id -> { call, audio, meter, timer }

  /** Asks for the microphone. Throws if it is blocked or missing. */
  async function join(startMuted = false) {
    if (state !== 'off') return;
    if (!navigator.mediaDevices) throw new Error('insecure');
    const mine = ++attempt;
    state = 'joining';
    handlers.change();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (mine !== attempt) { // left while the browser was asking
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      mic = stream;
      muted = startMuted;
      mic.getAudioTracks().forEach((track) => { track.enabled = !muted; });
      state = 'on';
      micMeter = createMeter(stream);
      meterTimer = setInterval(checkSpeaking, 150);
      handlers.change();
      connectAll();
    } catch (error) {
      if (mine !== attempt) return;
      state = 'off';
      handlers.change();
      throw error;
    }
  }

  function leave() {
    attempt++;
    if (state === 'off') return;
    state = 'off';
    clearInterval(meterTimer);
    [...calls.keys()].forEach(hangUp);
    if (mic) mic.getTracks().forEach((track) => track.stop());
    if (context) context.close();
    mic = micMeter = context = null;
    lastSpeaking = '';
    handlers.speaking([]);
    handlers.change();
  }

  function setMuted(value) {
    if (state !== 'on') return;
    muted = value;
    mic.getAudioTracks().forEach((track) => { track.enabled = !muted; });
    handlers.change();
  }

  /** Who should be in the call right now, by connection id. */
  function update(peer, room, ids) {
    network = { peer, room, ids };
    connectAll();
  }

  function connectAll() {
    const { peer, ids } = network;
    [...calls.keys()].filter((id) => !ids.includes(id)).forEach(hangUp);
    if (state !== 'on' || !peer || peer.destroyed || !peer.id || !ids.includes(peer.id)) return;
    // For each pair, the lower id makes the call, so two people never ring each other at once.
    ids.filter((id) => peer.id < id && !calls.has(id)).forEach((id) => {
      let call = null;
      try { call = peer.call(id, mic, { metadata: { room: network.room } }); } catch { /* retried below */ }
      if (call) track(call);
      else setTimeout(connectAll, RETRY_AFTER);
    });
  }

  /** Only answers people who know the room code, and only while in voice. */
  function answer(call, room) {
    if (state !== 'on' || !call.metadata || call.metadata.room !== room) return call.close();
    hangUp(call.peer);
    call.answer(mic);
    track(call);
  }

  function track(call) {
    const id = call.peer;
    const entry = { call, audio: null, meter: null };
    const ended = () => {
      if (calls.get(id) !== entry) return;
      hangUp(id);
      setTimeout(connectAll, RETRY_AFTER);
    };
    entry.timer = setTimeout(ended, ANSWER_TIMEOUT);
    calls.set(id, entry);
    call.on('stream', (stream) => {
      if (entry.audio || calls.get(id) !== entry) return;
      clearTimeout(entry.timer);
      entry.audio = new Audio();
      entry.audio.srcObject = stream;
      play();
      entry.meter = createMeter(stream);
    });
    call.on('close', ended);
    call.on('error', ended);
  }

  /** Browsers can hold sound back until the first tap after a reload, so try again then. */
  function play() {
    calls.forEach(({ audio }) => {
      if (audio && audio.paused) audio.play().catch(() => document.addEventListener('pointerdown', play, { once: true }));
    });
    if (context && context.state === 'suspended') context.resume();
  }

  function hangUp(id) {
    const entry = calls.get(id);
    if (!entry) return;
    calls.delete(id);
    clearTimeout(entry.timer);
    if (entry.audio) { entry.audio.pause(); entry.audio.srcObject = null; }
    if (entry.meter) entry.meter.source.disconnect();
    entry.call.close();
  }

  /* ---------- Who is talking ---------- */

  function createMeter(stream) {
    try {
      context = context || new AudioContext();
      if (context.state === 'suspended') context.resume();
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      return { source, analyser, data: new Float32Array(analyser.fftSize) };
    } catch { return null; } // the voices still work without the indicator
  }
  function isLoud(meter) {
    if (!meter) return false;
    meter.analyser.getFloatTimeDomainData(meter.data);
    return Math.sqrt(meter.data.reduce((sum, x) => sum + x * x, 0) / meter.data.length) > SPEAKING_LEVEL;
  }
  function checkSpeaking() {
    const ids = [...calls].filter(([, entry]) => isLoud(entry.meter)).map(([id]) => id);
    if (!muted && isLoud(micMeter) && network.peer) ids.push(network.peer.id);
    if (ids.join() === lastSpeaking) return;
    lastSpeaking = ids.join();
    handlers.speaking(ids);
  }

  return {
    handlers, join, leave, setMuted, update, answer,
    get state() { return state; },
    get muted() { return muted; },
  };
})();
