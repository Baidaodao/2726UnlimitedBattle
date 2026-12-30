/* ============================================================
 * 纪堂 2726 — 存档、抽卡结算、保底、角色强化、编队、段位、兑换码
 *
 * 存档键沿用 jt2726_save_v3（保证老玩家进度不丢），内部结构升级为 v6：
 *  - 自动兼容 v3 / v4 / v5 存档：旧存档已累计的重复卡数量会自动折算为强化等级/进度
 *  - 初始 50 抽（5000 星钻）；普通/段位 AI 胜利 +5 抽；晋级额外 +10 抽
 *  - 70 抽 SSR 保底、160 抽 UR 保底；抽到 SSR 清空 SSR 计数，抽到 UR 同时清空两者
 *  - 重复卡自动强化：R 每 5 张 +10%、SR 每 3 张 +20%、SSR 每 2 张 +30%、
 *    UR 每 1 张 +50%；每次强化提升生命与攻击（加算），最多 5 级；满级后重复卡分解为星钻
 *  - 兑换码：jt2726 → +200 抽（20000 星钻），每个存档限一次
 *  - 三幻兽：beasts 记录已讨伐/已解锁的助战兽；assistId 为当前助战兽；首次讨伐奖励 10 抽
 *  - deck：卡牌对决牌库（10 张，最多 1 UR / 2 SSR / 3 SR，其余 R；允许重复，支持旧存档自动生成）
 *  - team：巨兽讨伐战 6 人编队（保留旧字段与旧编队玩法）
 * ============================================================ */
(function () {
  'use strict';

  const D = window.JT.Data;
  const KEY = 'jt2726_save_v3'; // 键名保持不变，确保线上老玩家存档可以无缝迁移
  const VERSION = 6;

  function freshSave() {
    const owned = {};
    const enhance = {};
    D.STARTERS.forEach(id => {
      owned[id] = 1;
      enhance[id] = { level: 0, progress: 0 };
    });
    return {
      version: VERSION,
      crystals: D.INITIAL_CRYSTALS, // 5000 星钻 = 初始 50 抽
      owned,
      enhance,
      team: D.DEFAULT_TEAM.slice(),
      deck: D.buildDeckFromOwned(D.STARTERS.slice()),
      pity: { ssr: 0, ur: 0 },
      redeemedCodes: [],
      beasts: { balian: false, kaos: false, nibula: false },
      assistId: null,
      rank: { tier: 0, wins: 0, totalRankedWins: 0, promotions: 0 },
      stats: {
        pulls: 0, wins: 0, losses: 0, battles: 0,
        normalWins: 0, normalBattles: 0, rankedWins: 0, rankedBattles: 0,
        raidWins: 0, raidBattles: 0,
        ur: 0, ssr: 0, sr: 0, r: 0, refunded: 0,
        enhanced: 0, pitySSR: 0, pityUR: 0, redeemed: 0, redeemDiamonds: 0
      },
      settings: { sound: true, music: true },
      createdAt: Date.now()
    };
  }

  let memoryOnly = false;

  function clampInt(v, lo, hi, fallback) {
    const n = Math.floor(+v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(lo, Math.min(hi, n));
  }

  /** 把旧版（v3 / v4 / v5）或新版（v6）存档统一规范化为 v6 */
  function normalize(raw) {
    if (!raw || (raw.version !== 3 && raw.version !== 4 && raw.version !== 5 && raw.version !== VERSION)) return freshSave();
    const base = freshSave();
    const out = {
      version: VERSION,
      crystals: Number.isFinite(+raw.crystals) && +raw.crystals >= 0 ? Math.floor(+raw.crystals) : base.crystals,
      owned: {},
      enhance: {},
      team: [null, null, null, null, null, null],
      deck: base.deck.slice(),
      pity: { ssr: 0, ur: 0 },
      redeemedCodes: [],
      beasts: { balian: false, kaos: false, nibula: false },
      assistId: null,
      rank: { tier: 0, wins: 0, totalRankedWins: 0, promotions: 0 },
      stats: Object.assign({}, base.stats, raw.stats || {}),
      settings: Object.assign({}, base.settings, raw.settings || {}),
      createdAt: raw.createdAt || Date.now()
    };

    // 拥有角色与总抽到张数
    if (raw.owned && typeof raw.owned === 'object') {
      Object.keys(raw.owned).forEach(id => {
        const c = D.getChar(id);
        const n = Math.floor(+raw.owned[id]);
        if (c && n > 0) out.owned[id] = n;
      });
    }
    if (Object.keys(out.owned).length === 0) {
      D.STARTERS.forEach(id => { out.owned[id] = 1; });
    }

    // 强化数据：v4 直接读取并校验；v3（或缺失条目）按“总张数 - 1 = 已消耗重复卡”折算
    Object.keys(out.owned).forEach(id => {
      const c = D.getChar(id);
      const rule = D.ENHANCE_RULES[c.rarity];
      let level = 0;
      let progress = 0;
      const saved = raw.enhance && raw.enhance[id];
      if (saved && typeof saved === 'object' && raw.version >= 4) {
        level = clampInt(saved.level, 0, D.ENHANCE_MAX_LEVEL, 0);
        progress = level >= D.ENHANCE_MAX_LEVEL ? 0 : clampInt(saved.progress, 0, rule.need - 1, 0);
      } else {
        let dup = Math.max(0, out.owned[id] - 1);
        while (dup > 0 && level < D.ENHANCE_MAX_LEVEL) {
          progress += 1;
          dup -= 1;
          if (progress >= rule.need) { level += 1; progress = 0; }
        }
        if (level >= D.ENHANCE_MAX_LEVEL) progress = 0;
      }
      out.enhance[id] = { level, progress };
    });

    // 抽卡保底计数（0 ~ 上限-1；达到上限的那一抽会在结算时触发保底并清零）
    if (raw.pity && typeof raw.pity === 'object') {
      out.pity.ssr = clampInt(raw.pity.ssr, 0, D.PITY.SSR - 1, 0);
      out.pity.ur = clampInt(raw.pity.ur, 0, D.PITY.UR - 1, 0);
    }

    // 已兑换的兑换码
    if (Array.isArray(raw.redeemedCodes)) {
      const seen = new Set();
      raw.redeemedCodes.forEach(code => {
        const key = String(code || '').trim().toLowerCase();
        if (key && D.REDEEM_CODES[key] && !seen.has(key)) { seen.add(key); out.redeemedCodes.push(key); }
      });
    }

    // 段位
    if (raw.rank && typeof raw.rank === 'object') {
      out.rank.tier = clampInt(raw.rank.tier, 0, D.RANKS.length - 1, 0);
      out.rank.wins = Math.max(0, Math.floor(+raw.rank.wins || 0));
      out.rank.totalRankedWins = Math.max(0, Math.floor(+raw.rank.totalRankedWins || 0));
      out.rank.promotions = Math.max(0, Math.floor(+raw.rank.promotions || 0));
      const cur = D.getRank(out.rank.tier);
      if (cur.need != null && out.rank.wins >= cur.need) {
        out.rank.tier = Math.min(D.RANKS.length - 1, out.rank.tier + 1);
        out.rank.wins = 0;
      }
    }

    // 编队
    const seenTeam = new Set();
    if (Array.isArray(raw.team)) {
      for (let i = 0; i < 6; i++) {
        const id = raw.team[i];
        if (id && out.owned[id] && !seenTeam.has(id)) {
          out.team[i] = id;
          seenTeam.add(id);
        }
      }
    }
    if (seenTeam.size === 0 && !raw.team) {
      D.DEFAULT_TEAM.forEach((id, i) => { if (out.owned[id]) { out.team[i] = id; seenTeam.add(id); } });
    }

    // 卡牌对决牌库：保留合法且全部已拥有的旧牌库，否则按已拥有角色自动生成
    if (Array.isArray(raw.deck) && raw.deck.length === D.DECK_RULES.size &&
        raw.deck.every(id => out.owned[id] && D.getChar(id)) && D.validateDeck(raw.deck).ok) {
      out.deck = raw.deck.slice();
    } else {
      out.deck = D.buildDeckFromOwned(Object.keys(out.owned));
    }

    // 三幻兽：已讨伐解锁状态与当前助战兽
    if (raw.beasts && typeof raw.beasts === 'object') {
      D.BEASTS.forEach(b => { out.beasts[b.id] = !!raw.beasts[b.id]; });
    }
    const ownedAssist = D.BEASTS.filter(b => out.beasts[b.id]).map(b => b.id);
    if (raw.assistId && out.beasts[raw.assistId]) out.assistId = raw.assistId;
    else if (ownedAssist.length) out.assistId = ownedAssist[0];
    return out;
  }

  function load() {
    try {
      const text = localStorage.getItem(KEY);
      if (!text) return freshSave();
      return normalize(JSON.parse(text));
    } catch (e) {
      memoryOnly = true;
      return freshSave();
    }
  }

  let data = load();

  function persist() {
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
    } catch (e) {
      memoryOnly = true;
    }
  }
  persist(); // 首次读取或旧版迁移后立即写回

  /* ============================================================
   * 角色拥有、强化与属性
   * ============================================================ */
  function has(id) { return !!(data.owned && data.owned[id] > 0); }
  function countOf(id) { return data.owned[id] || 0; }
  function ownedIds() { return D.CHARS.filter(c => has(c.id)).map(c => c.id); }
  function ownedCount() { return ownedIds().length; }
  function crystals() { return data.crystals; }
  function pullCount() { return Math.floor(data.crystals / D.RULES.CRYSTALS_PER_PULL); }
  function team() { return data.team.slice(); }
  function teamIds() { return data.team.map(id => (id && has(id) ? id : null)); }

  function ensureEnhance(id) {
    if (!data.enhance[id]) data.enhance[id] = { level: 0, progress: 0 };
    return data.enhance[id];
  }

  /** 角色强化信息（未拥有的角色也返回基础规则，level 为 0） */
  function enhanceOf(id) {
    const c = D.getChar(id);
    if (!c) return { level: 0, progress: 0, need: 1, pct: 0, mult: 1, maxed: false, owned: false, rarity: 'R' };
    const rule = D.ENHANCE_RULES[c.rarity];
    const owned = has(id);
    const e = data.enhance[id] || { level: 0, progress: 0 };
    const level = Math.max(0, Math.min(D.ENHANCE_MAX_LEVEL, e.level || 0));
    const progress = level >= D.ENHANCE_MAX_LEVEL ? 0 : Math.max(0, Math.min(rule.need - 1, e.progress || 0));
    const mult = 1 + (rule.pct * level) / 100;
    return { level, progress, need: rule.need, pct: rule.pct, mult, maxed: level >= D.ENHANCE_MAX_LEVEL, owned, rarity: c.rarity };
  }

  /**
   * 强化后的实际战斗/展示属性：
   * 每级提升 = 基础生命/攻击 × 等级 × 每级百分比（加算），先手不变。
   * 未拥有的角色用于图鉴/卡池展示时返回基础属性。
   */
  function statsOf(id) {
    const c = D.getChar(id);
    if (!c) return null;
    const e = enhanceOf(id);
    const mult = e.owned ? e.mult : 1;
    return {
      hp: Math.round(c.hp * mult), atk: Math.round(c.atk * mult), spd: c.spd,
      level: e.owned ? e.level : 0, mult: e.owned ? e.mult : 1
    };
  }

  function teamStats(ids) {
    let hp = 0, atk = 0, spd = 0, count = 0;
    (ids || []).forEach(id => {
      const c = D.getChar(id);
      if (!c) return;
      const st = statsOf(id);
      hp += st.hp; atk += st.atk; spd += st.spd; count += 1;
    });
    return { hp, atk, spd, count, power: Math.round(hp + atk * 2.2 + spd * 1.5) };
  }

  function teamPower() { return teamStats(teamIds().filter(Boolean)).power; }

  function updateTeam(teamArr) {
    const next = [null, null, null, null, null, null];
    const seen = new Set();
    for (let i = 0; i < 6; i++) {
      const id = teamArr && teamArr[i];
      if (id && has(id) && !seen.has(id)) {
        next[i] = id;
        seen.add(id);
      }
    }
    data.team = next;
    persist();
    return data.team.slice();
  }

  /** 一键上阵：按强化后的综合评分选出最强 6 人，再按强化后的血量安排前排 */
  function autoTeam() {
    const all = ownedIds().map(id => D.getChar(id)).filter(Boolean);
    const score = c => { const st = statsOf(c.id); return st.hp + st.atk * 2.5 + st.spd * 1.2; };
    const picked = all.slice().sort((a, b) => score(b) - score(a)).slice(0, 6);
    const byHp = picked.slice().sort((a, b) => statsOf(b.id).hp - statsOf(a.id).hp || statsOf(b.id).atk - statsOf(a.id).atk);
    const front = byHp.slice(0, 2);
    const frontSet = new Set(front.map(c => c.id));
    const rest = picked.filter(c => !frontSet.has(c.id));
    const next = [null, null, null, null, null, null];
    if (front[0]) next[0] = front[0].id;
    if (front[1]) next[1] = front[1].id;
    rest.slice(0, 2).forEach((c, i) => { next[2 + i] = c.id; });
    rest.slice(2, 4).forEach((c, i) => { next[4 + i] = c.id; });
    data.team = next;
    persist();
    return next.slice();
  }

  /* ============================================================
   * 卡牌对决牌库（10 张；最多 1 UR / 2 SSR / 3 SR，其余 R，允许同名重复）
   * ============================================================ */
  function deck() { return data.deck.slice(); }

  function deckValid() { return D.validateDeck(data.deck); }

  function updateDeck(arr) {
    if (!Array.isArray(arr)) return { ok: false, reason: 'invalid', errors: ['牌库数据无效'] };
    if (arr.length !== D.DECK_RULES.size) {
      return { ok: false, reason: 'size', errors: ['牌库必须正好 ' + D.DECK_RULES.size + ' 张卡牌'] };
    }
    const unowned = arr.filter(id => !has(id) || !D.getChar(id));
    if (unowned.length) return { ok: false, reason: 'unowned', errors: ['牌库中包含尚未拥有的角色'] };
    const v = D.validateDeck(arr);
    if (!v.ok) return { ok: false, reason: 'invalid', errors: v.errors, counts: v.counts };
    data.deck = arr.slice();
    persist();
    return { ok: true, deck: data.deck.slice(), counts: v.counts };
  }

  /** 一键自动组成合法牌库（优先 UR 1 / SSR 2 / SR 3，其余用 R 补足） */
  function autoDeck() {
    const next = D.buildDeckFromOwned(ownedIds());
    const v = D.validateDeck(next);
    if (v.ok) {
      data.deck = next.slice();
      persist();
    }
    return data.deck.slice();
  }

  function toggleSound() {
    data.settings.sound = !data.settings.sound;
    persist();
    return data.settings.sound;
  }

  function toggleMusic() {
    data.settings.music = !data.settings.music;
    persist();
    return data.settings.music;
  }

  /* ============================================================
   * 抽卡：基础概率 + 十连 SR 保底 + 70/160 抽保底 + 重复卡强化
   * ============================================================ */
  /**
   * 单抽结算（内部使用）：
   * 1) 保底计数 +1；
   * 2) 若 UR 计数达到 160 → 必出 UR；否则若 SSR 计数达到 70 → 必出 SSR；
   * 3) 否则按基础概率（十连第 10 抽且前 9 抽无 SR+ 时按保底概率）抽取；
   * 4) 抽到 UR 同时清空 SSR/UR 计数，抽到 SSR 清空 SSR 计数；
   * 5) 重复卡转为强化进度，满级后分解为星钻。
   */
  function pullOne(index, total, hasSRPlusSoFar, state) {
    data.pity.ssr += 1;
    data.pity.ur += 1;

    let tier;
    let forced = null;
    let guaranteedSR = false;
    if (data.pity.ur >= D.PITY.UR) {
      tier = 'UR';
      forced = 'UR';
    } else if (data.pity.ssr >= D.PITY.SSR) {
      tier = 'SSR';
      forced = 'SSR';
    } else if (total === 10 && index === 9 && !hasSRPlusSoFar) {
      tier = D.rollTierGuaranteed();
      guaranteedSR = true;
    } else {
      tier = D.rollTierBase();
    }

    const c = D.rollCharOfTier(tier);

    // 清空对应保底计数
    if (c.rarity === 'UR') { data.pity.ssr = 0; data.pity.ur = 0; }
    else if (c.rarity === 'SSR') { data.pity.ssr = 0; }

    // 重复卡 → 强化 or 满级分解
    const prev = data.owned[c.id] || 0;
    const isNew = prev === 0;
    data.owned[c.id] = prev + 1;
    const enh = ensureEnhance(c.id);
    const rule = D.ENHANCE_RULES[c.rarity];
    const levelBefore = enh.level;
    let enhanced = false;
    let refund = 0;
    let maxedDup = false;

    if (!isNew) {
      if (enh.level >= D.ENHANCE_MAX_LEVEL) {
        // 已满级：重复卡分解为星钻（与旧版重复分解规则一致）
        enh.progress = 0;
        refund = D.DUP_REFUND[c.rarity];
        data.crystals += refund;
        state.totalRefund += refund;
        maxedDup = true;
      } else {
        enh.progress += 1;
        if (enh.progress >= rule.need) {
          enh.progress = 0;
          enh.level = Math.min(D.ENHANCE_MAX_LEVEL, enh.level + 1);
          enhanced = true;
        }
      }
    }
    const levelAfter = enh.level;
    const progressAfter = enh.progress;
    const justMaxed = enhanced && levelAfter >= D.ENHANCE_MAX_LEVEL;

    data.stats.pulls += 1;
    data.stats[c.rarity.toLowerCase()] = (data.stats[c.rarity.toLowerCase()] || 0) + 1;
    if (enhanced) data.stats.enhanced = (data.stats.enhanced || 0) + 1;
    if (forced === 'SSR') data.stats.pitySSR = (data.stats.pitySSR || 0) + 1;
    if (forced === 'UR') data.stats.pityUR = (data.stats.pityUR || 0) + 1;

    return {
      charId: c.id, rarity: c.rarity, isNew, refund, index,
      enhanced, justMaxed, maxedDup, levelBefore, levelAfter, progressAfter,
      need: rule.need, pct: rule.pct, pity: forced, guaranteedSR,
      owned: data.owned[c.id]
    };
  }

  /**
   * 执行抽卡并立即写入存档。
   * @param {number} count 1 或 10
   */
  function pull(count) {
    const n = count === 10 ? 10 : (count === 1 ? 1 : 0);
    if (!n) return { ok: false, reason: 'bad-request' };
    const cost = n === 10 ? D.SUMMON_COST.ten : D.SUMMON_COST.single;
    if (data.crystals < cost) return { ok: false, reason: 'insufficient', cost, crystals: data.crystals };

    data.crystals -= cost;
    const state = { totalRefund: 0 };
    const results = [];
    let hasSRPlus = false;

    for (let i = 0; i < n; i++) {
      const item = pullOne(i, n, hasSRPlus, state);
      if (item.rarity !== 'R') hasSRPlus = true;
      results.push(item);
    }

    const totalRefund = state.totalRefund;
    data.stats.refunded = (data.stats.refunded || 0) + totalRefund;
    persist();

    return {
      ok: true, cost, count: n, results, totalRefund,
      crystals: data.crystals, guaranteed: n === 10,
      pityAfter: { ssr: data.pity.ssr, ur: data.pity.ur },
      serial: 'P' + Date.now().toString(36).toUpperCase()
    };
  }

  /* ============================================================
   * 兑换码
   * ============================================================ */
  function normalizeCode(raw) { return String(raw == null ? '' : raw).trim().toLowerCase(); }

  function hasRedeemed(raw) {
    const code = normalizeCode(raw);
    return !!(code && data.redeemedCodes.indexOf(code) >= 0);
  }

  /**
   * 兑换礼包码。每个码每个存档限一次；成功立即写入存档。
   * @returns {{ok:boolean, reason?:string, code?:string, diamonds?:number, pulls?:number, label?:string, crystals?:number}}
   */
  function redeem(rawCode) {
    const code = normalizeCode(rawCode);
    if (!code) return { ok: false, reason: 'empty' };
    const entry = D.REDEEM_CODES[code];
    if (!entry) return { ok: false, reason: 'invalid', code };
    if (hasRedeemed(code)) return { ok: false, reason: 'used', code };
    data.redeemedCodes.push(code);
    data.crystals += entry.diamonds;
    data.stats.redeemed = (data.stats.redeemed || 0) + 1;
    data.stats.redeemDiamonds = (data.stats.redeemDiamonds || 0) + entry.diamonds;
    persist();
    return { ok: true, code, diamonds: entry.diamonds, pulls: entry.pulls, label: entry.label, crystals: data.crystals };
  }

  /* ============================================================
   * 段位与战斗结算
   * ============================================================ */
  function rankInfo() {
    const tier = data.rank.tier;
    const rank = D.getRank(tier);
    const nextRank = D.RANKS[tier + 1] || null;
    const need = rank.need; // null 表示已是最高段位「苍穹」
    const wins = data.rank.wins;
    return {
      tier, rank, nextRank, wins, need,
      remaining: need == null ? 0 : Math.max(0, need - wins),
      isMax: need == null,
      progress: need == null ? 1 : Math.max(0, Math.min(1, wins / need)),
      totalRankedWins: data.rank.totalRankedWins,
      promotions: data.rank.promotions
    };
  }

  /**
   * 记录一场战斗并结算奖励。
   * @param {'normal'|'ranked'} mode
   * @param {boolean} win
   * @param {number} rounds
   */
  function recordBattle(mode, win, rounds) {
    mode = mode === 'ranked' ? 'ranked' : 'normal';
    const before = rankInfo();
    data.stats.battles = (data.stats.battles || 0) + 1;
    data.stats[mode + 'Battles'] = (data.stats[mode + 'Battles'] || 0) + 1;
    if (win) data.stats.wins = (data.stats.wins || 0) + 1;
    else data.stats.losses = (data.stats.losses || 0) + 1;

    let reward = 0;
    let promoted = null;
    let promoBonus = 0;

    if (win) {
      data.stats[mode + 'Wins'] = (data.stats[mode + 'Wins'] || 0) + 1;
      reward += mode === 'ranked' ? D.RULES.RANKED_WIN_REWARD : D.RULES.NORMAL_WIN_REWARD;
      if (mode === 'ranked') {
        const r = data.rank;
        r.totalRankedWins += 1;
        const cur = D.getRank(r.tier);
        r.wins += 1;
        if (cur.need != null && r.wins >= cur.need) {
          r.tier = Math.min(D.RANKS.length - 1, r.tier + 1);
          r.wins = 0;
          r.promotions += 1;
          promoted = D.getRank(r.tier);
          promoBonus = D.RULES.PROMO_BONUS;
          reward += promoBonus;
        }
      }
      data.crystals += reward;
    }
    persist();

    return {
      mode, win, reward, crystals: data.crystals,
      pullEquivalent: reward / D.RULES.CRYSTALS_PER_PULL,
      promoted, promoBonus, promoPullEquivalent: promoBonus / D.RULES.CRYSTALS_PER_PULL,
      rankBefore: before, rankAfter: rankInfo(), rounds
    };
  }

  /* ============================================================
   * 三幻兽 / 助战 / 巨兽讨伐
   * ============================================================ */
  function ownsBeast(id) { return !!(data.beasts && data.beasts[id]); }

  function ownedBeasts() {
    return D.BEASTS.filter(b => ownsBeast(b.id));
  }

  /** 当前助战兽配置（未解锁任何幻兽时返回 null） */
  function assist() {
    if (!data.assistId || !ownsBeast(data.assistId)) return null;
    return D.BEAST_MAP[data.assistId] || null;
  }

  function setAssist(id) {
    if (!id) {
      data.assistId = null;
      persist();
      return { ok: true, beast: null };
    }
    const beast = D.BEAST_MAP[id];
    if (!beast) return { ok: false, reason: 'invalid' };
    if (!ownsBeast(id)) return { ok: false, reason: 'locked', beast };
    data.assistId = id;
    persist();
    return { ok: true, beast };
  }

  /**
   * 记录一场巨兽讨伐战。
   * 首次击败某只巨兽：解锁该幻兽助战 + 奖励 10 抽（1000 星钻），并自动设为助战兽。
   * 重复击败：仍计胜场，但不再发放额外奖励。
   * @param {string} beastId
   * @param {boolean} win
   * @param {number} rounds
   */
  function recordRaid(beastId, win, rounds) {
    const beast = D.BEAST_MAP[beastId];
    if (!beast) return { ok: false, reason: 'invalid-beast' };
    data.stats.raidBattles = (data.stats.raidBattles || 0) + 1;
    if (win) data.stats.raidWins = (data.stats.raidWins || 0) + 1;
    let firstClear = false;
    let reward = 0;
    if (win && !data.beasts[beastId]) {
      firstClear = true;
      data.beasts[beastId] = true;
      reward = D.RULES.RAID_REWARD;
      data.crystals += reward;
      if (!data.assistId || !ownsBeast(data.assistId)) data.assistId = beastId;
    }
    persist();
    return {
      ok: true, mode: 'raid', win, beastId, beast, rounds,
      firstClear,
      reward,
      crystals: data.crystals,
      pullEquivalent: reward / D.RULES.CRYSTALS_PER_PULL,
      unlockedBeast: firstClear ? beast : null,
      assistId: data.assistId,
      stats: { raidWins: data.stats.raidWins, raidBattles: data.stats.raidBattles, ownedBeasts: ownedBeasts().length }
    };
  }

  function reset() {
    data = freshSave();
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { memoryOnly = true; }
    return data;
  }

  window.JT = window.JT || {};
  window.JT.Store = {
    get data() { return data; },
    get memoryOnly() { return memoryOnly; },
    persist, has, countOf, ownedIds, ownedCount, crystals, pullCount, team, teamIds, teamPower,
    teamStats, statsOf, enhanceOf,
    deck, deckValid, updateDeck, autoDeck,
    updateTeam, autoTeam, toggleSound, toggleMusic, pull, hasRedeemed, redeem,
    rankInfo, recordBattle, reset,
    ownsBeast, ownedBeasts, assist, setAssist, recordRaid,
    get assistId() { return assist() ? data.assistId : null; },
    get beasts() { return data.beasts; }
  };
})();
