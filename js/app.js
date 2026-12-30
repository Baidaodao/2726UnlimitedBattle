/* ============================================================
 * 纪堂 2726 — 界面与流程控制
 * 大厅 / 星临抽卡 / 角色图鉴 / 编队 / 出击准备 / 段位系统
 * ============================================================ */
(function () {
  'use strict';

  const D = window.JT.Data;
  const Store = window.JT.Store;
  const Audio = window.JT.Audio;
  const Battle = window.JT.Battle;
  const CardBattle = window.JT.CardBattle;
  const $ = id => document.getElementById(id);

  const state = {
    screen: 'home',
    deckDraft: null,
    heroIndex: 0,
    heroTimer: null,
    heroPaused: false,
    rosterFilter: 'all',
    formationFilter: 'all',
    prepMode: 'normal',
    normalOpp: null,
    rankedOpp: null,
    raidBossId: 'balian',
    raidTeams: null,
    formTeam: [null, null, null, null, null, null],
    selectedPoolId: null,
    gacha: null,
    redeemFeedback: null,
    modal: null
  };

  const els = {};

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function icon(name) {
    return '<svg><use href="#i-' + name + '"></use></svg>';
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  /* ============================================================
   * Toast
   * ============================================================ */
  function toast(msg, type) {
    const root = $('toastRoot');
    if (!root) return;
    while (root.children.length >= 4) root.removeChild(root.firstElementChild);
    const el = document.createElement('div');
    el.className = 'toast ' + (type || 'info');
    el.innerHTML = '<span class="toast-dot"></span><span class="toast-msg">' + esc(msg) + '</span>';
    root.appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 260);
    }, 2500);
  }

  /* ============================================================
   * 顶部栏
   * ============================================================ */
  function refreshHeader() {
    els.crystalNum.textContent = Store.crystals();
    els.crystalChip.title = '星钻 ' + Store.crystals() + ' · 约可抽 ' + Store.pullCount() + ' 次（1 抽 = 100 星钻）';
    const soundOn = Store.data.settings.sound;
    els.btnSound.classList.toggle('muted', !soundOn);
    const use = els.btnSound.querySelector('use');
    if (use) use.setAttribute('href', soundOn ? '#i-volume' : '#i-mute');
    els.btnSound.title = soundOn ? '音效：开启（点击静音）' : '音效：静音（点击开启）';
    const musicOn = Store.data.settings.music !== false;
    if (els.btnMusic) {
      els.btnMusic.classList.toggle('muted', !musicOn);
      els.btnMusic.title = musicOn ? '背景音乐：开启（点击关闭）' : '背景音乐：关闭（点击开启）';
    }
    // 侧边/大厅余额同步
    const gb = $('gachaBalance');
    if (gb) gb.textContent = Store.crystals();
  }

  /* ============================================================
   * 路由与页面切换
   * ============================================================ */
  function go(route, opts) {
    const routes = ['home', 'gacha', 'roster', 'deck', 'formation', 'prep', 'raid', 'pvp'];
    if (routes.indexOf(route) < 0) route = 'home';
    // 离开联机页时清理房间与 PeerJS 连接（战斗中不会走到这里）
    if (state.screen === 'pvp' && route !== 'pvp' && window.JT.Pvp && typeof window.JT.Pvp.onLeaveScreen === 'function') {
      try { window.JT.Pvp.onLeaveScreen(); } catch (e) { /* noop */ }
    }
    state.screen = route;
    // 所有非战斗主界面（大厅 / 抽卡 / 图鉴 / 编队 / 出击 / 讨伐 / 联机）统一使用大厅待机音乐 Born Ready
    if (window.JT.Audio && typeof window.JT.Audio.playMusic === 'function') window.JT.Audio.playMusic('lobby');
    document.querySelectorAll('.screen').forEach(sec => {
      sec.classList.toggle('active', sec.dataset.screen === route);
    });
    document.querySelectorAll('#mainNav .nav-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.go === route);
    });
    if (route !== 'home') stopHeroAuto();
    try { window.scrollTo(0, 0); } catch (e) { /* noop */ }

    if (route === 'home') {
      renderHome();
      startHeroAuto();
    } else if (route === 'gacha') {
      renderGacha();
    } else if (route === 'roster') {
      renderRoster();
    } else if (route === 'deck') {
      syncDeckDraft();
      renderDeck();
    } else if (route === 'formation') {
      syncFormation();
      renderFormation();
    } else if (route === 'prep') {
      if (!state.prepMode) state.prepMode = 'normal';
      if (!(opts && opts.keepOpponent)) rerollOpponent(state.prepMode);
      else ensureOpponent(state.prepMode);
      renderPrep();
    } else if (route === 'raid') {
      renderRaid();
    } else if (route === 'pvp') {
      if (window.JT.Pvp && typeof window.JT.Pvp.onEnter === 'function') window.JT.Pvp.onEnter();
    }
  }

  /* ============================================================
   * 大厅
   * ============================================================ */
  function renderHome() {
    renderHero(false);
    renderHomeStats();
    renderHomeRaid();
    renderHomeRoster();
  }

  function renderHomeRaid() {
    const box = $('homeRaidProgress');
    if (!box) return;
    const owned = Store.ownedBeasts().length;
    box.textContent = '已讨伐 ' + owned + ' / ' + D.BEASTS.length;
    const banner = document.querySelector('.home-raid-banner');
    if (banner) banner.classList.toggle('cleared', owned >= D.BEASTS.length);
  }

  function buildHeroDots() {
    els.hvDots.innerHTML = D.FEATURED.map((id, i) => {
      const c = D.getChar(id);
      return '<button class="hv-dot" data-hero="' + i + '" aria-label="查看 ' + esc(c.name) + '"></button>';
    }).join('');
  }

  function renderHero(animate) {
    const list = D.FEATURED;
    const n = list.length;
    const idx = ((state.heroIndex % n) + n) % n;
    state.heroIndex = idx;
    const c = D.getChar(list[idx]);
    const prev = D.getChar(list[(idx - 1 + n) % n]);
    const next = D.getChar(list[(idx + 1) % n]);

    const owned = Store.has(c.id);
    const enh = Store.enhanceOf(c.id);
    const st = Store.statsOf(c.id);
    els.hvMain.className = 'hv-card hv-main rarity-' + c.rarity + (owned && enh.maxed ? ' max-star' : '');
    els.hvMain.style.setProperty('--rb-bg', '#0f0d22');
    els.hvMain.style.setProperty('--c1', c.c1);
    els.hvMain.style.setProperty('--c2', c.c2);
    els.hvGlow.style.background = 'radial-gradient(circle, ' + c.c1 + '66 0%, ' + c.c2 + '22 42%, transparent 70%)';
    els.hvMainArt.style.backgroundImage = 'url("' + c.img + '")';
    els.hvPrevArt.style.backgroundImage = 'url("' + prev.img + '")';
    els.hvNextArt.style.backgroundImage = 'url("' + next.img + '")';
    els.hvPrevName.textContent = prev.name;
    els.hvNextName.textContent = next.name;
    els.hvRarity.textContent = c.rarity;
    els.hvRarity.className = 'rarity-tag rarity-' + c.rarity;
    els.hvNum.textContent = 'NO.' + pad2(c.order + 1) + (owned && enh.level > 0 ? ' · Lv.' + enh.level : '');
    els.hvName.textContent = c.name;
    els.hvTitle.textContent = c.title + ' · ' + c.role;
    els.hvHp.textContent = st.hp;
    els.hvAtk.textContent = st.atk;
    els.hvSpd.textContent = c.spd;
    const label = els.hvMain.querySelector('.hv-skill-label');
    if (label) label.textContent = c.skill ? '特殊技能 · 消耗 2 源石' : '普通攻击角色';
    els.hvSkillName.textContent = c.skill ? c.skill.name : '无特殊技能';
    els.hvSkillDesc.textContent = c.skill ? c.skill.short + ' · ' + c.skill.desc : '没有特殊技能，每回合自动进行普通攻击。';
    els.hvIndex.textContent = pad2(idx + 1);
    els.hvTotal.textContent = pad2(n);
    els.hvDots.querySelectorAll('.hv-dot').forEach((dot, i) => {
      dot.classList.toggle('active', i === idx);
      dot.style.setProperty('--dc', D.getChar(list[i]).c1);
    });
    if (animate) {
      try {
        els.hvMain.animate([
          { opacity: 0.25, transform: 'translateY(12px) scale(.96) rotate(-2deg)' },
          { opacity: 1, transform: 'translateY(0) scale(1) rotate(-2deg)' }
        ], { duration: 360, easing: 'cubic-bezier(.2,.8,.2,1)' });
        els.hvPrev.animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
        els.hvNext.animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
      } catch (e) { /* noop */ }
    }
  }

  function cycleHero(dir) {
    const n = D.FEATURED.length;
    state.heroIndex = (state.heroIndex + dir + n) % n;
    renderHero(true);
    Audio.play('click');
  }

  function setHero(i) {
    const n = D.FEATURED.length;
    state.heroIndex = ((i % n) + n) % n;
    renderHero(true);
    Audio.play('click');
  }

  function startHeroAuto() {
    stopHeroAuto();
    state.heroTimer = setInterval(() => {
      if (state.screen === 'home' && !state.heroPaused && !document.hidden) cycleHero(1);
    }, 5600);
  }

  function stopHeroAuto() {
    if (state.heroTimer) { clearInterval(state.heroTimer); state.heroTimer = null; }
  }

  function deckSummary(deck) {
    const ids = Array.isArray(deck) ? deck : [];
    let hp = 0, atk = 0, cost = 0, valid = 0;
    ids.forEach(id => {
      const c = D.getChar(id);
      if (!c) return;
      valid += 1;
      const st = Store.statsOf(id);
      hp += st.hp;
      atk += st.atk;
      cost += c.deployCost || 1;
    });
    return {
      count: ids.length, valid: valid, hp: hp, atk: atk,
      avgCost: valid ? (cost / valid) : 0,
      power: Math.round(hp + atk * 2.2)
    };
  }

  function renderHomeStats() {
    const ri = Store.rankInfo();
    const pulls = Store.pullCount();
    const owned = Store.ownedCount();
    const deckInfo = deckSummary(Store.deck());
    const rankSub = ri.isMax
      ? '最高段位 · 累计 ' + ri.wins + ' 胜'
      : ri.wins + ' / ' + ri.need + ' 胜 · 距「' + ri.nextRank.name + '」还差 ' + ri.remaining + ' 胜';
    els.homeStats.innerHTML =
      '<div class="stat-card rank-stat" style="--rc1:' + ri.rank.c1 + ';--rc2:' + ri.rank.c2 + '">' +
        '<span class="stat-ico rank-ico">' + ri.rank.glyph + '</span>' +
        '<div class="stat-body"><span class="stat-label">当前段位</span><b class="stat-value">' + ri.rank.name + ' <em>' + ri.rank.en + '</em></b><small>' + rankSub + '</small></div>' +
      '</div>' +
      '<div class="stat-card"><span class="stat-ico">' + icon('gem') + '</span>' +
        '<div class="stat-body"><span class="stat-label">星钻储备</span><b class="stat-value">' + Store.crystals() + '</b><small>≈ 可抽 ' + pulls + ' 次 · 1 抽 = 100 星钻</small></div>' +
      '</div>' +
      '<div class="stat-card"><span class="stat-ico">' + icon('arena') + '</span>' +
        '<div class="stat-body"><span class="stat-label">牌库战力</span><b class="stat-value">' + deckInfo.power + '</b><small>牌库 ' + deckInfo.count + ' / 10 张 · 平均部署 ' + deckInfo.avgCost.toFixed(1) + ' 费</small></div>' +
      '</div>' +
      '<div class="stat-card"><span class="stat-ico">' + icon('users') + '</span>' +
        '<div class="stat-body"><span class="stat-label">图鉴进度</span><b class="stat-value">' + owned + ' <em>/ ' + D.CHARS.length + '</em></b><small>累计抽卡 ' + (Store.data.stats.pulls || 0) + ' 次 · 胜利 ' + (Store.data.stats.wins || 0) + ' 场</small></div>' +
      '</div>';
  }

  function renderHomeRoster() {
    const owned = Store.ownedCount();
    els.homeRosterCount.textContent = owned + ' / ' + D.CHARS.length + ' 已获得';
    els.homeRosterStrip.innerHTML = D.CHARS.map(c => {
      const has = Store.has(c.id);
      const en = Store.enhanceOf(c.id);
      const title = c.name + ' · ' + c.title + (has ? '（已获得' + (en.level > 0 ? ' · 强化 Lv.' + en.level : '') + (en.maxed ? ' · MAX' : '') + '）' : '（尚未获得）');
      return '<button class="hr-chip rarity-' + c.rarity + ' ' + (has ? 'owned' : 'locked') + (has && en.maxed ? ' max-star' : '') + '" data-go="roster" style="--rb-bg:#0f0d24" title="' + esc(title) + '">' +
        '<span class="hr-ava" style="background-image:url(\'' + c.img + '\')"></span>' +
        '<span class="hr-name">' + esc(c.name) + '</span>' +
        '<span class="hr-rar">' + c.rarity + '</span>' +
        (has ? '' : '<span class="hr-lock">' + icon('lock') + '</span>') +
        '</button>';
    }).join('');
  }

  /* ============================================================
   * 星临抽卡
   * ============================================================ */
  function renderRates() {
    const box = $('ratesChars');
    if (!box) return;
    box.innerHTML = D.CHARS.map(c =>
      '<button class="rate-char rarity-' + c.rarity + '" data-char="' + c.id + '" style="--c1:' + c.c1 + ';--c2:' + c.c2 + '" title="查看 ' + esc(c.name) + ' 详情">' +
        '<span class="rate-ava" style="background-image:url(\'' + c.img + '\')"><i class="rate-rar">' + c.rarity + '</i></span>' +
        '<span class="rate-info"><b>' + esc(c.name) + '</b><small>' + esc(c.title) + ' · ' + esc(c.role) + '</small></span>' +
        '<em class="rate-val">' + D.formatRate(c.rate) + '</em>' +
      '</button>'
    ).join('');
  }

  function renderGacha() {
    const crystals = Store.crystals();
    const pulls = Store.pullCount();
    els.gachaBalance.textContent = crystals;
    els.gachaPullHint.textContent = '可抽 ' + pulls + ' 次';
    els.btnPull1.disabled = crystals < D.SUMMON_COST.single;
    els.btnPull10.disabled = crystals < D.SUMMON_COST.ten;
    els.btnPull1.title = els.btnPull1.disabled ? '星钻不足 100' : '消耗 100 星钻，抽 1 次';
    els.btnPull10.title = els.btnPull10.disabled ? '星钻不足 1000' : '消耗 1000 星钻，抽 10 次（必得 SR 及以上）';
    if (crystals < D.SUMMON_COST.single) {
      els.gachaHint.textContent = '星钻不足：挑战普通 AI 或段位 AI，获胜可获得 5 抽（500 星钻），也可使用兑换码。';
    } else if (crystals < D.SUMMON_COST.ten) {
      els.gachaHint.textContent = '星钻不足十连，可先单抽，或前往对决获胜赢取 5 抽。';
    } else {
      els.gachaHint.textContent = '初始 50 抽 · 普通 AI / 段位 AI 胜利再得 5 抽 · ' + D.PITY.SSR + ' 抽 SSR 保底、' + D.PITY.UR + ' 抽 UR 保底（UR 0.5% / SSR 2%）。';
    }
    renderPity();
    renderRedeem();
  }

  /** 抽卡保底进度面板 */
  function renderPity() {
    if (!els.pityPanel) return;
    const ssrCur = Store.data.pity.ssr || 0;
    const urCur = Store.data.pity.ur || 0;
    const ssrNeed = D.PITY.SSR;
    const urNeed = D.PITY.UR;
    const ssrLeft = Math.max(1, ssrNeed - ssrCur);
    const urLeft = Math.max(1, urNeed - urCur);
    els.pityPanel.innerHTML =
      '<div class="pity-head">' +
        '<div><span class="eyebrow">' + icon('spark') + ' PITY SYSTEM</span><h3>抽卡保底</h3></div>' +
        '<small>抽到 SSR 清空 SSR 保底；抽到 UR 同时清空 SSR 与 UR 保底。保底进度跨十连累计并永久保留。</small>' +
      '</div>' +
      '<div class="pity-grid">' +
        '<div class="pity-item ssr">' +
          '<div class="pity-top"><span class="pity-tag">SSR 保底 · ' + ssrNeed + ' 抽</span><b>' + ssrCur + ' / ' + ssrNeed + '</b></div>' +
          '<div class="pity-bar"><i style="width:' + (ssrCur / ssrNeed * 100).toFixed(1) + '%"></i></div>' +
          '<small>再抽 <b>' + ssrLeft + '</b> 次必出 SSR（若提前抽到 SSR 或 UR 则重新计数）</small>' +
        '</div>' +
        '<div class="pity-item ur">' +
          '<div class="pity-top"><span class="pity-tag">UR 保底 · ' + urNeed + ' 抽</span><b>' + urCur + ' / ' + urNeed + '</b></div>' +
          '<div class="pity-bar"><i style="width:' + (urCur / urNeed * 100).toFixed(1) + '%"></i></div>' +
          '<small>再抽 <b>' + urLeft + '</b> 次必出 UR（若提前抽到 UR 则重新计数）</small>' +
        '</div>' +
      '</div>';
  }

  /** 兑换码面板状态 */
  function renderRedeem() {
    if (!els.redeemInput || !els.btnRedeem) return;
    // 多个兑换码可分别兑换，输入框不因某个码已兑换而禁用
    els.redeemInput.disabled = false;
    els.btnRedeem.disabled = false;
    const fb = state.redeemFeedback;
    const redeemedPublic = Store.hasRedeemed('jt2726');
    const redeemedHidden = Store.hasRedeemed('beiliya');
    if (fb) {
      els.redeemMsg.className = 'redeem-msg ' + fb.cls;
      els.redeemMsg.textContent = fb.text;
      return;
    }
    const redeemedParts = [];
    if (redeemedPublic) redeemedParts.push('jt2726：+200 抽（20000 星钻）');
    if (redeemedHidden) redeemedParts.push('隐藏礼包：+1000 抽（100000 星钻）');
    if (redeemedParts.length) {
      els.redeemMsg.className = 'redeem-msg ok';
      els.redeemMsg.textContent = '已兑换 ' + redeemedParts.join('；') + ' 已到账，仍可继续输入其他兑换码。';
    } else {
      els.redeemMsg.className = 'redeem-msg';
      els.redeemMsg.textContent = '输入兑换码后点击「兑换」或按回车。';
    }
  }

  function handleRedeem() {
    const raw = els.redeemInput ? els.redeemInput.value : '';
    const res = Store.redeem(raw);
    if (res.ok) {
      state.redeemFeedback = { text: '兑换成功：' + res.label + '（' + res.diamonds + ' 星钻）已到账！', cls: 'ok' };
      Audio.play('select');
      refreshHeader();
      renderGacha();
      toast('兑换成功：+' + res.label + '（' + res.diamonds + ' 星钻）已到账', 'success');
      return;
    }
    Audio.play('error');
    if (res.reason === 'empty') state.redeemFeedback = { text: '请先输入兑换码。', cls: 'err' };
    else if (res.reason === 'used') state.redeemFeedback = { text: '该兑换码已经兑换过，每个存档每个兑换码限一次。', cls: 'err' };
    else state.redeemFeedback = { text: '兑换码无效，请检查后重试。', cls: 'err' };
    renderRedeem();
    if (els.redeemMsg) els.redeemMsg.textContent = state.redeemFeedback.text;
  }

  function clearGachaTimers() {
    if (state.gacha && state.gacha.timers) {
      state.gacha.timers.forEach(id => clearTimeout(id));
      state.gacha.timers = [];
    }
  }

  /** 抽卡稀有度页面特效：SR 紫光 / SSR 金光 / UR 彩色光芒；同次抽卡多品质时只采用最高品质 */
  const GACHA_RARITY_FX = {
    SR: { cls: 'fx-sr', duration: 760, peak: 0.62 },
    SSR: { cls: 'fx-ssr', duration: 900, peak: 0.72 },
    UR: { cls: 'fx-ur', duration: 1280, peak: 0.88 }
  };

  function bestRarityOf(results) {
    const list = Array.isArray(results) ? results : [];
    return list.reduce(function (m, r) {
      const rar = (r && r.rarity && D.tierRank(r.rarity) < 90) ? r.rarity : 'R';
      return D.tierRank(rar) < D.tierRank(m) ? rar : m;
    }, 'R');
  }

  function resetGachaFx() {
    if (els.gachaOverlay) {
      els.gachaOverlay.classList.remove('fx-sr', 'fx-ssr', 'fx-ur');
      els.gachaOverlay.removeAttribute('data-best');
      els.gachaOverlay.removeAttribute('data-fx');
      els.gachaOverlay.removeAttribute('data-fx-index');
    }
    if (els.gachaFlash) {
      try { els.gachaFlash.getAnimations().forEach(a => a.cancel()); } catch (e) { /* noop */ }
      els.gachaFlash.className = 'gacha-flash';
      els.gachaFlash.style.opacity = '0';
    }
  }

  function setGachaAmbient(rarity) {
    if (!els.gachaOverlay) return;
    els.gachaOverlay.classList.remove('fx-sr', 'fx-ssr', 'fx-ur');
    const fx = GACHA_RARITY_FX[rarity];
    if (fx) els.gachaOverlay.classList.add(fx.cls);
  }

  function playRarityScreenFx(rarity, index) {
    const fx = GACHA_RARITY_FX[rarity];
    if (!fx || !els.gachaFlash || !els.gachaOverlay) return;
    els.gachaOverlay.dataset.fx = rarity;
    els.gachaOverlay.dataset.fxIndex = String(index == null ? 0 : index);
    try {
      els.gachaFlash.getAnimations().forEach(a => a.cancel());
      els.gachaFlash.className = 'gacha-flash ' + fx.cls;
      els.gachaFlash.animate([
        { opacity: 0, transform: 'scale(1.07)' },
        { opacity: fx.peak, offset: 0.14 },
        { opacity: fx.peak * 0.64, offset: 0.36 },
        { opacity: fx.peak * 0.96, offset: 0.55 },
        { opacity: 0, transform: 'scale(1)' }
      ], { duration: fx.duration, easing: 'ease-out' });
    } catch (e) { /* noop */ }
  }

  function doPull(count) {
    const res = Store.pull(count);
    if (!res.ok) {
      Audio.play('error');
      if (res.reason === 'insufficient') {
        toast('星钻不足：' + (count === 10 ? '十连需要 1000 星钻' : '单抽需要 100 星钻') + '，挑战 AI 对手获胜可获得 5 抽', 'warn');
      } else {
        toast('抽卡失败，请稍后再试', 'warn');
      }
      refreshHeader();
      renderGacha();
      return;
    }
    refreshHeader();
    renderGacha();
    openGachaOverlay(res);
  }

  function summonHtml(res) {
    const isTen = res.count === 10;
    return '<div class="summon-phase">' +
      '<div class="summon-rays"></div>' +
      '<div class="summon-ring sr1"></div><div class="summon-ring sr2"></div><div class="summon-ring sr3"></div>' +
      '<div class="summon-core">' + icon('spark') + '</div>' +
      '<div class="summon-title">星临召唤中<span class="dots">…</span></div>' +
      '<div class="summon-sub">' + (isTen ? '十连召唤 · 必得 SR 及以上' : '单次召唤') + ' · 消耗 ' + res.cost + ' 星钻</div>' +
      '<button class="summon-skip" type="button">点击任意位置跳过</button>' +
      '</div>';
  }

  function gachaCardHtml(item, index, total) {
    const c = D.getChar(item.charId);
    const enh = Store.enhanceOf(c.id);
    let badge;
    let metaText;
    let metaCls;
    let cardCls = 'gcard rarity-' + c.rarity + (enh.maxed ? ' is-maxed' : '') + (item.pity ? ' has-pity' : '');
    if (item.isNew) {
      badge = '<span class="gcard-new">NEW</span>';
      metaText = '初次相遇 · 新伙伴';
      metaCls = 'new';
    } else if (item.maxedDup) {
      badge = '<span class="gcard-max">已满级</span>';
      metaText = '满级转化 +' + item.refund + ' 星钻';
      metaCls = 'dup';
    } else if (item.enhanced) {
      badge = '<span class="gcard-up">' + (item.justMaxed ? 'MAX' : '强化 +1') + '</span>';
      metaText = item.justMaxed
        ? '强化至 Lv.5 MAX · 彩色边框解锁'
        : '强化至 Lv.' + item.levelAfter + '（+' + (item.pct * item.levelAfter) + '% 生命/攻击）';
      metaCls = 'up';
    } else {
      badge = '<span class="gcard-dup">重复</span>';
      metaText = '强化进度 ' + item.progressAfter + ' / ' + item.need + ' · 再 ' + (item.need - item.progressAfter) + ' 张强化 +1';
      metaCls = 'dup';
    }
    const pityBadge = item.pity ? '<span class="gcard-pity">' + item.pity + '保底</span>' : '';
    return '<div class="' + cardCls + '" data-card-index="' + index + '" style="--c1:' + c.c1 + ';--c2:' + c.c2 + '">' +
      '<div class="gcard-inner">' +
        '<div class="gcard-frame' + (enh.maxed ? ' max-star' : '') + '">' +
          '<div class="gcard-art" style="background-image:url(\'' + c.img + '\')"></div>' +
          '<div class="gcard-shade"></div>' +
          '<span class="gcard-rar">' + c.rarity + '</span>' +
          badge + pityBadge +
          '<div class="gcard-glint"></div>' +
        '</div>' +
        '<div class="gcard-meta">' +
          '<b>' + esc(c.name) + '</b>' +
          '<span>' + esc(c.title) + ' · ' + esc(c.role) + '</span>' +
          '<em class="' + metaCls + '">' + metaText + '</em>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function resultsHtml(res) {
    const isTen = res.count === 10;
    const newCount = res.results.filter(r => r.isNew).length;
    const upCount = res.results.filter(r => r.enhanced).length;
    const maxDupCount = res.results.filter(r => r.maxedDup).length;
    const pityCount = res.results.filter(r => r.pity).length;
    const crystals = Store.crystals();
    const pullsLeft = Store.pullCount();
    const can1 = crystals >= D.SUMMON_COST.single;
    const can10 = crystals >= D.SUMMON_COST.ten;
    const best = bestRarityOf(res.results);
    const pa = res.pityAfter || { ssr: Store.data.pity.ssr, ur: Store.data.pity.ur };

    let sum = '新伙伴 <b>' + newCount + '</b> · 强化提升 <b>' + upCount + '</b> 次';
    if (maxDupCount > 0) sum += ' · 满级转化 <b>' + maxDupCount + '</b> 张';
    sum += (res.totalRefund > 0 ? ' · 返还 <b>+' + res.totalRefund + '</b> 星钻' : '');
    if (pityCount > 0) sum += ' · 触发保底 <b>' + pityCount + '</b> 次';

    return '<div class="pull-results ' + (isTen ? 'ten' : 'single') + ' result-best-' + best + '">' +
      '<div class="pull-head">' +
        '<div><span class="eyebrow">' + icon('spark') + ' SUMMON RESULT</span><h3>' + (isTen ? '十连召唤结果' : '单次召唤结果') + '</h3></div>' +
        '<div class="pull-head-right">' +
          '<span class="pull-sum-line">' + sum + '</span>' +
          '<button class="pull-close" type="button" data-gacha-close aria-label="关闭抽卡结果">' + icon('x') + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="pull-grid ' + (isTen ? 'ten' : 'single') + '">' +
        res.results.map((item, i) => gachaCardHtml(item, i, res.results.length)).join('') +
      '</div>' +
      '<div class="pull-foot">' +
        '<div class="pull-balance">' +
          '<span class="pb-main">' + icon('gem') + ' 当前星钻 <b>' + crystals + '</b></span>' +
          '<span class="pb-sub">≈ 可抽 ' + pullsLeft + ' 次 · 重复卡用于强化 · SSR 保底 ' + pa.ssr + '/' + D.PITY.SSR + ' · UR 保底 ' + pa.ur + '/' + D.PITY.UR + '</span>' +
        '</div>' +
        '<div class="pull-actions">' +
          '<button class="btn btn-secondary" type="button" data-pull="1"' + (can1 ? '' : ' disabled') + '>再抽 1 次 <span class="cost">' + icon('gem') + '100</span></button>' +
          '<button class="btn btn-secondary" type="button" data-pull="10"' + (can10 ? '' : ' disabled') + '>再抽 10 次 <span class="cost">' + icon('gem') + '1000</span></button>' +
          '<button class="btn btn-primary" type="button" data-pull="done">' + icon('check') + ' 收下</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function openGachaOverlay(res) {
    if (!state.gacha) state.gacha = { timers: [] };
    clearGachaTimers();
    resetGachaFx();
    const best = bestRarityOf(res.results);
    state.gacha = { phase: 'summon', result: res, timers: [], revealed: false, best: best, fxPlayed: false };
    els.gachaOverlay.classList.remove('hidden');
    els.gachaOverlay.setAttribute('aria-hidden', 'false');
    els.gachaOverlay.dataset.phase = 'summon';
    els.gachaOverlay.dataset.best = best;
    setGachaAmbient(best);
    document.body.classList.add('overlay-open');
    els.gachaStage.innerHTML = summonHtml(res);
    Audio.play('pull');
    const delay = res.count === 10 ? 1500 : 1100;
    const t = setTimeout(() => {
      const g = state.gacha;
      if (g && g.phase === 'summon' && g.result === res) revealGacha();
    }, delay);
    state.gacha.timers.push(t);
  }

  function revealGacha() {
    const g = state.gacha;
    if (!g || g.phase !== 'summon') return;
    clearGachaTimers();
    g.phase = 'revealing';
    els.gachaOverlay.dataset.phase = 'revealing';
    els.gachaOverlay.dataset.best = g.best || bestRarityOf(g.result.results);
    setGachaAmbient(g.best || bestRarityOf(g.result.results));
    els.gachaStage.innerHTML = resultsHtml(g.result);
    const cards = Array.from(els.gachaStage.querySelectorAll('.gcard'));
    g.cards = cards;
    cards.forEach((card, i) => {
      const item = g.result.results[i];
      if (!item) return;
      const delay = 100 + i * (g.result.count === 10 ? 105 : 0);
      const t = setTimeout(() => {
        const cur = state.gacha;
        if (!cur || cur !== g) return;
        card.classList.add('revealed');
        // 页面闪光只按本次抽卡的最高品质触发一次：同时出现 SR / SSR / UR 时只展示最高品质特效
        if (item.rarity === g.best && g.best !== 'R' && !g.fxPlayed) {
          g.fxPlayed = true;
          playRarityScreenFx(g.best, i);
        }
        if (item.rarity === 'UR') {
          Audio.play('revealUR');
        } else if (item.rarity === 'SSR') {
          Audio.play('revealSSR');
        } else if (item.rarity === 'SR') {
          Audio.play('revealSR');
        } else {
          Audio.play('revealR');
        }
      }, delay);
      g.timers.push(t);
    });
  }

  function closeGachaOverlay() {
    clearGachaTimers();
    state.gacha = null;
    els.gachaOverlay.classList.add('hidden');
    els.gachaOverlay.setAttribute('aria-hidden', 'true');
    els.gachaOverlay.dataset.phase = '';
    els.gachaStage.innerHTML = '';
    document.body.classList.remove('overlay-open');
    resetGachaFx();
    refreshHeader();
    if (state.screen === 'gacha') renderGacha();
  }

  function onGachaClick(e) {
    const g = state.gacha;
    if (!g) return;
    if (g.phase === 'summon') {
      revealGacha();
      return;
    }
    const pullBtn = e.target.closest ? e.target.closest('[data-pull]') : null;
    if (pullBtn) {
      if (pullBtn.disabled) return;
      const act = pullBtn.dataset.pull;
      if (act === 'done') { Audio.play('click'); closeGachaOverlay(); return; }
      const n = Number(act) === 10 ? 10 : 1;
      Audio.play('click');
      doPull(n);
      return;
    }
    if (e.target.closest && e.target.closest('[data-gacha-close]')) {
      Audio.play('click');
      closeGachaOverlay();
      return;
    }
    if (e.target.classList && e.target.classList.contains('go-backdrop')) {
      Audio.play('click');
      closeGachaOverlay();
    }
  }

  /* ============================================================
   * 角色图鉴与角色详情弹窗
   * ============================================================ */
  function renderRoster() {
    const ownedTotal = Store.ownedCount();
    els.rosterProgress.innerHTML =
      '<div class="rp-num"><b>' + ownedTotal + '</b><span>/ ' + D.CHARS.length + '</span></div>' +
      '<div class="rp-info"><span>图鉴完成度</span><div class="rp-bar"><i style="width:' + Math.round(ownedTotal / D.CHARS.length * 100) + '%"></i></div><small>' + Math.round(ownedTotal / D.CHARS.length * 100) + '% · 累计抽卡 ' + (Store.data.stats.pulls || 0) + ' 次</small></div>';

    els.rosterFilters.querySelectorAll('.filter-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.filter === state.rosterFilter);
    });

    const list = D.CHARS.filter(c => state.rosterFilter === 'all' || c.rarity === state.rosterFilter);
    const ownedInList = list.filter(c => Store.has(c.id)).length;
    els.rosterCount.textContent = '显示 ' + list.length + ' 名角色 · 其中已获得 ' + ownedInList + ' 名';

    if (!list.length) {
      els.rosterGrid.innerHTML = '<div class="empty-note">该稀有度暂无角色。</div>';
      return;
    }

    els.rosterGrid.innerHTML = list.map(c => {
      const has = Store.has(c.id);
      const count = Store.countOf(c.id);
      const st = Store.statsOf(c.id);
      const en = Store.enhanceOf(c.id);
      const maxed = has && en.maxed;
      const pips = [0, 1, 2, 3, 4].map(i => '<i class="' + (i < en.level ? 'on' : '') + '"></i>').join('');
      const enhHtml = has
        ? '<div class="rc-enhance' + (en.maxed ? ' maxed' : '') + '">' +
            '<div class="rc-enhance-top">' +
              '<span class="rc-lv">强化 Lv.' + en.level + '<i>/5</i></span>' +
              '<span class="rc-enh-txt">' + (en.maxed ? 'MAX · 彩色边框已解锁' : '重复卡 ' + en.progress + '/' + en.need + ' → +' + en.pct + '%') + '</span>' +
            '</div>' +
            '<div class="rc-pips">' + pips + '</div>' +
          '</div>'
        : '';
      return '<button class="roster-card rarity-' + c.rarity + ' ' + (has ? 'owned' : 'locked') + (maxed ? ' max-star' : '') + '" data-char="' + c.id + '" style="--rb-bg:#121026;--c1:' + c.c1 + ';--c2:' + c.c2 + '">' +
        '<div class="rc-art">' +
          '<span class="rc-art-img" style="background-image:url(\'' + c.img + '\')"></span>' +
          '<span class="rarity-tag rarity-' + c.rarity + '">' + c.rarity + '</span>' +
          '<span class="rc-rate">单抽 ' + D.formatRate(c.rate) + '</span>' +
          (has ? '' : '<span class="rc-lock">' + icon('lock') + '<span>尚未获得</span></span>') +
        '</div>' +
        '<div class="rc-body">' +
          '<div class="rc-name-row"><b class="rc-name">' + esc(c.name) + '</b><span class="rc-title">' + esc(c.title) + '</span></div>' +
          '<div class="rc-role">' + esc(c.role) + '</div>' +
          '<div class="rc-stats"><span>HP <b>' + st.hp + '</b></span><span>ATK <b>' + st.atk + '</b></span><span>先手 <b>' + c.spd + '</b></span></div>' +
          enhHtml +
          '<div class="rc-skill">' + (c.skill
            ? '<span class="rcs-label">' + esc(c.skill.name) + '</span><span class="rcs-text">' + esc(c.skill.short) + '</span>'
            : '<span class="rcs-label none">普通攻击</span><span class="rcs-text">无特殊技能</span>') + '</div>' +
          '<div class="rc-foot ' + (has ? 'owned' : 'locked') + '">' + (has
            ? (count > 1 ? '已拥有 ×' + count : '已拥有') + (en.level > 0 ? ' · 属性 +' + (en.pct * en.level) + '%' : '')
            : '尚未获得') + '</div>' +
        '</div>' +
      '</button>';
    }).join('');
  }

  function openCharacterModal(id) {
    const c = D.getChar(id);
    if (!c) return;
    const has = Store.has(id);
    const count = Store.countOf(id);
    const st = Store.statsOf(id);
    const en = Store.enhanceOf(id);
    const maxed = has && en.maxed;
    const bonusPct = en.pct * en.level;
    const statBonus = (has && en.level > 0) ? ' <i>+' + bonusPct + '%</i>' : '';
    const pips = [0, 1, 2, 3, 4].map(i => '<i class="' + (i < en.level ? 'on' : '') + '"></i>').join('');
    const skillHtml = (() => {
      if (!c.skill) {
        return '<div class="cm-skill none"><span class="cm-skill-label">' + icon('sword') + ' 普通攻击角色</span><h3>无特殊技能</h3><p>该角色没有特殊技能，每回合自动进行普通攻击，造成等同于攻击力的伤害。</p></div>';
      }
      let effHtml = '';
      if (has && en.level > 0) {
        const mult = en.mult || 1;
        const scaleTypes = ['aoe', 'laser', 'firststrike', 'shield', 'heal', 'selfshield', 'snipe'];
        if (scaleTypes.indexOf(c.skill.type) >= 0) {
          const effVal = Math.max(1, Math.round(c.skill.value * mult));
          effHtml = '<div class="cm-skill-eff">强化后效果：<b>' + effVal + '</b>（基础 ' + c.skill.value + ' × 强化倍率 ' + mult.toFixed(2) + '）</div>';
        } else if (c.skill.type === 'stun') {
          const extra = Math.floor(((mult - 1) * 100 + 1e-6) / 50);
          const turns = Math.max(1, Math.min(2, 1 + extra));
          effHtml = '<div class="cm-skill-eff">强化后禁锢时长：<b>' + turns + ' 回合</b>（基础 1 回合，最多 2 回合）</div>';
        } else if (c.skill.type === 'steal') {
          const take = Math.min(5, Math.max(2, Math.round(2 + en.level * 0.6)));
          effHtml = '<div class="cm-skill-eff">强化后偷取数量：<b>' + take + ' 颗源石</b>（敌方下回合起始源石 -' + take + '）</div>';
        }
      }
      return '<div class="cm-skill"><span class="cm-skill-label">' + icon('spark') + ' 特殊技能 · 消耗 ' + D.RULES.SKILL_COST + ' 源石</span><h3>' + esc(c.skill.name) + '</h3><p>' + esc(c.skill.desc) + '</p>' + effHtml + '</div>';
    })();
    const enhanceHtml = has
      ? '<div class="cm-enhance' + (en.maxed ? ' maxed' : '') + '">' +
          '<div class="cm-enhance-head"><span class="cm-enhance-title">' + icon('spark') + ' 角色强化</span><b class="cm-enhance-lv">Lv.' + en.level + ' <i>/ 5</i></b></div>' +
          '<div class="cm-pips">' + pips + '</div>' +
          '<div class="cm-enhance-info">' + (en.maxed
            ? '已满强化：生命与攻击 +' + bonusPct + '%，<b>彩色边框已解锁</b>；伤害 / 护盾 / 回血类技能同步 +' + bonusPct + '%，禁锢最长 2 回合，偷取类技能按说明提升数量。之后抽到的重复卡会自动分解为星钻。'
            : '每 <b>' + en.need + '</b> 张重复卡强化 1 次，每次提升 <b>+' + en.pct + '%</b> 生命 / 攻击，最多 5 次；伤害 / 护盾 / 回血类技能同步提升相同百分比，禁锢类技能提升时长（最多 2 回合）。当前重复卡进度 <b>' + en.progress + ' / ' + en.need + '</b>（已拥有 ' + count + ' 张），满 5 次解锁彩色边框。') +
          '</div>' +
        '</div>'
      : '<div class="cm-enhance locked">' +
          '<div class="cm-enhance-head"><span class="cm-enhance-title">' + icon('spark') + ' 角色强化</span><b class="cm-enhance-lv">尚未获得</b></div>' +
          '<div class="cm-enhance-info">获得后，每 <b>' + en.need + '</b> 张重复卡可强化 1 次，每次提升 <b>+' + en.pct + '%</b> 生命 / 攻击，最多 5 次；满 5 次解锁彩色边框。</div>' +
        '</div>';

    const html =
      '<button class="modal-x" type="button" data-close aria-label="关闭">' + icon('x') + '</button>' +
      '<div class="char-modal rarity-' + c.rarity + '" style="--c1:' + c.c1 + ';--c2:' + c.c2 + '">' +
        '<div class="cm-art">' +
          '<div class="cm-art-img" style="background-image:url(\'' + c.img + '\')"></div>' +
          '<div class="cm-art-shade"></div>' +
          '<span class="rarity-tag rarity-' + c.rarity + '">' + c.rarity + '</span>' +
          (has && en.level > 0 ? '<span class="cm-lv-badge' + (en.maxed ? ' maxed' : '') + '">Lv.' + en.level + (en.maxed ? ' · MAX' : '') + '</span>' : '') +
          '<div class="cm-art-foot"><span>' + esc(c.title) + '</span><b>' + esc(c.name) + '</b></div>' +
        '</div>' +
        '<div class="cm-info">' +
          '<div class="eyebrow">CHARACTER PROFILE · ' + c.rarity + '</div>' +
          '<h2 class="cm-name">' + esc(c.name) + ' <small>' + esc(c.role) + '</small></h2>' +
          '<div class="cm-stats">' +
            '<div class="cm-stat"><span>生命 HP' + statBonus + '</span><b>' + st.hp + '</b></div>' +
            '<div class="cm-stat"><span>攻击 ATK' + statBonus + '</span><b>' + st.atk + '</b></div>' +
            '<div class="cm-stat"><span>先手 SPD</span><b>' + c.spd + '</b></div>' +
            '<div class="cm-stat"><span>单抽概率</span><b>' + D.formatRate(c.rate) + '</b></div>' +
          '</div>' + enhanceHtml + skillHtml +
          '<blockquote class="cm-quote">“' + esc(c.quote) + '”</blockquote>' +
          '<div class="cm-foot">' +
            '<span class="cm-owned ' + (has ? 'owned' : 'locked') + '">' + (has ? '已拥有' + (count > 1 ? ' ×' + count : '') : '尚未获得') + '</span>' +
            '<div class="cm-actions">' +
              '<button class="btn btn-secondary" type="button" data-close>关闭</button>' +
              (has
                ? '<button class="btn btn-primary" type="button" data-modal-act="team">' + icon('grid') + ' 前往编队</button>'
                : '<button class="btn btn-primary" type="button" data-modal-act="gacha">' + icon('cards') + ' 前往抽卡</button>') +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';
    openModal(html, { type: 'char', charId: id, maxStar: maxed });
  }

  /* ============================================================
   * 通用弹窗
   * ============================================================ */
  function openModal(html, opts) {
    state.modal = opts || {};
    const cardClass = state.modal.type === 'confirm' ? ' confirm-card' : (state.modal.type === 'char' ? ' char-card' : '');
    const starClass = state.modal.maxStar ? ' max-star' : '';
    els.modalRoot.innerHTML = '<div class="modal-backdrop" data-close></div><div class="modal-card' + cardClass + starClass + '" role="dialog" aria-modal="true" style="--rb-bg:#14112c">' + html + '</div>';
    els.modalRoot.classList.remove('hidden');
    els.modalRoot.setAttribute('aria-hidden', 'false');
    document.body.classList.add('modal-open');
  }

  function closeModal() {
    els.modalRoot.classList.add('hidden');
    els.modalRoot.innerHTML = '';
    els.modalRoot.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('modal-open');
    state.modal = null;
  }

  function confirmAction(opts) {
    opts = opts || {};
    const html =
      '<button class="modal-x" type="button" data-close aria-label="关闭">' + icon('x') + '</button>' +
      '<div class="confirm-body">' +
        '<div class="confirm-ico ' + (opts.danger ? 'danger' : '') + '">' + icon(opts.danger ? 'reset' : 'spark') + '</div>' +
        '<h3>' + esc(opts.title || '请确认') + '</h3>' +
        '<p>' + esc(opts.message || '') + '</p>' +
      '</div>' +
      '<div class="confirm-actions">' +
        '<button class="btn btn-secondary" type="button" data-close>' + esc(opts.cancelText || '取消') + '</button>' +
        '<button class="btn ' + (opts.danger ? 'btn-danger' : 'btn-primary') + '" type="button" data-confirm>' + esc(opts.confirmText || '确定') + '</button>' +
      '</div>';
    openModal(html, { type: 'confirm', onConfirm: opts.onConfirm, danger: !!opts.danger });
  }

  function onModalClick(e) {
    if (!state.modal) return;
    const confirmBtn = e.target.closest ? e.target.closest('[data-confirm]') : null;
    if (confirmBtn) {
      const cb = state.modal.onConfirm;
      closeModal();
      if (typeof cb === 'function') cb();
      return;
    }
    const actBtn = e.target.closest ? e.target.closest('[data-modal-act]') : null;
    if (actBtn) {
      const act = actBtn.dataset.modalAct;
      closeModal();
      if (act === 'team') go('formation');
      else if (act === 'gacha') go('gacha');
      return;
    }
    if (e.target.closest && e.target.closest('[data-close]')) {
      closeModal();
    }
  }

  function openResetConfirm() {
    confirmAction({
      title: '重置存档？',
      message: '将清空所有角色、星钻、段位与战绩，并重新发放初始 6 名角色与 50 抽（5000 星钻）。此操作不可撤销。',
      confirmText: '确认重置',
      cancelText: '取消',
      danger: true,
      onConfirm: function () {
        Store.reset();
        state.normalOpp = null;
        state.rankedOpp = null;
        state.prepMode = 'normal';
        state.heroIndex = 0;
        state.rosterFilter = 'all';
        state.formationFilter = 'all';
        state.selectedPoolId = null;
        state.redeemFeedback = null;
        syncFormation();
        Audio.setMuted(!Store.data.settings.sound);
        refreshHeader();
        if (state.gacha) closeGachaOverlay();
        go('home');
        toast('存档已重置：初始 50 抽与 6 名角色已发放', 'success');
      }
    });
  }

  /* ============================================================
   * 编队
   * ============================================================ */
  function syncFormation() {
    state.formTeam = Store.teamIds();
    if (state.selectedPoolId && !Store.has(state.selectedPoolId)) state.selectedPoolId = null;
  }

  function saveFormation() {
    Store.updateTeam(state.formTeam);
    state.formTeam = Store.teamIds();
  }

  function renderFormation() {
    const owned = Store.ownedCount();
    els.poolCount.textContent = '已拥有 ' + owned + ' / ' + D.CHARS.length;
    els.formationFilters.querySelectorAll('.filter-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.filter === state.formationFilter);
    });

    const sel = state.selectedPoolId ? D.getChar(state.selectedPoolId) : null;
    if (sel) {
      els.poolSelected.textContent = '已选：' + sel.name + ' · 点击阵位放置/交换';
      els.poolSelected.classList.add('active');
    } else {
      els.poolSelected.textContent = '未选择角色';
      els.poolSelected.classList.remove('active');
    }

    const oldScroll = els.formationPool.scrollTop;
    const pool = Store.ownedIds().map(id => D.getChar(id)).filter(c => state.formationFilter === 'all' || c.rarity === state.formationFilter);
    if (!pool.length) {
      els.formationPool.innerHTML = '<div class="empty-note">该分类下暂无已获得的角色。</div>';
    } else {
      els.formationPool.innerHTML = pool.map(c => {
        const inTeam = state.formTeam.indexOf(c.id) >= 0;
        const selected = state.selectedPoolId === c.id;
        const st = Store.statsOf(c.id);
        const en = Store.enhanceOf(c.id);
        const lvTag = en.level > 0 ? '<span class="pc-lv' + (en.maxed ? ' max' : '') + '">Lv.' + en.level + '</span>' : '';
        return '<button class="pool-card rarity-' + c.rarity + ' ' + (inTeam ? 'in-team' : '') + ' ' + (selected ? 'selected' : '') + (en.maxed ? ' max-star' : '') + '" data-pool-id="' + c.id + '" style="--rb-bg:#171431;--c1:' + c.c1 + ';--c2:' + c.c2 + '">' +
          '<span class="pc-ava" style="background-image:url(\'' + c.img + '\')"></span>' +
          '<span class="pc-info">' +
            '<b>' + esc(c.name) + ' <i class="rarity-tag rarity-' + c.rarity + '">' + c.rarity + '</i>' + lvTag + '</b>' +
            '<small>HP ' + st.hp + ' · ATK ' + st.atk + ' · 先手 ' + c.spd + '</small>' +
            '<em>' + (c.skill ? esc(c.skill.name) + ' · 消耗 2 源石' : '无特殊技能 · 普通攻击') + (en.level > 0 ? ' · 属性 +' + (en.pct * en.level) + '%' : '') + '</em>' +
          '</span>' +
          '<span class="pc-side"><i class="pc-state">' + (inTeam ? '已上阵' : '待命') + '</i><i class="pc-check">' + icon(inTeam ? 'check' : 'arrow') + '</i></span>' +
        '</button>';
      }).join('');
    }
    els.formationPool.scrollTop = oldScroll;

    // 阵位面板：三列（前排 / 中排 / 后排），每列两个阵位（上 / 下）
    let boardHtml = '';
    for (let col = 0; col < 3; col++) {
      const colSlotA = col * 2;
      const colSlotB = col * 2 + 1;
      const colName = D.SLOTS[colSlotA].colName;
      const colHint = col === 0 ? '敌方普攻优先目标' : (col === 1 ? '攻守衔接位置' : '安全输出位置');
      boardHtml += '<div class="board-col ' + (col === 0 ? 'col-front' : (col === 1 ? 'col-mid' : 'col-back')) + '">' +
        '<div class="bc-head"><b>' + colName + '</b><small>' + colHint + '</small></div>' +
        '<div class="bc-slots">' + formationSlotHtml(colSlotA) + formationSlotHtml(colSlotB) + '</div>' +
      '</div>';
    }
    els.formationBoard.innerHTML = boardHtml;

    // 底部统计（使用强化后的实际属性）
    const ids = state.formTeam.filter(Boolean);
    const st = Store.teamStats(ids);
    const n = ids.length;
    els.formationSummary.innerHTML =
      '<div class="fs-stat"><span>上阵人数</span><b class="' + (n < 6 ? 'warn' : 'ok') + '">' + n + ' / 6</b></div>' +
      '<div class="fs-stat"><span>总生命</span><b>' + st.hp + '</b></div>' +
      '<div class="fs-stat"><span>总攻击</span><b>' + st.atk + '</b></div>' +
      '<div class="fs-stat"><span>平均先手</span><b>' + (n ? (st.spd / n).toFixed(1) : '—') + '</b></div>' +
      '<div class="fs-stat fs-power"><span>编队战力</span><b>' + st.power + '</b></div>' +
      (n < 6 ? '<div class="fs-warn">' + icon('spark') + ' 还需上阵 ' + (6 - n) + ' 名角色才能开始 6V6 对决</div>' : '');
  }

  function formationSlotHtml(slot) {
    const meta = D.SLOTS[slot];
    const id = state.formTeam[slot];
    const c = id ? D.getChar(id) : null;
    const selected = !!(id && state.selectedPoolId === id);
    const hint = state.selectedPoolId ? '点击放置' : '空阵位';
    const st = c ? Store.statsOf(c.id) : null;
    const en = c ? Store.enhanceOf(c.id) : null;
    return '<div class="fslot ' + (c ? 'filled' : 'empty') + ' ' + (selected ? 'current' : '') + ' ' + (c ? 'rarity-' + c.rarity : '') + (en && en.maxed ? ' max-star' : '') + '" data-slot="' + slot + '" role="button" tabindex="0" aria-label="' + meta.colName + meta.rowName + '阵位" style="--rb-bg:#191533">' +
      '<span class="fslot-pos">' + meta.rowName + '</span>' +
      (c
        ? '<div class="fslot-inner" style="--c1:' + c.c1 + ';--c2:' + c.c2 + '">' +
            '<span class="fslot-ava" style="background-image:url(\'' + c.img + '\')"></span>' +
            '<div class="fslot-info"><b>' + esc(c.name) + (en.level > 0 ? ' <em class="fs-lv' + (en.maxed ? ' max' : '') + '">Lv.' + en.level + '</em>' : '') + '</b><span>' + c.rarity + ' · ' + esc(c.role) + '</span><small>HP ' + st.hp + ' · ATK ' + st.atk + '</small></div>' +
            '<button class="fslot-remove" type="button" data-remove-slot="' + slot + '" title="移出编队" aria-label="移出编队">' + icon('x') + '</button>' +
          '</div>'
        : '<div class="fslot-empty">' + icon('spark') + '<span>' + hint + '</span><small>' + meta.colName + ' · ' + meta.rowName + '位</small></div>') +
    '</div>';
  }

  function onPoolClick(e) {
    const card = e.target.closest ? e.target.closest('.pool-card') : null;
    if (!card) return;
    const id = card.dataset.poolId;
    if (state.selectedPoolId === id) {
      state.selectedPoolId = null;
      Audio.play('deselect');
    } else {
      state.selectedPoolId = id;
      Audio.play('select');
    }
    renderFormation();
  }

  function onBoardClick(e) {
    const removeBtn = e.target.closest ? e.target.closest('[data-remove-slot]') : null;
    if (removeBtn) {
      e.stopPropagation();
      const slot = Number(removeBtn.dataset.removeSlot);
      const removedId = state.formTeam[slot];
      if (removedId) {
        const removed = D.getChar(removedId);
        state.formTeam[slot] = null;
        if (state.selectedPoolId === removedId) state.selectedPoolId = null;
        saveFormation();
        Audio.play('deselect');
        renderFormation();
        toast((removed ? removed.name + ' ' : '角色 ') + '已移出编队', 'info');
      }
      return;
    }
    const slotEl = e.target.closest ? e.target.closest('.fslot') : null;
    if (!slotEl) return;
    const slot = Number(slotEl.dataset.slot);
    const currentId = state.formTeam[slot];

    if (!state.selectedPoolId) {
      if (currentId) {
        state.selectedPoolId = currentId;
        Audio.play('select');
        renderFormation();
        toast('已选中 ' + D.getChar(currentId).name + '：点击其他阵位可移动或交换', 'info');
      } else {
        Audio.play('error');
        toast('请先从左侧选择一名角色', 'warn');
      }
      return;
    }

    const selId = state.selectedPoolId;
    const fromSlot = state.formTeam.indexOf(selId);
    if (fromSlot === slot) {
      state.selectedPoolId = null;
      Audio.play('deselect');
      renderFormation();
      return;
    }
    if (fromSlot >= 0) {
      // 交换两个阵位（目标为空则相当于移动）
      const tmp = state.formTeam[slot];
      state.formTeam[slot] = selId;
      state.formTeam[fromSlot] = tmp || null;
    } else {
      // 未上阵角色直接占据该阵位；若原本有人则回到待命区
      state.formTeam[slot] = selId;
    }
    state.selectedPoolId = null;
    saveFormation();
    Audio.play('select');
    renderFormation();
    toast('已上阵：' + D.getChar(selId).name + '（' + D.SLOTS[slot].colName + '·' + D.SLOTS[slot].rowName + '）', 'success');
  }

  /* ============================================================
   * 出击准备：普通 AI / 段位 AI
   * ============================================================ */
  function rerollOpponent(mode) {
    if (mode === 'ranked') state.rankedOpp = D.generateAIOpponent('ranked', Store.rankInfo().tier);
    else state.normalOpp = D.generateAIOpponent('normal');
  }

  function ensureOpponent(mode) {
    if (mode === 'ranked') {
      const tier = Store.rankInfo().tier;
      if (!state.rankedOpp || state.rankedOpp.rankTier !== tier) state.rankedOpp = D.generateAIOpponent('ranked', tier);
      return state.rankedOpp;
    }
    if (!state.normalOpp) state.normalOpp = D.generateAIOpponent('normal');
    return state.normalOpp;
  }

  function renderRankStrip() {
    const box = $('rankStrip');
    if (!box) return;
    const ri = Store.rankInfo();
    const ladder = D.RANKS.map((r, i) => {
      const cls = i < ri.tier ? 'done' : (i === ri.tier ? 'current' : 'upcoming');
      const sub = i === 0 ? '起始' : D.RANKS[i - 1].need + ' 胜';
      return '<div class="rl-node ' + cls + '" style="--rc1:' + r.c1 + ';--rc2:' + r.c2 + '">' +
        '<span class="rl-dot">' + (i < ri.tier ? icon('check') : r.glyph) + '</span>' +
        '<b>' + r.name + '</b><small>' + sub + '</small>' +
      '</div>' + (i < D.RANKS.length - 1 ? '<span class="rl-link ' + (i < ri.tier ? 'done' : '') + '"></span>' : '');
    }).join('');

    const topText = ri.isMax
      ? '已达最高段位「苍穹」· 继续挑战可累积苍穹胜场'
      : '距离「' + ri.nextRank.name + '」还差 ' + ri.remaining + ' 胜';
    const topNum = ri.isMax ? ri.wins + ' 胜' : ri.wins + ' / ' + ri.need + ' 胜';

    box.innerHTML =
      '<div class="rank-current">' +
        '<div class="rank-emblem" style="--rc1:' + ri.rank.c1 + ';--rc2:' + ri.rank.c2 + '"><span>' + ri.rank.glyph + '</span></div>' +
        '<div class="rank-id">' +
          '<span class="eyebrow">CURRENT RANK · 当前段位</span>' +
          '<h3>' + ri.rank.name + ' <small>' + ri.rank.en + '</small></h3>' +
          '<p>' + ri.rank.desc + ' · 累计段位胜利 ' + ri.totalRankedWins + ' 场</p>' +
        '</div>' +
      '</div>' +
      '<div class="rank-progress-area">' +
        '<div class="rank-progress-top"><span>' + topText + '</span><b>' + topNum + '</b></div>' +
        '<div class="rank-bar"><i style="width:' + Math.round(ri.progress * 100) + '%;--rc1:' + ri.rank.c1 + ';--rc2:' + ri.rank.c2 + '"></i></div>' +
        '<div class="rank-ladder">' + ladder + '</div>' +
      '</div>';
  }

  /* ============================================================
   * 牌库构筑（卡牌对决牌库：10 张；UR≤1 / SSR≤2 / SR≤3；其余 R；允许同名重复）
   * ============================================================ */
  function syncDeckDraft() {
    state.deckDraft = Store.deck().slice();
  }

  function deckCounts(deck) {
    const counts = { UR: 0, SSR: 0, SR: 0, R: 0 };
    (deck || []).forEach(id => {
      const c = D.getChar(id);
      if (c) counts[c.rarity] += 1;
    });
    return counts;
  }

  function deckCapsHtml(deck) {
    const c = deckCounts(deck);
    const r = D.DECK_RULES.maxRarity;
    const n = Array.isArray(deck) ? deck.length : 0;
    return '<span class="deck-cap ur' + (c.UR >= r.UR ? ' full' : '') + '">UR <b>' + c.UR + '</b> / ' + r.UR + '</span>' +
      '<span class="deck-cap ssr' + (c.SSR >= r.SSR ? ' full' : '') + '">SSR <b>' + c.SSR + '</b> / ' + r.SSR + '</span>' +
      '<span class="deck-cap sr' + (c.SR >= r.SR ? ' full' : '') + '">SR <b>' + c.SR + '</b> / ' + r.SR + '</span>' +
      '<span class="deck-cap r">R <b>' + c.R + '</b> · 其余由 R 补足</span>' +
      '<span class="deck-cap total' + (n === D.DECK_RULES.size ? ' full' : '') + '">总数 <b>' + n + '</b> / ' + D.DECK_RULES.size + '</span>';
  }

  function deckSlotHtml(id, idx) {
    if (!id) {
      return '<div class="deck-slot empty"><span>空位 ' + (idx + 1) + '</span><small>点击右侧角色加入</small></div>';
    }
    const c = D.getChar(id);
    if (!c) return '<div class="deck-slot empty"><span>无效卡牌</span></div>';
    const st = Store.statsOf(id);
    const sk = D.cardSkillOf(c);
    const lv = Store.enhanceOf(id).level;
    return '<div class="deck-slot filled rarity-' + c.rarity + (Store.enhanceOf(id).maxed ? ' max-star' : '') + '" style="--c1:' + c.c1 + ';--c2:' + c.c2 + '">' +
      '<button class="deck-slot-x" type="button" data-deck-remove="' + idx + '" title="移除这张卡牌" aria-label="移除">' + icon('x') + '</button>' +
      '<span class="ds-cost">' + icon('crystal') + (c.deployCost || 1) + '</span>' +
      '<div class="ds-art" style="background-image:url(\'' + c.img + '\')"><span class="ds-rar">' + c.rarity + '</span>' + (lv > 0 ? '<em class="ds-lv">Lv.' + lv + '</em>' : '') + '</div>' +
      '<b>' + esc(c.name) + '</b>' +
      '<small>HP ' + st.hp + ' · ATK ' + st.atk + '</small>' +
      '<small class="ds-skill">' + (sk ? esc(sk.name) + ' · ' + c.skillCost + ' 源石' : '无技能 · 普攻') + '</small>' +
    '</div>';
  }

  function deckPoolHtml(draft) {
    const owned = Store.ownedIds();
    const counts = deckCounts(draft);
    const max = D.DECK_RULES.maxRarity;
    const full = draft.length >= D.DECK_RULES.size;
    if (!owned.length) return '<div class="deck-pool-empty">暂未拥有任何角色，请先前往「抽卡」。</div>';
    return owned.map(id => {
      const c = D.getChar(id);
      const lv = Store.enhanceOf(id).level;
      const st = Store.statsOf(id);
      const sk = D.cardSkillOf(c);
      const capBlocked = c.rarity !== 'R' && counts[c.rarity] >= max[c.rarity];
      const disabled = full || capBlocked;
      const inDeck = draft.filter(x => x === id).length;
      const reason = full ? '牌库已满 10 张' : (capBlocked ? (c.rarity + ' 卡牌已达上限 ' + max[c.rarity] + ' 张') : '点击加入牌库（同名可重复，占用对应稀有度名额）');
      return '<button class="deck-pool-card rarity-' + c.rarity + (inDeck ? ' in-deck' : '') + (disabled ? ' blocked' : '') + '" type="button" data-deck-add="' + id + '"' + (disabled ? ' disabled' : '') + ' title="' + esc(reason) + '">' +
        '<span class="dpc-cost">' + icon('crystal') + (c.deployCost || 1) + '</span>' +
        '<span class="dpc-art" style="background-image:url(\'' + c.img + '\')"><i class="dpc-rar">' + c.rarity + '</i>' + (lv > 0 ? '<em class="dpc-lv">Lv.' + lv + '</em>' : '') + (inDeck ? '<b class="dpc-count">牌库 ×' + inDeck + '</b>' : '') + '</span>' +
        '<span class="dpc-body"><b>' + esc(c.name) + '</b><small>HP ' + st.hp + ' · ATK ' + st.atk + '</small>' +
        '<em>' + (sk ? esc(sk.name) + ' · ' + c.skillCost + ' 源石' : '无技能 · 普攻') + '</em></span>' +
      '</button>';
    }).join('');
  }

  function commitDeckDraft() {
    const draft = state.deckDraft || [];
    const v = D.validateDeck(draft);
    if (!v.ok) return false;
    if (draft.some(id => !Store.has(id))) return false;
    const res = Store.updateDeck(draft);
    return !!res.ok;
  }

  function renderDeck() {
    if (!Array.isArray(state.deckDraft)) syncDeckDraft();
    const draft = state.deckDraft;
    const v = D.validateDeck(draft);
    const allOwned = draft.every(id => Store.has(id));
    const saved = v.ok && allOwned && JSON.stringify(Store.deck()) === JSON.stringify(draft);
    if (els.deckCountLabel) els.deckCountLabel.textContent = draft.length + ' / ' + D.DECK_RULES.size;
    if (els.deckCaps) els.deckCaps.innerHTML = deckCapsHtml(draft);
    if (els.deckSlots) {
      let html = '';
      for (let i = 0; i < D.DECK_RULES.size; i++) html += deckSlotHtml(draft[i], i);
      els.deckSlots.innerHTML = html;
    }
    const warn = els.deckWarning;
    if (warn) {
      if (!v.ok) {
        warn.classList.remove('hidden');
        warn.innerHTML = icon('spark') + ' ' + esc(v.errors.join('；') || '牌库需要正好 10 张才能参加卡牌对决。');
      } else if (!allOwned) {
        warn.classList.remove('hidden');
        warn.innerHTML = icon('spark') + ' 牌库中包含尚未拥有的角色，请移除。';
      } else {
        warn.classList.add('hidden');
        warn.innerHTML = '';
      }
    }
    if (els.deckStatus) {
      els.deckStatus.className = 'deck-status' + (saved ? ' ok' : '');
      els.deckStatus.textContent = saved
        ? '牌库已保存：出击、段位与好友联机都将使用这 10 张牌库（放回抽取）。'
        : '当前 ' + draft.length + ' / ' + D.DECK_RULES.size + ' 张（未保存：需要正好 10 张且符合 UR / SSR / SR 上限后自动保存）。';
    }
    if (els.deckPool) els.deckPool.innerHTML = deckPoolHtml(draft);
    if (els.deckPoolCount) els.deckPoolCount.textContent = '已拥有 ' + Store.ownedIds().length + ' / ' + D.CHARS.length + ' 名';
    if (els.deckPoolTag) els.deckPoolTag.textContent = draft.length >= D.DECK_RULES.size ? '牌库已满 10 张' : '点击加入牌库（可重复）';
    if (els.btnDeckGoPrep) els.btnDeckGoPrep.disabled = !(v.ok && allOwned);
  }

  function onDeckAdd(id) {
    const draft = state.deckDraft || (state.deckDraft = Store.deck().slice());
    if (draft.length >= D.DECK_RULES.size) { toast('牌库已满 10 张，请先移除一张卡牌', 'warn'); Audio.play('error'); return; }
    const c = D.getChar(id);
    if (!c || !Store.has(id)) { toast('尚未拥有该角色', 'warn'); Audio.play('error'); return; }
    const counts = deckCounts(draft);
    const max = D.DECK_RULES.maxRarity;
    if (c.rarity !== 'R' && counts[c.rarity] >= max[c.rarity]) {
      toast(c.rarity + ' 卡牌最多携带 ' + max[c.rarity] + ' 张', 'warn');
      Audio.play('error');
      return;
    }
    draft.push(id);
    commitDeckDraft();
    Audio.play('select');
    renderDeck();
  }

  function onDeckRemove(idx) {
    const draft = state.deckDraft || (state.deckDraft = Store.deck().slice());
    if (idx < 0 || idx >= draft.length) return;
    draft.splice(idx, 1);
    commitDeckDraft();
    Audio.play('deselect');
    renderDeck();
  }

  /** 牌库预览卡（准备页面 / 联机房间共用样式由各自实现；这里用于出击准备） */
  function deckPreviewHtml(deck, enhanced, aiEnhanceLevel) {
    const aiLevel = Math.max(0, Math.min(D.ENHANCE_MAX_LEVEL, aiEnhanceLevel || 0));
    return (deck || []).map(function (id, idx) {
      const c = D.getChar(id);
      if (!c) return '<div class="deck-mini empty"><span>无效卡牌</span></div>';
      let st, en;
      if (enhanced) {
        st = Store.statsOf(id);
        en = Store.enhanceOf(id);
      } else if (aiLevel > 0) {
        en = D.enhancedStatsOf(c, aiLevel);
        st = { hp: en.hp, atk: en.atk };
      } else {
        st = { hp: c.hp, atk: c.atk };
        en = { level: 0, pct: 0, maxed: false };
      }
      const sk = D.cardSkillOf(c);
      const lv = en.level || 0;
      const maxed = en.maxed && (enhanced || aiLevel > 0);
      const title = c.name + ' · ' + c.title + '｜部署 ' + (c.deployCost || 1) + ' 源石｜HP ' + st.hp + ' / ATK ' + st.atk +
        '｜' + (sk ? (sk.name + '（' + c.skillCost + ' 源石）：' + sk.desc) : '无特殊技能') + (lv > 0 ? '｜强化 Lv.' + lv : '');
      return '<div class="deck-mini rarity-' + c.rarity + (maxed ? ' max-star' : '') + '" style="--c1:' + c.c1 + ';--c2:' + c.c2 + '" title="' + esc(title) + '">' +
        '<span class="dm-cost">' + icon('crystal') + (c.deployCost || 1) + '</span>' +
        '<div class="dm-art" style="background-image:url(\'' + c.img + '\')"><span class="dm-rar">' + c.rarity + '</span>' + (lv > 0 ? '<em class="dm-lv">Lv.' + lv + '</em>' : '') + '</div>' +
        '<b>' + esc(c.name) + '</b>' +
        '<span class="dm-stats">HP ' + st.hp + ' · ATK ' + st.atk + '</span>' +
        '<span class="dm-skill">' + (sk ? esc(sk.name) + ' · ' + c.skillCost + '源石' : '无技能 · 普攻') + '</span>' +
      '</div>';
    }).join('');
  }

  function renderPrep() {
    const mode = state.prepMode === 'ranked' ? 'ranked' : 'normal';
    state.prepMode = mode;
    const opp = ensureOpponent(mode);
    const ri = Store.rankInfo();

    els.modeTabs.querySelectorAll('.mode-tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });
    els.aiPanel.classList.toggle('is-ranked', mode === 'ranked');

    if (mode === 'ranked') {
      els.prepRewardBox.innerHTML = '<span>段位 AI 胜利奖励</span><b>' + icon('gem') + ' +5 抽 <em>+ 晋级 10 抽</em></b><small>段位胜场 +1 · 守关 AI 强化 Lv.' + (opp.enhanceLevel || 0) + ' · 失败不扣胜场</small>';
    } else {
      els.prepRewardBox.innerHTML = '<span>普通 AI 胜利奖励</span><b>' + icon('gem') + ' +5 抽</b><small>500 星钻 · 失败无奖励</small>';
    }

    renderRankStrip();

    els.aiName.textContent = opp.name;
    els.aiTitle.textContent = opp.title;
    els.aiThreat.innerHTML = '<span>威胁</span><b>' + opp.threat.grade + '</b>';
    els.aiThreat.style.setProperty('--tc', opp.threat.color);
    els.aiThreat.title = opp.threat.label + '级威胁 · ' + opp.threat.grade;
    els.aiLineup.innerHTML = deckPreviewHtml(opp.deck || [], false, opp.enhanceLevel || 0);
    els.aiPower.textContent = '敌方牌库战力 ' + opp.power + ' · ' + opp.threat.label + '级威胁';

    const deck = Store.deck();
    const v = D.validateDeck(deck);
    const allOwned = deck.every(id => Store.has(id));
    els.myLineup.innerHTML = deckPreviewHtml(deck, true, 0);
    const counts = deckCounts(deck);
    const sum = deckSummary(deck);
    els.myStats.innerHTML =
      '<div class="ms-item"><span>牌库张数</span><b class="' + (deck.length === D.DECK_RULES.size ? 'ok' : 'warn') + '">' + deck.length + ' / ' + D.DECK_RULES.size + '</b></div>' +
      '<div class="ms-item"><span>稀有度</span><b>UR ' + counts.UR + ' · SSR ' + counts.SSR + ' · SR ' + counts.SR + ' · R ' + counts.R + '</b></div>' +
      '<div class="ms-item"><span>平均部署费用</span><b>' + sum.avgCost.toFixed(1) + '</b></div>' +
      '<div class="ms-item"><span>10 张总攻击</span><b>' + sum.atk + '</b></div>';

    const warn = els.prepWarning;
    if (!v.ok || !allOwned) {
      warn.classList.remove('hidden');
      warn.innerHTML = icon('spark') + ' 当前牌库不符合规则：' + esc(v.errors.join('；') || '包含尚未拥有的角色') + '。请前往「牌库」补全为正好 10 张（UR≤1 / SSR≤2 / SR≤3，其余 R）。';
      els.btnBattleStart.disabled = true;
      els.btnBattleStart.innerHTML = icon('cards') + ' 牌库不符合规则 · 无法开始';
    } else {
      warn.classList.add('hidden');
      warn.innerHTML = '';
      els.btnBattleStart.disabled = false;
      els.btnBattleStart.innerHTML = mode === 'ranked'
        ? icon('spark') + ' 挑战「' + ri.rank.name + '」守关 AI ' + icon('arrow')
        : icon('arena') + ' 开始卡牌对决 ' + icon('arrow');
    }
  }

  /* ============================================================
   * 幻兽助战选择条（出击准备 / 巨兽讨伐战共用）
   * ============================================================ */
  function renderAssistStrip(box) {
    if (!box) return;
    const current = Store.assistId;
    const owned = Store.ownedBeasts().length;
    const cards = D.BEASTS.map(b => {
      const has = Store.ownsBeast(b.id);
      const active = has && current === b.id;
      const stateTxt = has ? (active ? '助战中 ✓' : '设为助战') : icon('lock') + ' 未解锁';
      const desc = has ? b.assist.short + ' · ' + b.assist.desc : '尚未解锁：前往「巨兽讨伐战」首次击败「' + b.name + '」即可获得';
      return '<button class="assist-card ' + (active ? 'active ' : '') + (has ? 'owned' : 'locked') + '" data-assist-id="' + b.id + '" type="button"' +
        ' style="--bc1:' + b.c1 + ';--bc2:' + b.c2 + '"' +
        ' title="' + esc(b.name + ' · ' + b.title + '｜' + b.assist.name + '：' + b.assist.desc) + '">' +
        '<span class="ac-art ac-emblem" style="background:linear-gradient(140deg, ' + b.c1 + ', ' + b.c2 + ')">' +
          '<b>' + (b.glyph || b.name.charAt(0)) + '</b>' +
          (has ? '' : '<span class="ac-lock">' + icon('lock') + '</span>') +
        '</span>' +
        '<span class="ac-body">' +
          '<span class="ac-kicker">' + esc(b.title) + ' · ' + esc(b.element) + '</span>' +
          '<b>' + esc(b.name) + ' <em>' + esc(b.assist.name) + '</em></b>' +
          '<small>' + esc(desc) + '</small>' +
        '</span>' +
        '<span class="ac-state">' + stateTxt + '</span>' +
      '</button>';
    }).join('');
    box.innerHTML =
      '<div class="assist-head">' +
        '<div><span class="eyebrow">ASSIST BEAST</span><h3>幻兽助战 <em>每局携带 1 位 · 每回合可发动 1 次</em></h3></div>' +
        '<span class="assist-count">已解锁 ' + owned + ' / ' + D.BEASTS.length + '</span>' +
      '</div>' +
      '<div class="assist-cards">' + cards + '</div>';
  }

  function onAssistPick(id) {
    const beast = D.BEAST_MAP[id];
    if (!beast) return;
    if (!Store.ownsBeast(id)) {
      Audio.play('error');
      toast('「' + beast.name + '」尚未解锁：前往巨兽讨伐战首次击败它，即可获得助战幻兽 + 10 抽', 'warn');
      return;
    }
    const res = Store.setAssist(id);
    if (res.ok) {
      Audio.play('select');
      toast('已选择「' + beast.name + '」作为助战幻兽 · ' + beast.assist.name, 'success');
      if (state.screen === 'prep') renderPrep();
      else if (state.screen === 'raid') renderRaid();
      if (state.screen === 'home') renderHomeRaid();
    }
  }

  /* ============================================================
   * 巨兽讨伐战：1 名玩家 + 5 名 AI 队友各自携带 6 人队伍（共 36 人）
   * ============================================================ */
  /** 确保 5 名 AI 队友已生成；每名 AI 队友拥有自己的 6 人队伍与队名 */
  function ensureRaidTeams(force) {
    if (force || !Array.isArray(state.raidTeams) || state.raidTeams.length !== 5) {
      state.raidTeams = [];
      for (let i = 0; i < 5; i++) {
        const ai = D.generateAIOpponent('normal', 0);
        state.raidTeams.push({
          name: ai.name, title: ai.title,
          team: ai.team.slice(0, 6),
          power: ai.power, threat: ai.threat
        });
      }
    }
    return state.raidTeams;
  }

  /** 汇总讨伐联军信息：玩家当前编队 6 人 + 5 名 AI 队友各 6 人 = 36 人 */
  function buildRaidInfo() {
    const playerSquad = Store.teamIds();
    const playerIds = playerSquad.filter(id => id && D.getChar(id));
    const allies = ensureRaidTeams(false);
    let totalHp = 0, totalAtk = 0, totalPower = 0, totalCount = 0;
    playerIds.forEach(id => {
      const st = Store.statsOf(id);
      totalHp += st.hp; totalAtk += st.atk; totalCount += 1;
    });
    totalPower += Store.teamStats(playerIds).power;
    allies.forEach(ai => {
      const st = D.teamStats(ai.team);
      totalHp += st.hp; totalAtk += st.atk; totalPower += st.power; totalCount += ai.team.length;
    });
    return {
      playerSquad, playerIds, allies,
      playerCount: playerIds.length,
      totalCount, totalHp, totalAtk, totalPower
    };
  }

  /** 玩家自己的 6 人队伍预览（使用强化后的属性） */
  function raidLineupHtml(squad) {
    const order = [0, 2, 4, 1, 3, 5];
    return order.map(slot => {
      const id = squad[slot];
      const meta = D.SLOTS[slot];
      if (!id || !D.getChar(id)) {
        return '<div class="mini-unit empty"><div class="mu-empty">' + icon('grid') + '<span>空阵位</span><small>' + meta.colName + ' · ' + meta.rowName + '</small></div></div>';
      }
      const c = D.getChar(id);
      const st = Store.statsOf(id);
      const en = Store.enhanceOf(id);
      const lvTag = en.level > 0 ? '<span class="mu-lv' + (en.maxed ? ' max' : '') + '">Lv.' + en.level + '</span>' : '';
      return '<div class="mini-unit rarity-' + c.rarity + (en.maxed ? ' max-star' : '') + ' raid-main-unit" style="--rb-bg:#16132e;--c1:' + c.c1 + ';--c2:' + c.c2 + '">' +
        '<div class="mu-art" style="background-image:url(\'' + c.img + '\')">' +
          '<span class="mu-rar">' + c.rarity + '</span>' + lvTag +
          '<span class="mu-col">' + meta.colName + ' · ' + meta.rowName + '</span>' +
          '<span class="mu-role-tag player">玩家操作</span>' +
        '</div>' +
        '<div class="mu-body">' +
          '<b>' + esc(c.name) + '</b>' +
          '<span class="mu-title">' + esc(c.title) + '</span>' +
          '<div class="mu-stats"><span>HP ' + st.hp + '</span><span>ATK ' + st.atk + '</span></div>' +
          '<div class="mu-skill ' + (c.skill ? '' : 'none') + '">' + (c.skill ? esc(c.skill.name) + ' · 2 源石' : '无技能 · 普攻') + '</div>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  /** 6 支队伍（玩家 + 5 名 AI）的联军列表 */
  function raidTeamsHtml(info) {
    const cards = [];
    const playerTeam = { name: '我的队伍', title: '玩家', team: info.playerSquad, player: true };
    const teams = [playerTeam].concat(info.allies);
    teams.forEach((team, idx) => {
      const isPlayer = idx === 0;
      const ids = team.team.slice(0, 6);
      const stats = isPlayer ? Store.teamStats(ids.filter(Boolean)) : D.teamStats(ids);
      const aiShortName = String(team.name || '').replace(/^AI\s*·\s*/, '') || ('盟友 ' + idx);
      const avas = ids.map(id => {
        const c = D.getChar(id);
        if (!c) return '<span class="rtc-ava empty">—</span>';
        const st = isPlayer ? Store.statsOf(id) : { hp: c.hp, atk: c.atk };
        const tip = c.name + ' · ' + c.title + '｜HP ' + st.hp + ' / ATK ' + st.atk + '｜' + (c.skill ? c.skill.name : '无特殊技能');
        return '<span class="rtc-ava rarity-' + c.rarity + '" style="background-image:url(\'' + c.img + '\')" title="' + esc(tip) + '"><i>' + esc(c.name) + '</i></span>';
      }).join('');
      cards.push(
        '<div class="raid-team-card ' + (isPlayer ? 'player' : 'ai') + '">' +
          '<div class="rtc-head">' +
            '<span class="rtc-index ' + (isPlayer ? 'player' : 'ai') + '">' + (isPlayer ? '我' : 'AI' + idx) + '</span>' +
            '<div class="rtc-id"><b>' + esc(isPlayer ? '我的队伍' : 'AI 队友 ' + idx + ' · ' + aiShortName) + '</b>' +
              '<small>' + (isPlayer ? '由你手动指挥 · 每回合 8 源石' : esc(team.title || '讨伐盟军') + ' · 自动作战 · 每回合 8 源石') + '</small></div>' +
            '<span class="rtc-power">' + ids.length + ' / 6 人 · 战力 ' + stats.power + '</span>' +
          '</div>' +
          '<div class="rtc-avas">' + avas + '</div>' +
        '</div>'
      );
    });
    return cards.join('');
  }

  function renderRaid() {
    const boss = D.BEAST_MAP[state.raidBossId] || D.BEASTS[0];
    state.raidBossId = boss.id;
    const bossOwned = Store.ownsBeast(boss.id);
    const info = buildRaidInfo();
    const tabs = $('raidBeastTabs');

    if (tabs) {
      tabs.innerHTML = D.BEASTS.map(b => {
        const cleared = Store.ownsBeast(b.id);
        const active = b.id === boss.id;
        return '<button class="raid-tab ' + (active ? 'active ' : '') + (cleared ? 'cleared' : '') + '" data-raid-beast="' + b.id + '" type="button" style="--bc1:' + b.c1 + ';--bc2:' + b.c2 + '">' +
          '<span class="rt-art rt-emblem" style="background:linear-gradient(140deg, ' + b.c1 + ', ' + b.c2 + ')"><b>' + (b.glyph || b.name.charAt(0)) + '</b></span>' +
          '<span class="rt-body"><span class="rt-kicker">' + esc(b.title) + ' · ' + esc(b.en) + '</span><b>' + esc(b.name) + '</b><small>难度 ' + b.difficulty + ' · ' + (cleared ? '已讨伐 ✓' : '未讨伐') + '</small></span>' +
        '</button>';
      }).join('');
    }

    const panel = $('raidBossPanel');
    if (panel) {
      const bs = boss.boss;
      const firstCd = bs.firstRound;
      panel.innerHTML =
        '<div class="rb-art-wrap" style="--bc1:' + boss.c1 + ';--bc2:' + boss.c2 + '">' +
          '<div class="rb-art-glow"></div>' +
          '<div class="rb-art rb-emblem" style="background:linear-gradient(150deg, ' + boss.c1 + ', ' + boss.c2 + ')">' +
            '<span class="rb-emblem-glyph">' + (boss.glyph || boss.name.charAt(0)) + '</span>' +
            '<span class="rb-emblem-en">' + esc(boss.en) + '</span>' +
          '</div>' +
          '<span class="rb-diff">难度 ' + boss.difficulty + '</span>' +
          '<span class="rb-status ' + (bossOwned ? 'cleared' : '') + '">' + (bossOwned ? '已讨伐 · 助战已解锁' : '未讨伐') + '</span>' +
        '</div>' +
        '<div class="rb-info">' +
          '<span class="eyebrow">' + esc(boss.en) + ' · ' + esc(boss.element) + '</span>' +
          '<h3>' + esc(boss.title) + ' <b>' + esc(boss.name) + '</b></h3>' +
          '<p class="rb-lore">' + esc(boss.lore) + '</p>' +
          '<div class="rb-stats">' +
            '<span><i>生命</i><b>' + bs.hp + '</b></span>' +
            '<span><i>攻击</i><b>' + bs.atk + '</b></span>' +
            '<span><i>先手</i><b>' + bs.spd + '</b></span>' +
            '<span><i>免疫</i><b>禁锢</b></span>' +
          '</div>' +
          '<p class="rb-basic-note"><svg><use href="#i-sword"></use></svg> 普通攻击：对敌方全体角色同时造成 ' + bs.atk + ' 点伤害（可被减攻削弱）</p>' +
          '<div class="rb-skill-grid">' +
            '<div class="rb-skill boss">' +
              '<span class="rbs-tag">巨兽终极技能 · 对 36 人联军生效</span>' +
              '<b>' + esc(bs.skillName) + '</b>' +
              '<p>' + esc(bs.skillDesc) + '</p>' +
              '<small>首次释放：第 ' + firstCd + ' 回合 · 之后冷却 ' + bs.cooldown + ' 回合（不消耗源石）</small>' +
            '</div>' +
            '<div class="rb-skill assist ' + (bossOwned ? 'unlocked' : 'locked') + '">' +
              '<span class="rbs-tag">' + (bossOwned ? '助战形态 · 已解锁' : '助战形态 · 讨伐解锁') + '</span>' +
              '<b>' + esc(boss.assist.name) + '</b>' +
              '<p>' + esc(boss.assist.desc) + '</p>' +
              '<small>' + (bossOwned ? '可在出击准备 / 讨伐战中切换为助战幻兽；助战属于玩家队伍，只对玩家自己的 6 名角色生效' : '首次击败「' + esc(boss.name) + '」解锁，并奖励 10 抽') + '</small>' +
            '</div>' +
          '</div>' +
        '</div>';
    }

    const teamList = $('raidTeamList');
    if (teamList) teamList.innerHTML = raidTeamsHtml(info);

    renderAssistStrip($('raidAssistStrip'));

    const squadBox = $('raidSquad');
    if (squadBox) squadBox.innerHTML = raidLineupHtml(info.playerSquad);
    const statsBox = $('raidStats');
    if (statsBox) {
      statsBox.innerHTML =
        '<div class="ms-item"><span>联军总人数</span><b class="' + (info.totalCount < 36 ? 'warn' : 'ok') + '">' + info.totalCount + ' / 36</b></div>' +
        '<div class="ms-item"><span>我的队伍</span><b class="' + (info.playerCount < 6 ? 'warn' : 'ok') + '">' + info.playerCount + ' / 6</b></div>' +
        '<div class="ms-item"><span>联军总生命</span><b>' + info.totalHp + '</b></div>' +
        '<div class="ms-item"><span>联军总攻击</span><b>' + info.totalAtk + '</b></div>' +
        '<div class="ms-item"><span>联军综合战力</span><b>' + info.totalPower + '</b></div>';
    }
    const warn = $('raidWarning');
    const btn = $('btnRaidStart');
    if (warn && btn) {
      if (info.playerCount < 6) {
        warn.classList.remove('hidden');
        warn.innerHTML = icon('spark') + ' 我的出战队伍当前仅有 ' + info.playerCount + ' / 6 人。讨伐战使用你「编队」中的 6 名角色，请先前往编队补全队伍（5 名 AI 队友已各自带满 6 人队伍）。';
        btn.disabled = true;
        btn.innerHTML = icon('arena') + ' 我的队伍不足 · 无法开始';
      } else {
        warn.classList.add('hidden');
        warn.innerHTML = '';
        btn.disabled = false;
        const b = D.BEAST_MAP[state.raidBossId];
        btn.innerHTML = icon('arena') + ' 开始讨伐「' + b.title + ' ' + b.name + '」· 36 人联军 ' + icon('arrow');
      }
    }
  }

  function launchRaidBattle(bossId, info) {
    const ok = Battle.start({
      teamIds: info.playerSquad.slice(),
      raidTeams: info.allies.map(a => ({ name: a.name, title: a.title, team: a.team.slice() })),
      mode: 'raid',
      bossId: bossId,
      assistId: Store.assistId,
      onFinished: function () {
        refreshHeader();
        if (state.screen === 'home') renderHomeRaid();
      },
      onRematch: function () {
        const next = buildRaidInfo();
        launchRaidBattle(state.raidBossId, next);
      },
      onPrep: function () {
        go('raid');
      },
      onHome: function () {
        go('home');
      },
      onAbort: function () {
        go('raid');
      },
      onError: function (msg) {
        toast(msg, 'warn');
      }
    });
    if (!ok) {
      toast('无法开始巨兽讨伐战，请检查我的队伍是否为 6 人', 'warn');
      return;
    }
    // 讨伐战音乐：登神 (GODS) / Fearless 随机播放（每场重新随机）
    if (Audio.playMusic) Audio.playMusic('raid', true);
  }

  function onRaidStart() {
    const info = buildRaidInfo();
    if (info.playerCount < 6) {
      Audio.play('error');
      toast('需要先在「编队」中上阵 6 名不重复角色，才能与 5 名 AI 队友组成 36 人联军', 'warn');
      renderRaid();
      return;
    }
    Audio.play('start');
    launchRaidBattle(state.raidBossId, info);
  }

  function launchBattle(mode, enemy) {
    if (!Store.deckValid().ok) {
      toast('当前牌库不符合规则（需要 10 张，UR≤1 / SSR≤2 / SR≤3，其余 R），请先前往「牌库」调整', 'warn');
      go('deck');
      return;
    }
    const ok = CardBattle.start({
      mode: mode,
      player: { name: '我的牌库', deck: Store.deck() },
      enemy: {
        name: enemy && enemy.name ? enemy.name : 'AI 对手',
        deck: enemy && Array.isArray(enemy.deck) ? enemy.deck.slice() : D.generateAIDeck(),
        enhanceLevel: (enemy && enemy.enhanceLevel) || 0
      },
      onFinished: function (outcome) {
        refreshHeader();
        if (outcome && outcome.mode === 'ranked') state.rankedOpp = null;
        if (state.screen === 'gacha') renderGacha();
      },
      onRematch: function () {
        const info = Store.rankInfo();
        const next = D.generateAIOpponent(mode, mode === 'ranked' ? info.tier : 0);
        if (mode === 'ranked') state.rankedOpp = next;
        else state.normalOpp = next;
        launchBattle(mode, next);
      },
      onEdit: function () {
        go('deck');
      },
      onPrep: function () {
        prepareReturn(mode);
      },
      onAbort: function () {
        prepareReturn(mode);
      },
      onError: function (msg) {
        toast(msg, 'warn');
      }
    });
    if (!ok) {
      toast('无法开始卡牌对决，请检查牌库是否符合规则', 'warn');
      return;
    }
    // 与 AI 战斗音乐：Light It Up / Wake 随机播放（每场重新随机）
    if (Audio.playMusic) Audio.playMusic('ai', true);
  }

  function prepareReturn(mode) {
    state.prepMode = mode === 'ranked' ? 'ranked' : 'normal';
    rerollOpponent(state.prepMode);
    go('prep', { keepOpponent: true });
  }

  function onStartBattle() {
    if (!Store.deckValid().ok) {
      Audio.play('error');
      toast('需要先在「牌库」构筑正好 10 张且符合上限的牌库，才能开始卡牌对决', 'warn');
      renderPrep();
      return;
    }
    const mode = state.prepMode;
    const opp = ensureOpponent(mode);
    launchBattle(mode, opp);
  }

  /* ============================================================
   * 事件绑定与初始化
   * ============================================================ */
  function bindEvents() {
    // 全局：所有 [data-go] 导航（导航栏、按钮、卡片、图鉴头像）
    document.addEventListener('click', function (e) {
      const goEl = e.target.closest ? e.target.closest('[data-go]') : null;
      if (!goEl) return;
      e.preventDefault();
      Audio.play('click');
      go(goEl.dataset.go);
    });

    // 顶栏
    els.btnSound.addEventListener('click', function () {
      const on = Store.toggleSound();
      Audio.setMuted(!on);
      refreshHeader();
      if (on) Audio.play('click');
      toast(on ? '音效已开启' : '音效已静音', 'info');
    });
    if (els.btnMusic) {
      els.btnMusic.addEventListener('click', function () {
        const on = Store.toggleMusic();
        Audio.setMusicEnabled(on);
        refreshHeader();
        if (on) Audio.play('click');
        toast(on ? '背景音乐已开启' : '背景音乐已关闭', 'info');
      });
    }
    els.btnReset.addEventListener('click', function () {
      Audio.play('click');
      openResetConfirm();
    });

    // 大厅 hero 展示
    els.hvPrev.addEventListener('click', function () { cycleHero(-1); });
    els.hvNext.addEventListener('click', function () { cycleHero(1); });
    els.hvMain.addEventListener('click', function () { cycleHero(1); });
    els.hvMain.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cycleHero(1); }
    });
    els.hvDots.addEventListener('click', function (e) {
      const dot = e.target.closest ? e.target.closest('.hv-dot') : null;
      if (dot) setHero(Number(dot.dataset.hero));
    });
    els.heroVisual.addEventListener('mouseenter', function () { state.heroPaused = true; });
    els.heroVisual.addEventListener('mouseleave', function () { state.heroPaused = false; });

    // 抽卡
    els.btnPull1.addEventListener('click', function () { if (!state.gacha) doPull(1); });
    els.btnPull10.addEventListener('click', function () { if (!state.gacha) doPull(10); });
    els.gachaOverlay.addEventListener('click', onGachaClick);
    els.btnRedeem.addEventListener('click', function () { handleRedeem(); });
    els.redeemInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); handleRedeem(); }
    });
    els.redeemInput.addEventListener('input', function () {
      state.redeemFeedback = null;
      if (els.redeemMsg) {
        els.redeemMsg.className = 'redeem-msg';
        els.redeemMsg.textContent = '输入兑换码后点击「兑换」或按回车。';
      }
    });

    // 图鉴：筛选与角色详情
    els.rosterFilters.addEventListener('click', function (e) {
      const btn = e.target.closest ? e.target.closest('.filter-btn') : null;
      if (!btn) return;
      state.rosterFilter = btn.dataset.filter || 'all';
      Audio.play('click');
      renderRoster();
    });
    $('app').addEventListener('click', function (e) {
      const card = e.target.closest ? e.target.closest('[data-char]') : null;
      if (!card) return;
      Audio.play('click');
      openCharacterModal(card.dataset.char);
    });

    // 编队
    els.formationFilters.addEventListener('click', function (e) {
      const btn = e.target.closest ? e.target.closest('.filter-btn') : null;
      if (!btn) return;
      state.formationFilter = btn.dataset.filter || 'all';
      Audio.play('click');
      renderFormation();
    });
    els.formationPool.addEventListener('click', onPoolClick);
    els.formationBoard.addEventListener('click', onBoardClick);
    els.formationBoard.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const slotEl = e.target.closest ? e.target.closest('.fslot') : null;
      if (!slotEl) return;
      e.preventDefault();
      onBoardClick({ target: slotEl, stopPropagation: function () {} });
    });
    els.btnAutoTeam.addEventListener('click', function () {
      state.formTeam = Store.autoTeam();
      state.selectedPoolId = null;
      Audio.play('select');
      renderFormation();
      toast('已按综合评分自动上阵最强 6 人，并按血量安排前排', 'success');
    });
    els.btnClearTeam.addEventListener('click', function () {
      state.formTeam = [null, null, null, null, null, null];
      state.selectedPoolId = null;
      saveFormation();
      Audio.play('deselect');
      renderFormation();
      toast('已清空编队，请重新选择角色上阵', 'info');
    });

    // 出击准备
    els.modeTabs.addEventListener('click', function (e) {
      const tab = e.target.closest ? e.target.closest('.mode-tab') : null;
      if (!tab) return;
      const mode = tab.dataset.mode === 'ranked' ? 'ranked' : 'normal';
      if (state.prepMode === mode) return;
      state.prepMode = mode;
      ensureOpponent(mode);
      Audio.play('click');
      renderPrep();
    });
    els.btnRerollAI.addEventListener('click', function () {
      rerollOpponent(state.prepMode);
      Audio.play('select');
      renderPrep();
      toast('已更换随机 AI 对手', 'info');
    });
    els.btnPrepEdit.addEventListener('click', function () {
      Audio.play('click');
      go('deck');
    });
    els.btnBattleStart.addEventListener('click', onStartBattle);

    // 牌库构筑
    if (els.deckPool) {
      els.deckPool.addEventListener('click', function (e) {
        const btn = e.target.closest ? e.target.closest('[data-deck-add]') : null;
        if (!btn || btn.disabled) return;
        onDeckAdd(btn.dataset.deckAdd);
      });
    }
    if (els.deckSlots) {
      els.deckSlots.addEventListener('click', function (e) {
        const rm = e.target.closest ? e.target.closest('[data-deck-remove]') : null;
        if (!rm) return;
        e.preventDefault();
        onDeckRemove(Number(rm.dataset.deckRemove));
      });
    }
    if (els.btnDeckAuto) {
      els.btnDeckAuto.addEventListener('click', function () {
        state.deckDraft = Store.autoDeck();
        Audio.play('select');
        renderDeck();
        toast('已按持有角色自动填充合法牌库（UR≤1 / SSR≤2 / SR≤3，其余 R）', 'success');
      });
    }
    if (els.btnDeckClear) {
      els.btnDeckClear.addEventListener('click', function () {
        state.deckDraft = [];
        Audio.play('deselect');
        renderDeck();
        toast('已清空当前牌库草稿；补满 10 张且符合上限后才会保存生效', 'info');
      });
    }
    if (els.btnDeckRoster) {
      els.btnDeckRoster.addEventListener('click', function () {
        Audio.play('click');
        go('roster');
      });
    }
    if (els.btnDeckGoPrep) {
      els.btnDeckGoPrep.addEventListener('click', function () {
        const draft = state.deckDraft || [];
        const v = D.validateDeck(draft);
        if (!v.ok || draft.some(id => !Store.has(id)) || !commitDeckDraft()) {
          Audio.play('error');
          toast('牌库必须正好 10 张且符合上限（UR≤1 / SSR≤2 / SR≤3，其余 R）才能保存出击', 'warn');
          renderDeck();
          return;
        }
        state.deckDraft = Store.deck().slice();
        Audio.play('click');
        go('prep');
      });
    }

    // 巨兽讨伐战
    if (els.raidBeastTabs) {
      els.raidBeastTabs.addEventListener('click', function (e) {
        const tab = e.target.closest ? e.target.closest('[data-raid-beast]') : null;
        if (!tab) return;
        const id = tab.dataset.raidBeast;
        if (!D.BEAST_MAP[id] || state.raidBossId === id) return;
        state.raidBossId = id;
        Audio.play('click');
        renderRaid();
      });
    }
    if (els.btnRaidRerollAllies) {
      els.btnRaidRerollAllies.addEventListener('click', function () {
        ensureRaidTeams(true);
        Audio.play('select');
        renderRaid();
        toast('已重新匹配 5 名 AI 队友及其 6 人队伍（共 30 名 AI 盟军角色）', 'info');
      });
    }
    if (els.btnRaidStart) els.btnRaidStart.addEventListener('click', onRaidStart);
    if (els.btnRaidEditTeam) {
      els.btnRaidEditTeam.addEventListener('click', function () {
        Audio.play('click');
        go('formation');
      });
    }

    // 幻兽助战选择（出击准备 / 讨伐战共用，事件委托）
    document.addEventListener('click', function (e) {
      const card = e.target.closest ? e.target.closest('[data-assist-id]') : null;
      if (!card) return;
      e.preventDefault();
      onAssistPick(card.dataset.assistId);
    });

    // 弹窗
    els.modalRoot.addEventListener('click', onModalClick);

    // 键盘
    document.addEventListener('keydown', function (e) {
      if (!els.modalRoot.classList.contains('hidden')) {
        if (e.key === 'Escape') { e.preventDefault(); closeModal(); }
        return;
      }
      if (state.gacha) {
        if (e.key === 'Escape') {
          e.preventDefault();
          if (state.gacha.phase === 'summon') revealGacha();
          else closeGachaOverlay();
        }
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        const t = e.target;
        if (t && t.classList && t.classList.contains('mode-card')) {
          e.preventDefault();
          t.click();
        }
      }
    });
  }

  function cacheEls() {
    els.crystalNum = $('crystalNum');
    els.crystalChip = $('currencyChip');
    els.btnSound = $('btnSound');
    els.btnMusic = $('btnMusic');
    els.btnReset = $('btnReset');

    els.heroVisual = $('heroVisual');
    els.hvPrev = $('hvPrev');
    els.hvNext = $('hvNext');
    els.hvMain = $('hvMain');
    els.hvPrevArt = $('hvPrevArt');
    els.hvNextArt = $('hvNextArt');
    els.hvPrevName = $('hvPrevName');
    els.hvNextName = $('hvNextName');
    els.hvMainArt = $('hvMainArt');
    els.hvGlow = $('hvGlow');
    els.hvRarity = $('hvRarity');
    els.hvNum = $('hvNum');
    els.hvName = $('hvName');
    els.hvTitle = $('hvTitle');
    els.hvHp = $('hvHp');
    els.hvAtk = $('hvAtk');
    els.hvSpd = $('hvSpd');
    els.hvSkillName = $('hvSkillName');
    els.hvSkillDesc = $('hvSkillDesc');
    els.hvDots = $('hvDots');
    els.hvIndex = $('hvIndex');
    els.hvTotal = $('hvTotal');
    els.homeStats = $('homeStats');
    els.homeRaidProgress = $('homeRaidProgress');
    els.homeRosterStrip = $('homeRosterStrip');
    els.homeRosterCount = $('homeRosterCount');

    els.gachaBalance = $('gachaBalance');
    els.gachaPullHint = $('gachaPullHint');
    els.gachaHint = $('gachaHint');
    els.btnPull1 = $('btnPull1');
    els.btnPull10 = $('btnPull10');
    els.ratesChars = $('ratesChars');
    els.gachaOverlay = $('gachaOverlay');
    els.gachaFlash = $('gachaFlash');
    els.gachaStage = $('gachaStage');
    els.pityPanel = $('pityPanel');
    els.redeemInput = $('redeemInput');
    els.btnRedeem = $('btnRedeem');
    els.redeemMsg = $('redeemMsg');

    els.rosterProgress = $('rosterProgress');
    els.rosterFilters = $('rosterFilters');
    els.rosterCount = $('rosterCount');
    els.rosterGrid = $('rosterGrid');

    els.formationFilters = $('formationFilters');
    els.formationPool = $('formationPool');
    els.poolCount = $('poolCount');
    els.poolSelected = $('poolSelected');
    els.formationBoard = $('formationBoard');
    els.formationSummary = $('formationSummary');
    els.btnAutoTeam = $('btnAutoTeam');
    els.btnClearTeam = $('btnClearTeam');

    els.deckCountLabel = $('deckCountLabel');
    els.deckCaps = $('deckCaps');
    els.deckSlots = $('deckSlots');
    els.deckWarning = $('deckWarning');
    els.deckStatus = $('deckStatus');
    els.deckPool = $('deckPool');
    els.deckPoolCount = $('deckPoolCount');
    els.deckPoolTag = $('deckPoolTag');
    els.btnDeckAuto = $('btnDeckAuto');
    els.btnDeckClear = $('btnDeckClear');
    els.btnDeckRoster = $('btnDeckRoster');
    els.btnDeckGoPrep = $('btnDeckGoPrep');

    els.modeTabs = $('battleModeTabs');
    els.prepRewardBox = $('prepRewardBox');
    els.aiPanel = document.querySelector('.ai-panel');
    els.aiName = $('aiName');
    els.aiTitle = $('aiTitle');
    els.aiThreat = $('aiThreat');
    els.aiLineup = $('aiLineup');
    els.aiPower = $('aiPower');
    els.btnRerollAI = $('btnRerollAI');
    els.myLineup = $('myLineup');
    els.myStats = $('myStats');
    els.prepWarning = $('prepWarning');
    els.btnBattleStart = $('btnBattleStart');
    els.btnPrepEdit = $('btnPrepEdit');

    els.raidBeastTabs = $('raidBeastTabs');
    els.raidBossPanel = $('raidBossPanel');
    els.raidTeamList = $('raidTeamList');
    els.raidSquad = $('raidSquad');
    els.raidStats = $('raidStats');
    els.raidWarning = $('raidWarning');
    els.btnRaidStart = $('btnRaidStart');
    els.btnRaidEditTeam = $('btnRaidEditTeam');
    els.btnRaidRerollAllies = $('btnRaidRerollAllies');

    els.modalRoot = $('modalRoot');
  }

  function preloadImages() {
    D.CHARS.forEach(c => {
      try { const img = new Image(); img.src = c.img; } catch (e) { /* noop */ }
    });
  }

  function init() {
    cacheEls();
    Audio.setMuted(!Store.data.settings.sound);
    if (Audio.setMusicEnabled) Audio.setMusicEnabled(Store.data.settings.music !== false);
    buildHeroDots();
    syncFormation();
    bindEvents();
    renderRates();
    refreshHeader();
    els.hvTotal.textContent = pad2(D.FEATURED.length);
    go('home');
    preloadImages();
    if (Store.memoryOnly) {
      setTimeout(() => toast('浏览器本地存储不可用，本次进度仅保存在当前页面', 'warn'), 700);
    }
  }

  window.JT = window.JT || {};
  window.JT.App = {
    toast: toast,
    confirm: confirmAction,
    onBattleEnd: refreshHeader,
    getState: function () { return state; },
    go: go,
    startRaid: onRaidStart,
    renderRaid: renderRaid,
    renderPrep: renderPrep,
    _refreshHeader: refreshHeader
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
