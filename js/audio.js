/* ============================================================
 * 纪堂 2726 — 轻量 WebAudio 音效引擎（无外部音频资源）
 * 首次用户点击后初始化，支持静音与多种合成音色。
 * ============================================================ */
(function () {
  'use strict';

  let ctx = null;
  let master = null;
  let noiseBuffer = null;
  let muted = false;
  let unlocked = false;

  function ensure() {
    if (muted) return null;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try {
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = 0.55;
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -18;
        comp.knee.value = 22;
        comp.ratio.value = 5;
        comp.attack.value = 0.004;
        comp.release.value = 0.22;
        master.connect(comp);
        comp.connect(ctx.destination);
        noiseBuffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      } catch (e) {
        ctx = null;
        return null;
      }
    }
    if (ctx.state === 'suspended') { ctx.resume().catch(() => {}); }
    return ctx;
  }

  function unlock() {
    if (unlocked) return;
    unlocked = true;
    ensure();
    tryResumeMusic();
  }

  function tone(freq, dur, opt) {
    const c = ensure();
    if (!c) return;
    opt = opt || {};
    try {
      const t0 = c.currentTime + (opt.when || 0);
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = opt.type || 'sine';
      osc.frequency.setValueAtTime(Math.max(20, freq), t0);
      if (opt.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, opt.to), t0 + dur);
      const vol = Math.max(0.0002, opt.vol == null ? 0.14 : opt.vol);
      const attack = Math.min(dur * 0.5, opt.attack == null ? 0.012 : opt.attack);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(vol, t0 + attack);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain);
      if (c.createStereoPanner) {
        const pan = c.createStereoPanner();
        pan.pan.value = opt.pan || 0;
        gain.connect(pan);
        pan.connect(master);
      } else {
        gain.connect(master);
      }
      osc.start(t0);
      osc.stop(t0 + dur + 0.04);
    } catch (e) { /* ignore audio errors */ }
  }

  function noise(dur, opt) {
    const c = ensure();
    if (!c || !noiseBuffer) return;
    opt = opt || {};
    try {
      const t0 = c.currentTime + (opt.when || 0);
      const src = c.createBufferSource();
      src.buffer = noiseBuffer;
      src.loop = true;
      const filter = c.createBiquadFilter();
      filter.type = opt.type || 'lowpass';
      filter.frequency.setValueAtTime(opt.freq || 1200, t0);
      if (opt.to) filter.frequency.exponentialRampToValueAtTime(Math.max(40, opt.to), t0 + dur);
      filter.Q.value = opt.q || 0.8;
      const gain = c.createGain();
      const vol = Math.max(0.0002, opt.vol == null ? 0.14 : opt.vol);
      const attack = Math.min(dur * 0.45, opt.attack == null ? 0.008 : opt.attack);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(vol, t0 + attack);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(filter);
      filter.connect(gain);
      if (c.createStereoPanner) {
        const pan = c.createStereoPanner();
        pan.pan.value = opt.pan || 0;
        gain.connect(pan);
        pan.connect(master);
      } else {
        gain.connect(master);
      }
      src.start(t0);
      src.stop(t0 + dur + 0.05);
    } catch (e) { /* ignore audio errors */ }
  }

  function chord(freqs, dur, opt) {
    opt = opt || {};
    const gap = opt.gap == null ? 0.055 : opt.gap;
    freqs.forEach((f, i) => {
      tone(f, dur, Object.assign({}, opt, { when: (opt.when || 0) + i * gap }));
    });
  }

  const SFX = {
    click() { tone(540, 0.06, { type: 'sine', vol: 0.06, to: 700 }); },
    hover() { tone(880, 0.035, { type: 'sine', vol: 0.025 }); },
    select() { tone(520, 0.08, { type: 'triangle', vol: 0.09 }); tone(780, 0.1, { type: 'triangle', vol: 0.075, when: 0.06 }); },
    deselect() { tone(560, 0.08, { type: 'triangle', vol: 0.07, to: 360 }); },
    error() { tone(190, 0.12, { type: 'square', vol: 0.05, to: 140 }); },
    focus() { tone(720, 0.07, { type: 'square', vol: 0.04, to: 920 }); noise(0.08, { freq: 2400, vol: 0.035, type: 'bandpass' }); },
    tick() { tone(330, 0.05, { type: 'sine', vol: 0.06 }); },
    start() {
      tone(120, 0.34, { type: 'sine', vol: 0.22, to: 60 });
      noise(0.32, { freq: 900, to: 3200, vol: 0.09, type: 'bandpass', when: 0.04 });
      chord([392, 523.25, 659.25], 0.34, { type: 'triangle', vol: 0.07, when: 0.1, gap: 0.05 });
    },
    round() {
      tone(98, 0.3, { type: 'sine', vol: 0.16, to: 55 });
      noise(0.22, { freq: 500, to: 2400, vol: 0.055, type: 'bandpass', when: 0.03 });
    },
    whoosh() { noise(0.24, { freq: 500, to: 2600, vol: 0.11, type: 'bandpass', q: 1.2 }); },
    hit() {
      noise(0.14, { freq: 1700, to: 500, vol: 0.18, type: 'lowpass' });
      tone(130, 0.16, { type: 'sine', vol: 0.2, to: 55 });
    },
    heavy() {
      noise(0.28, { freq: 1400, to: 180, vol: 0.24, type: 'lowpass' });
      tone(90, 0.34, { type: 'sine', vol: 0.3, to: 38 });
      tone(190, 0.16, { type: 'sawtooth', vol: 0.06, to: 70 });
    },
    slash() { noise(0.16, { freq: 3200, to: 900, vol: 0.15, type: 'bandpass', q: 1.6 }); },
    shield() {
      chord([659.25, 783.99, 987.77, 1318.5], 0.5, { type: 'sine', vol: 0.075, when: 0.0, gap: 0.045 });
      noise(0.42, { freq: 5200, vol: 0.035, type: 'highpass', when: 0.05 });
    },
    stun() {
      tone(180, 0.6, { type: 'triangle', vol: 0.18, to: 74 });
      tone(1110, 0.5, { type: 'sine', vol: 0.09, to: 520 });
      tone(1480, 0.45, { type: 'sine', vol: 0.055, to: 700, when: 0.04 });
      noise(0.45, { freq: 380, to: 2200, vol: 0.06, type: 'bandpass', when: 0.03 });
    },
    crystal() {
      chord([1046.5, 1318.5, 1568, 2093], 0.22, { type: 'triangle', vol: 0.075, gap: 0.038 });
      noise(0.2, { freq: 6000, vol: 0.035, type: 'highpass' });
    },
    laser() {
      tone(1600, 0.72, { type: 'sawtooth', vol: 0.12, to: 180 });
      tone(2400, 0.5, { type: 'sine', vol: 0.08, to: 320, when: 0.02 });
      noise(0.7, { freq: 4200, to: 600, vol: 0.17, type: 'bandpass', q: 1.4 });
    },
    ult() {
      tone(70, 0.95, { type: 'sine', vol: 0.34, to: 32 });
      tone(140, 0.8, { type: 'sawtooth', vol: 0.08, to: 46 });
      noise(0.85, { freq: 260, to: 3600, vol: 0.18, type: 'lowpass', when: 0.04 });
      noise(0.7, { freq: 3000, to: 500, vol: 0.12, type: 'bandpass', when: 0.25 });
      chord([146.83, 220, 293.66], 0.7, { type: 'triangle', vol: 0.07, when: 0.4, gap: 0.03 });
    },
    pull() {
      tone(260, 0.55, { type: 'sine', vol: 0.13, to: 880 });
      noise(0.65, { freq: 700, to: 5200, vol: 0.08, type: 'bandpass', when: 0.1 });
      chord([523.25, 659.25, 783.99, 1046.5], 0.45, { type: 'triangle', vol: 0.055, when: 0.45, gap: 0.045 });
    },
    revealR() { tone(246.94, 0.16, { type: 'triangle', vol: 0.08, to: 220 }); },
    revealSR() {
      chord([523.25, 659.25, 783.99], 0.3, { type: 'triangle', vol: 0.085, gap: 0.05 });
      noise(0.25, { freq: 4200, vol: 0.045, type: 'highpass', when: 0.04 });
    },
    revealSSR() {
      chord([523.25, 659.25, 783.99, 1046.5, 1318.5], 0.42, { type: 'triangle', vol: 0.1, gap: 0.055 });
      tone(1046.5, 0.6, { type: 'sine', vol: 0.045, when: 0.26, to: 1568 });
      noise(0.5, { freq: 5000, vol: 0.06, type: 'highpass', when: 0.05 });
    },
    revealUR() {
      tone(72, 0.85, { type: 'sine', vol: 0.32, to: 40 });
      noise(0.8, { freq: 320, to: 5200, vol: 0.15, type: 'bandpass', when: 0.04 });
      chord([392, 523.25, 659.25, 783.99, 1046.5, 1318.5, 1568], 0.55, { type: 'triangle', vol: 0.1, gap: 0.06, when: 0.15 });
      chord([196, 293.66, 392], 0.8, { type: 'sawtooth', vol: 0.045, gap: 0.02, when: 0.3 });
    },
    charge() {
      tone(320, 0.55, { type: 'sine', vol: 0.12, to: 1100 });
      noise(0.5, { freq: 900, to: 5000, vol: 0.08, type: 'bandpass', when: 0.05 });
      chord([1318.5, 1568, 2093], 0.26, { type: 'triangle', vol: 0.07, when: 0.32, gap: 0.035 });
    },
    win() {
      chord([392, 523.25, 659.25, 783.99, 1046.5], 0.55, { type: 'triangle', vol: 0.11, gap: 0.085 });
      chord([196, 261.63, 329.63], 0.85, { type: 'sine', vol: 0.08, gap: 0.02, when: 0.3 });
      noise(0.8, { freq: 5200, vol: 0.05, type: 'highpass', when: 0.3 });
    },
    lose() {
      chord([440, 349.23, 293.66, 220], 0.55, { type: 'triangle', vol: 0.09, gap: 0.12 });
      tone(110, 0.9, { type: 'sine', vol: 0.14, to: 55, when: 0.35 });
    },
    death() {
      noise(0.42, { freq: 1200, to: 120, vol: 0.16, type: 'lowpass' });
      tone(200, 0.45, { type: 'sawtooth', vol: 0.07, to: 50 });
    }
  };

  function play(name) {
    if (muted) return;
    const fn = SFX[name] || SFX.click;
    try { fn(); } catch (e) { /* ignore */ }
  }

  function setMuted(v) {
    muted = !!v;
    if (!muted) ensure();
  }

  function isMuted() { return muted; }

  /* ============================================================
   * 背景音乐机制（music/ 文件夹中的 MP3）
   *  - lobby：大厅 / 菜单待机音乐 → Born Ready（循环）
   *  - ai：普通 AI 对决 / 段位 AI 挑战 → Light It Up / Wake 随机播放（循环）
   *  - raid：巨兽讨伐战 → 登神 (GODS) / Fearless 随机播放（循环）
   * ============================================================ */
  const MUSIC_VOLUME = 0.4;
  const MUSIC_GROUPS = {
    lobby: {
      random: false,
      tracks: [{ title: 'Born Ready', file: 'Zayde Wølf-Born Ready.mp3' }]
    },
    ai: {
      random: true,
      tracks: [
        { title: 'Light It Up', file: 'robin hustin-light it up.mp3' },
        { title: 'Wake', file: 'oao-wake.mp3' }
      ]
    },
    raid: {
      random: true,
      tracks: [
        { title: '登神 (GODS)', file: 'NewJeans - 登神 (GODS).mp3' },
        { title: 'Fearless', file: 'lost sky-fearless(1).mp3' }
      ]
    }
  };
  let musicAudio = null;
  let musicGroup = null;
  let musicTrack = null;
  let musicEnabled = true;
  let musicToken = 0;
  let musicPending = false;

  function musicUrl(file) {
    return 'music/' + encodeURIComponent(file);
  }

  function fadeMusic(audio, from, to, duration, done) {
    if (!audio) { if (done) done(); return; }
    const start = performance.now();
    try { audio.volume = Math.max(0, Math.min(1, from)); } catch (e) { /* noop */ }
    if (!duration || duration <= 0) {
      try { audio.volume = Math.max(0, Math.min(1, to)); } catch (e) { /* noop */ }
      if (done) done();
      return;
    }
    const timer = setInterval(function () {
      const t = Math.max(0, Math.min(1, (performance.now() - start) / duration));
      try { audio.volume = Math.max(0, Math.min(1, from + (to - from) * t)); } catch (e) { /* noop */ }
      if (t >= 1) { clearInterval(timer); if (done) done(); }
    }, 30);
  }

  /**
   * 切换 / 播放指定场景的背景音乐。
   * @param {'lobby'|'ai'|'raid'} group
   * @param {boolean} force 为 true 时即使同一组也重新随机选曲（用于每场战斗重新随机 BGM）
   */
  function playMusic(group, force) {
    const cfg = MUSIC_GROUPS[group];
    if (!cfg) return;
    if (!force && musicGroup === group && musicAudio) {
      if (musicEnabled && musicAudio.paused) tryResumeMusic();
      return;
    }
    musicGroup = group;
    const tracks = cfg.tracks;
    let idx = 0;
    if (cfg.random && tracks.length > 1) {
      idx = Math.floor(Math.random() * tracks.length);
      if (musicTrack && tracks[idx].file === musicTrack.file) idx = (idx + 1) % tracks.length;
    }
    musicTrack = tracks[idx];
    const token = ++musicToken;
    const old = musicAudio;
    if (old) {
      try { old.pause(); } catch (e) { /* noop */ }
      try { old.src = ''; } catch (e) { /* noop */ }
    }
    const audio = new Audio(musicUrl(musicTrack.file));
    audio.loop = true;
    audio.preload = 'auto';
    audio.volume = 0;
    audio.addEventListener('playing', function () { if (token === musicToken) musicPending = false; });
    audio.addEventListener('error', function () { if (token === musicToken) musicPending = false; });
    musicAudio = audio;
    musicPending = true;
    if (!musicEnabled) {
      try { audio.pause(); } catch (e) { /* noop */ }
      return;
    }
    try {
      const p = audio.play();
      if (p && typeof p.then === 'function') {
        p.then(function () { if (token === musicToken) musicPending = false; }).catch(function () { if (token === musicToken) musicPending = true; });
      } else {
        musicPending = false;
      }
    } catch (e) {
      musicPending = true;
    }
    fadeMusic(audio, 0, MUSIC_VOLUME, 420);
  }

  function tryResumeMusic() {
    if (!musicEnabled || !musicAudio || musicGroup === null) return;
    if (!musicAudio.paused) return;
    try {
      const p = musicAudio.play();
      if (p && typeof p.then === 'function') {
        p.then(function () { musicPending = false; }).catch(function () { musicPending = true; });
      }
      fadeMusic(musicAudio, musicAudio.volume, MUSIC_VOLUME, 300);
    } catch (e) { /* noop */ }
  }

  function stopMusic() {
    ++musicToken;
    musicPending = false;
    if (musicAudio) {
      try { musicAudio.pause(); } catch (e) { /* noop */ }
      try { musicAudio.src = ''; } catch (e) { /* noop */ }
      musicAudio = null;
    }
    musicGroup = null;
    musicTrack = null;
  }

  function setMusicEnabled(v) {
    musicEnabled = !!v;
    if (!musicEnabled) {
      if (musicAudio) { try { musicAudio.pause(); } catch (e) { /* noop */ } }
    } else if (!musicAudio && musicGroup) {
      playMusic(musicGroup, true);
    } else {
      tryResumeMusic();
    }
  }

  function isMusicEnabled() { return musicEnabled; }

  function getMusicState() {
    return {
      enabled: musicEnabled,
      group: musicGroup,
      pending: musicPending,
      track: musicTrack ? { title: musicTrack.title, file: musicTrack.file } : null,
      paused: musicAudio ? musicAudio.paused : null,
      currentTime: musicAudio ? musicAudio.currentTime : 0,
      readyState: musicAudio ? musicAudio.readyState : 0,
      volume: musicAudio ? musicAudio.volume : 0
    };
  }

  // 首次任意手势后解锁音频上下文
  window.addEventListener('pointerdown', unlock, { once: true, capture: true });
  window.addEventListener('keydown', unlock, { once: true, capture: true });

  window.JT = window.JT || {};
  window.JT.Audio = {
    play, setMuted, isMuted, unlock,
    playMusic, stopMusic, setMusicEnabled, isMusicEnabled, getMusicState
  };
})();
