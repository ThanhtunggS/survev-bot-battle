// GameAudio — Authentic Survev BGM + SFX + low-latency procedural UI micro-sounds
(function () {
  const STORAGE_KEY = "survev_botbattle_audio_v1";

  const BGM_TRACKS = {
    menu_music_01: "assets/audio/menu_music_01.mp3",
    menu_music_02: "assets/audio/menu_music_02.mp3",
  };

  const SFX_CLIPS = {
    join: "assets/audio/notification_join_01.mp3",
    start: "assets/audio/notification_start_01.mp3",
    faction: "assets/audio/leader_assigned_01.mp3",
    victory: "assets/audio/kill_leader_assigned_01.mp3",
    botAdded: "assets/audio/ping_unlock_01.mp3",
    error: "assets/audio/ping_danger_01.mp3",
    spawn: "assets/audio/spawn_01.mp3",
    pick: "assets/audio/gun_pickup_01.mp3",
  };

  function loadPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      return {
        muted: Boolean(raw.muted),
        bgmVolume: typeof raw.bgmVolume === "number" ? Math.max(0, Math.min(1, raw.bgmVolume)) : 0.35,
        sfxVolume: typeof raw.sfxVolume === "number" ? Math.max(0, Math.min(1, raw.sfxVolume)) : 0.7,
        bgmTrack: BGM_TRACKS[raw.bgmTrack] ? raw.bgmTrack : "menu_music_01",
      };
    } catch {
      return { muted: false, bgmVolume: 0.35, sfxVolume: 0.7, bgmTrack: "menu_music_01" };
    }
  }

  const state = loadPrefs();
  let ctx = null;
  let bgmEl = null;
  let unlocked = false;
  let fadeTimer = null;
  let lastHoverAt = 0;
  const clipPool = {};

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage errors
    }
  }

  function ensureContext() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) ctx = new AC();
    }
    if (ctx && ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function ensureBgmEl() {
    if (!bgmEl) {
      bgmEl = new Audio(BGM_TRACKS[state.bgmTrack]);
      bgmEl.loop = true;
      bgmEl.preload = "auto";
      bgmEl.volume = 0;
    }
    return bgmEl;
  }

  function fadeBgmTo(targetVol, durationMs = 600) {
    if (fadeTimer) clearInterval(fadeTimer);
    const el = ensureBgmEl();
    const startVol = el.volume;
    const steps = Math.max(1, Math.round(durationMs / 40));
    let i = 0;
    fadeTimer = setInterval(() => {
      i++;
      const t = Math.min(1, i / steps);
      el.volume = Math.max(0, Math.min(1, startVol + (targetVol - startVol) * t));
      if (t >= 1) {
        clearInterval(fadeTimer);
        fadeTimer = null;
        if (targetVol === 0 && state.muted) {
          el.pause();
        }
      }
    }, 40);
  }

  function startBgmIfAllowed() {
    const el = ensureBgmEl();
    if (state.muted) {
      fadeBgmTo(0, 220);
      return;
    }
    el.play()
      .then(() => fadeBgmTo(state.bgmVolume, 900))
      .catch(() => {});
  }

  function preloadClips() {
    for (const [key, src] of Object.entries(SFX_CLIPS)) {
      const a = new Audio(src);
      a.preload = "auto";
      clipPool[key] = a;
    }
  }

  function playTone({ freqStart, freqEnd, duration = 0.05, type = "triangle", gain = 0.14 }) {
    if (state.muted || state.sfxVolume <= 0) return;
    const ac = ensureContext();
    if (!ac) return;
    const now = ac.currentTime;
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, now);
    if (freqEnd !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + duration);
    }
    const peak = gain * state.sfxVolume;
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(peak, now + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(g);
    g.connect(ac.destination);
    osc.start(now);
    osc.stop(now + duration + 0.01);
  }

  function playWhoosh() {
    if (state.muted || state.sfxVolume <= 0) return;
    const ac = ensureContext();
    if (!ac) return;
    const dur = 0.22;
    const bufferSize = Math.floor(ac.sampleRate * dur);
    const buffer = ac.createBuffer(1, bufferSize, ac.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
    }
    const src = ac.createBufferSource();
    src.buffer = buffer;

    const filter = ac.createBiquadFilter();
    filter.type = "bandpass";
    filter.Q.value = 1.6;
    const now = ac.currentTime;
    filter.frequency.setValueAtTime(320, now);
    filter.frequency.exponentialRampToValueAtTime(2400, now + dur * 0.65);
    filter.frequency.exponentialRampToValueAtTime(520, now + dur);

    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.22 * state.sfxVolume, now + 0.04);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(filter);
    filter.connect(g);
    g.connect(ac.destination);
    src.start(now);
    src.stop(now + dur + 0.02);
  }

  function playReadyChord() {
    if (state.muted || state.sfxVolume <= 0) return;
    playTone({ freqStart: 440, freqEnd: 440, duration: 0.22, type: "sine", gain: 0.14 });
    setTimeout(() => {
      playTone({ freqStart: 659.25, freqEnd: 659.25, duration: 0.32, type: "triangle", gain: 0.16 });
    }, 65);
  }

  function playClip(name) {
    if (state.muted || state.sfxVolume <= 0) return;
    const tpl = clipPool[name];
    if (!tpl) return;
    try {
      const inst = tpl.cloneNode();
      inst.volume = Math.max(0, Math.min(1, state.sfxVolume * 0.72));
      inst.play().catch(() => {});
    } catch {
      // ignore playback failure
    }
  }

  const GameAudio = {
    init() {
      preloadClips();
      ensureBgmEl();
      const onGesture = () => {
        if (!unlocked) {
          unlocked = true;
          ensureContext();
          startBgmIfAllowed();
        }
      };
      window.addEventListener("pointerdown", onGesture, { passive: true });
      window.addEventListener("keydown", onGesture, { passive: true });
      // Also attempt autoplay immediately inside Electron (usually allowed)
      startBgmIfAllowed();
    },

    unlock() {
      unlocked = true;
      ensureContext();
      startBgmIfAllowed();
    },

    toggleMute() {
      state.muted = !state.muted;
      savePrefs();
      startBgmIfAllowed();
      if (!state.muted) {
        this.play("click");
      }
      return this.getState();
    },

    setBgmVolume(v) {
      state.bgmVolume = Math.max(0, Math.min(1, Number(v)));
      savePrefs();
      if (!state.muted) fadeBgmTo(state.bgmVolume, 120);
      return this.getState();
    },

    setSfxVolume(v) {
      state.sfxVolume = Math.max(0, Math.min(1, Number(v)));
      savePrefs();
      return this.getState();
    },

    setBgmTrack(trackKey) {
      if (!BGM_TRACKS[trackKey] || state.bgmTrack === trackKey) return this.getState();
      state.bgmTrack = trackKey;
      savePrefs();
      const el = ensureBgmEl();
      el.src = BGM_TRACKS[trackKey];
      el.load();
      if (!state.muted) {
        el.volume = 0;
        el.play()
          .then(() => fadeBgmTo(state.bgmVolume, 650))
          .catch(() => {});
      }
      return this.getState();
    },

    play(name, arg) {
      if (name === "hover") {
        const now = performance.now();
        if (now - lastHoverAt < 55) return;
        lastHoverAt = now;
        playTone({ freqStart: 1220, freqEnd: 1620, duration: 0.028, type: "sine", gain: 0.045 });
      } else if (name === "click") {
        playTone({ freqStart: 520, freqEnd: 820, duration: 0.046, type: "triangle", gain: 0.12 });
      } else if (name === "whoosh") {
        playWhoosh();
      } else if (name === "counter") {
        const up = arg !== false;
        playTone({
          freqStart: up ? 660 : 500,
          freqEnd: up ? 880 : 390,
          duration: 0.042,
          type: "triangle",
          gain: 0.09,
        });
      } else if (name === "ready") {
        playReadyChord();
      } else if (name === "matchFound") {
        playTone({ freqStart: 329.63, freqEnd: 329.63, duration: 0.22, type: "triangle", gain: 0.16 });
        setTimeout(() => playTone({ freqStart: 440, freqEnd: 440, duration: 0.24, type: "triangle", gain: 0.17 }), 90);
        setTimeout(() => {
          playTone({ freqStart: 554.37, freqEnd: 554.37, duration: 0.42, type: "triangle", gain: 0.16 });
          playTone({ freqStart: 659.25, freqEnd: 659.25, duration: 0.48, type: "sine", gain: 0.16 });
        }, 185);
      } else if (name === "lockIn") {
        playTone({ freqStart: 155, freqEnd: 62, duration: 0.18, type: "sawtooth", gain: 0.18 });
        setTimeout(() => playTone({ freqStart: 880, freqEnd: 1174.66, duration: 0.26, type: "triangle", gain: 0.15 }), 40);
      } else if (name === "tickWarn") {
        const urgent = arg === true;
        playTone({ freqStart: urgent ? 880 : 620, freqEnd: urgent ? 620 : 480, duration: 0.075, type: "square", gain: urgent ? 0.08 : 0.05 });
      } else if (name === "reveal") {
        playWhoosh();
        playTone({ freqStart: 130, freqEnd: 52, duration: 0.55, type: "sawtooth", gain: 0.2 });
        setTimeout(() => playTone({ freqStart: 523.25, freqEnd: 523.25, duration: 0.48, type: "triangle", gain: 0.14 }), 140);
      } else if (name === "victory") {
        playClip("victory");
        playTone({ freqStart: 523.25, freqEnd: 523.25, duration: 0.42, type: "triangle", gain: 0.14 });
        setTimeout(() => playTone({ freqStart: 659.25, freqEnd: 659.25, duration: 0.45, type: "triangle", gain: 0.14 }), 120);
        setTimeout(() => playTone({ freqStart: 783.99, freqEnd: 783.99, duration: 0.65, type: "sine", gain: 0.16 }), 240);
        setTimeout(() => playTone({ freqStart: 1046.5, freqEnd: 1046.5, duration: 0.9, type: "triangle", gain: 0.14 }), 380);
      } else if (name === "defeat") {
        playTone({ freqStart: 196, freqEnd: 146.83, duration: 0.55, type: "sawtooth", gain: 0.15 });
        playTone({ freqStart: 98, freqEnd: 65.41, duration: 0.95, type: "triangle", gain: 0.2 });
        setTimeout(() => {
          playTone({ freqStart: 164.81, freqEnd: 130.81, duration: 0.65, type: "sawtooth", gain: 0.13 });
        }, 260);
        setTimeout(() => {
          playTone({ freqStart: 110, freqEnd: 55, duration: 1.2, type: "triangle", gain: 0.2 });
        }, 560);
      } else if (SFX_CLIPS[name]) {
        playClip(name);
      }
    },

    getState() {
      return { ...state };
    },
  };

  window.GameAudio = GameAudio;
})();
