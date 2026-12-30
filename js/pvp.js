/* ============================================================
 * 纪堂 2726 — 好友联机切磋（PeerJS P2P）
 *
 * 不依赖自建服务器：PeerJS 免费云信令只负责撮合连接，
 * 房间内的阵容、强化等级、准备、种子与每回合指令都通过 WebRTC 数据通道直连。
 * 联机规则：双方各自使用当前编队与本地强化等级；同时暗选指令；同一随机种子本地结算；
 * 双方各自看到自己在“我方”（左侧），不发放星钻、不计段位与战绩。
 * ============================================================ */
(function () {
  'use strict';

  const D = window.JT.Data;
  const Store = window.JT.Store;
  const Audio = window.JT.Audio;
  const Battle = window.JT.Battle;
  const CardBattle = window.JT.CardBattle;
  const $ = id => document.getElementById(id);

  const ROOM_PREFIX = 'jt2726room';
  const NICK_KEY = 'jt2726_pvp_nick';

  let bound = false;
  const S = {
    role: null,          // 'host' | 'guest'
    code: '',
    me: null,            // { nickname, team, levels }
    opp: null,
    readyMe: false,
    readyOpp: false,
    hosting: false,      // 房主等待/房间中
    joining: false,      // 访客连接中
    connected: false,
    battleRunning: false,
    matchId: '',
    lastOutcome: null,
    peer: null,
    conn: null,
    openTimer: null,
    joinTimer: null,
    pendingPlans: {},
    cardQueue: [],
    hostStatus: ''
  };

  /* ============================================================
   * 工具函数
   * ============================================================ */
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function toast(msg, type) {
    if (window.JT.App && typeof window.JT.App.toast === 'function') window.JT.App.toast(msg, type || 'info');
  }

  function restoreLobbyMusic() {
    if (window.JT.Audio && typeof window.JT.Audio.playMusic === 'function') window.JT.Audio.playMusic('lobby');
  }

  function hasPeerLib() {
    return typeof window.Peer === 'function' && typeof window.RTCPeerConnection === 'function';
  }

  function getSavedNick() {
    try { return (localStorage.getItem(NICK_KEY) || '').trim().slice(0, 12); } catch (e) { return ''; }
  }

  function saveNick(nick) {
    try { localStorage.setItem(NICK_KEY, nick); } catch (e) { /* noop */ }
  }

  function defaultNick() {
    return getSavedNick() || ('旅人' + (1000 + Math.floor(Math.random() * 9000)));
  }

  function randomU32() {
    try {
      if (window.crypto && window.crypto.getRandomValues) {
        const a = new Uint32Array(1);
        window.crypto.getRandomValues(a);
        return a[0] >>> 0;
      }
    } catch (e) { /* noop */ }
    return Math.floor(Math.random() * 0x100000000) >>> 0;
  }

  function genCode() {
    let s = '';
    for (let i = 0; i < 6; i++) s += String(Math.floor(Math.random() * 10));
    return s;
  }

  function clampLevel(v) {
    const n = Number(v);
    if (!isFinite(n)) return 0;
    return Math.max(0, Math.min(D.ENHANCE_MAX_LEVEL, Math.round(n)));
  }

  function setStatus(id, text, tone) {
    const el = $(id);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'pvp-status' + (tone ? ' ' + tone : '');
  }

  function describePeerError(err) {
    const type = err && err.type;
    if (type === 'network' || type === 'server-error' || type === 'socket-error' || type === 'socket-closed') {
      return '无法连接 PeerJS 联机信令服务，请检查网络后重试';
    }
    if (type === 'browser-incompatible') return '当前浏览器不支持 WebRTC 联机';
    if (type === 'peer-unavailable') return '找不到该房间，请检查房号是否正确或房主是否已关闭房间';
    if (type === 'unavailable-id') return '房号冲突，请重试';
    if (type === 'webrtc') return '点对点连接失败（可能双方网络限制较严，可换网络或让一方开热点后重试）';
    if (err && err.message) return String(err.message);
    return type ? String(type) : '未知错误';
  }

  /* ============================================================
   * 阵容展示
   * ============================================================ */
  function deckHtml(deck, levels) {
    const arr = Array.isArray(deck) ? deck : [];
    if (!arr.length) return '<div class="pvp-team-empty">暂无牌库</div>';
    return arr.map(function (id, i) {
      const c = D.getChar(id);
      if (!c) return '';
      const lv = clampLevel(levels && levels[id]);
      const rule = (D.ENHANCE_RULES && D.ENHANCE_RULES[c.rarity]) || { pct: 0 };
      const mult = 1 + (rule.pct * lv) / 100;
      const hp = Math.round(c.hp * mult);
      const atk = Math.round(c.atk * mult);
      const sk = D.cardSkillOf ? D.cardSkillOf(c) : c.skill;
      return '<div class="pvp-card rarity-' + c.rarity + '">' +
        '<div class="pvp-card-ava" style="background-image:url(\'' + c.img + '\')"><i>' + c.rarity + '</i></div>' +
        '<div class="pvp-card-info">' +
          '<span class="pvp-card-name">' + esc(c.name) + '<em>Lv.' + lv + '</em></span>' +
          '<span class="pvp-card-meta">部署 ' + (c.deployCost || 1) + ' · HP ' + hp + ' · ATK ' + atk + '</span>' +
          '<span class="pvp-card-slot">' + (sk ? (esc(sk.name) + ' · ' + c.skillCost + ' 源石') : '无技能 · 普攻') + '</span>' +
        '</div>' +
      '</div>';
    }).join('') || '<div class="pvp-team-empty">暂无牌库</div>';
  }

  function isValidDeck(deck) {
    return D.validateDeck(deck).ok;
  }

  function currentDeckLoadout() {
    const deck = Store.deck().slice();
    const levels = {};
    deck.forEach(function (id) {
      if (id && levels[id] == null) levels[id] = Store.enhanceOf(id).level || 0;
    });
    return { deck: deck, levels: levels };
  }

  function buildProfile() {
    const nickEl = $('pvpNick');
    let nick = nickEl ? nickEl.value.trim() : '';
    if (!nick) nick = defaultNick();
    nick = nick.slice(0, 12);
    if (nickEl) nickEl.value = nick;
    const load = currentDeckLoadout();
    if (!isValidDeck(load.deck)) return null;
    return { nickname: nick, deck: load.deck.slice(), levels: load.levels };
  }

  function sanitizeProfile(msg) {
    if (!msg) return null;
    const raw = Array.isArray(msg.deck) ? msg.deck.slice(0, D.DECK_RULES.size) : [];
    if (!isValidDeck(raw)) return null;
    const levels = {};
    const src = (msg.levels && typeof msg.levels === 'object') ? msg.levels : {};
    raw.forEach(function (id) {
      if (levels[id] == null) levels[id] = clampLevel(src[id]);
    });
    let nickname = typeof msg.nickname === 'string' ? msg.nickname.trim().slice(0, 12) : '';
    if (!nickname) nickname = '好友';
    return { nickname: nickname, deck: raw.slice(), levels: levels };
  }

  /* ============================================================
   * 视图切换与渲染
   * ============================================================ */
  function showLobby() {
    const lobby = $('pvpLobby');
    const room = $('pvpRoom');
    if (lobby) lobby.classList.remove('hidden');
    if (room) room.classList.add('hidden');
  }

  function showRoom() {
    const lobby = $('pvpLobby');
    const room = $('pvpRoom');
    if (lobby) lobby.classList.add('hidden');
    if (room) room.classList.remove('hidden');
  }

  function renderHostWaiting() {
    const box = $('pvpHostWaiting');
    if (!box) return;
    const show = !!(S.role === 'host' && S.hosting && !S.connected && S.peer);
    box.classList.toggle('hidden', !show);
    const codeEl = $('pvpRoomCode');
    if (codeEl) codeEl.textContent = S.code || '------';
    const st = $('pvpHostStatus');
    if (st) st.textContent = S.hostStatus || '正在创建房间…';
  }

  function renderLobby() {
    const nickEl = $('pvpNick');
    if (nickEl && !nickEl.value) nickEl.value = defaultNick();
    const load = currentDeckLoadout();
    const teamEl = $('pvpMyTeam');
    if (teamEl) teamEl.innerHTML = deckHtml(load.deck, load.levels);

    const warnEl = $('pvpTeamWarn');
    const teamOk = isValidDeck(load.deck);
    if (warnEl) {
      warnEl.classList.toggle('hidden', teamOk);
      warnEl.innerHTML = teamOk ? '' : '当前牌库不符合规则：需要正好 10 张卡牌，且 UR≤1 / SSR≤2 / SR≤3（其余 R）。请先前往「牌库」调整。';
    }

    const libOk = hasPeerLib();
    const busy = S.hosting || S.joining || S.connected;
    const btnCreate = $('btnPvpCreate');
    const btnJoin = $('btnPvpJoin');
    const joinInput = $('pvpJoinCode');
    if (btnCreate) btnCreate.disabled = busy || !teamOk || !libOk;
    if (btnJoin) btnJoin.disabled = busy || !teamOk || !libOk;
    if (joinInput) joinInput.disabled = busy;
    if (nickEl) nickEl.disabled = busy;
    if (!libOk) setStatus('pvpCreateStatus', '联机组件加载失败：当前浏览器不支持 WebRTC 或未加载 PeerJS。', 'error');
    renderHostWaiting();
  }

  function renderRoom() {
    const me = S.me;
    const opp = S.opp;
    if (!me) return;
    const code2 = $('pvpRoomCode2');
    if (code2) code2.textContent = S.code || '------';
    const meName = $('pvpMeName');
    if (meName) meName.textContent = me.nickname;
    const oppName = $('pvpOppName');
    if (oppName) oppName.textContent = opp ? opp.nickname : '等待好友加入…';
    const meTeam = $('pvpRoomMeTeam');
    if (meTeam) meTeam.innerHTML = deckHtml(me.deck, me.levels);
    const oppTeam = $('pvpOppTeam');
    if (oppTeam) {
      oppTeam.innerHTML = opp
        ? deckHtml(opp.deck, opp.levels)
        : '<div class="pvp-team-empty">等待对方交换牌库信息…</div>';
    }

    const meBadge = $('pvpMeReady');
    if (meBadge) {
      meBadge.textContent = S.readyMe ? '已准备' : '未准备';
      meBadge.classList.toggle('ready', !!S.readyMe);
    }
    const oppBadge = $('pvpOppReady');
    if (oppBadge) {
      oppBadge.textContent = opp ? (S.readyOpp ? '已准备' : '未准备') : '未就位';
      oppBadge.classList.toggle('ready', !!(opp && S.readyOpp));
    }

    const dot = $('pvpRoomDot');
    const connText = $('pvpConnStatus');
    const live = !!(S.connected && S.conn && S.conn.open);
    if (dot) dot.classList.toggle('off', !live);
    if (connText) connText.textContent = live ? '已连接 · P2P 数据通道' : '连接已断开';

    const btnReady = $('btnPvpReady');
    const hint = $('pvpRoomHint');
    if (btnReady) {
      if (S.battleRunning) {
        btnReady.textContent = '对战中…';
        btnReady.disabled = true;
      } else if (!opp) {
        btnReady.textContent = '等待好友就位';
        btnReady.disabled = true;
      } else {
        btnReady.textContent = S.readyMe ? '取消准备' : '准备开战';
        btnReady.disabled = !live;
      }
    }
    if (hint) {
      let text = '双方已就位，点击「准备开战」；双方都准备后由房主投币决定先手并进入卡牌对决（10000 生命、10 张牌库）。';
      if (S.battleRunning) text = '对战进行中…';
      else if (!opp) text = '已建立连接，等待对方交换牌库信息…';
      else if (S.readyMe && S.readyOpp) text = '双方已准备，即将进入战斗…';
      else if (S.readyMe && !S.readyOpp) text = '你已准备，等待对方准备…';
      else if (!S.readyMe && S.readyOpp) text = '<b>对方已准备</b>，请点击「准备开战」！';
      hint.innerHTML = text;
    }
  }

  /* ============================================================
   * PeerJS 连接管理
   * ============================================================ */
  function cleanupPeer() {
    if (S.openTimer) { clearTimeout(S.openTimer); S.openTimer = null; }
    if (S.joinTimer) { clearTimeout(S.joinTimer); S.joinTimer = null; }
    const c = S.conn;
    const p = S.peer;
    S.conn = null;
    S.peer = null;
    if (c) {
      try { c.close(); } catch (e) { /* noop */ }
    }
    if (p) {
      try { p.destroy(); } catch (e) { /* noop */ }
    }
  }

  function resetSession() {
    S.role = null;
    S.code = '';
    S.opp = null;
    S.readyMe = false;
    S.readyOpp = false;
    S.hosting = false;
    S.joining = false;
    S.connected = false;
    S.battleRunning = false;
    S.matchId = '';
    S.lastOutcome = null;
    S.pendingPlans = {};
    S.cardQueue = [];
    S.hostStatus = '';
  }

  function sendMsg(msg) {
    if (!S.conn || !S.conn.open) return false;
    try {
      S.conn.send(msg);
      return true;
    } catch (e) {
      return false;
    }
  }

  function closeHostWaiting() {
    if (S.role !== 'host' || S.connected) return;
    cleanupPeer();
    resetSession();
    showLobby();
    renderLobby();
    setStatus('pvpCreateStatus', '');
  }

  function failCreate(msg) {
    cleanupPeer();
    resetSession();
    showLobby();
    renderLobby();
    setStatus('pvpCreateStatus', msg, 'error');
    Audio.play('error');
  }

  function failJoin(msg) {
    cleanupPeer();
    resetSession();
    showLobby();
    renderLobby();
    setStatus('pvpJoinStatus', msg, 'error');
    Audio.play('error');
  }

  function tryHost(attempt) {
    if (!hasPeerLib()) { failCreate('当前浏览器不支持 WebRTC 联机（需要现代浏览器并联网加载 PeerJS）'); return; }
    const code = genCode();
    const peerId = ROOM_PREFIX + code;
    let peer;
    try {
      peer = new window.Peer(peerId, { debug: 1 });
    } catch (e) {
      failCreate('无法初始化联机组件：' + (e && e.message ? e.message : e));
      return;
    }
    S.role = 'host';
    S.code = code;
    S.hosting = true;
    S.connected = false;
    S.peer = peer;
    S.hostStatus = '正在连接联机信令服务…';
    renderHostWaiting();
    let failed = false;

    S.openTimer = setTimeout(function () {
      if (S.peer !== peer || failed) return;
      failed = true;
      S.openTimer = null;
      S.peer = null;
      try { peer.destroy(); } catch (e) { /* noop */ }
      if (attempt < 3) {
        setTimeout(function () { if (S.role === 'host' && S.hosting && !S.connected) tryHost(attempt + 1); }, 120);
      } else {
        failCreate('连接联机信令服务超时，请检查网络后重试');
      }
    }, 12000);

    peer.on('open', function () {
      if (S.peer !== peer) return;
      if (S.openTimer) { clearTimeout(S.openTimer); S.openTimer = null; }
      S.hostStatus = '等待好友输入房号加入…';
      renderHostWaiting();
      setStatus('pvpCreateStatus', '房号已生成：' + code + ' · 等待好友加入…', 'ok');
      Audio.play('select');
    });

    peer.on('connection', function (conn) {
      if (S.peer !== peer) { try { conn.close(); } catch (e) {} return; }
      if (S.conn && S.conn.open) { try { conn.close(); } catch (e) {} return; }
      S.conn = conn;
      attachConnection(conn);
    });

    peer.on('error', function (err) {
      if (S.peer !== peer) return;
      const type = err && err.type;
      if ((type === 'unavailable-id' || type === 'invalid-id') && !S.connected && attempt < 6) {
        failed = true;
        if (S.openTimer) { clearTimeout(S.openTimer); S.openTimer = null; }
        S.peer = null;
        try { peer.destroy(); } catch (e) { /* noop */ }
        setTimeout(function () { if (S.role === 'host' && S.hosting && !S.connected) tryHost(attempt + 1); }, 80);
        return;
      }
      if (S.connected) { onConnectionLost('联机连接异常：' + describePeerError(err)); return; }
      if (failed) return;
      failed = true;
      failCreate('无法连接联机信令服务：' + describePeerError(err));
    });

    peer.on('disconnected', function () {
      if (S.peer !== peer) return;
      if (!S.connected && S.hosting) {
        try { peer.reconnect(); } catch (e) { /* noop */ }
      }
    });
  }

  function createRoom() {
    if (S.hosting || S.joining || S.connected) return;
    const profile = buildProfile();
    if (!profile) {
      setStatus('pvpCreateStatus', '当前牌库不符合规则（需要 10 张，UR≤1 / SSR≤2 / SR≤3，其余 R），请先前往「牌库」调整。', 'error');
      Audio.play('error');
      return;
    }
    saveNick(profile.nickname);
    cleanupPeer();
    resetSession();
    S.me = profile;
    setStatus('pvpCreateStatus', '');
    setStatus('pvpJoinStatus', '');
    Audio.play('click');
    tryHost(0);
    renderLobby();
  }

  function joinRoom() {
    if (S.hosting || S.joining || S.connected) return;
    const input = $('pvpJoinCode');
    const code = input ? String(input.value || '').replace(/\D/g, '') : '';
    if (code.length !== 6) {
      setStatus('pvpJoinStatus', '请输入 6 位数字房号', 'error');
      Audio.play('error');
      if (input) input.focus();
      return;
    }
    const profile = buildProfile();
    if (!profile) {
      setStatus('pvpJoinStatus', '当前牌库不符合规则（需要 10 张，UR≤1 / SSR≤2 / SR≤3，其余 R），请先前往「牌库」调整。', 'error');
      Audio.play('error');
      return;
    }
    if (!hasPeerLib()) {
      setStatus('pvpJoinStatus', '当前浏览器不支持 WebRTC 联机（需要现代浏览器并联网加载 PeerJS）', 'error');
      return;
    }
    saveNick(profile.nickname);
    cleanupPeer();
    resetSession();
    S.me = profile;
    S.role = 'guest';
    S.code = code;
    S.joining = true;
    setStatus('pvpCreateStatus', '');
    setStatus('pvpJoinStatus', '正在连接房间 ' + code + '…');
    Audio.play('click');
    renderLobby();

    let peer;
    try {
      peer = new window.Peer({ debug: 1 });
    } catch (e) {
      failJoin('无法初始化联机组件：' + (e && e.message ? e.message : e));
      return;
    }
    S.peer = peer;
    let failed = false;

    S.joinTimer = setTimeout(function () {
      if (S.peer !== peer || failed) return;
      failed = true;
      failJoin('连接房间超时，请确认房号正确、房主仍在等待且双方网络互通后重试');
    }, 18000);

    peer.on('open', function () {
      if (S.peer !== peer || !S.joining) return;
      let conn;
      try {
        conn = peer.connect(ROOM_PREFIX + code, { reliable: true, serialization: 'json' });
      } catch (e) {
        failJoin('无法连接房间：' + (e && e.message ? e.message : e));
        return;
      }
      S.conn = conn;
      attachConnection(conn);
    });

    peer.on('error', function (err) {
      if (S.peer !== peer) return;
      const type = err && err.type;
      if (S.connected) { onConnectionLost('联机连接异常：' + describePeerError(err)); return; }
      if (failed) return;
      if (type === 'peer-unavailable') {
        failed = true;
        failJoin('找不到该房间，请确认 6 位房号是否正确、房主是否还在等待');
        return;
      }
      if (type === 'unavailable-id') return; // PeerJS 会为重试保留处理；正常情况下随机 ID 不会冲突
      failed = true;
      failJoin('无法连接房间：' + describePeerError(err));
    });
  }

  function attachConnection(conn) {
    conn.on('open', function () {
      if (S.conn !== conn) return;
      if (S.openTimer) { clearTimeout(S.openTimer); S.openTimer = null; }
      if (S.joinTimer) { clearTimeout(S.joinTimer); S.joinTimer = null; }
      const wasJoining = S.joining;
      S.joining = false;
      S.connected = true;
      S.readyMe = false;
      S.readyOpp = false;
      S.opp = null;
      S.matchId = '';
      S.pendingPlans = {};
      S.lastOutcome = null;
      Audio.play('select');
      setStatus('pvpCreateStatus', '');
      setStatus('pvpJoinStatus', '');
      sendMsg({ type: 'profile', nickname: S.me.nickname, deck: S.me.deck, levels: S.me.levels });
      showRoom();
      renderRoom();
      if (wasJoining) toast('已进入房间 ' + S.code + '，等待对方交换牌库…', 'success');
    });

    conn.on('data', function (raw) {
      if (S.conn !== conn) return;
      onData(raw);
    });

    conn.on('close', function () {
      if (S.conn !== conn) return;
      if (!S.connected) {
        failJoin('无法建立点对点连接，请确认房号正确、房主仍在等待且双方网络互通后重试');
        return;
      }
      onConnectionLost('对方已离开房间，联机切磋已结束');
    });

    conn.on('error', function (err) {
      if (S.conn !== conn) return;
      if (!S.connected) {
        failJoin('无法建立点对点连接：' + describePeerError(err));
        return;
      }
      onConnectionLost('联机连接出现异常：' + describePeerError(err));
    });
  }

  /* ============================================================
   * 消息处理
   * ============================================================ */
  function onData(raw) {
    let msg = raw;
    if (typeof raw === 'string') {
      try { msg = JSON.parse(raw); } catch (e) { return; }
    }
    if (!msg || typeof msg !== 'object' || !msg.type) return;

    if (msg.type === 'profile') {
      const prof = sanitizeProfile(msg);
      if (!prof) {
        toast('对方牌库数据异常，无法开始对战', 'warn');
        renderRoom();
        return;
      }
      S.opp = prof;
      renderRoom();
      return;
    }

    if (msg.type === 'ready') {
      S.readyOpp = !!msg.ready;
      renderRoom();
      maybeHostStart();
      return;
    }

    if (msg.type === 'start') {
      if (S.role !== 'guest' || S.battleRunning) return;
      if (!S.me || !S.opp) return;
      const seed = (Number(msg.seed) >>> 0);
      startBattle(seed, !!msg.hostFirst, String(msg.matchId || ''));
      return;
    }

    if (msg.type === 'deployPlay' || msg.type === 'deployEnd' || msg.type === 'plan') {
      if (msg.matchId && S.matchId && msg.matchId !== S.matchId) return;
      const cb = CardBattle && typeof CardBattle.getActive === 'function' ? CardBattle.getActive() : null;
      if (S.battleRunning && cb && cb.mode === 'friend') {
        CardBattle.receiveNetwork(msg);
      } else {
        S.cardQueue.push(msg);
      }
      return;
    }

    if (msg.type === 'leave') {
      handleOpponentLeave();
      return;
    }
  }

  function flushCardQueue() {
    if (!S.cardQueue.length) return;
    const cb = CardBattle && CardBattle.getActive ? CardBattle.getActive() : null;
    if (!cb || cb.mode !== 'friend') return;
    const queued = S.cardQueue.slice();
    S.cardQueue = [];
    queued.forEach(function (msg) {
      if (msg && (!msg.matchId || msg.matchId === S.matchId)) CardBattle.receiveNetwork(msg);
    });
  }

  function maybeHostStart() {
    if (S.role !== 'host' || S.battleRunning || !S.connected || !S.conn || !S.conn.open) return;
    if (!S.me || !S.opp || !S.readyMe || !S.readyOpp) return;
    if (!isValidDeck(S.me.deck) || !isValidDeck(S.opp.deck)) {
      toast('双方牌库校验失败，无法开始对战', 'warn');
      return;
    }
    const seed = randomU32();
    const hostFirst = (randomU32() & 1) === 0;
    const matchId = Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e8).toString(36);
    S.readyMe = false;
    S.readyOpp = false;
    S.matchId = matchId;
    S.pendingPlans = {};
    S.lastOutcome = null;
    if (S.conn && S.conn.open) {
      sendMsg({ type: 'start', seed: seed, hostFirst: hostFirst, matchId: matchId });
    }
    renderRoom();
    startBattle(seed, hostFirst, matchId);
  }

  /* ============================================================
   * 战斗启动、返回与离开
   * ============================================================ */
  function closeCardBattleIfAny() {
    try {
      if (window.JT.CardBattle && CardBattle.getActive && CardBattle.getActive()) CardBattle.close();
    } catch (e) { /* noop */ }
    try {
      if (Battle && Battle.getActive && Battle.getActive() && Battle.getActive().mode === 'friend') Battle.close();
    } catch (e) { /* noop */ }
  }

  function startBattle(seed, hostFirst, matchId) {
    if (!S.me || !S.opp) return;
    S.battleRunning = true;
    S.matchId = matchId || '';
    S.cardQueue = [];
    S.readyMe = false;
    S.readyOpp = false;
    if (matchId) S.matchId = matchId;
    renderRoom();
    Audio.play('start');
    if (Audio.playMusic) Audio.playMusic('ai', true);

    const myMatchId = S.matchId;
    const profMe = { nickname: S.me.nickname, deck: S.me.deck.slice(), levels: Object.assign({}, S.me.levels || {}) };
    const profOpp = { nickname: S.opp.nickname, deck: S.opp.deck.slice(), levels: Object.assign({}, S.opp.levels || {}) };
    const profiles = S.role === 'host' ? { host: profMe, guest: profOpp } : { host: profOpp, guest: profMe };

    const ok = CardBattle.start({
      mode: 'friend',
      friend: {
        role: S.role,
        hostFirst: !!hostFirst,
        seed: seed,
        matchId: S.matchId,
        profiles: profiles
      },
      onNetworkDeployPlay: function (msg) {
        if (!S.battleRunning || (S.matchId && S.matchId !== myMatchId)) return;
        sendMsg({ type: 'deployPlay', matchId: S.matchId, round: msg.round, side: msg.side, uid: msg.uid });
      },
      onNetworkDeployEnd: function (msg) {
        if (!S.battleRunning || (S.matchId && S.matchId !== myMatchId)) return;
        sendMsg({ type: 'deployEnd', matchId: S.matchId, round: msg.round, side: msg.side });
      },
      onNetworkPlan: function (msg) {
        if (!S.battleRunning || (S.matchId && S.matchId !== myMatchId)) return;
        sendMsg({
          type: 'plan', matchId: S.matchId, round: msg.round, side: msg.side,
          order: msg.order, skills: msg.skills, focus: msg.focus, auto: msg.auto
        });
      },
      onFinished: function (outcome) {
        S.lastOutcome = outcome;
      },
      onPrep: function () {
        // 结算页点击「返回房间 · 再来一局」：只重置自己的准备状态，保留对方可能已提前发来的新一局准备
        S.battleRunning = false;
        S.matchId = '';
        S.readyMe = false;
        S.cardQueue = [];
        restoreLobbyMusic();
        if (S.connected) { showRoom(); renderRoom(); }
        else { showLobby(); renderLobby(); }
      },
      onHome: function () {
        leaveRoom(true);
      },
      onAbort: function () {
        leaveRoom(true);
      },
      onError: function (msg) {
        S.battleRunning = false;
        S.matchId = '';
        toast(msg || '无法开始联机对战', 'warn');
        showRoom();
        renderRoom();
      }
    });
    if (!ok) {
      S.battleRunning = false;
      S.matchId = '';
      showRoom();
      renderRoom();
      return;
    }
    flushCardQueue();
  }

  function handleOpponentLeave() {
    cleanupPeer();
    resetSession();
    closeCardBattleIfAny();
    showLobby();
    renderLobby();
    restoreLobbyMusic();
    setStatus('pvpCreateStatus', '对方已离开房间，联机切磋已结束', 'error');
    setStatus('pvpJoinStatus', '');
    toast('对方已离开房间，联机切磋已结束', 'info');
  }

  function onConnectionLost(msg) {
    cleanupPeer();
    resetSession();
    closeCardBattleIfAny();
    showLobby();
    renderLobby();
    restoreLobbyMusic();
    setStatus('pvpCreateStatus', msg || '联机连接已断开', 'error');
    setStatus('pvpJoinStatus', '');
    toast(msg || '联机连接已断开', 'warn');
  }

  function leaveRoom(sendLeave) {
    const conn = S.conn;
    if (sendLeave !== false && conn && conn.open) {
      try { conn.send({ type: 'leave' }); } catch (e) { /* noop */ }
    }
    cleanupPeer();
    closeCardBattleIfAny();
    resetSession();
    showLobby();
    renderLobby();
    restoreLobbyMusic();
    setStatus('pvpCreateStatus', '');
    setStatus('pvpJoinStatus', '');
  }

  /* ============================================================
   * 事件
   * ============================================================ */
  function onReadyClick() {
    if (!S.connected || !S.conn || !S.conn.open || S.battleRunning) return;
    if (!S.opp) {
      toast('等待对方交换牌库信息后再准备', 'info');
      return;
    }
    S.readyMe = !S.readyMe;
    sendMsg({ type: 'ready', ready: S.readyMe });
    Audio.play(S.readyMe ? 'select' : 'deselect');
    renderRoom();
    if (S.role === 'host') maybeHostStart();
  }

  function copyCode() {
    const code = S.code;
    if (!code) return;
    const done = function () {
      Audio.play('click');
      toast('房号已复制：' + code, 'success');
    };
    const fallback = function () {
      let copied = false;
      try {
        const ta = document.createElement('textarea');
        ta.value = code;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch (e) { copied = false; }
      if (copied) done();
      else toast('请手动复制房号：' + code, 'info');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(done).catch(fallback);
    } else {
      fallback();
    }
  }

  function onLeaveClick() {
    Audio.play('click');
    leaveRoom(true);
  }

  function bind() {
    if (bound) return;
    bound = true;
    const on = function (id, ev, fn) {
      const el = $(id);
      if (el) el.addEventListener(ev, fn);
    };
    on('btnPvpEditTeam', 'click', function () {
      Audio.play('click');
      if (window.JT.App) window.JT.App.go('deck');
    });
    on('btnPvpCreate', 'click', createRoom);
    on('btnPvpCloseHost', 'click', function () {
      Audio.play('click');
      closeHostWaiting();
    });
    on('btnPvpCopy', 'click', copyCode);
    on('btnPvpCopy2', 'click', copyCode);
    on('btnPvpJoin', 'click', joinRoom);
    on('pvpJoinCode', 'input', function () {
      const el = $('pvpJoinCode');
      if (!el) return;
      el.value = el.value.replace(/\D/g, '').slice(0, 6);
      setStatus('pvpJoinStatus', '');
    });
    on('pvpJoinCode', 'keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); joinRoom(); }
    });
    on('pvpNick', 'change', function () {
      const el = $('pvpNick');
      if (el) saveNick(el.value.trim().slice(0, 12) || defaultNick());
    });
    on('btnPvpReady', 'click', onReadyClick);
    on('btnPvpLeave', 'click', onLeaveClick);
  }

  /* ============================================================
   * 对外接口
   * ============================================================ */
  function onEnter() {
    bind();
    const nickEl = $('pvpNick');
    if (nickEl && !nickEl.value) nickEl.value = defaultNick();
    if (S.connected && S.conn && S.conn.open) {
      showRoom();
      renderRoom();
    } else if (S.role === 'host' && S.hosting && S.peer) {
      showLobby();
      renderLobby();
    } else if (S.joining && S.peer) {
      showLobby();
      renderLobby();
    } else {
      showLobby();
      renderLobby();
    }
  }

  function onLeaveScreen() {
    if (S.peer || S.conn || S.connected || S.battleRunning) {
      leaveRoom(true);
    }
  }

  window.JT = window.JT || {};
  window.JT.Pvp = {
    onEnter: onEnter,
    onLeaveScreen: onLeaveScreen,
    _debug: { state: S, leaveRoom: leaveRoom }
  };
})();
