/* ============================================================
 * 纪堂 2726 — 卡牌对决（炉石-like）规则引擎与界面
 *
 * 适用：普通 AI 对决 / 段位 AI 挑战 / 好友联机切磋（巨兽讨伐战仍由旧 battle.js 处理）
 * 规则摘要（详见 README）：
 *  - 双方初始生命 10000；各自携带 10 张牌库（最多 1 UR / 2 SSR / 3 SR，其余 R，允许重复；放回抽取）
 *  - 开局（第 1 回合）抽 4 张，之后每回合抽 2 张；手牌上限 10，场上上限 7
 *  - 第 1 回合 2 颗源石，每回合 +1，基础最多 6 颗（南风 / 酋长可让下回合临时增减，上限 10）
 *  - 每回合先手方部署 → 后手方部署 → 30 秒攻击调整阶段（选择技能、出手顺序、集火）
 *  - 每张牌每回合行动一次：使用特殊技能（花费源石）或普通攻击；敌方场上有牌时只能攻击卡牌，
 *    敌方场上无牌时普通攻击才能打到敌方玩家；玩家生命归零失败
 *  - 角色部署 / 技能花费按《角色卡(4).docx》；强化等级对生命、攻击、技能倍率照常生效
 *  - 先手方由开局投币决定并贯穿全场；行动顺序 = 先手方第 1 张、后手方第 1 张、先手方第 2 张…交替；
 *    使用「打卡」的牌作为先手动作最先行动
 * ============================================================ */
(function () {
  'use strict';

  const D = window.JT.Data;
  const Store = window.JT.Store;
  const Audio = window.JT.Audio;
  const RU = D.DECK_RULES;

  let active = null;
  let tokenSeq = 0;
  let els = null;
  let bound = false;

  /* ============================================================
   * 工具
   * ============================================================ */
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }
  function other(side) { return side === 'A' ? 'B' : 'A'; }
  function clamp(v, lo, hi) { const n = Number(v); if (!isFinite(n)) return lo; return Math.max(lo, Math.min(hi, n)); }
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
  function hashSeed(seed, text) {
    let h = ((seed >>> 0) ^ 0x9e3779b9) >>> 0;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }
  function makeRng(seed) {
    let a = (seed >>> 0) || 0x9e3779b9;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function rngPick(S, list) {
    if (!list || !list.length) return null;
    const rng = S.combatRng || Math.random;
    return list[Math.floor(rng() * list.length) % list.length];
  }
  function isActive(S) { return !!S && active === S && !S.closed; }
  function toast(msg, type) {
    if (window.JT.App && typeof window.JT.App.toast === 'function') window.JT.App.toast(msg, type || 'info');
  }
  function labelOf(S, side) { return side === S.localSide ? '我方' : '对手'; }
  function wait(S, ms) {
    return new Promise(function (resolve) {
      if (!isActive(S)) { resolve(); return; }
      const t = setTimeout(function () {
        S.timers = (S.timers || []).filter(x => x !== t);
        resolve();
      }, Math.max(0, ms / (S.speed || 1)));
      S.timers.push(t);
    });
  }

  /* ============================================================
   * 卡牌 / 技能规则
   * ============================================================ */
  function levelFor(S, side, charId) {
    if (S.isFriend) {
      const map = (S.meta.levels && S.meta.levels[side]) || {};
      return clamp(map[charId] || 0, 0, D.ENHANCE_MAX_LEVEL) | 0;
    }
    if (side === S.localSide) {
      if (S.meta.levels && S.meta.levels[side]) return clamp(S.meta.levels[side][charId] || 0, 0, D.ENHANCE_MAX_LEVEL) | 0;
      return Store.enhanceOf ? (Store.enhanceOf(charId).level || 0) : 0;
    }
    return clamp(S.meta.enemyEnhanceLevel || 0, 0, D.ENHANCE_MAX_LEVEL) | 0;
  }

  function makeCardInstance(S, side, charId) {
    const c = D.getChar(charId);
    const p = S.players[side];
    const lv = levelFor(S, side, charId);
    const rule = (D.ENHANCE_RULES && D.ENHANCE_RULES[c.rarity]) || { pct: 0 };
    const mult = 1 + (rule.pct * lv) / 100;
    const hp = Math.max(1, Math.round(c.hp * mult));
    p.cardSeq += 1;
    return {
      uid: side + '-' + p.cardSeq,
      owner: side,
      charId: charId,
      name: c.name,
      title: c.title,
      rarity: c.rarity,
      img: c.img,
      role: c.role,
      c1: c.c1,
      c2: c.c2,
      hp: hp,
      maxHp: hp,
      atk: Math.max(0, Math.round(c.atk * mult)),
      baseAtk: Math.max(0, Math.round(c.atk * mult)),
      level: lv,
      mult: mult,
      maxed: lv >= D.ENHANCE_MAX_LEVEL,
      deployCost: c.deployCost || 1,
      skillCost: c.skillCost || 0,
      skill: D.cardSkillOf ? D.cardSkillOf(c) : c.skill,
      shield: 0,
      stun: 0,
      stealthRound: 0,
      controlledTurns: 0,
      controlledSide: null,
      controlledFromRound: 0,
      alive: true,
      enteredRound: 0
    };
  }

  function isStealthed(S, card) {
    return !!(card && card.alive && card.stealthRound && S.round === card.stealthRound);
  }
  function isControlledNow(S, card) {
    return !!(card && card.alive && card.controlledTurns > 0 && card.controlledSide && card.controlledSide !== card.owner && S.round >= (card.controlledFromRound || 0));
  }
  function weakenFloor(card) {
    return Math.min(card.baseAtk || card.atk || 0, 100);
  }
  function stealAmountForLevel(level) {
    const lv = clamp(level || 0, 0, D.ENHANCE_MAX_LEVEL);
    return Math.min(5, Math.max(1, 1 + Math.round(lv * 0.8)));
  }
  /** 技能数值：伤害 / 护盾 / 回血类按强化倍率提升；禁锢最长 2 回合；酋长按等级 1→5 */
  function skillValue(card, sk) {
    if (!sk) return 0;
    const base = sk.value || 0;
    const mult = card.mult || 1;
    if (sk.type === 'stun') {
      const extra = Math.floor(((mult - 1) * 100 + 1e-6) / 50);
      return Math.max(1, Math.min(2, (base || 1) + extra));
    }
    if (sk.type === 'steal') return stealAmountForLevel(card.level);
    const scale = ['aoe', 'laser', 'firststrike', 'shield', 'heal', 'selfshield', 'snipe'];
    if (scale.indexOf(sk.type) >= 0) return Math.max(1, Math.round(base * mult));
    return base;
  }

  /** 可被敌方卡牌指定/命中的目标（存活且未隐身） */
  function aliveTargets(S, side) {
    return S.players[other(side)].board.filter(c => c.alive && !isStealthed(S, c));
  }

  /** 技能在当前战况下是否存在合法目标（不检查源石花费） */
  function skillTargetValid(S, side, card) {
    const sk = card && card.skill;
    if (!sk) return false;
    if (card.stun > 0 || isControlledNow(S, card)) return false;
    const enemies = aliveTargets(S, side);
    const allies = S.players[side].board.filter(c => c.alive);
    switch (sk.type) {
      case 'aoe':
      case 'snipe':
      case 'laser':
      case 'firststrike':
        return enemies.length > 0;
      case 'stun': return enemies.some(c => c.stun <= 0);
      case 'control': return enemies.some(c => !(c.controlledTurns > 0));
      case 'weaken': return enemies.some(c => c.atk > weakenFloor(c));
      case 'heal': return allies.some(c => c.hp < c.maxHp);
      default: return allies.length > 0;
    }
  }

  function canUseSkillNow(S, side, card) {
    if (!card || !card.alive || !card.skill || !card.skillCost) return { ok: false, reason: '该卡牌没有可使用的特殊技能' };
    if (card.stun > 0) return { ok: false, reason: '被禁锢，无法使用技能' };
    if (isControlledNow(S, card)) return { ok: false, reason: '被心灵控制，本次会攻击原队友' };
    if (!skillTargetValid(S, side, card)) {
      const sk = card.skill;
      if (sk.type === 'heal') return { ok: false, reason: '我方没有受伤卡牌' };
      if (sk.type === 'weaken') return { ok: false, reason: '敌方攻击力已降至下限' };
      if (sk.type === 'stun') return { ok: false, reason: '敌方没有可禁锢的卡牌' };
      if (sk.type === 'control') return { ok: false, reason: '敌方没有可控制的卡牌' };
      return { ok: false, reason: '没有可攻击的敌方卡牌' };
    }
    if (S.players[side].sources < card.skillCost) return { ok: false, reason: '源石不足' };
    return { ok: true, reason: '' };
  }

  function pickSingleTarget(S, side, focusUid) {
    const targets = aliveTargets(S, side);
    if (!targets.length) return null;
    if (focusUid) {
      const f = targets.find(c => c.uid === focusUid);
      if (f) return f;
    }
    return targets[0];
  }

  /* ============================================================
   * 抽牌 / 回合 / 部署
   * ============================================================ */
  function pushLog(S, text) {
    if (!S) return;
    S.log.push(String(text));
    if (S.log.length > 24) S.log.shift();
  }

  function drawCards(S, side, count) {
    const p = S.players[side];
    for (let i = 0; i < count; i++) {
      if (!p.deck.length) break;
      const idx = Math.floor(p.drawRng() * p.deck.length) % p.deck.length;
      const card = makeCardInstance(S, side, p.deck[idx]);
      if (p.hand.length >= RU.handMax) {
        pushLog(S, (side === S.localSide ? '我方' : '对手') + '手牌已满，抽到的「' + card.name + '」被弃置');
      } else {
        p.hand.push(card);
      }
    }
  }

  function computeSources(S, side) {
    const p = S.players[side];
    const base = Math.min(RU.maxBaseSources, 1 + S.round);
    const bonus = p.sourceBonus || 0;
    const penalty = p.sourcePenalty || 0;
    p.baseMax = base;
    p.poolMax = Math.max(0, Math.min(RU.sourceCap, base + bonus - penalty));
    p.sources = p.poolMax;
    p.sourceBonus = 0;
    p.sourcePenalty = 0;
  }

  function beginRound(S) {
    if (!isActive(S)) return;
    S.round += 1;
    const drawCount = S.round === 1 ? 4 : 2;
    ['A', 'B'].forEach(side => {
      const p = S.players[side];
      drawCards(S, side, drawCount);
      computeSources(S, side);
      p.board.forEach(c => {
        if (c.stealthRound && S.round > c.stealthRound) c.stealthRound = 0;
      });
    });
    S.phase = 'deploy';
    S.deployTurn = S.firstPlayer;
    S.plans = { A: null, B: null };
    S.draft = null;
    S.localSubmitted = false;
    S.aiDeploying = false;
    S.netQueue = (S.netQueue || []).filter(m => m.round >= S.round);
    if (S.log.length) pushLog(S, '— 第 ' + S.round + ' 回合 —');
    pushLog(S, '第 ' + S.round + ' 回合：双方各抽 ' + drawCount + ' 张牌，基础源石 ' + Math.min(RU.maxBaseSources, 1 + S.round) + '；' + (S.firstPlayer === S.localSide ? '我方' : '对手') + '先手部署');
    showBanner(S, '第 ' + S.round + ' 回合');
    Audio.play('round');
    render(S);
    flushNetQueue(S);
    maybeRunAI(S);
  }

  function chooseAIDeployCard(S) {
    const p = S.players.B;
    const playable = p.hand.filter(c => c.deployCost <= p.sources && p.board.length < RU.boardMax);
    if (!playable.length) return null;
    playable.sort(function (a, b) {
      return (b.deployCost - a.deployCost) || (b.atk + b.maxHp * 0.25) - (a.atk + a.maxHp * 0.25) || (a.charId < b.charId ? -1 : 1);
    });
    return playable[0];
  }

  function maybeRunAI(S) {
    if (!S || S.isFriend || !isActive(S) || S.phase !== 'deploy' || S.deployTurn !== 'B') return;
    if (S.aiDeploying) return;
    S.aiDeploying = true;
    (async function () {
      await wait(S, 420);
      while (isActive(S) && S.phase === 'deploy' && S.deployTurn === 'B') {
        const card = chooseAIDeployCard(S);
        if (!card) break;
        if (playCardInternal(S, 'B', card.uid)) {
          Audio.play('select');
          render(S);
          await wait(S, 360);
        } else break;
      }
      if (!isActive(S) || S.phase !== 'deploy' || S.deployTurn !== 'B') { S.aiDeploying = false; return; }
      S.aiDeploying = false;
      endDeploySide(S, 'B');
    })();
  }

  function playCardInternal(S, side, uid) {
    if (!S || S.phase !== 'deploy' || S.deployTurn !== side) return false;
    const p = S.players[side];
    const idx = p.hand.findIndex(c => c.uid === uid);
    if (idx < 0) return false;
    const card = p.hand[idx];
    if (p.board.length >= RU.boardMax) return false;
    if (p.sources < card.deployCost) return false;
    p.hand.splice(idx, 1);
    p.sources -= card.deployCost;
    card.enteredRound = S.round;
    p.board.push(card);
    p.stats.cardsPlayed += 1;
    pushLog(S, labelOf(S, side) + '部署「' + card.name + '」（' + card.deployCost + ' 源石，剩余 ' + p.sources + '）');
    return true;
  }

  function endDeploySide(S, side) {
    if (!isActive(S) || S.phase !== 'deploy' || S.deployTurn !== side) return false;
    if (side === S.firstPlayer) {
      S.deployTurn = other(side);
      pushLog(S, labelOf(S, side) + '结束部署');
      render(S);
      maybeRunAI(S);
      return true;
    }
    S.deployTurn = null;
    pushLog(S, labelOf(S, side) + '结束部署');
    enterAttackPhase(S);
    return true;
  }

  /* ============================================================
   * 攻击调整阶段：计划 / 校验 / 计时
   * ============================================================ */
  function defaultPlan(S, side) {
    return { order: S.players[side].board.map(c => c.uid), skills: [], focus: null, pins: [] };
  }

  function sanitizePlan(S, side, raw) {
    const p = S.players[side];
    const aliveUids = p.board.filter(c => c.alive).map(c => c.uid);
    const order = [];
    const rawOrder = raw && Array.isArray(raw.order) ? raw.order : [];
    rawOrder.forEach(function (uid) {
      if (aliveUids.indexOf(uid) >= 0 && order.indexOf(uid) < 0) order.push(uid);
    });
    aliveUids.forEach(function (uid) { if (order.indexOf(uid) < 0) order.push(uid); });
    const rawSkills = raw && Array.isArray(raw.skills) ? raw.skills : [];
    const skills = [];
    let budget = p.sources;
    order.forEach(function (uid) {
      if (rawSkills.indexOf(uid) < 0 || skills.indexOf(uid) >= 0) return;
      const card = p.board.find(c => c.uid === uid);
      if (!card || !card.skill || !card.skillCost) return;
      if (!skillTargetValid(S, side, card)) return;
      if (card.skillCost > budget) return;
      skills.push(uid);
      budget -= card.skillCost;
    });
    let focus = null;
    const enemyTargets = aliveTargets(S, side).map(c => c.uid);
    if (raw && raw.focus && enemyTargets.indexOf(raw.focus) >= 0) focus = raw.focus;
    return { order: order, skills: skills, focus: focus };
  }

  function selectedSkillCost(S, side, skills) {
    let sum = 0;
    const p = S.players[side];
    (skills || []).forEach(function (uid) {
      const card = p.board.find(c => c.uid === uid);
      if (card) sum += card.skillCost || 0;
    });
    return sum;
  }

  function buildAIPlan(S, side) {
    const p = S.players[side];
    const enemies = aliveTargets(S, side);
    let focus = null;
    if (enemies.length) {
      focus = enemies.slice().sort((a, b) => (a.hp - b.hp) || (a.atk - b.atk))[0].uid;
    }
    const priority = {
      nextsource: 0, steal: 1, atkup: 2, shield: 3, heal: 4, selfshield: 5, stealth: 6,
      control: 7, stun: 8, weaken: 9, firststrike: 10, snipe: 11, aoe: 12, laser: 13
    };
    let budget = p.sources;
    const selected = [];
    const candidates = p.board.filter(c => c.alive && c.skill).slice().sort(function (a, b) {
      const pa = priority[a.skill.type] == null ? 20 : priority[a.skill.type];
      const pb = priority[b.skill.type] == null ? 20 : priority[b.skill.type];
      return pa - pb || b.skillCost - a.skillCost || b.atk - a.atk;
    });
    candidates.forEach(function (card) {
      if (!skillTargetValid(S, side, card)) return;
      if (card.skillCost > budget) return;
      selected.push(card.uid);
      budget -= card.skillCost;
    });
    const order = [];
    const used = new Set();
    candidates.forEach(function (card) {
      if (selected.indexOf(card.uid) >= 0) { order.push(card.uid); used.add(card.uid); }
    });
    p.board.filter(c => c.alive && !used.has(c.uid)).sort(function (a, b) {
      return (b.atk - a.atk) || (a.uid < b.uid ? -1 : 1);
    }).forEach(c => order.push(c.uid));
    return { order: order, skills: selected, focus: focus };
  }

  function enterAttackPhase(S) {
    if (!isActive(S)) return;
    S.phase = 'attack';
    S.deployTurn = null;
    S.plans = { A: null, B: null };
    S.localSubmitted = false;
    S.attackLeft = RU.attackSeconds;
    S.attackDeadline = Date.now() + RU.attackSeconds * 1000;
    S.draft = defaultPlan(S, S.localSide);
    if (!S.isFriend) {
      S.plans.B = sanitizePlan(S, 'B', buildAIPlan(S, 'B'));
    }
    pushLog(S, '进入攻击调整阶段：选择卡牌是否使用特殊技能与出手顺序（' + RU.attackSeconds + ' 秒）');
    showBanner(S, '攻击调整阶段');
    Audio.play('tick');
    startAttackTimer(S);
    render(S);
    flushNetQueue(S);
  }

  function clearAttackTimer(S) {
    if (S && S.attackInterval) {
      clearInterval(S.attackInterval);
      S.attackInterval = null;
    }
  }

  function startAttackTimer(S) {
    clearAttackTimer(S);
    S.attackInterval = setInterval(function () {
      if (!isActive(S) || S.phase !== 'attack' || S.localSubmitted) {
        clearAttackTimer(S);
        return;
      }
      const left = Math.max(0, Math.ceil((S.attackDeadline - Date.now()) / 1000));
      if (left !== S.attackLeft) {
        S.attackLeft = left;
        renderTimer(S);
      }
      if (left <= 0) {
        autoSubmitLocal(S);
      }
    }, 200);
  }

  function autoSubmitLocal(S) {
    if (!isActive(S) || S.phase !== 'attack' || S.localSubmitted) return;
    const p = S.players[S.localSide];
    const plan = sanitizePlan(S, S.localSide, { order: p.board.map(c => c.uid), skills: [], focus: null });
    submitLocalPlan(S, plan, true);
  }

  function submitLocalPlan(S, rawPlan, auto) {
    if (!isActive(S) || S.phase !== 'attack' || S.localSubmitted) return;
    const plan = sanitizePlan(S, S.localSide, rawPlan || S.draft);
    S.draft = plan;
    S.localSubmitted = true;
    S.plans[S.localSide] = plan;
    clearAttackTimer(S);
    pushLog(S, auto ? '攻击调整超时，自动提交普通攻击指令' : '已提交攻击指令');
    if (S.isFriend && typeof S.opts.onNetworkPlan === 'function') {
      try {
        S.opts.onNetworkPlan({
          round: S.round, side: S.localSide,
          order: plan.order.slice(), skills: plan.skills.slice(), focus: plan.focus, auto: !!auto
        });
      } catch (e) { /* noop */ }
    }
    Audio.play('click');
    render(S);
    maybeStartResolution(S);
  }

  function maybeStartResolution(S) {
    if (!isActive(S) || S.phase !== 'attack') return;
    if (!S.plans.A || !S.plans.B) return;
    clearAttackTimer(S);
    S.phase = 'resolving';
    S.attackLeft = 0;
    ['A', 'B'].forEach(function (side) {
      const p = S.players[side];
      const plan = S.plans[side];
      let sum = 0;
      plan.skills.forEach(function (uid) {
        const card = p.board.find(c => c.uid === uid);
        if (card) sum += card.skillCost || 0;
      });
      p.sources = Math.max(0, p.sources - sum);
    });
    S.draft = null;
    render(S);
    runResolution(S);
  }

  /* ============================================================
   * 结算
   * ============================================================ */
  function removeCardFromBoard(S, card) {
    const p = S.players[card.owner];
    const idx = p.board.indexOf(card);
    if (idx >= 0) p.board.splice(idx, 1);
    p.stats.cardsLost += 1;
  }

  function applyDamageToCard(S, target, amount, sourceSide) {
    if (!target || !target.alive) return { absorbed: 0, hpLoss: 0, total: 0, killed: false };
    const amt = Math.max(0, Math.round(amount));
    const absorbed = Math.min(target.shield, amt);
    target.shield -= absorbed;
    const remain = amt - absorbed;
    const hpLoss = Math.min(target.hp, remain);
    target.hp = Math.max(0, target.hp - hpLoss);
    const total = absorbed + hpLoss;
    const sp = S.players[sourceSide];
    if (sp) {
      sp.stats.damage += total;
      if (target.hp <= 0) sp.stats.kills = (sp.stats.kills || 0) + 1;
    }
    let killed = false;
    if (target.hp <= 0) {
      killed = true;
      target.hp = 0;
      target.alive = false;
      target.shield = 0;
      target.stun = 0;
      removeCardFromBoard(S, target);
    }
    return { absorbed: absorbed, hpLoss: hpLoss, total: total, killed: killed };
  }

  function damagePlayer(S, targetSide, amount, sourceSide) {
    const tp = S.players[targetSide];
    const amt = Math.max(0, Math.round(amount));
    tp.hp = Math.max(0, tp.hp - amt);
    const sp = S.players[sourceSide];
    if (sp) {
      sp.stats.damage += amt;
      sp.stats.playerDamage += amt;
    }
    if (tp.hp <= 0 && !S.result) S.result = { winner: sourceSide, reason: 'hp' };
    return amt;
  }

  function pulseCard(S, uid, cls) {
    if (!els) return;
    const el = els.root.querySelector('.cb-card[data-cb-board="' + uid + '"]');
    if (el) {
      el.classList.add(cls || 'hit');
      setTimeout(function () { try { el.classList.remove(cls || 'hit'); } catch (e) { /* noop */ } }, 420);
    }
  }
  function pulsePlayer(S, side, cls) {
    if (!els) return;
    const el = els.root.querySelector('.cb-bar[data-cb-side="' + side + '"]');
    if (el) {
      el.classList.add(cls || 'hit');
      setTimeout(function () { try { el.classList.remove(cls || 'hit'); } catch (e) { /* noop */ } }, 460);
    }
  }

  /* ============================================================
   * 攻击 / 技能视觉特效（纯表现层，不影响规则与随机种子）
   * ============================================================ */
  function fxSpeed(S) { return Math.max(1, (S && S.speed) || 1); }

  function fxPointCard(uid) {
    if (!els || !els.root) return null;
    const el = els.root.querySelector('.cb-card[data-cb-board="' + uid + '"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  function fxPointBar(side) {
    if (!els || !els.root) return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    const el = els.root.querySelector('.cb-bar[data-cb-side="' + side + '"]');
    if (!el) return { x: window.innerWidth / 2, y: side === 'A' ? window.innerHeight * 0.78 : window.innerHeight * 0.22 };
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  function fxMake(cls, x, y, style) {
    if (!els || !els.vfx) return null;
    const el = document.createElement('div');
    el.className = 'cb-fx ' + cls;
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    if (style) {
      Object.keys(style).forEach(function (k) {
        if (k.indexOf('--') === 0) el.style.setProperty(k, style[k]);
        else el.style[k] = style[k];
      });
    }
    els.vfx.appendChild(el);
    return el;
  }

  function fxRemoveLater(el, ms) {
    setTimeout(function () {
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }, Math.max(80, ms) + 140);
  }

  function fxFlash(S, color, peak, duration) {
    if (!els || !els.flash) return;
    try {
      els.flash.getAnimations().forEach(function (a) { a.cancel(); });
      els.flash.style.background = color;
      const dur = Math.max(90, (duration || 340) / fxSpeed(S));
      els.flash.animate([
        { opacity: 0 },
        { opacity: peak == null ? 0.3 : peak, offset: 0.18 },
        { opacity: 0 }
      ], { duration: dur, easing: 'ease-out' });
    } catch (e) { /* noop */ }
  }

  function fxShake(S) {
    if (!els || !els.root) return;
    const main = els.root.querySelector('.cb-main');
    if (!main) return;
    try {
      main.classList.remove('cb-shaking');
      void main.offsetWidth;
      main.classList.add('cb-shaking');
      setTimeout(function () { try { main.classList.remove('cb-shaking'); } catch (e) { /* noop */ } }, 390);
    } catch (e) { /* noop */ }
  }

  function fxRing(S, pt, color, size) {
    if (!pt) return;
    const el = fxMake('cb-fx-ring', pt.x, pt.y, { '--fxc': color || '#ffe08a', width: (size || 54) + 'px', height: (size || 54) + 'px' });
    if (!el) return;
    const dur = Math.max(130, 470 / fxSpeed(S));
    try {
      el.animate([
        { opacity: 1, transform: 'translate(-50%,-50%) scale(.32)' },
        { opacity: .8, offset: .55, transform: 'translate(-50%,-50%) scale(1.5)' },
        { opacity: 0, transform: 'translate(-50%,-50%) scale(2.05)' }
      ], { duration: dur, easing: 'cubic-bezier(.2,.7,.3,1)' });
    } catch (e) { /* noop */ }
    fxRemoveLater(el, dur);
  }

  function fxFloat(S, pt, text, color, opts) {
    if (!pt) return;
    opts = opts || {};
    const size = opts.size || 26;
    const el = fxMake('cb-fx-float' + (opts.cls ? ' ' + opts.cls : ''), pt.x + (opts.dx || 0), pt.y + (opts.dy == null ? -18 : opts.dy), {
      color: color || '#fff',
      fontSize: size + 'px'
    });
    if (!el) return;
    el.textContent = text;
    const dur = Math.max(180, (opts.duration || 840) / fxSpeed(S));
    try {
      el.animate([
        { opacity: 0, transform: 'translate(-50%,-50%) scale(.65)' },
        { opacity: 1, offset: .16, transform: 'translate(-50%,-50%) translateY(-24px) scale(1.18)' },
        { opacity: 1, offset: .62, transform: 'translate(-50%,-50%) translateY(-38px) scale(1)' },
        { opacity: 0, transform: 'translate(-50%,-50%) translateY(-64px) scale(.95)' }
      ], { duration: dur, easing: 'cubic-bezier(.2,.8,.25,1)' });
    } catch (e) { /* noop */ }
    fxRemoveLater(el, dur);
  }

  function fxProjectile(S, from, to, color) {
    if (!from || !to) return 0;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dur = Math.max(70, 240 / fxSpeed(S));
    const el = fxMake('cb-fx-bolt', from.x, from.y, { '--fxc': color || '#ffd166' });
    if (el) {
      try {
        el.animate([
          { opacity: 0, transform: 'translate(-50%,-50%) translate(0px,0px) scale(.45)' },
          { opacity: 1, offset: .22, transform: 'translate(-50%,-50%) translate(' + (dx * .28) + 'px,' + (dy * .28) + 'px) scale(1.15)' },
          { opacity: 1, offset: .8, transform: 'translate(-50%,-50%) translate(' + (dx * .86) + 'px,' + (dy * .86) + 'px) scale(1.4)' },
          { opacity: 0, transform: 'translate(-50%,-50%) translate(' + dx + 'px,' + dy + 'px) scale(.8)' }
        ], { duration: dur, easing: 'ease-in' });
      } catch (e) { /* noop */ }
      fxRemoveLater(el, dur);
    }
    return dur;
  }

  function fxSlash(S, pt, color, angle) {
    if (!pt) return;
    const el = fxMake('cb-fx-slash', pt.x, pt.y, { '--fxc': color || '#ffe08a' });
    if (!el) return;
    const a = angle == null ? (-32 + Math.random() * 64) : angle;
    const dur = Math.max(130, 310 / fxSpeed(S));
    try {
      el.animate([
        { opacity: 0, transform: 'translate(-50%,-50%) rotate(' + (a - 18) + 'deg) scale(.3,.5)' },
        { opacity: 1, offset: .28, transform: 'translate(-50%,-50%) rotate(' + a + 'deg) scale(1.25,1.1)' },
        { opacity: 0, transform: 'translate(-50%,-50%) rotate(' + (a + 12) + 'deg) scale(1.5,.4)' }
      ], { duration: dur, easing: 'ease-out' });
    } catch (e) { /* noop */ }
    fxRemoveLater(el, dur);
  }

  function fxBeam(S, from, to, color) {
    if (!from || !to) return;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.max(24, Math.sqrt(dx * dx + dy * dy));
    const ang = Math.atan2(dy, dx) * 180 / Math.PI;
    const el = fxMake('cb-fx-beam', from.x, from.y, { '--fxc': color || '#ffd166', width: len + 'px' });
    if (!el) return;
    const dur = Math.max(140, 380 / fxSpeed(S));
    try {
      el.animate([
        { opacity: 0, transform: 'translate(0,-50%) rotate(' + ang + 'deg) scaleX(.05)' },
        { opacity: 1, offset: .22, transform: 'translate(0,-50%) rotate(' + ang + 'deg) scaleX(1)' },
        { opacity: .85, offset: .6, transform: 'translate(0,-50%) rotate(' + ang + 'deg) scaleX(1) scaleY(1)' },
        { opacity: 0, transform: 'translate(0,-50%) rotate(' + ang + 'deg) scaleX(1) scaleY(.3)' }
      ], { duration: dur, easing: 'ease-out' });
    } catch (e) { /* noop */ }
    fxRemoveLater(el, dur);
  }

  function fxAura(S, pt, color, size) {
    if (!pt) return;
    const sz = size || 150;
    const el = fxMake('cb-fx-aura', pt.x, pt.y, { '--fxc': color || '#ffd166', width: sz + 'px', height: sz + 'px' });
    if (!el) return;
    const dur = Math.max(160, 520 / fxSpeed(S));
    try {
      el.animate([
        { opacity: 0, transform: 'translate(-50%,-50%) scale(.25)' },
        { opacity: .9, offset: .3, transform: 'translate(-50%,-50%) scale(.85)' },
        { opacity: 0, transform: 'translate(-50%,-50%) scale(1.35)' }
      ], { duration: dur, easing: 'ease-out' });
    } catch (e) { /* noop */ }
    fxRemoveLater(el, dur);
  }

  function fxImpact(S, pt, color, big) {
    if (!pt) return;
    fxRing(S, pt, color, big ? 74 : 48);
    fxSlash(S, pt, color);
    if (big) fxAura(S, pt, color, 120);
  }

  function fxLunge(S, uid, from, to) {
    if (!from || !to || !els || !els.root) return;
    const el = els.root.querySelector('.cb-card[data-cb-board="' + uid + '"]');
    if (!el) return;
    const dx = (to.x - from.x) * 0.16;
    const dy = (to.y - from.y) * 0.16;
    const dur = Math.max(80, 220 / fxSpeed(S));
    try {
      el.animate([
        { transform: 'translate(0,0)' },
        { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(1.05)', offset: .45 },
        { transform: 'translate(0,0)' }
      ], { duration: dur, easing: 'ease-out' });
    } catch (e) { /* noop */ }
  }

  function performNormalAttack(S, side, card, plan) {
    return (async function () {
      if (!isActive(S)) return;
      const enemySide = other(side);
      const ep = S.players[enemySide];
      const myLabel = labelOf(S, side);
      const from = fxPointCard(card.uid) || fxPointBar(side);
      const accent = card.c2 || '#ffd166';
      // 敌方场上无牌：普通攻击才能打玩家
      if (ep.board.length === 0) {
        const to = fxPointBar(enemySide);
        fxLunge(S, card.uid, from, to);
        const fly = fxProjectile(S, from, to, accent);
        await wait(S, fly * 0.68);
        if (!isActive(S)) return;
        const dmg = damagePlayer(S, enemySide, card.atk, side);
        pushLog(S, myLabel + '「' + card.name + '」直接攻击' + (enemySide === S.localSide ? '我方' : '对手') + '玩家，造成 ' + dmg + ' 点伤害（剩余生命 ' + ep.hp + '）');
        Audio.play('heavy');
        render(S);
        fxFlash(S, '#ff7386', 0.3, 380);
        fxShake(S);
        fxImpact(S, to, '#ff8a9a', true);
        fxFloat(S, to, '-' + dmg, '#ffd4da', { size: 38, dy: 4, duration: 980 });
        pulsePlayer(S, enemySide, 'hit');
        await wait(S, 560);
        return;
      }
      const targets = aliveTargets(S, side);
      if (!targets.length) {
        pushLog(S, myLabel + '「' + card.name + '」没有可攻击的敌方卡牌（均处于隐身），攻击落空');
        Audio.play('deselect');
        fxFloat(S, from, '落空', '#c9c4e4', { size: 20, dy: -4 });
        render(S);
        await wait(S, 320);
        return;
      }
      let target = null;
      if (plan && plan.focus) target = targets.find(c => c.uid === plan.focus) || null;
      if (!target) target = targets[0];
      const tName = target.name;
      const to = fxPointCard(target.uid) || fxPointBar(enemySide);
      fxLunge(S, card.uid, from, to);
      const fly = fxProjectile(S, from, to, accent);
      await wait(S, fly * 0.68);
      if (!isActive(S)) return;
      const res = applyDamageToCard(S, target, card.atk, side);
      pushLog(S, myLabel + '「' + card.name + '」攻击「' + tName + '」，造成 ' + res.total + ' 点伤害' + (res.killed ? '并击破！' : '（剩余生命 ' + target.hp + '）'));
      Audio.play('hit');
      render(S);
      fxImpact(S, to, accent, !!res.killed);
      fxFloat(S, to, '-' + res.total, '#ffd7de', { size: res.killed ? 34 : 27, duration: 900 });
      if (res.absorbed > 0) fxFloat(S, to, '护盾 -' + res.absorbed, '#a8ecff', { size: 18, dx: 34, dy: 14, duration: 820 });
      if (res.killed) {
        Audio.play('death');
        fxShake(S);
        fxFlash(S, '#ffd8de', 0.16, 260);
        await wait(S, 540);
      } else {
        pulseCard(S, target.uid, 'hit');
        await wait(S, 440);
      }
    })();
  }

  function performSkill(S, side, card, token) {
    return (async function () {
      if (!isActive(S)) return;
      const p = S.players[side];
      const enemySide = other(side);
      const ep = S.players[enemySide];
      const sk = card.skill;
      if (!sk) return;
      const val = skillValue(card, sk);
      const myLabel = labelOf(S, side);
      const focus = S.plans[side] ? S.plans[side].focus : null;
      const head = myLabel + '「' + card.name + '」使用「' + sk.name + '」';
      const from = fxPointCard(card.uid) || fxPointBar(side);
      const accent = card.c2 || '#ffd166';
      const ownBar = fxPointBar(side);
      const enemyBar = fxPointBar(enemySide);
      let pulseUids = [];

      if (sk.type === 'aoe') {
        const targets = aliveTargets(S, side).slice();
        if (!targets.length) {
          pushLog(S, head + '，但没有可命中的敌方卡牌，技能落空');
          fxFloat(S, from, '落空', '#c9c4e4', { size: 20, dy: -4 });
        } else {
          const pts = targets.map(function (t) { return { uid: t.uid, name: t.name, pt: fxPointCard(t.uid) || enemyBar }; });
          fxFlash(S, accent, 0.24, 420);
          fxAura(S, enemyBar, accent, 280);
          fxShake(S);
          pts.forEach(function (p0) { fxProjectile(S, from, p0.pt, accent); });
          let killedNames = [];
          targets.forEach(function (t) {
            const r = applyDamageToCard(S, t, val, side);
            pulseUids.push(t.uid);
            if (r.killed) killedNames.push(t.name);
          });
          pts.forEach(function (p0) {
            fxImpact(S, p0.pt, accent, true);
            fxFloat(S, p0.pt, '-' + val, '#ffd7de', { size: 28, duration: 900 });
          });
          pushLog(S, head + '：对敌方全部卡牌造成 ' + val + ' 点伤害' + (killedNames.length ? '，击破 ' + killedNames.join('、') : ''));
          Audio.play('heavy');
        }
      } else if (sk.type === 'snipe' || sk.type === 'firststrike') {
        const t = pickSingleTarget(S, side, focus);
        if (!t) {
          pushLog(S, head + '，但目标已不存在，技能落空');
          fxFloat(S, from, '落空', '#c9c4e4', { size: 20, dy: -4 });
        } else {
          const tp = fxPointCard(t.uid) || enemyBar;
          fxLunge(S, card.uid, from, tp);
          fxBeam(S, from, tp, accent);
          fxFlash(S, accent, 0.22, 340);
          const r = applyDamageToCard(S, t, val, side);
          pulseUids.push(t.uid);
          pushLog(S, head + '：对「' + t.name + '」造成 ' + r.total + ' 点伤害' + (r.killed ? '并击破！' : '（剩余生命 ' + t.hp + '）'));
          fxImpact(S, tp, accent, true);
          fxFloat(S, tp, '-' + r.total, '#ffd7de', { size: r.killed ? 36 : 30, duration: 940 });
          if (r.absorbed > 0) fxFloat(S, tp, '护盾 -' + r.absorbed, '#a8ecff', { size: 18, dx: 34, dy: 14, duration: 820 });
          if (r.killed) { fxShake(S); Audio.play('death'); }
          Audio.play(sk.type === 'firststrike' ? 'slash' : 'heavy');
          if (r.killed) await wait(S, 160);
        }
      } else if (sk.type === 'stun') {
        const pool = aliveTargets(S, side).filter(c => c.stun <= 0);
        if (!pool.length) {
          pushLog(S, head + '，但没有可禁锢的敌方卡牌，技能落空');
          fxFloat(S, from, '落空', '#c9c4e4', { size: 20, dy: -4 });
        } else {
          const t = rngPick(S, pool);
          const turns = val;
          const tp = fxPointCard(t.uid) || enemyBar;
          fxBeam(S, from, tp, '#ffd36e');
          fxRing(S, tp, '#ffd36e', 96);
          fxAura(S, tp, '#ffd36e', 150);
          fxFloat(S, tp, '禁锢 ' + turns + ' 回合', '#ffe6a6', { size: 25, duration: 980 });
          t.stun = Math.max(t.stun, turns);
          pulseUids.push(t.uid);
          pushLog(S, head + '：随机禁锢「' + t.name + '」' + turns + ' 回合');
          Audio.play('stun');
        }
      } else if (sk.type === 'control') {
        const pool = aliveTargets(S, side).filter(c => !(c.controlledTurns > 0));
        if (!pool.length) {
          pushLog(S, head + '，但没有可控制的敌方卡牌，技能落空');
          fxFloat(S, from, '落空', '#c9c4e4', { size: 20, dy: -4 });
        } else {
          const t = rngPick(S, pool);
          const tp = fxPointCard(t.uid) || enemyBar;
          fxBeam(S, from, tp, '#b07bff');
          fxRing(S, tp, '#b07bff', 92);
          fxAura(S, tp, '#9b7bff', 165);
          fxFloat(S, tp, '心灵控制', '#e0cfff', { size: 27, duration: 980 });
          t.controlledTurns = 1;
          t.controlledSide = side;
          t.controlledFromRound = S.round + 1;
          pulseUids.push(t.uid);
          pushLog(S, head + '：控制「' + t.name + '」，下回合其行动将攻击原队友');
          Audio.play('charge');
        }
      } else if (sk.type === 'shield') {
        const pts = p.board.map(function (c) { return { uid: c.uid, pt: fxPointCard(c.uid) || ownBar }; });
        fxFlash(S, '#ffbfdc', 0.22, 360);
        fxAura(S, ownBar, '#ff9ac8', 300);
        p.board.forEach(function (c) { c.shield += val; pulseUids.push(c.uid); });
        pts.forEach(function (p0) {
          fxRing(S, p0.pt, '#ff9ac8', 64);
          fxFloat(S, p0.pt, '护盾 +' + val, '#bfefff', { size: 21, dy: -4, duration: 900 });
        });
        pushLog(S, head + '：我方全部卡牌获得 ' + val + ' 点护盾');
        Audio.play('shield');
      } else if (sk.type === 'heal') {
        const wounded = p.board.filter(c => c.alive && c.hp < c.maxHp);
        if (!wounded.length) {
          pushLog(S, head + '，但我方没有受伤卡牌，技能落空');
          fxFloat(S, from, '落空', '#c9c4e4', { size: 20, dy: -4 });
        } else {
          wounded.sort(function (a, b) { return (a.hp / a.maxHp) - (b.hp / b.maxHp) || a.hp - b.hp; });
          const t = wounded[0];
          const tp = fxPointCard(t.uid) || ownBar;
          const healed = Math.min(val, t.maxHp - t.hp);
          t.hp += healed;
          pulseUids.push(t.uid);
          fxRing(S, tp, '#8ff0c4', 82);
          fxAura(S, tp, '#8ff0c4', 150);
          fxFloat(S, tp, '+' + healed, '#9dffc9', { size: 34, duration: 960 });
          fxFloat(S, tp, '扶持', '#d7ffee', { size: 18, dy: 16, duration: 780 });
          pushLog(S, head + '：治疗「' + t.name + '」' + healed + ' 点生命（' + t.hp + ' / ' + t.maxHp + '）');
          Audio.play('shield');
        }
      } else if (sk.type === 'weaken') {
        const pool = aliveTargets(S, side).filter(c => c.atk > weakenFloor(c));
        if (!pool.length) {
          pushLog(S, head + '，但敌方攻击力均已降至下限，技能落空');
          fxFloat(S, from, '落空', '#c9c4e4', { size: 20, dy: -4 });
        } else {
          const t = rngPick(S, pool);
          const tp = fxPointCard(t.uid) || enemyBar;
          fxBeam(S, from, tp, '#ff8fb1');
          const floor = weakenFloor(t);
          const down = Math.min(val, t.atk - floor);
          t.atk = Math.max(floor, t.atk - down);
          pulseUids.push(t.uid);
          fxImpact(S, tp, '#ff8fb1', false);
          fxFloat(S, tp, '攻 -' + down, '#ffc2d2', { size: 28, duration: 940 });
          pushLog(S, head + '：随机削弱「' + t.name + '」，攻击力 -' + down + '（当前 ' + t.atk + '）');
          Audio.play('charge');
        }
      } else if (sk.type === 'atkup') {
        const pts = p.board.map(function (c) { return { uid: c.uid, pt: fxPointCard(c.uid) || ownBar }; });
        fxFlash(S, '#9dffd0', 0.2, 360);
        fxAura(S, ownBar, '#8ff0c4', 300);
        p.board.forEach(function (c) { c.atk += val; pulseUids.push(c.uid); });
        pts.forEach(function (p0) {
          fxRing(S, p0.pt, '#8ff0c4', 62);
          fxFloat(S, p0.pt, '攻 +' + val, '#b9ffd9', { size: 22, dy: -4, duration: 900 });
        });
        pushLog(S, head + '：我方全部卡牌攻击力 +' + val);
        Audio.play('charge');
      } else if (sk.type === 'selfshield') {
        card.shield += val;
        pulseUids.push(card.uid);
        fxRing(S, from, '#8fe3ff', 78);
        fxAura(S, from, '#8fe3ff', 150);
        fxFloat(S, from, '护盾 +' + val, '#bfefff', { size: 27, duration: 940 });
        pushLog(S, head + '：自身获得 ' + val + ' 点护盾');
        Audio.play('shield');
      } else if (sk.type === 'stealth') {
        card.stealthRound = S.round + 1;
        pulseUids.push(card.uid);
        fxAura(S, from, '#8ff0c4', 160);
        fxRing(S, from, '#8ff0c4', 88);
        fxFloat(S, from, '隐身', '#b8fff0', { size: 29, duration: 960 });
        pushLog(S, head + '：进入隐身，下回合敌方无法锁定或命中它');
        Audio.play('whoosh');
      } else if (sk.type === 'steal') {
        p.sourceBonus = (p.sourceBonus || 0) + val;
        ep.sourcePenalty = (ep.sourcePenalty || 0) + val;
        pulseUids.push(card.uid);
        for (let i = 0; i < Math.min(4, Math.max(1, val)); i++) fxProjectile(S, enemyBar, ownBar, '#ffd36e');
        fxAura(S, ownBar, '#ffd36e', 130);
        fxFloat(S, ownBar, '下回合 +' + val, '#ffe6a6', { size: 21, dy: -8, duration: 980 });
        fxFloat(S, enemyBar, '下回合 -' + val, '#ffb8c4', { size: 21, dy: 10, duration: 980 });
        pushLog(S, head + '：偷取 ' + val + ' 颗源石（我方下回合源石 +' + val + '，敌方下回合 -' + val + '）');
        Audio.play('crystal');
      } else if (sk.type === 'nextsource') {
        p.sourceBonus = (p.sourceBonus || 0) + val;
        pulseUids.push(card.uid);
        fxProjectile(S, from, ownBar, '#7fe9ff');
        fxAura(S, ownBar, '#7fe9ff', 120);
        fxFloat(S, ownBar, '下回合 +' + val, '#c7f8ff', { size: 21, dy: -8, duration: 960 });
        pushLog(S, head + '：下回合我方源石 +' + val);
        Audio.play('crystal');
      } else {
        pushLog(S, head);
      }

      render(S);
      pulseUids.forEach(function (uid) { pulseCard(S, uid, 'skill-hit'); });
      await wait(S, sk.type === 'firststrike' ? 480 : 660);
    })();
  }

  function performControlledAction(S, side, card, enemySide) {
    return (async function () {
      if (!isActive(S)) return;
      const p = S.players[side];
      const ctrlSide = card.controlledSide || enemySide;
      const label = labelOf(S, side);
      pushLog(S, label + '「' + card.name + '」处于心灵控制，攻击原队友！');
      const from = fxPointCard(card.uid) || fxPointBar(side);
      const targets = p.board.filter(c => c.alive && c.uid !== card.uid);
      fxRing(S, from, '#b07bff', 92);
      fxAura(S, from, '#9b7bff', 150);
      fxFloat(S, from, '心灵控制', '#e0cfff', { size: 24, dy: -4 });
      if (targets.length) {
        const t = targets[0];
        const tName = t.name;
        const to = fxPointCard(t.uid) || fxPointBar(side);
        fxLunge(S, card.uid, from, to);
        const fly = fxProjectile(S, from, to, '#b07bff');
        await wait(S, fly * 0.66);
        if (!isActive(S)) return;
        const res = applyDamageToCard(S, t, card.atk, ctrlSide);
        pushLog(S, '「' + card.name + '」攻击「' + tName + '」，造成 ' + res.total + ' 点伤害' + (res.killed ? '并击破！' : ''));
        Audio.play('hit');
        render(S);
        fxImpact(S, to, '#b07bff', !!res.killed);
        fxFloat(S, to, '-' + res.total, '#ffd7de', { size: res.killed ? 32 : 26, duration: 900 });
        if (res.killed) { Audio.play('death'); fxShake(S); }
      } else {
        const to = fxPointBar(side);
        fxLunge(S, card.uid, from, to);
        const fly = fxProjectile(S, from, to, '#b07bff');
        await wait(S, fly * 0.66);
        if (!isActive(S)) return;
        const dmg = damagePlayer(S, side, card.atk, ctrlSide);
        pushLog(S, '「' + card.name + '」攻击原队伍玩家，造成 ' + dmg + ' 点伤害（剩余生命 ' + p.hp + '）');
        Audio.play('heavy');
        render(S);
        fxFlash(S, '#b07bff', 0.24, 360);
        fxShake(S);
        fxImpact(S, to, '#b07bff', true);
        fxFloat(S, to, '-' + dmg, '#ffd4da', { size: 34, dy: 4, duration: 960 });
        pulsePlayer(S, side, 'hit');
      }
      card.controlledTurns = 0;
      card.controlledSide = null;
      card.controlledFromRound = 0;
      await wait(S, 520);
    })();
  }

  async function performCardAction(S, side, uid) {
    if (!isActive(S)) return;
    const p = S.players[side];
    const enemySide = other(side);
    const card = p.board.find(c => c.uid === uid);
    if (!card || !card.alive) return;
    const plan = S.plans[side] || { order: [], skills: [], focus: null };
    // 禁锢：跳过本次行动
    if (card.stun > 0) {
      const stunPt = fxPointCard(card.uid) || fxPointBar(side);
      card.stun = Math.max(0, card.stun - 1);
      pushLog(S, labelOf(S, side) + '「' + card.name + '」被禁锢，跳过本次行动');
      Audio.play('tick');
      render(S);
      fxRing(S, stunPt, '#ffd36e', 76);
      fxFloat(S, stunPt, '禁锢 · 跳过', '#ffe6a6', { size: 22, duration: 840 });
      await wait(S, 340);
      return;
    }
    // 心灵控制：替控制方攻击原队友
    if (isControlledNow(S, card)) {
      await performControlledAction(S, side, card, enemySide);
      return;
    }
    // 特殊技能
    if (plan.skills.indexOf(uid) >= 0 && card.skill) {
      await performSkill(S, side, card, S.token);
      return;
    }
    // 普通攻击
    await performNormalAttack(S, side, card, plan);
  }

  async function runResolution(S) {
    if (!isActive(S)) return;
    const token = S.token;
    S.combatRng = makeRng(hashSeed(S.seed, 'combat-' + S.round));
    const firstSide = S.firstPlayer;
    const secondSide = other(firstSide);

    // 打卡（firststrike）作为全场最先行动
    const firstStrike = [];
    [firstSide, secondSide].forEach(function (side) {
      const p = S.players[side];
      const plan = S.plans[side];
      plan.order.forEach(function (uid) {
        const card = p.board.find(c => c.uid === uid);
        if (card && plan.skills.indexOf(uid) >= 0 && card.skill && card.skill.type === 'firststrike') {
          firstStrike.push({ side: side, uid: uid });
        }
      });
    });
    const fsKeys = new Set(firstStrike.map(a => a.side + ':' + a.uid));
    const normal = { A: [], B: [] };
    ['A', 'B'].forEach(function (side) {
      const p = S.players[side];
      const plan = S.plans[side];
      plan.order.forEach(function (uid) {
        const key = side + ':' + uid;
        if (!fsKeys.has(key)) normal[side].push({ side: side, uid: uid });
      });
    });
    // 先手方第 1 张 → 后手方第 1 张 → 先手方第 2 张 → 后手方第 2 张…
    const actions = firstStrike.slice();
    const maxLen = Math.max(normal.A.length, normal.B.length);
    for (let i = 0; i < maxLen; i++) {
      if (i < normal[firstSide].length) actions.push(normal[firstSide][i]);
      if (i < normal[secondSide].length) actions.push(normal[secondSide][i]);
    }

    for (let i = 0; i < actions.length; i++) {
      if (!isActive(S) || !isActive(S) || S.closed) return;
      if (S.result) break;
      await performCardAction(S, actions[i].side, actions[i].uid);
      if (!isActive(S) || token !== S.token) return;
    }
    if (!isActive(S) || token !== S.token) return;

    if (S.result) {
      const winner = S.result.winner;
      const reason = S.result.reason;
      await wait(S, 520);
      if (!isActive(S)) return;
      finishBattle(S, winner, reason);
      return;
    }
    if (S.round >= RU.maxRounds) {
      const hpA = S.players.A.hp;
      const hpB = S.players.B.hp;
      const winner = hpA > hpB ? 'A' : (hpB > hpA ? 'B' : S.firstPlayer);
      await wait(S, 420);
      if (!isActive(S)) return;
      finishBattle(S, winner, 'timeout');
      return;
    }
    await wait(S, 520);
    if (!isActive(S) || token !== S.token) return;
    beginRound(S);
  }

  /* ============================================================
   * 结果
   * ============================================================ */
  function finishBattle(S, winner) {
    if (!isActive(S) || S.resultOutcome) return;
    clearAttackTimer(S);
    S.phase = 'result';
    S.deployTurn = null;
    const localWin = winner === S.localSide;
    let outcome;
    if (S.isFriend) {
      outcome = {
        mode: 'friend', win: localWin, winnerSide: winner, rounds: S.round,
        playerHp: S.players[S.localSide].hp, enemyHp: S.players[other(S.localSide)].hp,
        crystals: Store.crystals(), reward: 0
      };
    } else {
      outcome = Store.recordBattle(S.mode, localWin, S.round);
      outcome.winnerSide = winner;
    }
    S.resultOutcome = outcome;
    if (typeof S.opts.onFinished === 'function') {
      try { S.opts.onFinished(outcome); } catch (e) { /* noop */ }
    }
    Audio.play(localWin ? 'win' : 'lose');
    pushLog(S, localWin ? '战斗胜利！' : '战斗失败…');
    render(S);
    renderResult(S, outcome);
  }

  function cardNameList(S, side) {
    return S.players[side].board.map(c => c.name).join('、') || '无';
  }

  function renderResult(S, outcome) {
    const localSide = S.localSide;
    const enemySide = other(localSide);
    const me = S.players[localSide];
    const opp = S.players[enemySide];
    const win = !!outcome.win;
    const modeName = S.isFriend ? '好友联机切磋' : (S.mode === 'ranked' ? '段位 AI 挑战' : '普通 AI 对决');
    let extra = '';
    if (S.isFriend) {
      extra = '<div class="cb-res-reward none"><span>好友切磋 · 无奖励结算</span><small>不发放星钻与抽卡次数，不计段位与战绩；返回房间后双方再次准备即可再来一局。</small></div>';
    } else {
      const reward = outcome.reward || 0;
      let rankInfo = '';
      if (S.mode === 'ranked' && outcome.rankAfter) {
        if (outcome.promoted) {
          rankInfo = '<div class="cb-res-rank">段位晋级：' + esc(outcome.rankBefore.rank.name) + ' → <b>' + esc(outcome.promoted.name) + '</b> · 晋级奖励 +' + outcome.promoBonus + ' 星钻（' + outcome.promoPullEquivalent + ' 抽）</div>';
        } else {
          const r = outcome.rankAfter;
          rankInfo = '<div class="cb-res-rank">当前段位：<b>' + esc(r.rank.name) + '</b> · ' + (r.isMax ? ('苍穹累计 ' + r.wins + ' 胜') : (r.wins + ' / ' + r.need + ' 胜，距下一段位还差 ' + r.remaining + ' 胜')) + '</div>';
        }
      }
      extra = '<div class="cb-res-reward ' + (win ? '' : 'none') + '"><span>' + (win ? ('星钻 +' + reward + '（' + (reward / D.RULES.CRYSTALS_PER_PULL) + ' 抽）') : '星钻 +0') + '</span><small>' + (win ? '奖励已存入账户' : (S.mode === 'ranked' ? '段位胜场不会扣除' : '失败无奖励，调整牌库再战')) + '</small></div>' + rankInfo;
    }
    const actions = S.isFriend
      ? '<button class="btn btn-primary btn-lg" type="button" data-cb-res="prep">返回房间 · 再来一局</button><button class="btn btn-ghost" type="button" data-cb-res="home">离开房间</button>'
      : '<button class="btn btn-primary btn-lg" type="button" data-cb-res="rematch">再战一场 · 新对手</button><button class="btn btn-secondary" type="button" data-cb-res="edit">调整牌库</button><button class="btn btn-ghost" type="button" data-cb-res="prep">返回准备</button>';
    els.result.className = 'cb-result ' + (win ? 'win' : 'lose');
    els.result.innerHTML =
      '<div class="cb-result-card ' + (win ? 'win' : 'lose') + '">' +
        '<div class="cb-res-kicker">' + (win ? 'VICTORY' : 'DEFEAT') + ' · ' + esc(modeName) + '</div>' +
        '<h2 class="cb-res-title">' + (win ? '胜利' : '败北') + '</h2>' +
        '<p class="cb-res-sub">' + esc(S.isFriend
          ? (win ? '你击败了好友「' + S.players[enemySide].name + '」' : '惜败于好友「' + S.players[enemySide].name + '」，调整策略再战')
          : (win ? '对手的防线已被突破，星界战场由你主宰' : '对手赢下了这一局，调整牌库与出手顺序再战')) + '</p>' +
        '<div class="cb-res-stats">' +
          '<div><span>回合数</span><b>' + S.round + '</b></div>' +
          '<div><span>我方生命</span><b>' + me.hp + ' / ' + me.maxHp + '</b></div>' +
          '<div><span>敌方生命</span><b>' + opp.hp + ' / ' + opp.maxHp + '</b></div>' +
          '<div><span>造成伤害</span><b>' + me.stats.damage + '</b></div>' +
          '<div><span>部署卡牌</span><b>' + me.stats.cardsPlayed + '</b></div>' +
          '<div><span>击破卡牌</span><b>' + (me.stats.kills || 0) + '</b></div>' +
        '</div>' +
        extra +
        '<div class="cb-res-actions">' + actions + '</div>' +
      '</div>';
    els.result.classList.remove('hidden');
    try {
      els.result.querySelector('.cb-result-card').animate([
        { opacity: 0, transform: 'translateY(20px) scale(.96)' },
        { opacity: 1, transform: 'translateY(0) scale(1)' }
      ], { duration: 380, easing: 'cubic-bezier(.2,.85,.3,1)' });
    } catch (e) { /* noop */ }
  }

  /* ============================================================
   * 界面
   * ============================================================ */
  function ensureUI() {
    if (bound) return;
    const $ = id => document.getElementById(id);
    els = {
      root: $('cardBattle'), topMode: $('cbModeTag'), round: $('cbRound'), phase: $('cbPhase'),
      timer: $('cbTimer'), timerNum: $('cbTimerNum'), speed: $('cbSpeed'), retreat: $('cbRetreat'),
      oppSide: $('cbOppSide'), oppBar: $('cbOppBar'), oppHand: $('cbOppHand'), oppBoard: $('cbOppBoard'),
      meSide: $('cbMeSide'), meBar: $('cbMeBar'), meHand: $('cbMeHand'), meBoard: $('cbMeBoard'), controls: $('cbControls'),
      banner: $('cbBanner'), log: $('cbLog'), wait: $('cbWait'), result: $('cbResult'),
      vfx: $('cbVfxLayer'), flash: $('cbFlash'),
      coin: $('cbCoin'), coin3d: $('cbCoin3d'), coinSub: $('cbCoinSub'), coinResult: $('cbCoinResult')
    };
    if (!els.root) return;
    els.root.addEventListener('click', onRootClick);
    els.root.addEventListener('contextmenu', onRootContext);
    bound = true;
  }

  function costPip(cost) {
    return '<span class="cb-cost"><svg><use href="#i-crystal"></use></svg>' + cost + '</span>';
  }

  function handCardHtml(S, card, side) {
    const mine = side === S.localSide;
    const c = D.getChar(card.charId);
    const activeDeploy = S.phase === 'deploy' && S.deployTurn === side && mine;
    const affordable = activeDeploy && S.players[side].sources >= card.deployCost && S.players[side].board.length < RU.boardMax;
    const cls = 'cb-hcard rarity-' + c.rarity + (card.maxed ? ' max-star' : '') + (affordable ? ' playable' : '') + (activeDeploy && !affordable ? ' unplayable' : '');
    const title = c.name + ' · ' + c.title + '｜部署 ' + card.deployCost + ' 源石｜HP ' + card.maxHp + ' / ATK ' + card.atk +
      '｜' + (card.skill ? ('技能「' + card.skill.name + '」' + card.skillCost + ' 源石：' + card.skill.desc) : '无特殊技能') + (card.level > 0 ? '｜强化 Lv.' + card.level : '');
    return '<button class="' + cls + '" type="button" data-cb-hand="' + card.uid + '"' + (affordable ? '' : ' disabled') + ' title="' + esc(title) + '">' +
      '<span class="cb-hcard-cost">' + iconCrystal() + card.deployCost + '</span>' +
      '<span class="cb-hcard-art" style="background-image:url(\'' + c.img + '\')"><i class="cb-rar">' + c.rarity + '</i>' + (card.level > 0 ? '<em class="cb-lv">Lv.' + card.level + '</em>' : '') + '</span>' +
      '<span class="cb-hcard-body"><b>' + esc(c.name) + '</b><small>ATK ' + card.atk + ' · HP ' + card.maxHp + '</small>' +
      '<em>' + (card.skill ? esc(card.skill.name) + ' · ' + card.skillCost + ' 源石' : '无技能 · 普攻') + '</em></span>' +
      '</button>';
  }

  function iconCrystal() { return '<svg><use href="#i-crystal"></use></svg>'; }

  function boardCardHtml(S, card, side) {
    const mine = side === S.localSide;
    const c = D.getChar(card.charId);
    const phaseAttack = S.phase === 'attack' && mine && !S.localSubmitted && S.draft;
    const inOrderIdx = phaseAttack ? S.draft.order.indexOf(card.uid) : -1;
    const skillOn = !!(phaseAttack && S.draft && S.draft.skills.indexOf(card.uid) >= 0);
    const isFocus = !!(S.phase === 'attack' && S.draft && S.draft.focus === card.uid);
    const stealthed = isStealthed(S, card);
    const controlled = isControlledNow(S, card);
    const canSkill = canUseSkillNow(S, side, card);
    const hpPct = Math.max(0, Math.min(100, card.hp / card.maxHp * 100));
    const shieldPct = Math.max(0, Math.min(100 - hpPct, card.shield / card.maxHp * 100));
    const cls = 'cb-card rarity-' + c.rarity + (card.maxed ? ' max-star' : '') + (stealthed ? ' stealthed' : '') +
      (controlled ? ' controlled' : '') + (card.stun > 0 ? ' stunned' : '') + (skillOn ? ' skill-on' : '') + (isFocus ? ' focused' : '');
    const title = c.name + ' · ' + c.title + '｜HP ' + card.hp + ' / ' + card.maxHp + '｜ATK ' + card.atk + '｜护盾 ' + card.shield +
      (card.level > 0 ? '｜强化 Lv.' + card.level : '') + (card.skill ? ('｜技能「' + card.skill.name + '」' + card.skillCost + ' 源石：' + card.skill.desc) : '｜无特殊技能');
    let tags = '';
    if (card.maxed) tags += '<span class="cb-tag max">MAX</span>';
    if (card.level > 0) tags += '<span class="cb-tag lv">Lv.' + card.level + '</span>';
    if (card.shield > 0) tags += '<span class="cb-tag shield">盾 ' + card.shield + '</span>';
    if (card.stun > 0) tags += '<span class="cb-tag stun">禁锢 ' + card.stun + '</span>';
    if (stealthed) tags += '<span class="cb-tag stealth">隐身</span>';
    if (controlled) tags += '<span class="cb-tag mind">心灵控制</span>';
    if (isFocus) tags += '<span class="cb-tag focus">集火</span>';
    let tip = '';
    if (S.phase === 'attack' && !S.localSubmitted) {
      if (mine) {
        tip = '<div class="cb-card-tip">' + (skillOn ? '技能已选 · 右键顺位' : (card.skill ? '左键技能 · 右键顺位' : '右键设置顺位')) + '</div>';
      } else {
        tip = '<div class="cb-card-tip">左键设置集火</div>';
      }
    }
    const titleTip = title + '｜' + (mine && S.phase === 'attack' && !S.localSubmitted
      ? '左键点击：选择/取消特殊技能；右键点击：按点击顺序置顶出手顺位（再次右键取消）'
      : (!mine && S.phase === 'attack' && !S.localSubmitted ? '左键点击：设为集火目标' : ''));
    return '<div class="' + cls + '" data-cb-board="' + card.uid + '" data-side="' + side + '" style="--c1:' + c.c1 + ';--c2:' + c.c2 + '" title="' + esc(titleTip) + '">' +
      (phaseAttack && inOrderIdx >= 0 ? '<span class="cb-order">' + (inOrderIdx + 1) + '</span>' : '') +
      '<div class="cb-card-art" style="background-image:url(\'' + c.img + '\')"><span class="cb-card-rar">' + c.rarity + '</span><span class="cb-card-atk">' + iconSword() + card.atk + '</span></div>' +
      '<div class="cb-card-body">' +
        '<div class="cb-card-name">' + esc(c.name) + '</div>' +
        '<div class="cb-card-skillline">' + (card.skill ? (esc(card.skill.name) + ' · ' + card.skillCost + '源石') : '无技能') + '</div>' +
        '<div class="cb-card-tags">' + tags + '</div>' +
        '<div class="cb-hp"><i class="cb-hp-fill" style="width:' + hpPct + '%"></i><i class="cb-shield-fill" style="left:' + hpPct + '%;width:' + shieldPct + '%"></i><span>' + card.hp + ' / ' + card.maxHp + '</span></div>' +
      '</div>' + tip +
    '</div>';
  }

  function iconSword() { return '<svg><use href="#i-arena"></use></svg>'; }

  function barHtml(S, side) {
    const p = S.players[side];
    const mine = side === S.localSide;
    const hpPct = Math.max(0, Math.min(100, p.hp / p.maxHp * 100));
    const pips = [];
    for (let i = 0; i < RU.sourceCap; i++) {
      let cls = '';
      if (i < p.sources) cls += ' on';
      if (i >= Math.min(RU.maxBaseSources, 1 + S.round)) cls += ' bonus';
      pips.push('<i class="' + cls.trim() + '"></i>');
    }
    let nextNote = '';
    if (p.sourceBonus > 0) nextNote += '<em class="plus">下回合 +' + p.sourceBonus + '</em>';
    if (p.sourcePenalty > 0) nextNote += '<em class="minus">下回合 -' + p.sourcePenalty + '</em>';
    const activeDeploy = S.phase === 'deploy' && S.deployTurn === side;
    const activeAttack = S.phase === 'attack' && !S.localSubmitted;
    return '<div class="cb-bar ' + (mine ? 'me' : 'opp') + (activeDeploy ? ' active' : '') + '" data-cb-side="' + side + '">' +
      '<div class="cb-who"><span class="cb-side-tag ' + (mine ? 'me' : 'opp') + '">' + (mine ? '我方' : '对手') + '</span><b>' + esc(p.name) + '</b>' +
        '<small>牌库 ' + p.deck.length + ' 张（放回抽取）· 手牌 ' + p.hand.length + '/' + RU.handMax + ' · 场上 ' + p.board.length + '/' + RU.boardMax + '</small></div>' +
      '<div class="cb-hp-wrap"><div class="cb-hp-label"><span>生命</span><b>' + p.hp + ' / ' + p.maxHp + '</b></div><div class="cb-hpbar"><i style="width:' + hpPct + '%"></i></div></div>' +
      '<div class="cb-src-wrap"><div class="cb-src-top"><span class="cb-src-label">' + iconCrystal() + ' 源石</span><b>' + p.sources + '</b><span class="cb-src-base">/ 本回合上限 ' + p.poolMax + '</span></div>' +
        '<div class="cb-pips">' + pips.join('') + '</div><div class="cb-next-src">' + nextNote + '<span>基础成长 2 → 6（每回合 +1）</span></div></div>' +
    '</div>';
  }

  function controlsHtml(S) {
    const p = S.players[S.localSide];
    const active = S.phase === 'deploy' && S.deployTurn === S.localSide;
    if (S.phase === 'deploy') {
      if (active) {
        const canAny = p.hand.some(c => c.deployCost <= p.sources && p.board.length < RU.boardMax);
        return '<div class="cb-ctrl-hint"><b>你的部署阶段</b><span>' + (p.board.length >= RU.boardMax ? '场上已达上限 7 张，请结束部署。' : (canAny ? '点击下方手牌部署卡牌（消耗源石），完成后点击「结束部署」。' : '当前没有可部署的卡牌或源石不足，请点击「结束部署」。')) + '</span></div>' +
          '<button class="btn btn-primary cb-main-btn" type="button" data-cb-act="endDeploy">' + iconSword() + ' 结束部署</button>';
      }
      return '<div class="cb-ctrl-hint"><b>' + (S.deployTurn === other(S.localSide) ? '等待对手部署…' : '准备阶段') + '</b><span>先手方部署完成后由后手方部署，双方部署结束后进入 30 秒攻击调整阶段。</span></div>';
    }
    if (S.phase === 'attack') {
      if (S.localSubmitted) {
        return '<div class="cb-ctrl-hint"><b>已提交攻击指令</b><span>等待对手提交… 双方指令齐备后按选择的顺序结算。</span></div>';
      }
      const cost = selectedSkillCost(S, S.localSide, S.draft ? S.draft.skills : []);
      const focus = S.draft && S.draft.focus ? (S.players[other(S.localSide)].board.find(c => c.uid === S.draft.focus)) : null;
      return '<div class="cb-ctrl-hint"><b>攻击调整阶段</b><span><b class="cb-hint-key">左键</b>我方卡牌：切换特殊技能 · <b class="cb-hint-key">右键</b>我方卡牌：按点击顺序置顶出手顺位（再次右键取消）· <b class="cb-hint-key">左键</b>敌方卡牌：设置集火</span><span class="cb-budget">技能预留 <b>' + cost + '</b> / 可用源石 <b>' + p.sources + '</b></span><span class="cb-focus-txt">集火：' + (focus ? esc(focus.name) : '未指定（默认最靠前卡牌）') + '</span></div>' +
        '<button class="btn btn-secondary cb-minor-btn" type="button" data-cb-act="clearFocus"' + (!S.draft || !S.draft.focus ? ' disabled' : '') + '>' + icon('x') + ' 清除集火</button>' +
        '<button class="btn btn-primary cb-main-btn" type="button" data-cb-act="submitAttack">' + iconSword() + ' 提交攻击指令</button>';
    }
    if (S.phase === 'resolving') return '<div class="cb-ctrl-hint"><b>行动结算中…</b><span>按选择的技能、集火目标与出手顺序依次行动。</span></div>';
    if (S.phase === 'result') return '';
    return '<div class="cb-ctrl-hint"><b>准备阶段</b><span>双方正在抽取初始手牌与投币决定先手…</span></div>';
  }

  function icon(name) { return '<svg><use href="#i-' + name + '"></use></svg>'; }

  function renderTimer(S) {
    if (!els || !els.timer) return;
    const show = S.phase === 'attack' && !S.localSubmitted;
    els.timer.classList.toggle('hidden', !show);
    if (show && els.timerNum) {
      const left = S.attackLeft == null ? RU.attackSeconds : S.attackLeft;
      els.timerNum.textContent = String(left);
      els.timer.classList.toggle('urgent', left <= 10);
    }
  }

  function render(S) {
    if (!S || !els || !els.root) return;
    if (!isActive(S) && active !== S) return;
    const local = S.localSide;
    const opp = other(local);
    if (els.topMode) els.topMode.textContent = S.isFriend ? '好友联机切磋' : (S.mode === 'ranked' ? '段位 AI 挑战' : '普通 AI 对决');
    if (els.round) els.round.textContent = String(Math.max(0, S.round));
    if (els.phase) {
      let txt = S.coinTossing ? '投币决定先手' : '准备阶段';
      if (S.phase === 'deploy') {
        txt = '部署阶段 · ' + (S.deployTurn === local ? '你的回合' : '对手回合') + '（' + (S.deployTurn === S.firstPlayer ? '先手方' : '后手方') + '）';
      } else if (S.phase === 'attack') txt = '攻击调整阶段';
      else if (S.phase === 'resolving') txt = '行动结算中';
      else if (S.phase === 'result') txt = '战斗结束';
      els.phase.textContent = txt;
    }
    if (els.speed) els.speed.textContent = '×' + (S.speed || 1);
    if (els.oppBar) els.oppBar.innerHTML = barHtml(S, opp);
    if (els.meBar) els.meBar.innerHTML = barHtml(S, local);
    if (els.oppHand) {
      const n = S.players[opp].hand.length;
      els.oppHand.innerHTML = '<span class="cb-hand-count">对手手牌 ' + n + ' 张</span>' + Array.from({ length: n }).map(() => '<i class="cb-back"></i>').join('');
    }
    if (els.meHand) {
      const p = S.players[local];
      els.meHand.innerHTML = p.hand.length
        ? p.hand.map(c => handCardHtml(S, c, local)).join('')
        : '<div class="cb-hand-empty">手牌为空（手牌上限 ' + RU.handMax + '）</div>';
    }
    if (els.oppBoard) {
      const b = S.players[opp].board;
      els.oppBoard.innerHTML = b.length ? b.map(c => boardCardHtml(S, c, opp)).join('') : '<div class="cb-board-empty">对手场上暂无卡牌</div>';
    }
    if (els.meBoard) {
      const b = S.players[local].board;
      els.meBoard.innerHTML = b.length ? b.map(c => boardCardHtml(S, c, local)).join('') : '<div class="cb-board-empty">我方场上暂无卡牌，请先部署</div>';
    }
    if (els.controls) els.controls.innerHTML = controlsHtml(S);
    if (els.log) {
      const lines = S.log.slice(-4);
      els.log.innerHTML = lines.map((t, i) => '<div class="' + (i === lines.length - 1 ? 'latest' : '') + '">' + esc(t) + '</div>').join('');
    }
    if (els.wait) {
      let waitTxt = '';
      if (S.isFriend && S.phase === 'deploy' && S.deployTurn && S.deployTurn !== local) waitTxt = '等待对手部署…';
      else if (S.isFriend && S.phase === 'attack' && S.localSubmitted) waitTxt = '已提交，等待对手攻击指令…';
      else if (S.isFriend && S.phase === 'attack' && !S.localSubmitted && S.plans[other(local)]) waitTxt = '对手已提交攻击指令，等待你提交…';
      els.wait.textContent = waitTxt;
      els.wait.classList.toggle('hidden', !waitTxt);
    }
    renderTimer(S);
    if (els.result && S.phase !== 'result') els.result.classList.add('hidden');
  }

  function showBanner(S, text) {
    if (!els || !els.banner) return;
    els.banner.textContent = text;
    els.banner.classList.remove('show');
    void els.banner.offsetWidth;
    els.banner.classList.add('show');
  }

  /* ============================================================
   * 交互事件
   * ============================================================ */
  function onRootClick(e) {
    const S = active;
    if (!S || !isActive(S)) return;
    const target = e.target;
    if (target.closest && target.closest('#cbRetreat')) {
      Audio.play('click');
      const doAbort = function () {
        const cb = S.opts && S.opts.onAbort;
        const mode = S.mode;
        closeInternal(S);
        if (typeof cb === 'function') cb(mode);
      };
      if (window.JT.App && typeof window.JT.App.confirm === 'function') {
        window.JT.App.confirm({
          title: S.isFriend ? '确认退出好友切磋？' : '确认撤退？',
          message: S.isFriend ? '退出会离开好友房间并结束本局，对手将收到你已离开的提示。' : '撤退会放弃本场对决，不会获得星钻、抽卡次数或段位胜场。',
          confirmText: S.isFriend ? '退出房间' : '确认撤退',
          cancelText: '继续战斗',
          danger: true,
          onConfirm: doAbort
        });
      } else if (window.confirm('确认撤退？')) {
        doAbort();
      }
      return;
    }
    if (target.closest && target.closest('#cbSpeed')) {
      S.speed = S.speed === 1 ? 2 : (S.speed === 2 ? 3 : 1);
      Audio.play('click');
      render(S);
      return;
    }
    // 结算面板按钮
    const resBtn = target.closest ? target.closest('[data-cb-res]') : null;
    if (resBtn) {
      const act = resBtn.dataset.cbRes;
      Audio.play('click');
      const cb = S.opts || {};
      closeInternal(S);
      if (act === 'rematch' && typeof cb.onRematch === 'function') cb.onRematch();
      else if (act === 'edit' && typeof cb.onEdit === 'function') cb.onEdit();
      else if (act === 'prep' && typeof cb.onPrep === 'function') cb.onPrep();
      else if (act === 'home' && typeof cb.onHome === 'function') cb.onHome();
      return;
    }
    if (S.phase === 'result') return;

    // 手牌部署
    const handBtn = target.closest ? target.closest('[data-cb-hand]') : null;
    if (handBtn) {
      if (handBtn.disabled) { Audio.play('error'); return; }
      onHandCard(S, handBtn.dataset.cbHand);
      return;
    }
    // 控制按钮
    const actBtn = target.closest ? target.closest('[data-cb-act]') : null;
    if (actBtn) {
      const act = actBtn.dataset.cbAct;
      if (act === 'endDeploy') { onEndDeploy(S); return; }
      if (act === 'submitAttack') { onSubmitAttack(S); return; }
      if (act === 'clearFocus') {
        if (S.phase !== 'attack' || S.localSubmitted || !S.draft) return;
        S.draft.focus = null;
        Audio.play('deselect');
        render(S);
        return;
      }
    }
    // 攻击阶段：左键点击我方卡牌 = 切换是否使用特殊技能；左键点击敌方卡牌 = 设置集火
    if (S.phase === 'attack' && !S.localSubmitted && S.draft) {
      const cardEl = target.closest ? target.closest('.cb-card') : null;
      if (cardEl && cardEl.dataset.side) {
        const uid = cardEl.dataset.cbBoard;
        if (cardEl.dataset.side === S.localSide) {
          onToggleSkill(S, uid);
          return;
        }
        const card = S.players[other(S.localSide)].board.find(c => c.uid === uid);
        if (!card || !card.alive) return;
        if (isStealthed(S, card)) { toast('隐身中的卡牌无法被集火锁定', 'warn'); Audio.play('error'); return; }
        S.draft.focus = S.draft.focus === uid ? null : uid;
        Audio.play(S.draft.focus ? 'focus' : 'deselect');
        render(S);
      }
    }
  }

  /** 右键我方卡牌：按右键点击顺序置顶出手；再次右键取消置顶（与旧版右键顺位操作一致） */
  function onRootContext(e) {
    const S = active;
    if (!S || !isActive(S)) return;
    const cardEl = e.target.closest ? e.target.closest('.cb-card') : null;
    if (!cardEl || !cardEl.dataset.side) return;
    if (S.phase !== 'attack' || S.localSubmitted || !S.draft) return;
    if (cardEl.dataset.side !== S.localSide) { e.preventDefault(); return; }
    e.preventDefault();
    onToggleOrderPin(S, cardEl.dataset.cbBoard);
  }

  function onToggleOrderPin(S, uid) {
    if (!isActive(S) || S.phase !== 'attack' || S.localSubmitted || !S.draft) return;
    const p = S.players[S.localSide];
    const card = p.board.find(c => c.uid === uid);
    if (!card || !card.alive) return;
    if (!Array.isArray(S.draft.pins)) S.draft.pins = [];
    const idx = S.draft.pins.indexOf(uid);
    const ownUids = p.board.filter(c => c.alive).map(c => c.uid);
    if (idx >= 0) {
      S.draft.pins.splice(idx, 1);
      Audio.play('deselect');
      toast('已取消「' + card.name + '」的顺位置顶', 'info');
    } else {
      S.draft.pins.push(uid);
      Audio.play('select');
      toast('「' + card.name + '」已置顶为第 ' + S.draft.pins.length + ' 顺位（再次右键取消）', 'success');
    }
    S.draft.pins = S.draft.pins.filter(x => ownUids.indexOf(x) >= 0 && S.draft.pins.indexOf(x) === S.draft.pins.lastIndexOf(x));
    const rest = ownUids.filter(x => S.draft.pins.indexOf(x) < 0);
    S.draft.order = S.draft.pins.concat(rest);
    render(S);
    const el = els.root.querySelector('.cb-card[data-cb-board="' + uid + '"]');
    if (el) {
      el.classList.add('pin-pulse');
      setTimeout(function () { try { el.classList.remove('pin-pulse'); } catch (err) { /* noop */ } }, 420);
    }
  }

  function onHandCard(S, uid) {
    const p = S.players[S.localSide];
    const card = p.hand.find(c => c.uid === uid);
    if (!card) return;
    if (S.phase !== 'deploy' || S.deployTurn !== S.localSide) { toast('现在不是你的部署阶段', 'info'); Audio.play('error'); return; }
    if (p.board.length >= RU.boardMax) { toast('场上最多部署 ' + RU.boardMax + ' 张卡牌', 'warn'); Audio.play('error'); return; }
    if (p.sources < card.deployCost) { toast('源石不足：部署「' + card.name + '」需要 ' + card.deployCost + ' 颗源石', 'warn'); Audio.play('error'); return; }
    if (playCardInternal(S, S.localSide, uid)) {
      Audio.play('select');
      if (S.isFriend && typeof S.opts.onNetworkDeployPlay === 'function') {
        try { S.opts.onNetworkDeployPlay({ round: S.round, side: S.localSide, uid: uid }); } catch (e) { /* noop */ }
      }
      render(S);
    }
  }

  function onEndDeploy(S) {
    if (S.phase !== 'deploy' || S.deployTurn !== S.localSide) return;
    const side = S.localSide;
    const round = S.round;
    Audio.play('click');
    endDeploySide(S, side);
    if (S.isFriend && typeof S.opts.onNetworkDeployEnd === 'function') {
      try { S.opts.onNetworkDeployEnd({ round: round, side: side }); } catch (e) { /* noop */ }
    }
    render(S);
    flushNetQueue(S);
  }

  function onToggleSkill(S, uid) {
    if (!S.draft) return;
    const p = S.players[S.localSide];
    const card = p.board.find(c => c.uid === uid);
    if (!card || !card.skill) { Audio.play('error'); return; }
    const idx = S.draft.skills.indexOf(uid);
    if (idx >= 0) {
      S.draft.skills.splice(idx, 1);
      Audio.play('deselect');
      render(S);
      return;
    }
    const now = canUseSkillNow(S, S.localSide, card);
    if (!now.ok) { toast(now.reason || '当前无法使用技能', 'warn'); Audio.play('error'); return; }
    const cost = selectedSkillCost(S, S.localSide, S.draft.skills) + card.skillCost;
    if (cost > p.sources) {
      toast('源石不足：本回合可用 ' + p.sources + ' 颗，已选择技能需要 ' + cost + ' 颗', 'warn');
      Audio.play('error');
      return;
    }
    S.draft.skills.push(uid);
    Audio.play('select');
    render(S);
    pulseCard(S, uid, 'skill-hit');
  }

  function onMoveOrder(S, uid, dir) {
    if (!S.draft) return;
    const order = S.draft.order;
    const i = order.indexOf(uid);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= order.length) return;
    const tmp = order[i];
    order[i] = order[j];
    order[j] = tmp;
    Audio.play('click');
    render(S);
  }

  function onSubmitAttack(S) {
    if (S.phase !== 'attack' || S.localSubmitted || !S.draft) return;
    submitLocalPlan(S, S.draft, false);
  }

  /* ============================================================
   * 好友联机网络同步
   * ============================================================ */
  function canApplyNetMessage(S, m) {
    if (!S || !S.isFriend || !m || m.round !== S.round) return false;
    if (m.type === 'deployPlay' || m.type === 'deployEnd') {
      return S.phase === 'deploy' && S.deployTurn === m.side && m.side !== S.localSide;
    }
    if (m.type === 'plan') {
      return S.phase === 'attack' && m.side !== S.localSide;
    }
    return false;
  }

  function applyNetMessage(S, m) {
    if (m.type === 'deployPlay') {
      playCardInternal(S, m.side, m.uid);
      render(S);
    } else if (m.type === 'deployEnd') {
      endDeploySide(S, m.side);
      render(S);
    } else if (m.type === 'plan') {
      if (!S.plans[m.side]) {
        S.plans[m.side] = sanitizePlan(S, m.side, { order: m.order, skills: m.skills, focus: m.focus });
        pushLog(S, '对手已提交攻击指令');
      }
      render(S);
      maybeStartResolution(S);
    }
  }

  function flushNetQueue(S) {
    if (!S || !S.isFriend) return;
    let guard = 0;
    while (isActive(S) && S.netQueue && S.netQueue.length && guard < 200) {
      let applied = false;
      for (let i = 0; i < S.netQueue.length; i++) {
        const m = S.netQueue[i];
        if (canApplyNetMessage(S, m)) {
          S.netQueue.splice(i, 1);
          applyNetMessage(S, m);
          applied = true;
          break;
        }
      }
      if (!applied) break;
      guard += 1;
    }
  }

  function receiveNetwork(msg) {
    const S = active;
    if (!S || !isActive(S) || !S.isFriend || !msg) return false;
    if (msg.matchId && S.matchId && msg.matchId !== S.matchId) return false;
    if (msg.side === S.localSide) return false;
    if (!msg.round || msg.round < S.round) return false;
    if (msg.round > S.round || !canApplyNetMessage(S, msg)) {
      S.netQueue = S.netQueue || [];
      S.netQueue.push(msg);
      return true;
    }
    // 防止重复消息
    if (msg.type === 'plan' && S.plans[msg.side]) return true;
    if (canApplyNetMessage(S, msg)) {
      applyNetMessage(S, msg);
      flushNetQueue(S);
    } else {
      S.netQueue = S.netQueue || [];
      S.netQueue.push(msg);
    }
    return true;
  }

  /* ============================================================
   * 启动 / 关闭 / 导出
   * ============================================================ */
  function closeInternal(S) {
    if (!S || S.closed) return;
    S.closed = true;
    clearAttackTimer(S);
    (S.timers || []).forEach(function (t) { clearTimeout(t); });
    S.timers = [];
    if (active === S) active = null;
    if (els && els.root) {
      els.root.classList.add('hidden');
      els.root.setAttribute('aria-hidden', 'true');
      if (els.result) { els.result.classList.add('hidden'); els.result.innerHTML = ''; }
      if (els.coin) {
        els.coin.className = 'cb-coin hidden';
        els.coin.setAttribute('aria-hidden', 'true');
      }
      if (els.coin3d) els.coin3d.className = 'cb-coin3d';
      if (els.coinResult) { els.coinResult.className = 'cb-coin-result'; els.coinResult.textContent = ''; }
      if (els.vfx) els.vfx.innerHTML = '';
      if (els.flash) {
        try { els.flash.getAnimations().forEach(function (a) { a.cancel(); }); } catch (e) { /* noop */ }
        els.flash.style.opacity = '0';
      }
      const main = els.root.querySelector('.cb-main');
      if (main) main.classList.remove('cb-shaking');
      const r = els.root.querySelector('#cbSpeed'); if (r) r.textContent = '×1';
    }
    document.body.classList.remove('in-battle');
  }

  function start(opts) {
    opts = opts || {};
    ensureUI();
    if (!els || !els.root) {
      if (typeof opts.onError === 'function') opts.onError('卡牌对决界面未加载');
      return false;
    }
    if (active) closeInternal(active);
    const isFriend = opts.mode === 'friend';
    let seed, localSide = 'A', firstPlayer, meta, deckA, deckB, matchId = '';
    if (isFriend) {
      const f = opts.friend || {};
      const profiles = f.profiles || {};
      const profA = profiles.host, profB = profiles.guest;
      if (!profA || !profB || !D.validateDeck(profA.deck).ok || !D.validateDeck(profB.deck).ok) {
        if (typeof opts.onError === 'function') opts.onError('联机牌库数据异常，无法开始对战');
        return false;
      }
      seed = (f.seed >>> 0) || randomU32();
      localSide = f.role === 'guest' ? 'B' : 'A';
      firstPlayer = f.hostFirst ? 'A' : 'B';
      matchId = f.matchId || '';
      deckA = profA.deck.slice();
      deckB = profB.deck.slice();
      meta = {
        levels: { A: Object.assign({}, profA.levels || {}), B: Object.assign({}, profB.levels || {}) },
        names: { A: profA.nickname || '房主', B: profB.nickname || '好友' },
        enemyEnhanceLevel: 0
      };
    } else {
      const pl = opts.player || {};
      const en = opts.enemy || {};
      deckA = Array.isArray(pl.deck) ? pl.deck.slice() : [];
      deckB = Array.isArray(en.deck) ? en.deck.slice() : [];
      if (!D.validateDeck(deckA).ok) {
        if (typeof opts.onError === 'function') opts.onError('我的牌库不符合规则：需要 10 张卡牌，UR≤1 / SSR≤2 / SR≤3');
        return false;
      }
      if (!D.validateDeck(deckB).ok) deckB = D.generateAIDeck();
      seed = opts.seed ? (opts.seed >>> 0) : randomU32();
      localSide = 'A';
      firstPlayer = (hashSeed(seed, 'coin') & 1) === 0 ? 'A' : 'B';
      meta = {
        levels: { A: pl.levels || null, B: null },
        names: { A: pl.name || '我的牌库', B: en.name || 'AI 对手' },
        enemyEnhanceLevel: clamp(en.enhanceLevel || 0, 0, D.ENHANCE_MAX_LEVEL) | 0
      };
    }
    const S = {
      token: ++tokenSeq,
      mode: opts.mode === 'ranked' ? 'ranked' : (isFriend ? 'friend' : 'normal'),
      isFriend: isFriend,
      localSide: localSide,
      seed: seed,
      firstPlayer: firstPlayer,
      meta: meta,
      opts: opts,
      matchId: matchId,
      round: 0,
      phase: 'intro',
      deployTurn: null,
      speed: 1,
      attackLeft: RU.attackSeconds,
      attackDeadline: 0,
      attackInterval: null,
      timers: [],
      netQueue: [],
      plans: { A: null, B: null },
      draft: null,
      localSubmitted: false,
      log: [],
      combatRng: null,
      result: null,
      resultOutcome: null,
      closed: false,
      aiDeploying: false,
      players: {}
    };
    ['A', 'B'].forEach(function (side) {
      const deck = side === 'A' ? deckA : deckB;
      S.players[side] = {
        key: side,
        name: meta.names[side],
        deck: deck.slice(),
        hand: [],
        board: [],
        levels: null,
        sources: 0,
        poolMax: 0,
        baseMax: 0,
        sourceBonus: 0,
        sourcePenalty: 0,
        hp: RU.playerHp,
        maxHp: RU.playerHp,
        drawRng: makeRng(hashSeed(seed, 'draw-' + side)),
        cardSeq: 0,
        stats: { damage: 0, cardsPlayed: 0, cardsLost: 0, playerDamage: 0, kills: 0 }
      };
    });
    active = S;
    els.root.classList.remove('hidden');
    els.root.setAttribute('aria-hidden', 'false');
    els.result.classList.add('hidden');
    els.result.innerHTML = '';
    if (els.coin) { els.coin.className = 'cb-coin hidden'; els.coin.setAttribute('aria-hidden', 'true'); }
    if (els.coin3d) els.coin3d.className = 'cb-coin3d';
    if (els.coinResult) { els.coinResult.className = 'cb-coin-result'; els.coinResult.textContent = ''; }
    document.body.classList.add('in-battle');
    S.coinTossing = true;
    pushLog(S, '战斗开始：双方初始生命 ' + RU.playerHp + ' · 牌库 10 张（放回抽取）');
    pushLog(S, '投币决定先手方：金币旋转中…');
    render(S);
    showBanner(S, '战斗开始');
    Audio.play('start');
    (async function () {
      await wait(S, 420);
      if (!isActive(S)) return;
      await playCoinToss(S);
      if (!isActive(S)) return;
      S.coinTossing = false;
      beginRound(S);
    })();
    return true;
  }

  /** 对战前投币动画：金币旋转后定格，展示本场先手方（单人 / 段位 / 好友联机一致；双方各自按本地视角显示） */
  async function playCoinToss(S) {
    if (!isActive(S) || !els || !els.coin) return;
    const localFirst = S.firstPlayer === S.localSide;
    const coin = els.coin;
    coin.className = 'cb-coin';
    coin.setAttribute('aria-hidden', 'false');
    if (els.coin3d) els.coin3d.className = 'cb-coin3d spinning';
    if (els.coinSub) els.coinSub.textContent = '金币旋转中… 决定本场先手阵营';
    if (els.coinResult) { els.coinResult.className = 'cb-coin-result'; els.coinResult.textContent = ''; }
    S.coinTossing = true;
    render(S);
    Audio.play('whoosh');
    fxFlash(S, '#ffe7b0', 0.14, 320);
    await wait(S, 1150);
    if (!isActive(S)) { coin.className = 'cb-coin hidden'; return; }
    coin.className = 'cb-coin revealed ' + (localFirst ? 'ally' : 'enemy');
    if (els.coin3d) els.coin3d.className = 'cb-coin3d ' + (localFirst ? 'face-ally' : 'face-enemy');
    if (els.coinSub) els.coinSub.textContent = localFirst ? '硬币定格 · 我方获得先手' : '硬币定格 · 对手获得先手';
    if (els.coinResult) {
      els.coinResult.textContent = localFirst ? '我方先手！' : '对手先手！';
      els.coinResult.className = 'cb-coin-result show ' + (localFirst ? 'ally' : 'enemy');
    }
    Audio.play(localFirst ? 'select' : 'focus');
    fxFlash(S, localFirst ? '#ffe7b0' : '#ffb3c4', 0.22, 360);
    const barSide = localFirst ? S.localSide : other(S.localSide);
    fxRing(S, fxPointBar(barSide), localFirst ? '#ffd166' : '#ff8fb1', 76);
    fxFloat(S, fxPointBar(barSide), localFirst ? '我方先手' : '对手先手', localFirst ? '#ffe6a6' : '#ffc2ce', { size: 26, dy: -4, duration: 980 });
    pushLog(S, '投币结果：' + (localFirst ? '我方' : '对手') + '先手（' + (S.isFriend ? '房主投币同步，' : '') + '先手方先部署，且先手方第 1 张优先行动）');
    await wait(S, 920);
    if (!isActive(S)) { coin.className = 'cb-coin hidden'; return; }
    coin.className = 'cb-coin hidden';
    coin.setAttribute('aria-hidden', 'true');
  }

  function close() {
    if (active) closeInternal(active);
  }

  window.JT = window.JT || {};
  window.JT.CardBattle = {
    start: start,
    close: close,
    getActive: function () { return active; },
    receiveNetwork: receiveNetwork,
    _debug: {
      getState: function () { return active; },
      sanitizePlan: sanitizePlan,
      makeCardInstance: makeCardInstance,
      stealAmountForLevel: stealAmountForLevel
    }
  };
})();
