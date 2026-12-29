/* ============================================================
 * 纪堂 2726 — 6V6 横版卡牌战斗引擎
 *
 * 规则摘要：
 *  - 每队每回合基础 8 颗源石（南风「扣6」可临时提升至 10 颗），回合结束清零。
 *  - 每个特殊技能消耗 2 颗源石；R 角色没有特殊技能。
 *  - 每回合先进入「指令阶段」：玩家手动点击角色/指令卡选择本回合释放技能的人，
 *    点击敌人可标记集火目标，然后点击「开始行动」。
 *  - 确认后敌方 AI 根据当前源石与我方剩余源石完成自己的指令，双方公开指令，
 *    所有存活角色按「先手」从高到低依次行动；未选技能的角色的自动普通攻击。
 *  - 南风：消耗 2、额外凝聚 4，净增 2 源石（按原卡“增加 2 颗”的净效果结算，上限 10）。
 *  - 酋长：消耗 2 并偷取敌方 2 颗源石，削减敌方本回合技能预算。
 *  - 胜负：一方全员阵亡；30 回合仍未分胜负则按双方剩余血量比例判定。
 * ============================================================ */
(function () {
  'use strict';

  const D = window.JT.Data;
  const FX = window.JT.FX;
  const Audio = window.JT.Audio;
  const Store = window.JT.Store;
  const RU = D.RULES;

  const STAGE_W = 1600;
  const STAGE_H = 900;
  const ROW_BOTTOM = [512, 742];
  const COL_X = { ally: [420, 280, 140], enemy: [1180, 1320, 1460] };
  const AUTO_PLAN_DELAY = 620;
  const AUTO_CONFIRM_DELAY = 560;

  let active = null;
  let tokenSeq = 0;
  let prefSpeed = 1;
  let prefAuto = false;
  let ui = null;
  let uiBound = false;

  /* ============================================================
   * 基础工具
   * ============================================================ */
  function isActive(S) {
    return !!S && active === S && S.token === tokenSeq && !S.aborted;
  }

  function wt(S, ms) {
    // actionBoost：36 人讨伐战中 AI 盟军队伍自动行动时加快节奏（玩家队伍与巨兽保持原速）
    return FX.wait(Math.max(0, ms / ((S.speed || 1) * (S.actionBoost || 1))));
  }

  function hasText(v) { return typeof v === 'string' && v.length > 0; }

  function escHtml(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (m) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
    });
  }

  /** 好友联机：可复现的随机数（mulberry32）。同一 seed 在双方客户端产生相同序列，保证规则随机结果一致 */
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

  /** 规则随机选目标：单机沿用 D.pick；好友联机使用本场种子随机 */
  function rngPick(S, list) {
    if (!list || !list.length) return null;
    if (S && S.mode === 'friend' && typeof S.rng === 'function') {
      return list[Math.floor(S.rng() * list.length) % list.length];
    }
    return D.pick(list);
  }

  function toast(msg, type) {
    if (window.JT.App && typeof window.JT.App.toast === 'function') window.JT.App.toast(msg, type);
  }

  function unitCenter(S, u) {
    return u.anchor || { x: 0, y: 0 };
  }

  function sourcePoint(S, side) {
    const el = side === 'ally' ? ui.allySource : ui.enemySource;
    return FX.domPoint(el);
  }

  function aliveOf(S, side) {
    return S.units.filter(u => u.side === side && u.alive);
  }

  function aliveEnemiesOf(S, side) {
    const list = aliveOf(S, side === 'ally' ? 'enemy' : 'ally');
    // 隐身状态下的角色无法被敌方锁定或命中（含单体与群体技能）
    return list.filter(u => !isStealthed(S, u));
  }

  /** 是否为玩家亲自指挥的角色：讨伐战 36 人联军中只有玩家自己的 6 人队伍（team = 0）可手动操作 */
  function isPlayerUnit(S, u) {
    return !!u && u.side === 'ally' && (!S.isRaid || u.team === 0);
  }

  /** 是否属于同一支队伍：普通 6V6 双方各自视为同一队；36 人讨伐战按 team 编号（0 玩家，1~5 AI 盟军）区分 */
  function sameTeam(a, u) {
    return !!a && !!u && a.side === u.side && a.team === u.team;
  }

  /** 与 u 同队且存活的角色列表（用于治疗 / 护盾 / 增益等只对本队生效的技能） */
  function teamAlliesOf(S, u) {
    return aliveOf(S, u.side).filter(x => sameTeam(x, u));
  }

  /** 隐身：美颌龙施放后，下回合（stealthRound === 当前回合）无法被敌方攻击或技能锁定/命中 */
  function isStealthed(S, u) {
    return !!(S && u && u.alive && u.stealthRound && S.round === u.stealthRound);
  }

  /** 酋长「我偷」偷取数量：基础 2 颗；随强化提升，Lv.5 满级为 5 颗（Lv0 2 / Lv1 3 / Lv2 3 / Lv3 4 / Lv4 4 / Lv5 5） */
  function stealAmount(u) {
    const lv = Math.max(0, Math.min(D.ENHANCE_MAX_LEVEL, (u && u.level) || 0));
    return Math.min(5, Math.max(2, Math.round(2 + lv * 0.6)));
  }

  /** 是否可被「心灵」控制：存活、未被控制、且不免疫控制（巨兽免疫） */
  function canControlTarget(t) {
    return !!t && t.alive && !t.immuneControl && !(t.controlledTurns > 0);
  }

  /** 当前每回合的基础起始源石（受上回合酋长偷取影响，可能低于 8） */
  function baseSources(S) {
    if (S && S.roundBase) return S.roundBase;
    return { ally: RU.BASE_SOURCES, enemy: RU.BASE_SOURCES };
  }

  /** 减攻下限：我方角色最低降至 100（基础攻击低于 100 者保持原攻击），敌方普通角色最低 0；巨兽免疫减攻；好友切磋双方对称（都按 100） */
  function weakenFloor(u) {
    if (!u) return 0;
    if (u.side === 'ally' || u.pvp) return Math.min(u.baseAtk || u.atk || 0, 100);
    return 0;
  }

  function canWeakenTarget(t) {
    return !!t && t.alive && !t.immuneWeaken && t.atk > weakenFloor(t);
  }

  /** 强化倍率：角色生命/攻击提升的百分比同样作用于伤害、护盾、回血类技能 */
  function enhanceMultOf(u) {
    const m = u && typeof u.mult === 'number' ? u.mult : 1;
    return m > 0 ? m : 1;
  }

  /** 强化后的技能数值：伤害 / 护盾 / 回血按角色强化倍率同比提升；禁锢每累计 +50% 提升 1 回合，最多 2 回合；酋长偷取随等级 2→5；其余技能不变 */
  function effectiveSkillValue(u, sk) {
    if (!sk) return 0;
    const base = sk.value || 0;
    const mult = enhanceMultOf(u);
    if (sk.type === 'stun') {
      const extra = Math.floor(((mult - 1) * 100 + 1e-6) / 50);
      return Math.max(1, Math.min(2, (base || 1) + extra));
    }
    if (sk.type === 'steal') return stealAmount(u);
    const scaleTypes = ['aoe', 'laser', 'firststrike', 'shield', 'heal', 'selfshield', 'snipe', 'boss_final', 'boss_flame', 'boss_star'];
    if (scaleTypes.indexOf(sk.type) >= 0) {
      return Math.max(1, Math.round(base * mult));
    }
    return base;
  }

  /**
   * 行动顺序（v5）：
   *  1. 本回合选择了「打卡」（type = firststrike）的存活角色最先行动；双方都有打卡时，
   *     按「投币先手方 → 队内顺位」排序；
   *  2. 其余角色按投币结果分成两个阵营行动块：先手方的整队先行动，再由后手方行动；
   *  3. 我方队内顺序由右键点击决定：被右键置顶的角色按点击先后排在最前，其余按先手值降序；
   *     敌方仍按先手值降序（同值按阵位）。先手值相同再按阵位排序。
   */
  function teamOrder(S, side) {
    const list = aliveOf(S, side).slice();
    if (side === 'ally') {
      const pins = (S.manualOrder || []).map(uid => S.byUid[uid])
        .filter(u => u && u.alive && u.side === 'ally');
      const pinSet = new Set(pins.map(u => u.uid));
      const rest = list.filter(u => !pinSet.has(u.uid))
        .sort((a, b) => (b.spd - a.spd) || (a.slot - b.slot));
      return pins.concat(rest);
    }
    return list.sort((a, b) => (b.spd - a.spd) || (a.slot - b.slot));
  }

  function getActionOrder(S) {
    const firstSide = S.firstSide === 'enemy' ? 'enemy' : 'ally';
    const sides = [firstSide, firstSide === 'ally' ? 'enemy' : 'ally'];
    const team = { ally: teamOrder(S, 'ally'), enemy: teamOrder(S, 'enemy') };
    const isDaka = (u) => {
      if (!u.alive || !u.char.skill || u.char.skill.type !== 'firststrike') return false;
      if (u.side === 'ally') return (S.allyPlan || []).indexOf(u.uid) >= 0;
      return S.phase !== 'command' && (S.enemyPlan || []).indexOf(u.uid) >= 0;
    };
    const daka = [];
    const rest = [];
    const dakaSet = new Set();
    sides.forEach(side => team[side].forEach(u => { if (isDaka(u)) { daka.push(u); dakaSet.add(u.uid); } }));
    sides.forEach(side => team[side].forEach(u => { if (!dakaSet.has(u.uid)) rest.push(u); }));
    return daka.concat(rest).map(u => u.uid);
  }

  /** 我方右键顺位：再次右键取消置顶；仅指令阶段可用（好友切磋为双方对称，不支持右键顺位） */
  function toggleOrderPin(S, uid) {
    if (!isActive(S) || S.phase !== 'command') return;
    if (S.mode === 'friend') {
      toast('好友切磋统一按先手值与站位排序，不支持右键调整顺位', 'info');
      return;
    }
    const u = S.byUid[uid];
    if (!u || u.side !== 'ally' || !u.alive) return;
    if (S.auto) setAuto(S, false);
    if (!S.manualOrder) S.manualOrder = [];
    const idx = S.manualOrder.indexOf(uid);
    const p = unitCenter(S, u);
    if (idx >= 0) {
      S.manualOrder.splice(idx, 1);
      Audio.play('deselect');
      toast(u.char.name + ' 已取消右键置顶顺位', 'info');
      FX.ring(p.x, p.y, { r0: 86, r1: 62, color: '#bdb6d8', width: 3, life: 0.34 / S.speed });
    } else {
      S.manualOrder.push(uid);
      Audio.play('select');
      const pos = getActionOrder(S).indexOf(uid) + 1;
      toast(u.char.name + ' 已置顶为第 ' + pos + ' 顺位出手（再次右键取消）', 'success');
      FX.ring(p.x, p.y, { r0: 84, r1: 60, color: '#ffd166', width: 4, life: 0.4 / S.speed });
      FX.sparkleField(p.x - 58, p.x + 58, p.y - 66, p.y + 34, 8, ['#ffd166', '#ffffff'], 0.7 / S.speed);
    }
    refreshCommandUI(S);
  }

  function resetManualOrder(S) {
    if (!isActive(S) || S.phase !== 'command') return;
    if (!S.manualOrder || !S.manualOrder.length) return;
    S.manualOrder = [];
    Audio.play('deselect');
    toast('已清除右键顺位，恢复按先手值排序', 'info');
    refreshCommandUI(S);
  }

  /** 当前战况下该角色的技能是否满足施放条件（用于指令阶段的可选状态与禁用提示） */
  function skillAvailable(S, u) {
    if (!u || !u.alive || u.stun > 0 || !u.char.skill) return false;
    const sk = u.char.skill;
    if (sk.type === 'heal') {
      return S.units.some(x => sameTeam(x, u) && x.alive && x.hp < x.maxHp);
    }
    if (sk.type === 'weaken') {
      return S.units.some(x => x.side !== u.side && canWeakenTarget(x));
    }
    if (sk.type === 'stun') {
      return S.units.some(x => x.side !== u.side && x.alive && x.stun <= 0 && !x.immuneStun);
    }
    if (sk.type === 'control') {
      return S.units.some(x => x.side !== u.side && canControlTarget(x));
    }
    if (sk.type === 'snipe') {
      return !!frontTarget(S, u.side === 'ally' ? 'enemy' : 'ally');
    }
    if (sk.type === 'atkup') {
      return teamAlliesOf(S, u).length > 0;
    }
    return true;
  }

  function skillUnavailableText(u, S) {
    if (u && u.char.skill && u.char.skill.type === 'heal') return '本队无人受伤 · 无需治疗';
    if (u && u.char.skill && u.char.skill.type === 'weaken') {
      const foes = S ? S.units.filter(x => x.side !== u.side && x.alive) : [];
      if (foes.length && foes.every(x => x.immuneWeaken)) return '巨兽免疫减攻';
      if (foes.length && foes.every(x => x.atk <= weakenFloor(x))) return '敌方攻击已降至下限';
      return '敌方攻击已归零';
    }
    if (u && u.char.skill && u.char.skill.type === 'stun') return '巨兽免疫禁锢';
    if (u && u.char.skill && u.char.skill.type === 'control') {
      const foes = S ? S.units.filter(x => x.side !== u.side && x.alive) : [];
      if (foes.length && foes.every(x => x.immuneControl)) return '巨兽免疫控制';
      return '当前没有可控制的敌方角色';
    }
    if (u && u.char.skill && u.char.skill.type === 'snipe') return '敌方没有可攻击目标';
    if (u && u.char.skill && u.char.skill.type === 'atkup') return '本队没有可增益角色';
    return '当前无法施放';
  }

  /** 普通攻击默认目标：最靠前排（col 最小）中当前血量最低者 */
  function frontTarget(S, targetSide) {
    // 隐身角色不会被选为目标（包括普通攻击与单体技能）
    const list = aliveOf(S, targetSide).filter(u => !isStealthed(S, u));
    if (!list.length) return null;
    const minCol = Math.min.apply(null, list.map(u => u.col));
    const colList = list.filter(u => u.col === minCol);
    colList.sort((a, b) => a.hp - b.hp || a.slot - b.slot);
    return colList[0];
  }

  function chooseBasicTarget(S, u) {
    const targetSide = u.side === 'ally' ? 'enemy' : 'ally';
    const focusUid = u.side === 'ally' ? S.focusUid : S.focusEnemyUid;
    if (focusUid) {
      const f = S.byUid[focusUid];
      if (f && f.side === targetSide && f.alive && !isStealthed(S, f)) return f;
    }
    return frontTarget(S, targetSide);
  }

  /** 指定单体目标：优先集火目标（且未被隐身规避），否则最靠前排血量最低者；好友联机双方各自拥有集火目标 */
  function chooseDesignatedTarget(S, u) {
    const targetSide = u.side === 'ally' ? 'enemy' : 'ally';
    const focusUid = u.side === 'ally' ? S.focusUid : S.focusEnemyUid;
    if (focusUid) {
      const f = S.byUid[focusUid];
      if (f && f.side === targetSide && f.alive && !isStealthed(S, f)) return f;
    }
    return frontTarget(S, targetSide);
  }

  /** 被心灵控制的角色下一次行动的目标：攻击其原队友（排除自己与隐身单位） */
  function controlledTarget(S, u) {
    const list = aliveOf(S, u.side).filter(x => x !== u && !isStealthed(S, x));
    if (!list.length) return null;
    const minCol = Math.min.apply(null, list.map(x => x.col));
    const colList = list.filter(x => x.col === minCol);
    colList.sort((a, b) => a.hp - b.hp || a.slot - b.slot);
    return colList[0];
  }

  /* ============================================================
   * 源石预算模拟与 AI 指令规划
   * ============================================================ */
  /**
   * 模拟一套指令（同一角色最多一次）。
   * 为消除点击顺序带来的预算歧义，经济型技能（南风、酋长）始终先于普通技能结算。
   * @returns {{own:number, enemy:number, valid:boolean, reason:string, ordered:Array, stolenTotal:number}}
   */
  function simulatePlan(planUids, byUid, startOwn, startEnemy) {
    const units = (planUids || []).map(uid => byUid[uid]).filter(Boolean);
    const charge = units.find(u => u.char.skill && u.char.skill.type === 'charge');
    const steal = units.find(u => u.char.skill && u.char.skill.type === 'steal');
    const others = units.filter(u => u !== charge && u !== steal);
    const ordered = [];
    if (charge) ordered.push(charge);
    if (steal) ordered.push(steal);
    ordered.push.apply(ordered, others);

    let own = startOwn;
    let enemy = startEnemy;
    let valid = true;
    let reason = '';
    let stolenTotal = 0;
    const allUnits = Object.keys(byUid).map(k => byUid[k]).filter(Boolean);

    for (let i = 0; i < ordered.length; i++) {
      const u = ordered[i];
      const sk = u.char.skill;
      if (!sk) { valid = false; reason = 'no-skill'; break; }
      if (own < RU.SKILL_COST) { valid = false; reason = 'source'; break; }
      // 战前校验：治疗需要本队至少有一名受伤角色；魅惑需要敌方至少有一名攻击力 > 0 的角色
      if (sk.type === 'heal') {
        const wounded = allUnits.some(x => sameTeam(x, u) && x.alive && x.hp < x.maxHp);
        if (!wounded) { valid = false; reason = 'no-wounded'; break; }
      } else if (sk.type === 'weaken') {
        const foesAll = allUnits.filter(x => x.side !== u.side && x.alive);
        const canW = foesAll.some(x => canWeakenTarget(x));
        if (!canW) {
          valid = false;
          reason = (foesAll.length && foesAll.every(x => x.immuneWeaken)) ? 'weaken-immune' : 'no-attack';
          break;
        }
      } else if (sk.type === 'stun') {
        const canStun = allUnits.some(x => x.side !== u.side && x.alive && x.stun <= 0 && !x.immuneStun);
        if (!canStun) { valid = false; reason = 'no-stun-target'; break; }
      } else if (sk.type === 'control') {
        const canControl = allUnits.some(x => x.side !== u.side && canControlTarget(x));
        if (!canControl) {
          valid = false;
          const foesAll = allUnits.filter(x => x.side !== u.side && x.alive);
          reason = (foesAll.length && foesAll.every(x => x.immuneControl)) ? 'control-immune' : 'no-control-target';
          break;
        }
      }
      if (sk.type === 'charge') {
        // 南风「扣6」：消耗 2、额外凝聚 4，净增 2（上限 10）。
        // 这样“增加 2 颗”按净效果生效，避免消耗 2 又获得 2 导致技能毫无收益。
        own = Math.min(RU.SOURCE_CAP, own - RU.SKILL_COST + 4);
      } else if (sk.type === 'steal') {
        // 酋长「我偷」：自身获得偷取的源石（上限 10），敌方当前回合源石不变；结算时使敌方下回合起始源石 -N
        const take = stealAmount(u);
        own = Math.min(RU.SOURCE_CAP, own - RU.SKILL_COST + take);
        stolenTotal += take;
      } else {
        own -= RU.SKILL_COST;
      }
    }
    return { own, enemy, valid, reason, ordered, stolenTotal };
  }

  function aiPlan(S, side, ownStart, enemyStart, opts) {
    opts = opts || {};
    const allowed = opts.units ? new Set(opts.units) : null;

    // 巨兽讨伐战：Boss 只按冷却释放专属技能，不参与常规技能规划、不消耗源石（即使源石被酋长偷取也能正常施放）
    if (S.isRaid && side === 'enemy') {
      const boss = S.units.find(u => u.side === 'enemy' && u.alive && u.char.isBoss);
      const empty = simulatePlan([], S.byUid, ownStart, enemyStart);
      if (boss && boss.skillCooldown <= 0) return { order: [boss.uid], sim: empty };
      return { order: [], sim: empty };
    }

    const mine = aliveOf(S, side).filter(u => !allowed || allowed.has(u.uid));
    const foes = aliveOf(S, side === 'ally' ? 'enemy' : 'ally').filter(f => !isStealthed(S, f));

    // 评估每个常规技能的战术价值，越靠前优先级越高
    const regular = [];
    mine.forEach(u => {
      const sk = u.char.skill;
      if (!sk) return;
      let useful = false;
      let prio = 0;
      if (sk.type === 'aoe') {
        useful = foes.length > 0;
        prio = sk.value >= 300 ? 100 : 85;
      } else if (sk.type === 'laser') {
        useful = foes.length > 0;
        prio = 78;
      } else if (sk.type === 'shield') {
        useful = mine.length >= 2;
        prio = 72;
      } else if (sk.type === 'stun') {
        useful = foes.some(f => f.stun <= 0 && !f.immuneStun);
        prio = 66;
      } else if (sk.type === 'firststrike') {
        useful = foes.length > 0;
        prio = 106;
      } else if (sk.type === 'heal') {
        useful = mine.some(a => a.hp < a.maxHp);
        prio = 93;
      } else if (sk.type === 'weaken') {
        useful = foes.some(f => canWeakenTarget(f));
        prio = 64;
      } else if (sk.type === 'selfshield') {
        useful = u.shield < 400;
        prio = 68;
      } else if (sk.type === 'snipe') {
        useful = foes.length > 0;
        prio = 96;
      } else if (sk.type === 'control') {
        useful = foes.some(f => canControlTarget(f));
        prio = 70;
      } else if (sk.type === 'atkup') {
        useful = mine.length > 0;
        prio = 74;
      } else if (sk.type === 'stealth') {
        useful = u.stealthRound !== S.round + 1;
        prio = 67;
      }
      if (useful) regular.push({ uid: u.uid, prio });
    });
    regular.sort((a, b) => b.prio - a.prio || a.uid.localeCompare(b.uid));

    const chief = mine.find(u => u.char.skill && u.char.skill.type === 'steal');
    const nan = mine.find(u => u.char.skill && u.char.skill.type === 'charge');
    const plan = [];

    // 巨兽讨伐战：AI 盟军队伍按本队 8 源石预算独立规划技能（由 opts.units 限定本队成员）
    (opts.preset || []).forEach(uid => {
      if (plan.indexOf(uid) >= 0) return;
      const u = S.byUid[uid];
      if (!u || !u.alive || u.side !== side) return;
      const test = simulatePlan(plan.concat(uid), S.byUid, ownStart, enemyStart);
      if (test.valid) plan.push(uid);
    });

    // 酋长：偷取源石补充本队并让敌方下回合起始源石减少（只要本队有 2 颗即可施放）
    if (chief && plan.indexOf(chief.uid) < 0 && ownStart >= RU.SKILL_COST) {
      const test = simulatePlan(plan.concat(chief.uid), S.byUid, ownStart, enemyStart);
      if (test.valid) plan.push(chief.uid);
    }

    // 南风：只有在她多提供的 2 颗源石能让队伍多放一个常规技能时才值得放弃普攻
    const baseSim = simulatePlan(plan, S.byUid, ownStart, enemyStart);
    const baseCap = baseSim.valid ? Math.floor(baseSim.own / RU.SKILL_COST) : 0;
    if (nan && plan.indexOf(nan.uid) < 0 && baseSim.valid && baseSim.own >= RU.SKILL_COST && regular.length > baseCap) {
      const withNan = simulatePlan(plan.concat(nan.uid), S.byUid, ownStart, enemyStart);
      if (withNan.valid && Math.floor(withNan.own / RU.SKILL_COST) > baseCap) plan.push(nan.uid);
    }

    for (let i = 0; i < regular.length; i++) {
      if (plan.indexOf(regular[i].uid) >= 0) continue;
      const test = simulatePlan(plan.concat(regular[i].uid), S.byUid, ownStart, enemyStart);
      if (test.valid) plan.push(regular[i].uid);
    }

    const sim = simulatePlan(plan, S.byUid, ownStart, enemyStart);
    return { order: plan, sim };
  }

  function reasonText(reason) {
    if (reason === 'source') return '源石不足：释放技能需要 2 颗源石';
    if (reason === 'no-enemy-source') return '敌方已没有源石可偷，无法施放「我偷」';
    if (reason === 'no-wounded') return '本队没有受伤的角色，暂时无需治疗';
    if (reason === 'no-attack') return '敌方攻击力已降至下限，无需再施放「魅惑」';
    if (reason === 'weaken-immune') return '巨兽免疫减攻，无法对巨兽施放「魅惑」';
    if (reason === 'no-stun-target') return '巨兽免疫禁锢，无需施放「天道意志」';
    if (reason === 'control-immune') return '巨兽免疫控制，无法施放「心灵」';
    if (reason === 'no-control-target') return '当前没有可控制的敌方角色';
    if (reason === 'no-skill') return '该角色没有特殊技能';
    return '当前无法选择该技能';
  }

  /* ============================================================
   * 界面刷新
   * ============================================================ */
  function pipsHtml(count) {
    let html = '';
    for (let i = 0; i < RU.SOURCE_CAP; i++) {
      html += '<i class="' + (i < count ? 'on' : '') + (i >= RU.BASE_SOURCES ? ' extra' : '') + '"></i>';
    }
    return html;
  }

  function sumSide(S, side) {
    let hp = 0, max = 0;
    S.units.forEach(u => { if (u.side === side) { hp += u.hp; max += u.maxHp; } });
    return { hp, max };
  }

  function updateHud(S) {
    if (!ui || !isActive(S)) return;
    let allySrc = S.sources.ally;
    let enemySrc = S.sources.enemy;
    if (S.phase === 'command') {
      const bs = baseSources(S);
      const sim = simulatePlan(S.allyPlan, S.byUid, bs.ally, bs.enemy);
      allySrc = sim.own;
      enemySrc = sim.enemy;
    }
    allySrc = Math.max(0, Math.round(allySrc));
    enemySrc = Math.max(0, Math.round(enemySrc));

    ui.allySrcNum.textContent = allySrc;
    ui.enemySrcNum.textContent = enemySrc;
    ui.allySrcPips.innerHTML = pipsHtml(allySrc);
    ui.enemySrcPips.innerHTML = pipsHtml(enemySrc);

    const a = sumSide(S, 'ally');
    const e = sumSide(S, 'enemy');
    ui.allyHpText.textContent = 'HP ' + a.hp + ' / ' + a.max;
    ui.enemyHpText.textContent = 'HP ' + e.hp + ' / ' + e.max;
    ui.allyTeamHp.style.width = (a.max ? Math.max(0, Math.min(100, a.hp / a.max * 100)) : 0) + '%';
    ui.enemyTeamHp.style.width = (e.max ? Math.max(0, Math.min(100, e.hp / e.max * 100)) : 0) + '%';

    if (S.isRaid) {
      const total = S.units.filter(u => u.side === 'ally').length;
      ui.allyHudName.textContent = '讨伐联军 · 我的队伍 + 5 支 AI 盟军（' + total + ' 人）';
      ui.enemyHudName.textContent = S.raidBeast ? '巨兽 · ' + S.raidBeast.title + ' ' + S.raidBeast.name : '巨兽';
    } else {
      ui.allyHudName.textContent = '我的编队';
      ui.enemyHudName.textContent = S.enemy && S.enemy.name ? S.enemy.name : '随机 AI';
    }
    if (ui.hudFirst) {
      const known = !!S.firstSide;
      ui.hudFirst.classList.toggle('hidden', !known);
      ui.hudFirst.classList.toggle('ally', S.firstSide === 'ally');
      ui.hudFirst.classList.toggle('enemy', S.firstSide === 'enemy');
      ui.hudFirst.textContent = known ? '先手 · ' + (S.firstSide === 'ally' ? '我方' : '敌方') : '';
    }
    ui.hudRound.textContent = String(Math.max(0, S.round)).padStart(2, '0');
    const phaseMap = {
      intro: '准备阶段', command: '指令阶段 · 选定技能', reveal: '敌方指令公开',
      resolving: '行动结算中', result: '战斗结束'
    };
    ui.hudPhase.textContent = phaseMap[S.phase] || '准备阶段';
    ui.hudPhase.dataset.phase = S.phase;
  }

  function updateUnitDom(S, u) {
    if (!u || !u.el) return;
    const el = u.el;
    const hpPct = Math.max(0, Math.min(100, (u.hp / u.maxHp) * 100));
    const shieldPct = Math.max(0, Math.min(100 - hpPct, (u.shield / u.maxHp) * 100));
    const isRaidMate = !!(S.isRaid && u.side === 'ally' && u.team > 0);
    el.classList.toggle('dead', !u.alive);
    el.classList.toggle('queued', !!u.queued);
    el.classList.toggle('focused', S.focusUid === u.uid);
    el.classList.toggle('pinned', u.side === 'ally' && (S.manualOrder || []).indexOf(u.uid) >= 0);
    el.classList.toggle('can-cast', isPlayerUnit(S, u) && S.phase === 'command' && skillAvailable(S, u));
    el.classList.toggle('can-target', u.side === 'enemy' && u.alive && S.phase === 'command');
    el.classList.toggle('is-acting', S.activeUid === u.uid);
    el.classList.toggle('no-skill', !u.char.skill);
    el.classList.toggle('stunned', u.stun > 0 && u.alive);
    el.classList.toggle('burning', u.burnTurns > 0 && u.alive);
    el.classList.toggle('stealthed', isStealthed(S, u));
    el.classList.toggle('controlled', u.controlledTurns > 0 && u.alive);
    el.classList.toggle('ai-mate', isRaidMate);
    if (u.hpFill) u.hpFill.style.width = hpPct + '%';
    if (u.shieldFill) {
      u.shieldFill.style.left = hpPct + '%';
      u.shieldFill.style.width = shieldPct + '%';
    }
    if (u.hpText) u.hpText.textContent = Math.max(0, u.hp) + ' / ' + u.maxHp;
    if (u.shieldTag) {
      u.shieldTag.classList.toggle('show', u.shield > 0 && u.alive);
      if (u.shieldNum) u.shieldNum.textContent = u.shield;
    }
    if (u.stunTag) u.stunTag.classList.toggle('show', u.stun > 0 && u.alive);
    if (u.atkTag) {
      const down = Math.max(0, (u.baseAtk || u.atk) - u.atk);
      u.atkTag.classList.toggle('show', down > 0 && u.alive);
      if (u.atkTagNum) u.atkTagNum.textContent = down;
    }
    if (u.atkUpTag) {
      const up = Math.max(0, u.atk - (u.baseAtk || u.atk));
      u.atkUpTag.classList.toggle('show', up > 0 && u.alive);
      if (u.atkUpNum) u.atkUpNum.textContent = up;
    }
    if (u.mindTag) u.mindTag.classList.toggle('show', u.controlledTurns > 0 && u.alive);
    if (u.stealthTag) u.stealthTag.classList.toggle('show', isStealthed(S, u));
    if (u.burnTag) {
      const burning = u.burnTurns > 0 && u.alive;
      u.burnTag.classList.toggle('show', burning);
      if (u.burnNum) u.burnNum.textContent = u.burnValue || 100;
      if (u.burnTurnEl) u.burnTurnEl.textContent = u.burnTurns;
    }
    if (u.cdTag) {
      const txt = u.cdTag.querySelector('.boss-cd-text');
      const ready = (u.skillCooldown || 0) <= 0;
      u.cdTag.classList.toggle('ready', ready);
      if (txt) txt.textContent = ready ? '终极技能 · 就绪' : '终极技能 · 冷却 ' + u.skillCooldown + ' 回合';
    }
  }

  function chipSkillStatus(u) {
    const t = u.char.skill.type;
    if (t === 'charge') return '技能 · 净增2';
    if (t === 'steal') return '技能 · 偷取' + stealAmount(u);
    if (t === 'firststrike') return '技能 · 先手';
    if (t === 'heal') return '技能 · 治疗';
    if (t === 'weaken') return '技能 · 削弱';
    if (t === 'selfshield') return '技能 · 护盾';
    if (t === 'snipe') return '技能 · 指定单体';
    if (t === 'control') return '技能 · 心灵控制';
    if (t === 'atkup') return '技能 · 全队加攻';
    if (t === 'stealth') return '技能 · 隐身';
    return '技能 · 消耗2';
  }

  function renderChips(S) {
    // 底部指令栏只显示玩家自己队伍的 6 名角色；5 支 AI 盟军队伍自动行动
    const allies = S.units.filter(u => isPlayerUnit(S, u)).sort((a, b) => a.slot - b.slot);
    ui.cmdChips.innerHTML = allies.map(u => {
      let status = '普通攻击';
      let cls = '';
      if (S.phase === 'command') {
        if (!u.alive) { status = '已阵亡'; cls = 'dead'; }
        else if (u.controlledTurns > 0 && u.controlledSide && u.controlledSide !== u.side) { status = '心灵控制中 · 下回合攻击队友'; cls = 'stunned'; }
        else if (u.stun > 0) { status = '禁锢 · 无法行动'; cls = 'stunned'; }
        else if (!u.char.skill) { status = '无特殊技能'; cls = 'noskill'; }
        else if (!skillAvailable(S, u)) { status = skillUnavailableText(u, S); cls = 'noskill'; }
        else if (S.allyPlan.indexOf(u.uid) >= 0) { status = chipSkillStatus(u); cls = 'selected'; }
      } else if (S.phase === 'result') {
        if (!u.alive) { status = '已阵亡'; cls = 'dead'; }
        else if (S.allyPlan.indexOf(u.uid) >= 0) { status = '技能已释放'; cls = 'done'; }
        else { status = '已行动'; cls = 'done'; }
      } else {
        if (!u.alive) { status = '已阵亡'; cls = 'dead'; }
        else if (S.activeUid === u.uid) {
          status = S.allyPlan.indexOf(u.uid) >= 0 ? '施放技能' : '普通攻击';
          cls = 'acting';
        } else if (u.acted) {
          status = S.allyPlan.indexOf(u.uid) >= 0 ? '技能已释放' : '已行动';
          cls = 'done';
        } else if (u.stun > 0) { status = '禁锢 · 无法行动'; cls = 'stunned'; }
        else if (S.allyPlan.indexOf(u.uid) >= 0) { status = chipSkillStatus(u); cls = 'selected'; }
      }
      const lockedMate = false;
      const controlled = !!(u.controlledTurns > 0 && u.controlledSide && u.controlledSide !== u.side);
      const lockedFriend = S.mode === 'friend' && S.friendSubmitted;
      const disabled = (S.phase !== 'command' || controlled || lockedFriend || !skillAvailable(S, u)) ? ' disabled' : '';
      const cost = u.char.skill
        ? '<span class="chip-cost"><svg><use href="#i-crystal"></use></svg>2</span>'
        : '<span class="chip-cost chip-cost-none">—</span>';
      const chipMax = u.maxed ? ' chip-max' : '';
      const chipTitle = u.char.name + ' · Lv.' + (u.level || 0) + ' · ' + (u.char.skill ? u.char.skill.name + '（消耗2源石）' : '无特殊技能') + ' · HP ' + u.maxHp + ' / ATK ' + u.baseAtk + (lockedMate ? ' · AI 队友自动行动（右键可调整出手顺位）' : ' · 左键选技能 / 右键调整顺位');
      return '<button class="cmd-chip rarity-' + u.char.rarity + ' ' + cls + chipMax + (lockedMate ? ' ai-mate' : '') + '" data-uid="' + u.uid + '"' + disabled +
        ' title="' + chipTitle + '">' +
        '<span class="chip-ava" style="background-image:url(\'' + u.char.img + '\')"><i class="chip-rar">' + u.char.rarity + '</i></span>' +
        '<span class="chip-info"><b>' + u.char.name + '</b><em>' + status + '</em></span>' + cost +
        '</button>';
    }).join('');
  }

  function updateCommandBar(S) {
    const isCmd = S.phase === 'command';
    ui.cmdBar.classList.toggle('is-command', isCmd);
    ui.cmdBar.classList.toggle('is-resolving', S.phase === 'reveal' || S.phase === 'resolving');
    ui.cmdBar.classList.toggle('is-result', S.phase === 'result');

    if (S.phase === 'command' && S.mode === 'friend') {
      const remoteReady = !!(S.friendRemoteReady || (S.friendPlansByRound && S.friendPlansByRound[S.round]));
      const secs = S.friendLeft == null ? 30 : S.friendLeft;
      ui.cmdTitle.textContent = '好友切磋 · 指令阶段';
      ui.cmdCount.textContent = S.friendSubmitted ? '已提交 · 等待对手' : ('已选 ' + S.allyPlan.length + ' 人');
      ui.cmdHint.textContent = '左键选技能（2 源石）· 点击敌方集火 · 双方同时提交后公开结算';
      ui.cmdSubhint.textContent = (S.friendSubmitted
        ? (remoteReady ? '双方指令已齐 · 即将开战…' : '你的指令已提交，等待对手选择…')
        : (remoteReady ? '对手已提交 · 请选择并提交你的指令' : '隐藏选择，等待双方提交指令') +
          ' · 倒计时 ' + secs + ' 秒 · 先手：' + (S.firstSide === 'enemy' ? '对手' : '我方'));
      ui.startLabel.textContent = S.friendSubmitted ? '已提交 · 等待对手' : '提交指令';
      ui.btnStart.disabled = !!S.friendSubmitted;
    } else if (S.phase === 'command') {
      ui.cmdTitle.textContent = '指令阶段';
      ui.cmdCount.textContent = S.isRaid
        ? ('我的队伍已选 ' + S.allyPlan.length + ' 人 · AI 盟军 30 人自动')
        : ('已选 ' + S.allyPlan.length + ' 人');
      ui.cmdHint.textContent = S.isRaid
        ? '左键选自己队伍技能（2 源石）· 5 支 AI 盟军自动行动 · 右键可调整我方顺位'
        : '左键选技能（2 源石）· 右键点我方角色定出手顺位';
      ui.cmdSubhint.textContent = (S.focusUid && S.byUid[S.focusUid]
        ? '集火：' + S.byUid[S.focusUid].char.name + ' · 点击敌人更改'
        : '点击敌方标记集火') + ' · 先手：' + (S.firstSide === 'enemy' ? '敌方' : '我方');
      ui.startLabel.textContent = S.isRaid ? '开始讨伐' : '开始行动';
      ui.btnStart.disabled = false;
    } else if (S.phase === 'reveal' || S.phase === 'resolving') {
      ui.cmdTitle.textContent = '行动结算';
      const total = S.order.length || 0;
      const cur = S.phase === 'reveal' ? 0 : Math.min((S.orderIndex >= 0 ? S.orderIndex + 1 : 0), total);
      ui.cmdCount.textContent = '行动 ' + cur + ' / ' + total;
      ui.cmdHint.textContent = S.mode === 'friend'
        ? '好友切磋 · 双方指令已公开，按先手方整队顺序依次行动'
        : '按投币先手方阵营块与右键顺位依次行动，已选技能自动释放';
      ui.cmdSubhint.textContent = S.mode === 'friend'
        ? '观战中 · 可点击右上角切换本地动画速度'
        : '观战中 · 可点击右上角切换速度或开启自动指挥';
      ui.startLabel.textContent = '结算中…';
      ui.btnStart.disabled = true;
    } else if (S.phase === 'intro') {
      ui.cmdTitle.textContent = '准备阶段';
      ui.cmdCount.textContent = S.isRaid ? '36 人联军入场中' : '';
      ui.cmdHint.textContent = S.mode === 'friend'
        ? '好友切磋 · 双方队伍入场中…'
        : (S.isRaid ? '1 名玩家 + 5 名 AI 队友各自携带 6 人队伍入场…' : '双方队伍正在入场…');
      ui.cmdSubhint.textContent = S.mode === 'friend'
        ? '投币决定先手 · 随后双方同时选择并提交本回合指令'
        : '即将进入指令阶段，请准备选择技能';
      ui.startLabel.textContent = '准备中…';
      ui.btnStart.disabled = true;
    } else if (S.mode === 'friend') {
      ui.cmdTitle.textContent = '好友切磋结束';
      ui.cmdCount.textContent = '';
      ui.cmdHint.textContent = '本局好友切磋已结束，请查看结算结果';
      ui.cmdSubhint.textContent = '返回房间后双方再次准备即可再来一局';
      ui.startLabel.textContent = '战斗结束';
      ui.btnStart.disabled = true;
    } else {
      ui.cmdTitle.textContent = '战斗结束';
      ui.cmdCount.textContent = '';
      ui.cmdHint.textContent = '对决已结束，请查看结算结果';
      ui.cmdSubhint.textContent = '可点击「再战一场」迎战新的随机对手';
      ui.startLabel.textContent = '战斗结束';
      ui.btnStart.disabled = true;
    }

    const focused = S.focusUid ? S.byUid[S.focusUid] : null;
    ui.cmdFocus.classList.toggle('active', !!(focused && focused.alive && S.phase === 'command'));
    ui.cmdFocusText.textContent = focused && focused.alive ? '集火：' + focused.char.name : '集火：未指定';
    ui.cmdFocus.disabled = !(isCmd && focused && focused.alive) || (S.mode === 'friend' && S.friendSubmitted);

    if (ui.btnResetOrder) {
      const hasPins = !!(S.manualOrder && S.manualOrder.length);
      if (S.mode === 'friend') {
        ui.btnResetOrder.disabled = true;
        ui.btnResetOrder.classList.remove('active');
        ui.btnResetOrder.innerHTML = '<svg><use href="#i-reset"></use></svg><span>好友切磋按先手值与站位自动排序</span>';
      } else {
        ui.btnResetOrder.disabled = !(isCmd && hasPins);
        ui.btnResetOrder.classList.toggle('active', hasPins);
        ui.btnResetOrder.innerHTML = '<svg><use href="#i-reset"></use></svg><span>' + (hasPins ? '重置右键顺位（' + S.manualOrder.length + '）' : '右键角色可调整出手顺位') + '</span>';
      }
    }
  }

  function updateOrderTags(S) {
    if (!ui) return;
    const showPreview = S.phase === 'command' || S.phase === 'reveal' || S.phase === 'resolving';
    let list = [];
    if (S.phase === 'command') list = getActionOrder(S);
    else if (S.phase === 'reveal' || S.phase === 'resolving') list = S.order || [];
    const pos = {};
    list.forEach((uid, i) => { pos[uid] = i + 1; });
    S.units.forEach(u => {
      if (!u.orderTag) return;
      const n = (u.alive && pos[u.uid]) ? pos[u.uid] : 0;
      const show = showPreview && n > 0;
      u.orderTag.classList.toggle('show', show);
      u.orderTag.classList.toggle('pinned', u.side === 'ally' && (S.manualOrder || []).indexOf(u.uid) >= 0);
      u.orderTag.classList.toggle('active', S.phase === 'resolving' && S.activeUid === u.uid);
      u.orderTag.classList.toggle('done', S.phase === 'resolving' && S.orderIndex >= n - 1);
      if (show) u.orderTag.textContent = String(n);
    });
  }

  function updateAssistUI(S) {
    if (!ui || !ui.assistBar) return;
    const bar = ui.assistBar;
    if (!S.assist || S.phase === 'intro' || S.phase === 'result') {
      bar.className = 'assist-bar hidden';
      bar.innerHTML = '';
      return;
    }
    const b = S.assist;
    const canToggle = S.phase === 'command';
    const active = !!S.assistActive;
    bar.className = 'assist-bar' + (active ? ' active' : '') + (canToggle ? ' can-toggle' : ' locked') + (S.kaosActive ? ' kaos-on' : '');
    let statusText = active ? '本回合已发动' : (canToggle ? '点击发动（每回合 1 次）' : '本回合未发动');
    if (b.assist.timing === 'end' && active) statusText = '回合结束时发动';
    bar.innerHTML =
      '<div class="ab-art ab-emblem" style="background:linear-gradient(140deg, ' + b.c1 + ', ' + b.c2 + ')"><span>' + (b.glyph || b.name.charAt(0)) + '</span></div>' +
      '<div class="ab-info">' +
        '<span class="ab-kicker">助战幻兽 · ' + b.title + '</span>' +
        '<b>' + b.name + ' · ' + b.assist.name + '</b>' +
        '<em>' + b.assist.desc + '</em>' +
      '</div>' +
      '<button class="ab-btn' + (active ? ' on' : '') + '" data-assist-toggle' + (canToggle ? '' : ' disabled') + '>' +
        (active ? '已发动 ✓' : '发动助战') + '<small>' + statusText + '</small>' +
      '</button>';
  }

  function refreshCommandUI(S) {
    if (!ui || !isActive(S)) return;
    if (S.phase === 'command') {
      S.units.forEach(u => {
        u.queued = !!(u.alive && u.side === 'ally' && S.allyPlan.indexOf(u.uid) >= 0);
      });
    }
    S.units.forEach(u => updateUnitDom(S, u));
    renderChips(S);
    updateCommandBar(S);
    updateHud(S);
    updateOrderTags(S);
    updateAssistUI(S);
  }

  function sourceFloat(S, side, text, cls, opts) {
    const p = sourcePoint(S, side);
    const o = Object.assign({ duration: 900, rise: 36, dx: side === 'ally' ? 20 : -20, fontSize: 26 }, opts || {});
    FX.floatText(p.x + (side === 'ally' ? 46 : -46), p.y + 28, text, cls, o);
  }

  function pulseSource(S, side, dir) {
    const el = side === 'ally' ? ui.allySource : ui.enemySource;
    if (!el) return;
    try {
      el.animate([
        { transform: 'scale(1)', filter: 'brightness(1)' },
        { transform: 'scale(1.1)', filter: 'brightness(1.5)', offset: 0.4 },
        { transform: 'scale(1)', filter: 'brightness(1)' }
      ], { duration: 360, easing: 'ease-out' });
    } catch (e) { /* noop */ }
  }

  function showDeltaFeedback(S, before, after) {
    const da = after.own - before.own;
    const de = after.enemy - before.enemy;
    if (da !== 0) {
      pulseSource(S, 'ally', da > 0 ? 'up' : 'down');
      sourceFloat(S, 'ally', (da > 0 ? '+' : '') + da, da > 0 ? 'ft-src-up' : 'ft-src-down');
    }
    if (de !== 0) {
      pulseSource(S, 'enemy', de > 0 ? 'up' : 'down');
      sourceFloat(S, 'enemy', (de > 0 ? '+' : '') + de, (de > 0 ? 'ft-src-up' : 'ft-src-down') + ' ft-src-enemy');
    }
  }

  function setTicker(S, text, tone) {
    if (!ui) return;
    ui.tickerText.textContent = text;
    ui.ticker.dataset.tone = tone || '';
    ui.ticker.classList.remove('pop');
    void ui.ticker.offsetWidth;
    ui.ticker.classList.add('pop');
  }

  function showBanner(S, main, sub) {
    if (!ui) return;
    ui.bannerMain.textContent = main;
    ui.bannerSub.textContent = sub || '';
    try {
      ui.banner.getAnimations().forEach(a => a.cancel());
      ui.banner.animate([
        { opacity: 0, transform: 'translate(-50%,-50%) scale(1.55)', filter: 'blur(8px)' },
        { opacity: 1, transform: 'translate(-50%,-50%) scale(1)', filter: 'blur(0)', offset: 0.2 },
        { opacity: 1, transform: 'translate(-50%,-50%) scale(1)', filter: 'blur(0)', offset: 0.7 },
        { opacity: 0, transform: 'translate(-50%,-50%) scale(.9)', filter: 'blur(5px)' }
      ], { duration: 1050 / (S.speed || 1), easing: 'cubic-bezier(.2,.8,.25,1)' });
    } catch (e) { /* noop */ }
  }

  /* ============================================================
   * 战斗状态初始化
   * ============================================================ */
  function makeUnit(side, slot, meta, char, opts) {
    // 玩家自己的角色使用玩家存档强化；段位赛敌方角色使用段位对应强化等级；好友联机敌方按对方提交的逐角色强化等级；AI 盟军、普通 AI 与巨兽使用基础属性
    opts = opts || {};
    const team = side === 'ally' ? (opts.team == null ? 0 : opts.team) : null;
    const isPlayerSide = side === 'ally' && team === 0;
    const isBoss = !!char.isBoss;
    let enh;
    if (isPlayerSide && Store.enhanceOf) {
      enh = Store.enhanceOf(char.id);
    } else if (side === 'enemy' && !isBoss && opts.enhanceLevel > 0 && D.ENHANCE_RULES && D.ENHANCE_RULES[char.rarity]) {
      const rule = D.ENHANCE_RULES[char.rarity];
      const lv = Math.max(0, Math.min(D.ENHANCE_MAX_LEVEL, opts.enhanceLevel | 0));
      const mult = 1 + (rule.pct * lv) / 100;
      enh = { level: lv, maxed: lv >= D.ENHANCE_MAX_LEVEL, mult };
    } else {
      enh = { level: 0, maxed: false, mult: 1 };
    }
    const allyStats = isPlayerSide && Store.statsOf ? Store.statsOf(char.id) : null;
    const mult = (enh && enh.mult) || (allyStats && allyStats.mult) || 1;
    const st = allyStats || {
      hp: Math.round(char.hp * mult), atk: Math.round(char.atk * mult), spd: char.spd,
      level: enh.level || 0, mult
    };
    const bossCfg = isBoss && char.beast ? char.beast.boss : null;
    return {
      uid: (side === 'ally' ? 'a' : 'e') + slot,
      side, slot, col: meta.col, row: meta.row,
      team, teamSlot: opts.teamSlot == null ? slot : opts.teamSlot,
      teamName: opts.teamName || '',
      char, hp: st.hp, maxHp: st.hp, atk: st.atk, baseAtk: st.atk, spd: char.spd,
      level: enh.level || 0, maxed: !!enh.maxed, mult,
      shield: 0, stun: 0, alive: true, acted: false, queued: false,
      dealt: 0, healed: 0, kills: 0,
      immuneStun: isBoss, immuneWeaken: isBoss, immuneControl: isBoss,
      skillCooldown: bossCfg ? bossCfg.firstRound : 0,
      skillCooldownMax: bossCfg ? bossCfg.cooldown : 0,
      burnTurns: 0, burnValue: 0, burnFrom: null,
      stealthRound: 0, controlledTurns: 0, controlledSide: null,
      raidMain: false,
      el: null, bodyEl: null, idleEl: null, avatarWrap: null,
      hpFill: null, shieldFill: null, hpText: null, shieldTag: null, shieldNum: null, stunTag: null,
      atkTag: null, atkTagNum: null, atkUpTag: null, atkUpNum: null, mindTag: null, stealthTag: null, anchor: null,
      orderTag: null, burnTag: null, burnNum: null, burnTurnEl: null, cdTag: null
    };
  }

  function sanitizeEnemyTeam(enemy) {
    const team = [];
    const used = new Set();
    const raw = enemy && Array.isArray(enemy.team) ? enemy.team : [];
    raw.forEach(id => {
      if (team.length < 6 && D.getChar(id) && !used.has(id)) { team.push(id); used.add(id); }
    });
    const pool = D.shuffle(D.CHARS.map(c => c.id).filter(id => !used.has(id)));
    while (team.length < 6 && pool.length) team.push(pool.shift());
    return team;
  }

  function buildUnits(S, allyTeam, enemyTeam) {
    const units = [];
    if (S.isRaid) {
      // 36 人讨伐联军：第 0 队为玩家自己的队伍（手动操作），第 1~5 队为 5 名 AI 队友各自的队伍（自动行动）
      const defs = S.raidTeams || [];
      defs.forEach((teamDef, t) => {
        if (!teamDef) return;
        for (let s = 0; s < 6; s++) {
          const ac = D.getChar(teamDef.team[s]);
          if (!ac) continue;
          const gs = t * 6 + s;
          const au = makeUnit('ally', gs, D.SLOTS[s], ac, {
            team: t, teamSlot: s,
            teamName: teamDef.name || (t === 0 ? '我的队伍' : 'AI 盟军 ' + t)
          });
          if (t === 0) {
            au.raidMain = true;
            S.playerUids.push(au.uid);
            S.playerUidSet[au.uid] = true;
          }
          units.push(au);
        }
      });
      if (S.bossChar) units.push(makeUnit('enemy', 0, D.SLOTS[3], S.bossChar));
      return units;
    }
    const enemyEnhanceLevel = (S.enemy && S.enemy.mode === 'ranked') ? (S.enemy.enhanceLevel || 0) : 0;
    for (let slot = 0; slot < 6; slot++) {
      const meta = D.SLOTS[slot];
      const ac = D.getChar(allyTeam[slot]);
      if (ac) units.push(makeUnit('ally', slot, meta, ac, { team: 0, teamSlot: slot }));
      const ec = D.getChar(enemyTeam[slot]);
      if (ec) {
        let eLv = enemyEnhanceLevel;
        if (S.mode === 'friend') {
          const rawLv = S.enemy && S.enemy.levels ? S.enemy.levels[ec.id] : 0;
          eLv = Math.max(0, Math.min(D.ENHANCE_MAX_LEVEL, Number(rawLv) || 0));
        }
        units.push(makeUnit('enemy', slot, meta, ec, { enhanceLevel: eLv }));
      }
    }
    if (S.mode === 'friend') units.forEach(u => { u.pvp = true; });
    return units;
  }

  function renderUnits(S) {
    const multi = !!S.isRaid;
    ui.unitLayer.innerHTML = S.units.map(u => {
      const c = u.char;
      const isBoss = !!c.isBoss;
      let x, y, z;
      if (isBoss) {
        x = multi ? 1338 : 1215;
        y = multi ? 658 : 628;
        z = 26;
      } else if (multi && u.side === 'ally') {
        // 6 支队伍按 3×2 排列成 6 个迷你方阵（每个方阵仍保持 3 列 × 2 行的原阵型）
        const blockCol = (u.team || 0) % 3;
        const blockRow = Math.floor((u.team || 0) / 3);
        const gc = blockCol * 3 + u.col;
        const gr = blockRow * 2 + u.row;
        x = 84 + gc * 107;
        y = 430 + gr * 104;
        z = 10 + gr * 4 + (2 - u.col);
      } else {
        x = COL_X[u.side][u.col];
        y = ROW_BOTTOM[u.row];
        z = 10 + (u.row === 1 ? 12 : 0) + (2 - u.col);
      }
      const floatDur = (2.9 + (u.slot % 3) * 0.35).toFixed(2) + 's';
      const floatDelay = '-' + (u.slot * 0.37 + (u.side === 'enemy' ? 0.6 : 0)).toFixed(2) + 's';
      const hintName = c.skill ? c.skill.name + ' · 点击选定' : '无特殊技能';
      let hintCost = '';
      if (c.skill) {
        if (c.skill.type === 'charge') hintCost = '净增 2 源石';
        else if (c.skill.type === 'steal') hintCost = '偷取 2 源石';
        else if (c.skill.type === 'heal') hintCost = '治疗 ' + c.skill.value;
        else if (c.skill.type === 'weaken') hintCost = '攻击 -' + c.skill.value;
        else if (c.skill.type === 'firststrike') hintCost = '先手 ' + c.skill.value;
        else if (c.skill.type === 'selfshield') hintCost = '护盾 ' + c.skill.value;
        else hintCost = '消耗 2 源石';
      }
      const lvTag = (u.level > 0) ? '<span class="unit-lv">Lv.' + u.level + '</span>' : '';
      const isMate = !!(S.isRaid && u.side === 'ally' && u.team > 0);
      const isPlayer = isPlayerUnit(S, u);
      const isMultiAlly = !!(multi && u.side === 'ally');
      const teamCls = isMultiAlly ? ' ally-multi team-' + u.team + (isPlayer ? ' team-player' : ' team-ai') : '';
      const teamTag = isMultiAlly ? '<span class="unit-team-tag ' + (isPlayer ? 'player' : 'ai') + '">' + (isPlayer ? '我' : 'AI' + u.team) + '</span>' : '';
      const orderTag = '<div class="unit-order-tag" title="出手顺位（右键我方角色可调整）">1</div>';
      const burnTag = '<div class="unit-burn-tag"><svg><use href="#i-bolt"></use></svg><span>灼烧 -<b class="burn-num">100</b></span><i>×<span class="burn-turn">2</span></i></div>';
      const bossTag = isBoss ? '<div class="unit-boss-tag"><span class="boss-cd-text">终极技能 · 就绪</span></div>' : '';
      const mateTag = (isMate && !multi) ? '<div class="unit-ai-tag"><span>AI 队友 · 自动</span></div>' : '';
      const unitTitle = c.name + ' · ' + c.title + '｜' + u.teamName + '｜' + c.role + '｜HP ' + u.maxHp + '｜ATK ' + u.baseAtk + '｜先手 ' + c.spd + (u.level > 0 ? '｜强化 Lv.' + u.level : '') + (u.side === 'ally' ? (isMate ? '｜AI 盟军自动行动，右键可调整出手顺位' : '｜左键选技能，右键调整出手顺位') : '');
      return '<div class="unit side-' + u.side + ' rarity-' + c.rarity + (u.maxed ? ' max-star' : '') + (isBoss ? ' boss-unit' : '') + (isMate ? ' ai-mate' : '') + teamCls + '" data-uid="' + u.uid + '"' +
        ' style="left:' + x + 'px;top:' + y + 'px;z-index:' + z + ';--c1:' + c.c1 + ';--c2:' + c.c2 + ';--glow:' + c.glow + ';--float-dur:' + floatDur + ';--float-delay:' + floatDelay + '"' +
        ' title="' + unitTitle + '">' +
        '<div class="unit-body"><div class="unit-idle">' +
          '<div class="unit-pedestal"></div><div class="unit-aura"></div>' +
          '<div class="unit-avatar-wrap">' +
            '<div class="unit-ring"></div>' +
            (c.img
              ? '<div class="unit-avatar" style="background-image:url(\'' + c.img + '\')"></div>'
              : '<div class="unit-avatar boss-emblem"><span class="unit-emblem-glyph">' + (c.glyph || c.name.charAt(0)) + '</span></div>') +
            '<span class="unit-rarity">' + c.rarity + '</span>' +
            lvTag + teamTag +
            '<span class="unit-spd" title="先手值（未右键置顶时按此排序）">' + c.spd + '</span>' +
            orderTag + burnTag + bossTag + mateTag +
            '<div class="unit-queue-tag"><svg><use href="#i-spark"></use></svg><span>技能</span></div>' +
            '<div class="unit-focus-tag"><span>集火</span></div>' +
            '<div class="unit-stun-tag"><svg><use href="#i-lock"></use></svg><span>禁锢</span></div>' +
            '<div class="unit-atk-tag"><span>攻 -<i class="atk-down-num">0</i></span></div>' +
            '<div class="unit-atk-up-tag"><span>攻 +<i class="atk-up-num">0</i></span></div>' +
            '<div class="unit-mind-tag"><span>心灵控制</span></div>' +
            '<div class="unit-stealth-tag"><span>隐身</span></div>' +
            '<div class="unit-shield-tag"><svg><use href="#i-shield"></use></svg><span class="shield-num">0</span></div>' +
            (isPlayer && !multi ? '<div class="unit-cast-hint"><span>' + hintName + '</span>' + (hintCost ? '<em>' + hintCost + '</em>' : '') + '</div>' : '') +
          '</div>' +
          '<div class="unit-name"><span class="nm">' + c.name + '</span>' + (c.skill ? '<span class="role-tag">' + c.role + '</span>' : '') + '</div>' +
          '<div class="unit-hp"><i class="hp-fill"></i><i class="shield-fill"></i><span class="hp-text">' + u.maxHp + ' / ' + u.maxHp + '</span></div>' +
        '</div></div></div>';
    }).join('');

    S.units.forEach(u => {
      u.el = ui.unitLayer.querySelector('[data-uid="' + u.uid + '"]');
      if (!u.el) return;
      S.byUid[u.uid] = u;
      u.bodyEl = u.el.querySelector('.unit-body');
      u.idleEl = u.el.querySelector('.unit-idle');
      u.hpFill = u.el.querySelector('.hp-fill');
      u.shieldFill = u.el.querySelector('.shield-fill');
      u.hpText = u.el.querySelector('.hp-text');
      u.shieldTag = u.el.querySelector('.unit-shield-tag');
      u.shieldNum = u.el.querySelector('.shield-num');
      u.stunTag = u.el.querySelector('.unit-stun-tag');
      u.atkTag = u.el.querySelector('.unit-atk-tag');
      u.atkTagNum = u.el.querySelector('.atk-down-num');
      u.atkUpTag = u.el.querySelector('.unit-atk-up-tag');
      u.atkUpNum = u.el.querySelector('.atk-up-num');
      u.mindTag = u.el.querySelector('.unit-mind-tag');
      u.stealthTag = u.el.querySelector('.unit-stealth-tag');
      u.avatarWrap = u.el.querySelector('.unit-avatar-wrap');
      u.orderTag = u.el.querySelector('.unit-order-tag');
      u.burnTag = u.el.querySelector('.unit-burn-tag');
      u.burnNum = u.el.querySelector('.burn-num');
      u.burnTurnEl = u.el.querySelector('.burn-turn');
      u.cdTag = u.el.querySelector('.unit-boss-tag');
    });
    // 等待布局完成后缓存头像中心坐标，供特效定位
    void ui.unitLayer.offsetWidth;
    S.units.forEach(u => {
      if (u.avatarWrap) u.anchor = FX.domPoint(u.avatarWrap);
    });
  }

  function resizeBattle() {
    if (!ui) return;
    const scale = Math.min(window.innerWidth / STAGE_W, window.innerHeight / STAGE_H);
    ui.wrap.style.transform = 'scale(' + scale + ')';
  }

  /* ============================================================
   * 指令阶段：手动选择技能与集火
   * ============================================================ */
  function clearAutoTimers(S) {
    if (!S) return;
    (S.autoTimers || []).forEach(id => clearTimeout(id));
    S.autoTimers = [];
    S.autoEpoch = (S.autoEpoch || 0) + 1;
  }

  function updateSpeedUI(S) {
    if (!ui) return;
    ui.speedLabel.textContent = '×' + S.speed;
    ui.btnSpeed.classList.toggle('active', S.speed > 1);
  }

  function updateAutoUI(S) {
    if (!ui) return;
    const friend = S.mode === 'friend';
    ui.btnAuto.classList.toggle('active', !friend && !!S.auto);
    ui.btnAuto.disabled = friend;
    ui.btnAuto.title = friend ? '好友切磋由你本人下达指令，不能使用自动指挥' : '自动指挥：由 AI 替你选择技能与集火';
    ui.autoLabel.textContent = friend ? '自动指挥（联机禁用）' : (S.auto ? '自动指挥 · 开' : '自动指挥');
  }

  function cycleSpeed(S) {
    // ×1 → ×2 → ×3 → ×1，长局或自动观战时可以进一步加速
    S.speed = S.speed === 1 ? 2 : (S.speed === 2 ? 3 : 1);
    prefSpeed = S.speed;
    updateSpeedUI(S);
    Audio.play('click');
    if (S.auto && S.phase === 'command') scheduleAutoCommand(S, 260);
  }

  function scheduleAutoCommand(S, delay) {
    clearAutoTimers(S);
    if (!isActive(S) || S.phase !== 'command' || !S.auto) return;
    const epoch = S.autoEpoch;
    const t1 = setTimeout(() => {
      if (!isActive(S) || S.phase !== 'command' || !S.auto || S.autoEpoch !== epoch) return;
      const bs = baseSources(S);
      const prev = { own: bs.ally, enemy: bs.enemy };
      const res = S.isRaid
        ? aiPlan(S, 'ally', bs.ally, bs.enemy, { units: S.playerUids })
        : aiPlan(S, 'ally', bs.ally, bs.enemy);
      S.allyPlan = res.order.slice();
      if (S.assist) S.assistActive = true;
      const ft = frontTarget(S, 'enemy');
      S.focusUid = ft ? ft.uid : null;
      Audio.play('select');
      refreshCommandUI(S);
      const after = simulatePlan(S.allyPlan, S.byUid, bs.ally, bs.enemy);
      showDeltaFeedback(S, prev, after);
      const t2 = setTimeout(() => {
        if (!isActive(S) || S.phase !== 'command' || !S.auto || S.autoEpoch !== epoch) return;
        confirmPlayerPlan(S);
      }, AUTO_CONFIRM_DELAY / S.speed);
      S.autoTimers.push(t2);
    }, Math.max(0, delay == null ? AUTO_PLAN_DELAY : delay) / S.speed);
    S.autoTimers.push(t1);
  }

  function setAuto(S, on) {
    if (S.mode === 'friend') {
      if (on) toast('好友切磋由你本人选择技能与提交指令，自动指挥不可用', 'info');
      return;
    }
    if (S.auto === on) {
      if (on) scheduleAutoCommand(S, 300);
      return;
    }
    S.auto = !!on;
    prefAuto = S.auto;
    clearAutoTimers(S);
    updateAutoUI(S);
    if (S.auto) {
      Audio.play('select');
      if (S.phase === 'command') scheduleAutoCommand(S, 320);
    } else {
      Audio.play('deselect');
    }
  }

  function togglePlayerSkill(S, uid) {
    if (!isActive(S) || S.phase !== 'command') return;
    if (S.mode === 'friend' && S.friendSubmitted) return;
    const u = S.byUid[uid];
    if (!u || u.side !== 'ally' || !u.alive) return;
    if (!isPlayerUnit(S, u)) {
      toast(u.char.name + ' 属于 AI 盟军队伍，会自动选择技能与目标；你只能指挥自己队伍的 6 名角色（右键可调整出手顺位）', 'info');
      Audio.play('deselect');
      return;
    }
    if (u.controlledTurns > 0 && u.controlledSide && u.controlledSide !== u.side) {
      toast(u.char.name + ' 正处于心灵控制中，下次行动会攻击自己的队友', 'warn'); Audio.play('error'); return;
    }
    if (u.stun > 0) { toast(u.char.name + ' 被禁锢，本回合无法行动', 'warn'); Audio.play('error'); return; }
    if (!u.char.skill) { toast(u.char.name + ' 没有特殊技能，只能进行普通攻击', 'warn'); Audio.play('error'); return; }
    if (S.auto) setAuto(S, false);

    const bs = baseSources(S);
    const prevSim = simulatePlan(S.allyPlan, S.byUid, bs.ally, bs.enemy);
    const idx = S.allyPlan.indexOf(uid);

    if (idx >= 0) {
      S.allyPlan.splice(idx, 1);
      const nextSim = simulatePlan(S.allyPlan, S.byUid, bs.ally, bs.enemy);
      Audio.play('deselect');
      refreshCommandUI(S);
      showDeltaFeedback(S, prevSim, nextSim);
      return;
    }

    const testSim = simulatePlan(S.allyPlan.concat(uid), S.byUid, bs.ally, bs.enemy);
    if (!testSim.valid) {
      toast(reasonText(testSim.reason), 'warn');
      Audio.play('error');
      return;
    }
    S.allyPlan.push(uid);
    Audio.play('select');
    refreshCommandUI(S);
    showDeltaFeedback(S, prevSim, testSim);
    const p = unitCenter(S, u);
    FX.ring(p.x, p.y, { r0: 90, r1: 62, color: u.char.c2, width: 4, life: 0.4 / S.speed });
    FX.sparkleField(p.x - 58, p.x + 58, p.y - 62, p.y + 34, 9, [u.char.c1, u.char.c2, '#ffffff'], 0.8 / S.speed);
  }

  function toggleFocus(S, uid) {
    if (!isActive(S) || S.phase !== 'command') return;
    if (S.mode === 'friend' && S.friendSubmitted) return;
    const u = S.byUid[uid];
    if (!u || u.side !== 'enemy' || !u.alive) return;
    if (S.auto) setAuto(S, false);
    if (S.focusUid === uid) {
      S.focusUid = null;
      Audio.play('deselect');
    } else {
      S.focusUid = uid;
      Audio.play('focus');
    }
    refreshCommandUI(S);
    if (S.focusUid === uid) {
      const p = unitCenter(S, u);
      FX.ring(p.x, p.y, { r0: 96, r1: 64, color: '#ffce6b', width: 5, life: 0.42 / S.speed });
      FX.burst(p.x, p.y, { count: 10, colors: ['#ffce6b', '#ffffff'], speed: 150, life: 0.4 / S.speed, size: 4, shapes: ['spark'] });
    }
  }

  function sanitizePlan(S, plan) {
    const bs = baseSources(S);
    const valid = [];
    let sim = simulatePlan([], S.byUid, bs.ally, bs.enemy);
    (plan || []).forEach(uid => {
      const test = simulatePlan(valid.concat(uid), S.byUid, bs.ally, bs.enemy);
      if (test.valid) { valid.push(uid); sim = test; }
    });
    return { plan: valid, sim };
  }

  /* ============================================================
   * 好友联机（P2P）：本地指令提交 / 远程指令接收 / 同种子同步结算
   * ============================================================ */
  function clearFriendTimer(S) {
    if (S && S.friendTimer) {
      clearInterval(S.friendTimer);
      S.friendTimer = null;
    }
  }

  function startFriendTimer(S) {
    clearFriendTimer(S);
    S.friendLeft = 30;
    S.friendDeadline = Date.now() + 30000;
    S.friendTimer = setInterval(function () {
      if (!isActive(S) || S.mode !== 'friend' || S.phase !== 'command' || S.friendSubmitted) return;
      const left = Math.max(0, Math.ceil((S.friendDeadline - Date.now()) / 1000));
      if (left !== S.friendLeft) {
        S.friendLeft = left;
        updateCommandBar(S);
      }
      if (left <= 0) {
        submitFriendPlan(S, [], null, true);
      }
    }, 200);
  }

  function submitFriendPlanFromUI(S) {
    if (!isActive(S) || S.mode !== 'friend' || S.phase !== 'command' || S.friendSubmitted) return;
    const clean = sanitizePlan(S, S.allyPlan);
    S.allyPlan = clean.plan.slice();
    const casts = clean.plan.map(function (uid) {
      const u = S.byUid[uid];
      return u ? u.slot : null;
    }).filter(function (v) { return v != null; });
    let focus = null;
    if (S.focusUid) {
      const f = S.byUid[S.focusUid];
      if (f && f.side === 'enemy' && f.alive) focus = f.slot;
    }
    submitFriendPlan(S, casts, focus, false);
  }

  function submitFriendPlan(S, casts, focus, auto) {
    if (!isActive(S) || S.mode !== 'friend' || S.phase !== 'command' || S.friendSubmitted) return;
    clearFriendTimer(S);
    S.friendSubmitted = true;
    S.friendLocalPlan = {
      casts: Array.isArray(casts) ? casts.slice() : [],
      focus: focus == null ? null : focus,
      auto: !!auto
    };
    if (auto) {
      S.allyPlan = [];
      S.focusUid = null;
    }
    if (typeof S.onFriendPlan === 'function') {
      try {
        S.onFriendPlan({ round: S.round, casts: S.friendLocalPlan.casts.slice(), focus: S.friendLocalPlan.focus, auto: !!auto });
      } catch (e) { /* noop */ }
    }
    if (auto) setTicker(S, '本回合操作超时，已自动提交普通攻击指令，等待对手…', '');
    else setTicker(S, '指令已提交，等待对手提交本回合指令…', '');
    refreshCommandUI(S);
    maybeStartFriendRound(S);
  }

  function friendReceivePlan(S, plan) {
    if (!isActive(S) || S.mode !== 'friend' || !plan) return false;
    const r = plan.round | 0;
    if (r < 1 || r > RU.MAX_ROUNDS) return false;
    if (!S.friendPlansByRound) S.friendPlansByRound = {};
    S.friendPlansByRound[r] = {
      casts: Array.isArray(plan.casts) ? plan.casts.slice() : [],
      focus: plan.focus == null ? null : plan.focus,
      auto: !!plan.auto
    };
    if (S.phase === 'command' && r === S.round) {
      S.friendRemoteReady = true;
      if (S.friendSubmitted) maybeStartFriendRound(S);
      else {
        setTicker(S, '对手已提交本回合指令，等待你提交…', 'enemy');
        refreshCommandUI(S);
      }
    }
    return true;
  }

  function maybeStartFriendRound(S) {
    if (!isActive(S) || S.mode !== 'friend' || S.phase !== 'command') return;
    const remote = S.friendPlansByRound && S.friendPlansByRound[S.round];
    if (!S.friendSubmitted || !remote) return;
    startFriendRound(S, remote);
  }

  /** 双方指令齐备后，以同一初始状态、同一顺序应用双方方案并开始本地动画结算 */
  function startFriendRound(S, remote) {
    if (!isActive(S) || S.mode !== 'friend' || S.phase !== 'command') return;
    clearFriendTimer(S);
    clearAutoTimers(S);
    const bs = baseSources(S);
    const local = S.friendLocalPlan || { casts: [], focus: null };
    const enemyRaw = remote || { casts: [], focus: null };

    const buildSide = function (side, casts) {
      const prefix = side === 'ally' ? 'a' : 'e';
      const startOwn = side === 'ally' ? bs.ally : bs.enemy;
      const startEnemy = side === 'ally' ? bs.enemy : bs.ally;
      const valid = [];
      let sim = simulatePlan([], S.byUid, startOwn, startEnemy);
      (casts || []).forEach(function (slot) {
        if (typeof slot !== 'number' || !isFinite(slot) || slot < 0 || slot > 5) return;
        const uid = prefix + (slot | 0);
        const u = S.byUid[uid];
        if (!u || !u.alive) return;
        const test = simulatePlan(valid.concat(uid), S.byUid, startOwn, startEnemy);
        if (test.valid) { valid.push(uid); sim = test; }
      });
      return { sim: sim, ordered: sim.ordered.map(function (u) { return u.uid; }) };
    };

    const allySide = buildSide('ally', local.casts);
    const enemySide = buildSide('enemy', enemyRaw.casts);
    S.allyPlan = allySide.ordered;
    S.enemyPlan = enemySide.ordered;
    S.sources.ally = allySide.sim.own;
    S.sources.enemy = enemySide.sim.own;

    // 本机玩家选择的集火目标 + 对手提交的集火目标（映射到我方角色槽位），双方规则对称
    S.focusUid = null;
    if (local.focus != null) {
      const fu = S.byUid['e' + (local.focus | 0)];
      if (fu && fu.alive && !isStealthed(S, fu)) S.focusUid = fu.uid;
    }
    S.focusEnemyUid = null;
    if (enemyRaw.focus != null) {
      const eu = S.byUid['a' + (enemyRaw.focus | 0)];
      if (eu && eu.alive && !isStealthed(S, eu)) S.focusEnemyUid = eu.uid;
    }

    S.order = getActionOrder(S);
    S.orderIndex = -1;
    S.activeUid = null;
    S.phase = 'reveal';

    S.units.forEach(function (u) {
      const inPlan = u.side === 'ally' ? S.allyPlan.indexOf(u.uid) >= 0 : S.enemyPlan.indexOf(u.uid) >= 0;
      u.queued = !!(u.alive && inPlan);
      updateUnitDom(S, u);
    });

    const allyNames = S.allyPlan.map(function (uid) {
      const au = S.byUid[uid];
      return au && au.char.skill ? au.char.name + '·' + au.char.skill.name : '';
    }).filter(Boolean);
    const enemyNames = S.enemyPlan.map(function (uid) {
      const eu = S.byUid[uid];
      return eu && eu.char.skill ? eu.char.name + '·' + eu.char.skill.name : '';
    }).filter(Boolean);
    setTicker(S, '双方指令已公开：我方' + (allyNames.length ? allyNames.join('、') : '全员普通攻击') +
      ' · 对手' + (enemyNames.length ? enemyNames.join('、') : '全员普通攻击'), '');

    Audio.play('tick');
    refreshCommandUI(S);

    const allyLoss = bs.ally - S.sources.ally;
    if (allyLoss > 0) {
      pulseSource(S, 'ally', 'down');
      sourceFloat(S, 'ally', '-' + allyLoss, 'ft-src-down');
    }

    scheduleFlow(S, 780 / S.speed, function () { resolveRound(S); });
  }

  function confirmPlayerPlan(S) {
    if (!isActive(S) || S.phase !== 'command') return;
    if (S.mode === 'friend') { submitFriendPlanFromUI(S); return; }
    clearAutoTimers(S);
    let clean = sanitizePlan(S, S.allyPlan);
    if (S.isRaid) {
      // 36 人讨伐战：玩家只指挥自己的 6 人队伍；5 支 AI 盟军队伍各自独立规划
      const bs = baseSources(S);
      clean.plan = clean.plan.filter(uid => S.playerUidSet[uid]);
      const reSim = simulatePlan(clean.plan, S.byUid, bs.ally, bs.enemy);
      clean.sim = reSim.valid ? reSim : simulatePlan([], S.byUid, bs.ally, bs.enemy);
    }
    let allySim = clean.sim;

    let aiOrders = [];
    if (S.isRaid) {
      // 每支 AI 盟军队伍各自拥有每回合 8 颗源石，只规划本队角色的技能
      for (let t = 1; t < (S.raidTeams || []).length; t++) {
        const teamUids = S.units.filter(u => u.side === 'ally' && u.alive && u.team === t).map(u => u.uid);
        if (!teamUids.length) continue;
        const teamRes = aiPlan(S, 'ally', RU.BASE_SOURCES, RU.BASE_SOURCES, { units: teamUids });
        teamRes.order.forEach(uid => { if (aiOrders.indexOf(uid) < 0) aiOrders.push(uid); });
      }
    }

    // 敌方 AI 在我方指令锁定后，根据剩余源石与双方阵容生成自己的技能指令
    const enemyRes = aiPlan(S, 'enemy', allySim.enemy, allySim.own);
    let enemySim = enemyRes.sim;
    let enemyPlan = enemyRes.order.slice();
    if (!enemySim.valid) {
      enemyPlan = [];
      enemySim = simulatePlan([], S.byUid, allySim.enemy, allySim.own);
    }

    // 最终源石：酋长偷取改为在结算时使目标方下回合起始源石减少，因此当前回合敌方源石不会被酋长直接扣除；敌方南风仍会为敌方净增 2 颗
    S.sources.ally = enemySim.enemy;
    S.sources.enemy = enemySim.own;
    S.enemyPlan = enemyPlan;
    const playerOrder = allySim.ordered.map(u => u.uid);
    S.allyPlan = S.isRaid ? playerOrder.concat(aiOrders) : playerOrder;
    S.order = getActionOrder(S);
    S.orderIndex = -1;
    S.activeUid = null;
    S.phase = 'reveal';

    S.units.forEach(u => {
      const inPlan = u.side === 'ally' ? S.allyPlan.indexOf(u.uid) >= 0 : S.enemyPlan.indexOf(u.uid) >= 0;
      u.queued = !!(u.alive && inPlan);
      updateUnitDom(S, u);
    });

    const enemyNames = S.enemyPlan.map(uid => {
      const eu = S.byUid[uid];
      return eu ? eu.char.name + '·' + eu.char.skill.name : '';
    }).filter(Boolean);
    if (S.isRaid) {
      setTicker(S, '36 人联军指令已锁定：我方队伍 ' + playerOrder.length + ' 个技能 · AI 盟军 ' + aiOrders.length + ' 个技能' +
        (enemyNames.length ? ' · 敌方：' + enemyNames.join('、') + ' 将释放技能' : ' · 巨兽本回合不释放技能'), 'ally');
    } else {
      setTicker(S, enemyNames.length
        ? '敌方指令：' + enemyNames.join('、') + ' 将释放技能'
        : '敌方本回合不释放技能，全员普通攻击', 'enemy');
    }

    Audio.play('tick');
    refreshCommandUI(S);

    const allyLoss = allySim.own - S.sources.ally;
    if (allyLoss > 0) {
      pulseSource(S, 'ally', 'down');
      sourceFloat(S, 'ally', '-' + allyLoss, 'ft-src-down');
    }

    scheduleFlow(S, 780 / S.speed, function () { resolveRound(S); });
  }

  /* ============================================================
   * 回合计时与流程
   * ============================================================ */
  function scheduleFlow(S, ms, fn) {
    const id = setTimeout(function () {
      if (isActive(S)) fn();
    }, Math.max(0, ms));
    S.flowTimers.push(id);
    return id;
  }

  function clearFlowTimers(S) {
    (S.flowTimers || []).forEach(id => clearTimeout(id));
    S.flowTimers = [];
  }

  function beginRound(S) {
    if (!isActive(S) || S.over) return;
    S.round += 1;
    S.phase = 'command';
    S.allyPlan = [];
    S.enemyPlan = [];
    S.activeUid = null;
    S.order = [];
    S.orderIndex = -1;
    // 酋长上回合偷取的源石在本回合结算：敌方（或我方）起始源石数量减少
    const penA = (S.sourcePenalty && S.sourcePenalty.ally) || 0;
    const penE = (S.sourcePenalty && S.sourcePenalty.enemy) || 0;
    S.roundBase = {
      ally: Math.max(0, RU.BASE_SOURCES - penA),
      enemy: Math.max(0, RU.BASE_SOURCES - penE)
    };
    S.sourcePenalty = { ally: 0, enemy: 0 };
    S.sources.ally = S.roundBase.ally;
    S.sources.enemy = S.roundBase.enemy;
    S.assistActive = false;
    S.kaosActive = false;
    S.roundDamage = { ally: 0, enemy: 0, player: 0 };
    if (S.focusUid) {
      const f = S.byUid[S.focusUid];
      if (!f || !f.alive) S.focusUid = null;
    }
    if (S.focusEnemyUid) {
      const ef = S.byUid[S.focusEnemyUid];
      if (!ef || !ef.alive) S.focusEnemyUid = null;
    }
    if (S.mode === 'friend') {
      S.friendSubmitted = false;
      S.friendLocalPlan = null;
      S.friendRemoteReady = !!(S.friendPlansByRound && S.friendPlansByRound[S.round]);
      startFriendTimer(S);
    }
    S.units.forEach(u => {
      u.queued = false;
      u.acted = false;
      if (!u.alive) { u.stun = 0; u.stealthRound = 0; u.controlledTurns = 0; u.controlledSide = null; }
      if (u.stealthRound && S.round > u.stealthRound) u.stealthRound = 0;
      if (u.char.isBoss && u.alive && u.skillCooldown > 0) u.skillCooldown -= 1;
    });
    const boss = S.units.find(u => u.char.isBoss && u.alive);
    Audio.play('round');
    const penTxt = (penA > 0 ? ' · 我方源石 -' + penA : '') + (penE > 0 ? ' · 敌方源石 -' + penE : '');
    showBanner(S, '第 ' + S.round + ' 回合',
      S.isRaid
        ? ('源石已重置' + penTxt + ' · ' + (boss ? ('巨兽技能：' + (boss.skillCooldown <= 0 ? '即将释放！' : '冷却 ' + boss.skillCooldown + ' 回合')) : ''))
        : (S.round === 1 ? 'FIGHT · 每队 8 颗源石' : '源石重置' + penTxt + ' · 请下达指令'));
    updateHud(S);
    refreshCommandUI(S);
    if (penA > 0 || penE > 0) {
      if (penA > 0) sourceFloat(S, 'ally', '下回合 -' + penA, 'ft-src-down');
      if (penE > 0) sourceFloat(S, 'enemy', '下回合 -' + penE, 'ft-src-down');
      setTicker(S, '酋长偷取的源石生效：' + (penA > 0 ? '我方本回合起始源石 -' + penA + ' ' : '') + (penE > 0 ? '敌方本回合起始源石 -' + penE : '') + '（当前我方 ' + S.roundBase.ally + ' / 敌方 ' + S.roundBase.enemy + '）', '');
    }
    if (S.isRaid && boss) {
      if (boss.skillCooldown <= 0) setTicker(S, '巨兽「' + boss.char.name + '」的终极技能「' + boss.char.skill.name + '」已就绪，本回合将释放！' + (penE > 0 ? '（敌方源石 -' + penE + '）' : ''), 'enemy');
      else if (!(penA > 0 || penE > 0)) setTicker(S, '巨兽「' + boss.char.name + '」终极技能冷却中（还需 ' + boss.skillCooldown + ' 回合）· 左键指挥自己的 6 人队伍，5 支 AI 盟军自动行动；右键调整顺位', '');
    }
    if (S.auto) scheduleAutoCommand(S, 760);
  }

  async function playCoinToss(S) {
    return new Promise(resolve => {
      const el = ui.coin;
      if (!el) { resolve(); return; }
      const side = S.firstSide === 'enemy' ? 'enemy' : 'ally';
      const sp = Math.min(2, S.speed || 1);
      el.className = 'coin-overlay show spinning ' + side;
      el.setAttribute('aria-hidden', 'false');
      ui.coin3d.className = 'coin-3d spinning';
      ui.coinSub.textContent = '金币旋转中… 决定本场先手阵营';
      ui.coinResult.textContent = '';
      ui.coinResult.className = 'coin-result';
      Audio.play('whoosh');
      FX.flash('#ffe7b0', 260, 0.12);
      const finishT = setTimeout(() => {
        if (!isActive(S)) { resolve(); return; }
        ui.coin3d.className = 'coin-3d ' + (side === 'ally' ? 'face-ally' : 'face-enemy');
        el.classList.remove('spinning');
        el.classList.add('revealed');
        ui.coinSub.textContent = side === 'ally' ? '硬币定格 · 我方获得先手' : '硬币定格 · 敌方获得先手';
        ui.coinResult.textContent = side === 'ally' ? '我方先手！' : '敌方先手！';
        ui.coinResult.className = 'coin-result show ' + side;
        Audio.play(side === 'ally' ? 'select' : 'focus');
        FX.ring(800, 430, { r0: 24, r1: 250, color: side === 'ally' ? '#ffd166' : '#ff6b8c', width: 8, life: 0.6 / sp });
        FX.flash(side === 'ally' ? '#ffe2a0' : '#ffb3c4', 300 / sp, 0.22);
        const hideT = setTimeout(() => {
          el.className = 'coin-overlay hidden';
          el.setAttribute('aria-hidden', 'true');
          resolve();
        }, Math.round(820 / sp));
        S.flowTimers.push(hideT);
      }, Math.round(1150 / sp));
      S.flowTimers.push(finishT);
    });
  }

  async function runIntro(S) {
    await wt(S, 300);
    if (!isActive(S)) return;
    if (S.isRaid && S.raidBeast) {
      const allyCount = S.units.filter(u => u.side === 'ally').length;
      showBanner(S, '巨兽讨伐战', '1 名玩家 + 5 名 AI 队友 · 各自率队，共 ' + allyCount + ' 名角色讨伐 ' + S.raidBeast.title + '「' + S.raidBeast.name + '」');
      setTicker(S, '战斗开始前投币决定先手 · 你指挥自己的队伍，5 支 AI 盟军自动作战 · 右键可调整我方顺位', '');
    } else if (S.mode === 'friend') {
      showBanner(S, '好友切磋', '6V6 横版对决 · ' + (S.enemy && S.enemy.name ? S.enemy.name : '好友对手') + ' 已就位');
      setTicker(S, '好友切磋：双方各自使用当前编队与强化 · 同一回合同时选择技能并提交，指令公开后结算', '');
    } else {
      showBanner(S, '战斗开始', '6V6 横版对决 · 随机 AI 对手已就位');
      setTicker(S, '战斗开始前投币决定先手 · 左键选技能，右键点我方角色定出手顺位', '');
    }
    await wt(S, 760);
    if (!isActive(S)) return;
    await playCoinToss(S);
    if (!isActive(S)) return;
    setTicker(S, S.mode === 'friend'
      ? '投币结果：' + (S.firstSide === 'ally' ? '我方' : '对手') + '先手（先手方整队先行）· 双方同时选择技能并提交'
      : '投币结果：' + (S.firstSide === 'ally' ? '我方' : '敌方') + '先手（先手方整队先行）· 右键点击我方角色可调整队内顺位',
      S.firstSide === 'ally' ? 'ally' : 'enemy');
    await wt(S, 420);
    if (!isActive(S)) return;
    beginRound(S);
  }

  async function resolveRound(S) {
    if (!isActive(S) || S.over) return;
    S.phase = 'resolving';
    S.order = getActionOrder(S);
    S.orderIndex = -1;
    S.activeUid = null;
    refreshCommandUI(S);

    await wt(S, 360);
    if (!isActive(S)) return;

    // 助战幻兽 · 回合开始型（巴利安回复 / 卡奥斯增伤）
    await runStartAssist(S);
    if (!isActive(S)) return;

    for (let idx = 0; idx < S.order.length; idx++) {
      if (!isActive(S) || S.over) break;
      const u = S.byUid[S.order[idx]];
      if (!u || !u.alive) continue;
      S.orderIndex = idx;
      S.activeUid = u.uid;
      // 36 人讨伐战：5 支 AI 盟军队伍自动行动时加速演出，避免单回合过长
      S.actionBoost = (S.isRaid && u.side === 'ally' && u.team > 0) ? 3.2 : 1;
      refreshCommandUI(S);

      if (u.stun > 0) {
        await skipStunned(S, u);
      } else if (u.controlledTurns > 0 && u.controlledSide && u.controlledSide !== u.side) {
        // 被「心灵」控制的角色：下一次行动（下回合）为我方所用，攻击其原队友
        await performControlledAction(S, u);
      } else {
        const plan = u.side === 'ally' ? S.allyPlan : S.enemyPlan;
        if (plan.indexOf(u.uid) >= 0) {
          await performSkill(S, u);
        } else if (u.char.isBoss) {
          // 巨兽普通攻击：对敌方所有存活角色同时造成伤害
          await performBossBasicAttack(S, u);
        } else {
          const tgt = chooseBasicTarget(S, u);
          if (tgt) await performAttack(S, u, tgt);
        }
      }
      S.actionBoost = 1;
      if (!isActive(S)) return;
      u.acted = true;
      u.queued = false;
      S.activeUid = null;
      updateUnitDom(S, u);
      refreshCommandUI(S);
      if (checkBattleEnd(S)) break;
      await wt(S, 110);
      if (!isActive(S)) return;
    }

    S.activeUid = null;
    S.orderIndex = S.order.length;
    if (!isActive(S)) return;

    if (S.over) { await finishBattle(S); return; }

    // 回合结束效果：尼布拉助战星击 → 灼烧结算
    await runEndRoundEffects(S);
    if (!isActive(S)) return;
    if (S.over) { await finishBattle(S); return; }

    if (S.round >= RU.MAX_ROUNDS) {
      judgeByHp(S);
      await finishBattle(S);
      return;
    }

    refreshCommandUI(S);
    await wt(S, 420);
    if (!isActive(S)) return;
    beginRound(S);
  }

  function checkBattleEnd(S) {
    const a = aliveOf(S, 'ally').length;
    const e = aliveOf(S, 'enemy').length;
    if (a > 0 && e > 0) return false;
    S.over = true;
    if (a > 0 && e === 0) S.winner = 'ally';
    else if (a === 0 && e > 0) S.winner = 'enemy';
    else S.winner = S.mode === 'friend' ? (S.firstSide === 'enemy' ? 'enemy' : 'ally') : 'enemy';
    return true;
  }

  function judgeByHp(S) {
    const a = sumSide(S, 'ally');
    const e = sumSide(S, 'enemy');
    const ar = a.max ? a.hp / a.max : 0;
    const er = e.max ? e.hp / e.max : 0;
    S.over = true;
    S.reason = 'timeout';
    if (ar > er) S.winner = 'ally';
    else if (er > ar) S.winner = 'enemy';
    else S.winner = S.mode === 'friend' ? (S.firstSide === 'enemy' ? 'enemy' : 'ally') : 'ally';
  }

  /* ============================================================
   * 伤害、护盾、禁锢
   * ============================================================ */
  function applyDamage(S, target, amount, source, kind) {
    if (!target || !target.alive) return { absorbed: 0, hpLoss: 0, killed: false, total: 0 };
    if (!source) source = { side: target.side === 'ally' ? 'enemy' : 'ally', dealt: 0, kills: 0 };
    // 卡奥斯助战「终焉解放」：本回合仅玩家自己队伍（team = 0）的普攻/技能每次伤害额外 +200
    let finalAmount = Math.max(0, Math.round(amount));
    if (S.kaosActive && source.side === 'ally' && source.team === 0 && (kind === 'normal' || kind === 'skill')) finalAmount += 200;
    const absorbed = Math.min(target.shield, finalAmount);
    target.shield -= absorbed;
    const remain = finalAmount - absorbed;
    const hpLoss = Math.min(target.hp, remain);
    target.hp = Math.max(0, target.hp - hpLoss);
    const total = absorbed + hpLoss;
    source.dealt = (source.dealt || 0) + total;
    S.stats.damage[source.side] = (S.stats.damage[source.side] || 0) + total;
    if (!S.roundDamage) S.roundDamage = { ally: 0, enemy: 0 };
    if (kind === 'normal' || kind === 'skill' || kind === 'burn') {
      S.roundDamage[source.side] = (S.roundDamage[source.side] || 0) + total;
      // 单独统计玩家自己队伍的伤害（尼布拉助战按玩家队伍本回合总伤害计算，不计入 5 支 AI 盟军）
      if (source.side === 'ally' && source.team === 0) {
        S.roundDamage.player = (S.roundDamage.player || 0) + total;
      }
    }

    let killed = false;
    if (target.hp <= 0) {
      killed = true;
      target.hp = 0;
      target.alive = false;
      target.shield = 0;
      target.queued = false;
      target.stun = 0;
      target.burnTurns = 0;
      target.burnValue = 0;
      target.burnFrom = null;
      source.kills = (source.kills || 0) + 1;
      S.stats.kills[source.side] = (S.stats.kills[source.side] || 0) + 1;
      if (S.focusUid === target.uid) S.focusUid = null;
      if (S.focusEnemyUid === target.uid) S.focusEnemyUid = null;
    }
    updateUnitDom(S, target);
    updateHud(S);
    return { absorbed, hpLoss, killed, total, finalAmount };
  }

  /* ============================================================
   * 助战幻兽（每局携带 1 位，每回合最多发动 1 次）
   * ============================================================ */
  async function playBeastCutin(S, beast, skillName, skillShort) {
    const sp = S.speed;
    const el = ui.cutin;
    el.style.setProperty('--c1', beast.c1);
    el.style.setProperty('--c2', beast.c2);
    el.className = 'cutin show theme-beast side-ally';
    el.innerHTML =
      '<div class="cutin-bg"></div><div class="cutin-stripe"></div>' +
      '<div class="cutin-art beast-art-emblem"><span class="cutin-beast-glyph">' + (beast.glyph || beast.name.charAt(0)) + '</span><span class="cutin-beast-en">' + beast.en + '</span></div>' +
      '<div class="cutin-scan"></div><div class="cutin-glow"></div>' +
      '<div class="cutin-copy">' +
        '<div class="cutin-side">助战幻兽 · ' + beast.title + ' · ' + beast.element + '</div>' +
        '<div class="cutin-owner">' + beast.name + '</div>' +
        '<div class="cutin-skill">' + skillName + '</div>' +
        '<div class="cutin-meta"><span>助战技能</span><span>' + skillShort + '</span></div>' +
      '</div>';
    Audio.play('ult');
    const dur = 720 / sp;
    try {
      el.animate([{ opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], { duration: dur, easing: 'ease-out' });
      const artEl = el.querySelector('.cutin-art');
      if (artEl) {
        artEl.animate([
          { opacity: 0, transform: 'translateX(70px) scale(1.16)' },
          { opacity: 1, transform: 'translateX(0) scale(1.04)' }
        ], { duration: dur, easing: 'cubic-bezier(.15,.8,.25,1)' });
      }
      const skillEl = el.querySelector('.cutin-skill');
      if (skillEl) {
        skillEl.animate([
          { opacity: 0, transform: 'translateX(-80px) skewX(-8deg)' },
          { opacity: 1, transform: 'translateX(0) skewX(-8deg)' }
        ], { duration: Math.min(300, dur * 0.42), easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    } catch (e) { /* noop */ }
    await FX.wait(dur);
    if (isActive(S)) { el.className = 'cutin'; el.innerHTML = ''; }
  }

  async function runStartAssist(S) {
    if (!S.assist || !S.assistActive) return;
    const b = S.assist;
    if (b.assist.timing !== 'start') return;
    const sp = S.speed;
    // 助战幻兽属于玩家队伍：治疗 / 增伤只对玩家自己的 6 名角色生效
    const allies = aliveOf(S, 'ally').filter(a => a.team === 0);
    S.stats.skills.ally = (S.stats.skills.ally || 0) + 1;
    setTicker(S, '助战幻兽「' + b.name + '」发动「' + b.assist.name + '」（仅对玩家队伍生效）！', 'ally');
    await playBeastCutin(S, b, b.assist.name, b.assist.short);
    if (!isActive(S)) return;

    if (b.id === 'balian') {
      FX.flash('#fff1c9', 360 / sp, 0.26);
      FX.eclipse(285, 360, { radius: 150, color: '#ffd166', core: '#ffffff', life: 1.35 / sp });
      FX.ring(285, 360, { r0: 30, r1: 420, color: '#ffd166', width: 8, life: 0.8 / sp });
      FX.sparkleField(140, 700, 380, 700, 30, ['#ffd166', '#dfe8f4', '#ffffff'], 1.2 / sp);
      await wt(S, 320);
      if (!isActive(S)) return;
      const many = allies.length > 12;
      const size = many ? 24 : 40;
      let totalHealed = 0;
      for (let i = 0; i < allies.length; i++) {
        const a = allies[i];
        if (!a.alive) continue;
        const p = unitCenter(S, a);
        FX.pillar(p.x, p.y - 240, p.y + 44, { width: many ? 40 : 62, color: '#ffd166', core: '#fffbe8', life: 0.68 / sp });
        FX.ring(p.x, p.y + 42, { r0: 18, r1: 150, color: '#ffd166', width: 5, life: 0.56 / sp });
        if (!many) FX.petals(p.x - 84, p.x + 84, p.y - 88, p.y + 30, { count: 12, colors: ['#ffd166', '#fff1c9', '#dfe8f4', '#ffffff'] });
        const before = a.hp;
        a.hp = Math.min(a.maxHp, a.hp + 500);
        const healed = a.hp - before;
        totalHealed += healed;
        a.healed += healed;
        S.stats.healing.ally = (S.stats.healing.ally || 0) + healed;
        updateUnitDom(S, a);
        FX.floatText(p.x + D.randInt(-8, 9), p.y - 100, healed > 0 ? '+' + healed : '生命已满', healed > 0 ? 'ft-heal' : 'ft-guard', {
          duration: 1050, fontSize: healed > 0 ? size : 20, rise: 62, delay: many ? i * 18 : 0
        });
      }
      updateHud(S);
      setTicker(S, '「始祖庇护」回复了玩家队伍全体 500 生命（实际回复 ' + totalHealed + '）！', 'ally');
      await wt(S, 520);
    } else if (b.id === 'kaos') {
      S.kaosActive = true;
      FX.flash('#ff8a5c', 380 / sp, 0.3);
      FX.eclipse(285, 360, { radius: 150, color: '#ff5d6c', core: '#ffd166', life: 1.35 / sp });
      FX.shake(8, 380 / sp);
      for (let i = 0; i < allies.length; i++) {
        const a = allies[i];
        if (!a.alive) continue;
        const p = unitCenter(S, a);
        FX.ring(p.x, p.y + 48, { r0: 22, r1: 128, color: '#ff5d6c', width: 5, life: 0.62 / sp, fill: '#ff5d6c' });
        FX.floatText(p.x, p.y - 108, '伤害 +200', 'ft-buff', { duration: 1020, fontSize: 22, rise: 48, delay: Math.min(700, i * 16) });
      }
      setTicker(S, '「终焉解放」生效：本回合玩家队伍每次普通攻击/技能伤害额外 +200！', 'ally');
      await wt(S, 500);
    }
  }

  async function runEndRoundEffects(S) {
    const sp = S.speed;
    // 尼布拉助战：回合结束对敌方随机存活角色追加本回合玩家队伍总伤害 50%（不含 5 支 AI 盟军）
    if (S.assist && S.assistActive && S.assist.assist.timing === 'end' && S.assist.id === 'nibula' && !S.over) {
      const b = S.assist;
      const foes = aliveEnemiesOf(S, 'ally');
      if (foes.length) {
        // 尼布拉助战属于玩家队伍：只按玩家队伍本回合造成的伤害计算 50%（不含 5 支 AI 盟军）
        const dmg = Math.max(1, Math.round((S.roundDamage.player || 0) * 0.5));
        const t = D.pick(foes);
        setTicker(S, '助战幻兽「尼布拉」发动「星光璀璨」！', 'ally');
        await playBeastCutin(S, b, b.assist.name, b.assist.short);
        if (!isActive(S)) return;
        S.stats.skills.ally = (S.stats.skills.ally || 0) + 1;
        FX.flash('#c8fff0', 320 / sp, 0.22);
        const bossP = unitCenter(S, S.units.find(u => u.char.isBoss) || (aliveOf(S, 'enemy')[0] || t));
        const p = unitCenter(S, t);
        FX.beam(bossP.x, 120, p.x, p.y, { width: 34, color: '#58f0c2', core: '#ffffff', jitter: 30, segs: 10, life: 0.52 / sp });
        FX.ring(p.x, p.y, { r0: 24, r1: 200, color: '#58f0c2', width: 8, life: 0.62 / sp });
        FX.ring(p.x, p.y, { r0: 150, r1: 40, color: '#c8fff0', width: 5, life: 0.52 / sp });
        FX.orb(p.x, p.y, { r0: 18, r1: 160, color: '#58f0c2', core: '#ffffff', life: 0.62 / sp, alpha: 0.78 });
        FX.burst(p.x, p.y, {
          count: 38, colors: ['#58f0c2', '#c8fff0', '#ffd166', '#ffffff'], speed: 420,
          life: 0.95 / sp, size: 7, shapes: ['spark', 'diamond', 'star', 'circle'], jitter: 22
        });
        FX.shake(12, 360 / sp);
        Audio.play('heavy');
        const res = applyDamage(S, t, dmg, S.assistSource, 'assist');
        playHitReaction(S, t, res, { color: '#58f0c2', big: true });
        FX.floatText(p.x, p.y - 140, '星光璀璨', 'ft-assist', { duration: 1150, fontSize: 30, rise: 54 });
        setTicker(S, '「星光璀璨」对 ' + t.char.name + ' 追加了 ' + res.total + ' 点伤害（玩家队伍本回合伤害的 50%）！', 'ally');
        await wt(S, 520);
        if (!isActive(S)) return;
        checkBattleEnd(S);
      }
    }
    if (S.over) return;

    // 灼烧结算：回合结束时每层受到灼烧伤害并减少持续回合
    const burning = S.units.filter(u => u.alive && u.burnTurns > 0);
    if (burning.length) {
      setTicker(S, '灼烧结算：' + burning.map(u => u.char.name).join('、') + ' 受到灼烧伤害', 'enemy');
      const manyBurn = burning.length > 12;
      for (let i = 0; i < burning.length; i++) {
        if (!isActive(S) || S.over) break;
        const u = burning[i];
        if (!u.alive || u.burnTurns <= 0) continue;
        const dmg = u.burnValue || 100;
        const from = u.burnFrom || { side: 'enemy', dealt: 0, kills: 0 };
        const p = unitCenter(S, u);
        FX.orb(p.x, p.y, { r0: 16, r1: 104, color: '#ff6a3d', core: '#fff1c9', life: 0.52 / sp, alpha: 0.72 });
        if (!manyBurn) {
          FX.burst(p.x, p.y, {
            count: 18, colors: ['#ff6a3d', '#ffb35c', '#ffd166'], speed: 200, g: -84, drag: 0.97,
            life: 0.8 / sp, size: 5.5, shapes: ['spark', 'circle'], jitter: 16
          });
        }
        const res = applyDamage(S, u, dmg, from, 'burn');
        playHitReaction(S, u, res, { color: '#ff6a3d' });
        FX.floatText(p.x, p.y - 132, '灼烧 -' + dmg, 'ft-burn', { duration: 980, fontSize: manyBurn ? 20 : 26, rise: 48, delay: manyBurn ? Math.min(500, i * 14) : 0 });
        u.burnTurns = Math.max(0, u.burnTurns - 1);
        if (u.burnTurns <= 0) { u.burnValue = 0; u.burnFrom = null; }
        updateUnitDom(S, u);
        checkBattleEnd(S);
      }
      setTicker(S, '灼烧结算完毕', '');
      await wt(S, 560);
      if (!isActive(S)) return;
    }
    S.kaosActive = false;
  }

  function playHitReaction(S, target, res, opts) {
    opts = opts || {};
    const sp = S.speed;
    const p = unitCenter(S, target);
    const big = !!opts.big;
    const knock = (target.side === 'ally' ? -1 : 1) * (big ? 18 : 11);

    if (target.bodyEl && !res.killed) {
      try {
        target.bodyEl.animate([
          { transform: 'translate(0px,0px) rotate(0deg)' },
          { transform: 'translate(' + knock + 'px, -4px) rotate(' + (target.side === 'ally' ? -5 : 5) + 'deg)', offset: 0.22 },
          { transform: 'translate(' + (-knock * 0.45) + 'px, 2px) rotate(' + (target.side === 'ally' ? 3 : -3) + 'deg)', offset: 0.55 },
          { transform: 'translate(0px,0px) rotate(0deg)' }
        ], { duration: (big ? 420 : 300) / sp, easing: 'cubic-bezier(.3,.7,.4,1)' });
      } catch (e) { /* noop */ }
    }

    if (res.absorbed > 0) {
      FX.floatText(p.x + D.randInt(-10, 11), p.y - 94, '护盾 -' + res.absorbed, 'ft-shield-hit', { duration: 950 });
      FX.ring(p.x, p.y, { r0: 74, r1: 98, color: '#7fe9ff', width: 4, life: 0.36 / sp });
    }
    if (res.hpLoss > 0) {
      FX.floatText(p.x + D.randInt(-12, 13), p.y - 48, '-' + res.hpLoss,
        'ft-dmg' + (big ? ' ft-big' : '') + (target.side === 'ally' ? ' ft-ally' : ' ft-enemy'),
        { duration: 1050, delay: res.absorbed > 0 ? 90 : 0 });
    }
    if (res.hpLoss === 0 && res.absorbed > 0) {
      FX.floatText(p.x + D.randInt(-8, 9), p.y - 22, '格挡', 'ft-guard', { duration: 820, delay: 130, rise: 46, fontSize: 24 });
    }
    if (res.killed) {
      FX.floatText(p.x, p.y - 122, '击破', 'ft-ko', { duration: 1200, delay: 90, rise: 66 });
      Audio.play('death');
      FX.burst(p.x, p.y, {
        count: 24, colors: [opts.color || '#ffffff', '#ffffff', '#ffb08a'], speed: 270,
        life: 0.85 / sp, size: 6, shapes: ['diamond', 'spark'], jitter: 10
      });
      FX.ring(p.x, p.y, { r0: 30, r1: 140, color: '#ff9b7a', width: 6, life: 0.55 / sp });
      if (target.bodyEl) {
        try {
          target.bodyEl.animate([
            { opacity: 1, transform: 'scale(1) rotate(0deg)', filter: 'grayscale(0) brightness(1)' },
            { opacity: 0.6, transform: 'scale(0.92) rotate(6deg)', filter: 'grayscale(.5) brightness(1.6)', offset: 0.3 },
            { opacity: 0, transform: 'scale(0.7) rotate(14deg) translateY(28px)', filter: 'grayscale(1) brightness(.7)' }
          ], { duration: 560 / sp, fill: 'forwards', easing: 'cubic-bezier(.4,0,.7,.25)' });
        } catch (e) { /* noop */ }
      }
    }
  }

  async function skipStunned(S, u) {
    const wasQueued = !!u.queued;
    const sp = S.speed;
    const p = unitCenter(S, u);
    setTicker(S, u.char.name + ' 被「天道意志」禁锢，下回合无法行动' + (wasQueued ? '（技能被打断）' : ''), 'stun');
    Audio.play('stun');
    FX.ring(p.x, p.y, { r0: 82, r1: 46, color: '#ffd36e', width: 5, life: 0.5 / sp });
    FX.floatText(p.x, p.y - 94, '禁锢中…', 'ft-stun', { duration: 900, fontSize: 28, rise: 48 });
    if (u.bodyEl) {
      try {
        u.bodyEl.animate([
          { transform: 'translate(0px,0px) rotate(0deg)' },
          { transform: 'translate(0px, 10px) rotate(-3deg)', offset: 0.4 },
          { transform: 'translate(0px, 4px) rotate(2deg)', offset: 0.7 },
          { transform: 'translate(0px,0px) rotate(0deg)' }
        ], { duration: 480 / sp, easing: 'ease-out' });
      } catch (e) { /* noop */ }
    }
    await wt(S, 560);
    if (!isActive(S)) return;
    u.stun = Math.max(0, u.stun - 1);
    u.queued = false;
    u.acted = true;
    updateUnitDom(S, u);
    updateHud(S);
  }

  /* ============================================================
   * 普通攻击
   * ============================================================ */
  async function performAttack(S, u, target) {
    if (!isActive(S) || !target || !target.alive) return;
    const sp = S.speed;
    const from = unitCenter(S, u);
    const to = unitCenter(S, target);
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dir = dx >= 0 ? 1 : -1;
    const lungeX = dx * 0.38;
    const lungeY = dy * 0.55;

    setTicker(S, u.char.name + ' 普通攻击 → ' + target.char.name, u.side);
    Audio.play('whoosh');

    if (u.bodyEl) {
      try {
        u.bodyEl.animate([
          { transform: 'translate(0px,0px) scale(1)' },
          { transform: 'translate(' + (lungeX * 0.35) + 'px,' + (lungeY * 0.5) + 'px) scale(1.05)', offset: 0.32 },
          { transform: 'translate(' + lungeX + 'px,' + lungeY + 'px) scale(1.12)', offset: 0.52 },
          { transform: 'translate(' + (lungeX * 0.96) + 'px,' + lungeY + 'px) scale(1.06)', offset: 0.68 },
          { transform: 'translate(0px,0px) scale(1)' }
        ], { duration: 640 / sp, easing: 'cubic-bezier(.22,.8,.28,1)' });
      } catch (e) { /* noop */ }
    }

    await wt(S, 140);
    if (!isActive(S) || !target.alive) return;

    const startPt = { x: from.x + dir * 36, y: from.y - 8 };
    FX.orb(startPt.x, startPt.y, { r0: 4, r1: 40, color: u.char.c1, core: '#ffffff', life: 0.34 / sp, alpha: 0.9 });
    FX.ring(startPt.x, startPt.y, { r0: 8, r1: 48, color: u.char.c2, width: 4, life: 0.32 / sp });

    await FX.projectile(startPt, to, {
      duration: 190 / sp, color: u.char.c1, core: '#ffffff',
      size: u.side === 'ally' ? 11 : 10, shape: u.side === 'ally' ? 'blade' : 'orb', arc: 16
    });
    if (!isActive(S) || !target.alive) return;

    FX.burst(to.x, to.y, {
      count: 16, colors: [u.char.c1, u.char.c2, '#ffffff'], speed: 230,
      life: 0.55 / sp, size: 5.5, shapes: ['spark', 'circle'], jitter: 6
    });
    FX.ring(to.x, to.y, { r0: 12, r1: 84, color: u.char.c1, width: 5, life: 0.36 / sp });
    FX.shake(6, 200 / sp);
    Audio.play('hit');

    const res = applyDamage(S, target, u.atk, u, 'normal');
    playHitReaction(S, target, res, { color: u.char.c1, big: false });
    await wt(S, 230);
  }

  /** 被心灵控制的角色行动：攻击自己的原队友，之后恢复阵营 */
  async function performControlledAction(S, u) {
    const sp = S.speed;
    const p = unitCenter(S, u);
    const t = controlledTarget(S, u);
    if (!t) {
      u.controlledTurns = 0;
      u.controlledSide = null;
      updateUnitDom(S, u);
      return;
    }
    setTicker(S, u.char.name + ' 受「心灵」控制，下回合为我方所用 → 攻击原队友 ' + t.char.name + '！', 'ally');
    Audio.play('focus');
    FX.ring(p.x, p.y, { r0: 36, r1: 118, color: '#b07bff', width: 5, life: 0.5 / sp });
    FX.orb(p.x, p.y, { r0: 12, r1: 96, color: '#b07bff', core: '#ffffff', life: 0.5 / sp, alpha: 0.72 });
    FX.floatText(p.x, p.y - 100, '心灵控制', 'ft-mind', { duration: 1000, fontSize: 26, rise: 48 });
    await wt(S, 160);
    if (!isActive(S)) return;
    u.controlledTurns = 0;
    u.controlledSide = null;
    updateUnitDom(S, u);
    await performAttack(S, u, t);
    if (!isActive(S)) return;
    setTicker(S, u.char.name + ' 在「心灵」控制下攻击了原队友 ' + t.char.name + '！', 'ally');
    await wt(S, 180);
  }

  /** 巨兽普通攻击：对敌方全体角色同时造成伤害（36 人讨伐战中即命中全部存活联军角色） */
  async function performBossBasicAttack(S, u) {
    if (!isActive(S)) return;
    const sp = S.speed;
    const targets = aliveEnemiesOf(S, u.side);
    if (!targets.length) return;
    const from = unitCenter(S, u);

    setTicker(S, u.char.name + ' 普通攻击 → 敌方全体！', u.side);
    Audio.play('whoosh');
    if (u.bodyEl) {
      try {
        u.bodyEl.animate([
          { transform: 'translate(0px,0px) scale(1)' },
          { transform: 'translate(-22px, 8px) scale(1.04)', offset: 0.34 },
          { transform: 'translate(-66px, 14px) scale(1.1)', offset: 0.52 },
          { transform: 'translate(-30px, 8px) scale(1.04)', offset: 0.72 },
          { transform: 'translate(0px,0px) scale(1)' }
        ], { duration: 560 / sp, easing: 'cubic-bezier(.22,.8,.28,1)' });
      } catch (e) { /* noop */ }
    }
    FX.flash(u.char.c1, 280 / sp, 0.2);
    FX.ring(from.x, from.y, { r0: 40, r1: 540, color: u.char.c1, width: 9, life: 0.54 / sp });
    FX.ring(from.x, from.y, { r0: 20, r1: 360, color: u.char.c2, width: 5, life: 0.44 / sp });
    FX.burst(from.x, from.y, {
      count: 26, colors: [u.char.c1, u.char.c2, '#ffffff'], speed: 360,
      life: 0.62 / sp, size: 6, shapes: ['spark', 'diamond'], jitter: 28
    });
    FX.shake(8, 280 / sp);
    await wt(S, 160);
    if (!isActive(S)) return;

    const many = targets.length > 12;
    Audio.play('hit');
    FX.shake(7, 240 / sp);
    for (let i = 0; i < targets.length; i++) {
      if (!isActive(S)) return;
      const t = targets[i];
      if (!t.alive) continue;
      const p = unitCenter(S, t);
      FX.ring(p.x, p.y, { r0: 14, r1: 88, color: u.char.c1, width: 4, life: 0.36 / sp });
      FX.burst(p.x, p.y, {
        count: many ? 5 : 14, colors: [u.char.c1, u.char.c2, '#ffffff'], speed: 230,
        life: 0.5 / sp, size: 5, shapes: ['spark', 'circle'], jitter: 8
      });
      const res = applyDamage(S, t, u.atk, u, 'normal');
      playHitReaction(S, t, res, { color: u.char.c1, big: false });
      await wt(S, many ? 24 : 80);
    }
    if (!isActive(S)) return;
    setTicker(S, u.char.name + ' 的普通攻击命中了敌方全体，每个角色受到 ' + u.atk + ' 点伤害！', 'enemy');
    await wt(S, many ? 240 : 280);
  }

  /* ============================================================
   * 技能切入与技能特效
   * ============================================================ */
  async function playCutin(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const el = ui.cutin;
    el.style.setProperty('--c1', c.c1);
    el.style.setProperty('--c2', c.c2);
    el.className = 'cutin show theme-' + sk.theme + ' side-' + u.side;
    el.innerHTML =
      '<div class="cutin-bg"></div><div class="cutin-stripe"></div>' +
      (c.isBoss
        ? '<div class="cutin-art boss-cutin-emblem"><span class="cutin-beast-glyph">' + (c.glyph || c.name.charAt(0)) + '</span><span class="cutin-beast-en">' + c.en + ' · BOSS</span></div>'
        : '<div class="cutin-art" style="background-image:url(\'' + c.img + '\')"></div>') +
      '<div class="cutin-scan"></div><div class="cutin-glow"></div>' +
      '<div class="cutin-copy">' +
        '<div class="cutin-side">' + (u.side === 'ally' ? '我方' : '敌方') + ' · ' + c.rarity + ' · ' + c.title + '</div>' +
        '<div class="cutin-owner">' + c.name + '</div>' +
        '<div class="cutin-skill">' + sk.name + '</div>' +
        '<div class="cutin-meta"><span><svg><use href="#i-crystal"></use></svg>消耗 ' + RU.SKILL_COST + ' 源石</span><span>' + sk.short + '</span></div>' +
      '</div>';
    Audio.play('whoosh');
    const dur = 760 / sp;
    try {
      el.animate([
        { opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }
      ], { duration: dur, easing: 'ease-out' });
      const skillEl = el.querySelector('.cutin-skill');
      if (skillEl) {
        skillEl.animate([
          { opacity: 0, transform: 'translateX(-80px) skewX(-8deg)' },
          { opacity: 1, transform: 'translateX(0) skewX(-8deg)' }
        ], { duration: Math.min(300, dur * 0.42), easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
      const artEl = el.querySelector('.cutin-art');
      if (artEl) {
        artEl.animate([
          { opacity: 0, transform: 'translateX(70px) scale(1.14)' },
          { opacity: 1, transform: 'translateX(0) scale(1.04)' }
        ], { duration: dur, easing: 'cubic-bezier(.15,.8,.25,1)' });
      }
    } catch (e) { /* noop */ }
    await FX.wait(dur);
    if (isActive(S)) { el.className = 'cutin'; el.innerHTML = ''; }
  }

  async function performSkill(S, u) {
    const baseSk = u.char.skill;
    if (!baseSk) return;
    // 随角色强化同步放大技能效果：伤害 / 护盾 / 回血与本体强化百分比一致；禁锢延长至最多 2 回合
    const sk = Object.assign({}, baseSk);
    sk.baseValue = baseSk.value;
    sk.value = effectiveSkillValue(u, baseSk);
    const sp = S.speed;
    S.stats.skills[u.side] = (S.stats.skills[u.side] || 0) + 1;
    if (u.char.isBoss) {
      u.skillCooldown = u.skillCooldownMax || 3;
      updateUnitDom(S, u);
    }
    setTicker(S, u.char.name + (u.teamName ? '（' + u.teamName + '）' : '') + ' 释放特殊技能 ·「' + sk.name + '」', u.side === 'ally' ? 'ally' : 'enemy');

    // 36 人讨伐战中 5 支 AI 盟军队伍自动施法，不逐次播放全屏 Cut-in，避免拖慢节奏；玩家队伍与巨兽保留 Cut-in
    const skipCutin = !!(S.isRaid && u.side === 'ally' && u.team > 0);
    if (!skipCutin) {
      await playCutin(S, u, sk);
      if (!isActive(S)) return;
    } else {
      await wt(S, 160);
      if (!isActive(S)) return;
    }

    const cp = unitCenter(S, u);
    if (u.bodyEl) {
      try {
        u.bodyEl.animate([
          { transform: 'translateY(0px) scale(1)' },
          { transform: 'translateY(-18px) scale(1.08)', offset: 0.34 },
          { transform: 'translateY(-10px) scale(1.05)', offset: 0.7 },
          { transform: 'translateY(0px) scale(1)' }
        ], { duration: 900 / sp, easing: 'cubic-bezier(.2,.8,.3,1)' });
      } catch (e) { /* noop */ }
    }
    FX.ring(cp.x, cp.y + 42, { r0: 20, r1: 152, color: u.char.c1, width: 5, life: 0.8 / sp, fill: u.char.c1 });
    FX.sparkleField(cp.x - 72, cp.x + 72, cp.y - 80, cp.y + 34, 14, [u.char.c1, u.char.c2, '#ffffff'], 1.2 / sp);

    switch (sk.theme) {
      case 'shenlin': await vfxShenlin(S, u, sk); break;
      case 'tiandao': await vfxTiandao(S, u, sk); break;
      case 'david': await vfxDavid(S, u, sk); break;
      case 'steal': await vfxSteal(S, u, sk); break;
      case 'charge': await vfxCharge(S, u, sk); break;
      case 'wubie': await vfxWubie(S, u, sk); break;
      case 'laser': await vfxLaser(S, u, sk); break;
      case 'weaken': await vfxWeaken(S, u, sk); break;
      case 'heal': await vfxHeal(S, u, sk); break;
      case 'daka': await vfxDaka(S, u, sk); break;
      case 'moyu': await vfxMoyu(S, u, sk); break;
      case 'snipe': await vfxSnipe(S, u, sk); break;
      case 'mind': await vfxMind(S, u, sk); break;
      case 'atkup': await vfxAtkup(S, u, sk); break;
      case 'stealth': await vfxStealth(S, u, sk); break;
      case 'boss_final': await vfxBossFinal(S, u, sk); break;
      case 'boss_flame': await vfxBossFlame(S, u, sk); break;
      case 'boss_star': await vfxBossStar(S, u, sk); break;
      default: await wt(S, 300); break;
    }
  }

  /* ---------- 贝利亚 · 神临 ---------- */
  async function vfxShenlin(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const targets = aliveEnemiesOf(S, u.side);
    const cx = u.side === 'ally' ? 1315 : 285;
    const cy = 335;

    Audio.play('ult');
    setTicker(S, c.name + ' 施放「神临」· 赤瞳降临，裁决全场！', u.side);
    FX.flash(u.side === 'ally' ? '#ff3b22' : '#ff5a2a', 640 / sp, 0.55);
    FX.eclipse(cx, cy, { radius: 165, color: '#ff5a3d', core: '#ffd166', life: 1.55 / sp });
    FX.ring(cx, cy, { r0: 40, r1: 520, color: '#ff6a3d', width: 10, life: 0.9 / sp });
    FX.ring(cx, cy, { r0: 10, r1: 300, color: '#ffd166', width: 5, life: 0.7 / sp });
    FX.shake(12, 480 / sp);
    FX.burst(cx, cy, {
      count: 46, colors: ['#ff5a3d', '#ffd166', '#ffb199', '#ffffff'], speed: 520,
      life: 1.0 / sp, size: 6.5, shapes: ['spark', 'diamond'], jitter: 60
    });
    await wt(S, 400);
    if (!isActive(S)) return;

    for (let i = 0; i < targets.length; i++) {
      if (!isActive(S)) return;
      const t = targets[i];
      if (!t.alive) continue;
      const p = unitCenter(S, t);
      FX.pillar(p.x + D.randInt(-24, 25), -40, p.y + 48, { width: 92, color: '#ff5a3d', core: '#fff1c9', life: 0.64 / sp });
      FX.ring(p.x, p.y + 46, { r0: 18, r1: 155, color: '#ffd166', width: 7, life: 0.55 / sp });
      FX.orb(p.x, p.y, { r0: 18, r1: 125, color: '#ff6a3d', core: '#fff1c9', life: 0.55 / sp, alpha: 0.8 });
      FX.burst(p.x, p.y, {
        count: 24, colors: ['#ff6a3d', '#ffd166', '#ffffff'], speed: 340,
        life: 0.65 / sp, size: 6, shapes: ['spark', 'diamond'], jitter: 16
      });
      FX.shake(15, 330 / sp);
      Audio.play('heavy');
      const res = applyDamage(S, t, sk.value, u, 'skill');
      playHitReaction(S, t, res, { color: '#ff6a3d', big: true });
      await wt(S, 110);
    }
    if (!isActive(S)) return;
    FX.flash('#ffd9a0', 280 / sp, 0.24);
    setTicker(S, c.name + ' 的「神临」对敌方全体造成 ' + sk.value + ' 点伤害！', u.side);
    await wt(S, 380);
  }

  /* ---------- 老白 · 天道意志 ---------- */
  async function vfxTiandao(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const foes = aliveEnemiesOf(S, u.side);
    if (!foes.length) return;
    let pool = foes.filter(f => f.stun <= 0 && !f.immuneStun);
    if (!pool.length) {
      const fp = unitCenter(S, foes[0]);
      setTicker(S, c.name + ' 的「天道意志」对巨兽无效：巨兽免疫禁锢！', u.side);
      FX.floatText(fp.x, fp.y - 110, '免疫禁锢', 'ft-guard', { duration: 900, fontSize: 26, rise: 44 });
      await wt(S, 460);
      return;
    }
    const t = rngPick(S, pool);
    const p = unitCenter(S, t);

    Audio.play('stun');
    setTicker(S, c.name + ' 施放「天道意志」· 锁定 ' + t.char.name + '！', u.side);
    FX.flash('#ffe3a3', 380 / sp, 0.22);
    FX.magicCircle(p.x, p.y + 64, { radius: 128, color: '#ffd36e', life: 1.15 / sp, spin: 1.1 });
    FX.ring(p.x, p.y + 62, { r0: 10, r1: 168, color: '#ffd36e', width: 6, life: 0.72 / sp });
    await wt(S, 230);
    if (!isActive(S)) return;

    FX.pillar(p.x, -30, p.y + 40, { width: 64, color: '#ffd36e', core: '#fff6dc', life: 0.72 / sp });
    FX.ring(p.x, p.y, { r0: 96, r1: 38, color: '#fff0b8', width: 5, life: 0.52 / sp });
    FX.orb(p.x, p.y, { r0: 12, r1: 96, color: '#ffd36e', core: '#ffffff', life: 0.52 / sp, alpha: 0.65 });
    FX.burst(p.x, p.y, {
      count: 24, colors: ['#ffd36e', '#fff3c4', '#9fb4ff', '#ffffff'], speed: 230,
      life: 0.82 / sp, size: 5.5, shapes: ['plus', 'diamond'], jitter: 22
    });
    for (let i = 0; i < 3; i++) {
      FX.ring(p.x, p.y, { r0: 104 - i * 18, r1: 62, color: i === 1 ? '#ffffff' : '#ffd36e', width: 4, life: (0.46 + i * 0.08) / sp });
    }
    FX.shake(7, 340 / sp);
    Audio.play('heavy');

    const stunTurns = Math.max(1, Math.min(2, Math.round(sk.value || 1)));
    t.stun = Math.max(t.stun, stunTurns);
    updateUnitDom(S, t);
    FX.floatText(p.x, p.y - 110, '天道禁锢' + (stunTurns > 1 ? ' ×' + stunTurns : ''), 'ft-stun', { duration: 1180, fontSize: 34, rise: 64 });
    if (t.bodyEl) {
      try {
        t.bodyEl.animate([
          { transform: 'translateY(0px) scale(1)' },
          { transform: 'translateY(9px) scale(.95)', offset: 0.45 },
          { transform: 'translateY(0px) scale(1)' }
        ], { duration: 430 / sp, easing: 'ease-out' });
      } catch (e) { /* noop */ }
    }
    await wt(S, 540);
    if (!isActive(S)) return;
    setTicker(S, t.char.name + ' 被「天道意志」禁锢 ' + stunTurns + ' 回合，下回合无法行动（接下来 ' + stunTurns + ' 次行动将被跳过）！', u.side);
    await wt(S, 200);
  }

  /* ---------- 戏子 · 大卫戴 ---------- */
  async function vfxDavid(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const allies = teamAlliesOf(S, u);
    const scopeName = S.isRaid ? '本队' : (u.side === 'ally' ? '我方' : '敌方');

    Audio.play('shield');
    setTicker(S, c.name + ' 施放「大卫戴」· 为' + scopeName + '全体披上华幕护盾！', u.side);
    FX.flash('#ffc2dc', 360 / sp, 0.22);
    FX.petals(70, 1530, 140, 700, {
      count: 46, colors: ['#ffb3d1', '#ff7fb2', '#8ef0e2', '#fff3b0', '#ffffff']
    });
    FX.magicCircle(800, 648, { radius: 430, color: '#ff9ac8', life: 1.25 / sp, spin: 0.7, flat: 0.34 });
    FX.ring(800, 648, { r0: 60, r1: 780, color: '#7fe9df', width: 6, life: 0.95 / sp, fill: '#ff9ac8' });
    await wt(S, 220);
    if (!isActive(S)) return;

    for (let i = 0; i < allies.length; i++) {
      if (!isActive(S)) return;
      const a = allies[i];
      if (!a.alive) continue;
      const p = unitCenter(S, a);
      FX.ring(p.x, p.y, { r0: 98, r1: 58, color: '#8ef0e2', width: 5, life: 0.62 / sp });
      FX.orb(p.x, p.y, { r0: 42, r1: 120, color: '#ff9ac8', core: '#ffffff', life: 0.62 / sp, alpha: 0.55 });
      FX.sparkleField(p.x - 66, p.x + 66, p.y - 74, p.y + 26, 10, ['#ffd1e4', '#8ef0e2', '#ffffff'], 0.9 / sp);
      a.shield += sk.value;
      updateUnitDom(S, a);
      FX.floatText(p.x + D.randInt(-8, 9), p.y - 98, '护盾 +' + sk.value, 'ft-shield-up', { duration: 1000 });
      await wt(S, 75);
    }
    if (!isActive(S)) return;
    setTicker(S, c.name + ' 的「大卫戴」为' + scopeName + '全体施加了 ' + sk.value + ' 点护盾（可叠加）', u.side);
    await wt(S, 420);
  }

  /* ---------- 酋长 · 我偷 ---------- */
  async function vfxSteal(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const count = Math.max(1, Math.round(sk.value || 2));
    const enemySide = u.side === 'ally' ? 'enemy' : 'ally';
    const p = unitCenter(S, u);
    // 酋长偷取：自身立刻获得源石（预算已在指令模拟中计入），并使目标方【下回合】起始源石 -count
    if (!S.sourcePenalty) S.sourcePenalty = { ally: 0, enemy: 0 };
    S.sourcePenalty[enemySide] = (S.sourcePenalty[enemySide] || 0) + count;

    Audio.play('crystal');
    const stealTargetWord = u.side === 'ally' ? '敌方' : (S.mode === 'friend' ? '我方' : '敌方');
    setTicker(S, c.name + ' 施放「我偷」· 偷取 ' + count + ' 颗源石，' + stealTargetWord + '下回合起始源石 -' + count + '！', u.side);
    FX.ring(p.x, p.y, { r0: 112, r1: 52, color: '#ffd36e', width: 6, life: 0.56 / sp });
    FX.ring(p.x, p.y + 42, { r0: 26, r1: 150, color: '#8ef0c2', width: 5, life: 0.6 / sp });
    FX.burst(p.x, p.y, {
      count: 22, colors: ['#ffd36e', '#8ef0c2', '#ffffff'], speed: 250,
      life: 0.72 / sp, size: 5.5, shapes: ['diamond', 'spark'], jitter: 20
    });
    FX.shake(6, 280 / sp);
    await wt(S, 200);
    if (!isActive(S)) return;

    const from = sourcePoint(S, enemySide);
    const to = sourcePoint(S, u.side);
    for (let i = 0; i < count; i++) {
      if (!isActive(S)) return;
      const off = { x: from.x + (i === 0 ? -8 : 8), y: from.y + (i === 0 ? 6 : -8) };
      const fxp = FX.crystal(off, { x: to.x + (i === 0 ? -6 : 6), y: to.y }, {
        duration: 430 / sp, color: '#ffd36e', core: '#fff7d6', arc: 108 + i * 26, size: 20
      });
      fxp.then(function () {
        if (!isActive(S)) return;
        pulseSource(S, u.side, 'up');
        sourceFloat(S, u.side, '+1', 'ft-src-up');
        Audio.play('crystal');
      });
      await wt(S, 155);
    }
    await wt(S, 360);
    if (!isActive(S)) return;
    pulseSource(S, enemySide, 'down');
    sourceFloat(S, enemySide, '下回合 -' + count, 'ft-src-down' + (enemySide === 'enemy' ? ' ft-src-enemy' : ''), { duration: 1450, fontSize: 24, rise: 44 });
    setTicker(S, c.name + ' 偷取了 ' + count + ' 颗源石并转移给我方；' + (enemySide === 'enemy' ? '敌方' : '我方') + '下回合起始源石数量 -' + count + '（当前回合源石不变）！', u.side);
    await wt(S, 360);
  }

  /* ---------- 南风 · 扣6 ---------- */
  async function vfxCharge(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const p = unitCenter(S, u);

    Audio.play('charge');
    setTicker(S, c.name + ' 施放「扣6」· 白风回旋，源石净增 ' + sk.value + ' 颗！', u.side);
    FX.flash('#d6f4ff', 320 / sp, 0.2);
    FX.swirl(p.x, p.y + 18, {
      rx: 152, ry: 46, lift: 92, count: 36, dir: u.side === 'ally' ? 1 : -1,
      color: '#9edcff', color2: '#ffffff', life: 1.08 / sp
    });
    FX.swirl(p.x, p.y + 38, {
      rx: 106, ry: 30, lift: 62, count: 22, dir: u.side === 'ally' ? -1 : 1,
      color: '#ffffff', color2: '#c9f1ff', life: 0.95 / sp
    });
    FX.ring(p.x, p.y + 54, { r0: 26, r1: 192, color: '#9edcff', width: 6, life: 0.78 / sp, fill: '#9edcff' });
    FX.magicCircle(p.x, p.y + 64, { radius: 124, color: '#9edcff', life: 0.98 / sp, spin: 1.4 });
    FX.sparkleField(p.x - 92, p.x + 92, p.y - 82, p.y + 42, 22, ['#c9f1ff', '#ffffff', '#9edcff'], 1.2 / sp);
    await wt(S, 370);
    if (!isActive(S)) return;

    const to = sourcePoint(S, u.side);
    for (let i = 0; i < sk.value; i++) {
      if (!isActive(S)) return;
      const from = { x: p.x + (i === 0 ? -46 : 46), y: p.y + (i === 0 ? 10 : -18) };
      const pr = FX.crystal(from, { x: to.x + (i === 0 ? -6 : 6), y: to.y + 2 }, {
        duration: 420 / sp, color: '#9edcff', core: '#ffffff', arc: 126 + i * 30, size: 19
      });
      pr.then(function () {
        if (!isActive(S)) return;
        pulseSource(S, u.side, 'up');
        sourceFloat(S, u.side, '+1', 'ft-src-up');
        Audio.play('crystal');
      });
      await wt(S, 160);
    }
    await wt(S, 420);
    if (!isActive(S)) return;
    pulseSource(S, u.side, 'up');
    sourceFloat(S, u.side, '源石 +' + sk.value, 'ft-src-up', { fontSize: 24 });
    setTicker(S, c.name + ' 的「扣6」使' + (u.side === 'ally' ? '我方' : '敌方') + '源石净增 ' + sk.value + ' 颗，可多释放一个技能！', u.side);
    await wt(S, 300);
  }

  /* ---------- 450 · 无差别 ---------- */
  async function vfxWubie(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const targets = aliveEnemiesOf(S, u.side);
    const mirror = u.side === 'enemy';
    const xMin = mirror ? 50 : 1040;

    Audio.play('slash');
    setTicker(S, c.name + ' 施放「无差别」· 对所有敌人造成 ' + sk.value + ' 点伤害！', u.side);
    FX.flash('#d6ffd0', 300 / sp, 0.25);

    for (let i = 0; i < 4; i++) {
      const x1 = xMin + i * 118 + D.randInt(-30, 31);
      const y1 = 230 + (i % 2) * 120;
      FX.slash(x1, y1, x1 + 330, y1 + 380, {
        width: 30, color: i % 2 ? '#d6ffc8' : '#9bf08d', core: '#ffffff',
        curve: i % 2 ? 40 : -36, life: 0.52 / sp
      });
    }
    await wt(S, 140);
    if (!isActive(S)) return;

    for (let i = 0; i < targets.length; i++) {
      if (!isActive(S)) return;
      const t = targets[i];
      if (!t.alive) continue;
      const p = unitCenter(S, t);
      FX.slash(p.x - 106, p.y - 86, p.x + 96, p.y + 76, { width: 23, color: '#b4ef9f', core: '#ffffff', curve: 26, life: 0.46 / sp });
      FX.slash(p.x + 96, p.y - 86, p.x - 96, p.y + 72, { width: 19, color: '#eaffdf', core: '#ffffff', curve: -22, life: 0.52 / sp });
      FX.ring(p.x, p.y, { r0: 16, r1: 110, color: '#b4ef9f', width: 5, life: 0.38 / sp });
      FX.burst(p.x, p.y, {
        count: 18, colors: ['#b4ef9f', '#eaffdf', '#ffffff'], speed: 260,
        life: 0.56 / sp, size: 5, shapes: ['spark', 'diamond'], jitter: 22
      });
      await wt(S, 80);
      if (!isActive(S)) return;
      Audio.play('hit');
      FX.shake(7, 240 / sp);
      const res = applyDamage(S, t, sk.value, u, 'skill');
      playHitReaction(S, t, res, { color: '#b4ef9f', big: false });
      await wt(S, 125);
    }
    if (!isActive(S)) return;
    setTicker(S, c.name + ' 的「无差别」横扫敌方全体，每个目标受到 ' + sk.value + ' 点伤害！', u.side);
    await wt(S, 320);
  }

  /* ---------- TY · 雷霆激光 ---------- */
  async function vfxLaser(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const foes = aliveEnemiesOf(S, u.side);
    if (!foes.length) return;
    const t = rngPick(S, foes);
    const p = unitCenter(S, u);
    const tp = unitCenter(S, t);
    const dir = tp.x >= p.x ? 1 : -1;
    const muzzle = { x: p.x + dir * 54, y: p.y - 14 };

    Audio.play('laser');
    setTicker(S, c.name + ' 锁定 ' + t.char.name + '，施放「雷霆激光」！', u.side);
    FX.orb(muzzle.x, muzzle.y, { r0: 8, r1: 88, color: '#67e8ff', core: '#ffffff', life: 0.48 / sp, alpha: 0.9 });
    FX.ring(muzzle.x, muzzle.y, { r0: 84, r1: 16, color: '#ffe27a', width: 5, life: 0.44 / sp });
    FX.ring(muzzle.x, muzzle.y, { r0: 20, r1: 124, color: '#67e8ff', width: 5, life: 0.52 / sp });
    FX.burst(muzzle.x, muzzle.y, {
      count: 18, colors: ['#67e8ff', '#ffe27a', '#ffffff'], speed: 210,
      life: 0.48 / sp, size: 4.6, shapes: ['spark', 'plus'], jitter: 8
    });
    await wt(S, 250);
    if (!isActive(S)) return;
    if (!t.alive) return;

    FX.beam(muzzle.x, muzzle.y, tp.x, tp.y, { width: 66, color: '#67e8ff', core: '#ffffff', jitter: 34, segs: 15, life: 0.78 / sp });
    FX.beam(muzzle.x, muzzle.y, tp.x, tp.y, { width: 24, color: '#ffe27a', core: '#ffffff', jitter: 58, segs: 11, life: 0.62 / sp });
    FX.beam(muzzle.x, muzzle.y, tp.x, tp.y, { width: 12, color: '#ffffff', core: '#ffffff', jitter: 10, segs: 6, life: 0.84 / sp });
    FX.flash('#c7f6ff', 320 / sp, 0.38);
    FX.shake(12, 440 / sp);
    await wt(S, 95);
    if (!isActive(S)) return;

    FX.orb(tp.x, tp.y, { r0: 22, r1: 176, color: '#67e8ff', core: '#fff7c2', life: 0.7 / sp });
    FX.ring(tp.x, tp.y, { r0: 16, r1: 172, color: '#ffe27a', width: 7, life: 0.6 / sp });
    FX.ring(tp.x, tp.y, { r0: 8, r1: 108, color: '#ffffff', width: 4, life: 0.42 / sp });
    FX.burst(tp.x, tp.y, {
      count: 30, colors: ['#67e8ff', '#ffe27a', '#ffffff', '#b8f6ff'], speed: 380,
      life: 0.8 / sp, size: 6, shapes: ['spark', 'circle', 'plus'], jitter: 14
    });
    Audio.play('heavy');
    const res = applyDamage(S, t, sk.value, u, 'skill');
    playHitReaction(S, t, res, { color: '#67e8ff', big: true });
    setTicker(S, c.name + ' 的「雷霆激光」命中 ' + t.char.name + '，造成 ' + sk.value + ' 点伤害！', u.side);
    await wt(S, 500);
  }

  /* ---------- 新角色目标辅助 ---------- */
  /** 白小可「扶持」：优先治疗当前血量比例最低的受伤队友；无人受伤时返回血量比例最低者（治疗量为 0） */
  function healTarget(S, u) {
    // 只在本队内存活角色中选择治疗目标（36 人讨伐战中不会跨队治疗）
    const list = teamAlliesOf(S, u);
    if (!list.length) return null;
    const wounded = list.filter(x => x.hp < x.maxHp);
    const pool = wounded.length ? wounded : list;
    pool.sort((a, b) => (a.hp / a.maxHp) - (b.hp / b.maxHp) || a.hp - b.hp || a.slot - b.slot);
    return pool[0];
  }

  /** 小鬼「魅惑」：随机选择一名可被减攻的敌人（巨兽免疫减攻；我方角色最低降至 100） */
  function weakenTarget(S, u) {
    const foes = aliveEnemiesOf(S, u.side);
    if (!foes.length) return null;
    const pool = foes.filter(f => canWeakenTarget(f));
    return rngPick(S, pool.length ? pool : foes);
  }

  /* ---------- 小鬼 · 魅惑 ---------- */
  async function vfxWeaken(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const t = weakenTarget(S, u);
    if (!t) return;
    const from = unitCenter(S, u);
    const to = unitCenter(S, t);
    if (t.immuneWeaken) {
      setTicker(S, c.name + ' 的「魅惑」对 ' + t.char.name + ' 无效：巨兽免疫减攻！', u.side);
      FX.floatText(to.x, to.y - 110, '免疫减攻', 'ft-guard', { duration: 950, fontSize: 28, rise: 46 });
      FX.ring(to.x, to.y, { r0: 84, r1: 50, color: '#bdb6d8', width: 4, life: 0.44 / sp });
      await wt(S, 520);
      return;
    }
    const dir = to.x >= from.x ? 1 : -1;

    Audio.play('charge');
    setTicker(S, c.name + ' 施放「魅惑」· 暗夜低语锁定 ' + t.char.name + '！', u.side);
    FX.flash('#ffb3d9', 300 / sp, 0.2);
    FX.magicCircle(from.x, from.y + 54, { radius: 112, color: '#ff6a9a', life: 0.95 / sp, spin: 1.5 });
    FX.orb(from.x, from.y, { r0: 12, r1: 112, color: '#ff6a9a', core: '#fff0f7', life: 0.58 / sp, alpha: 0.72 });
    FX.burst(from.x, from.y, {
      count: 22, colors: ['#ff6a9a', '#ff9bc8', '#b07bff', '#ffffff'], speed: 230, g: -36, drag: 0.968,
      life: 0.9 / sp, size: 7, shapes: ['heart', 'spark'], jitter: 22
    });
    await wt(S, 220);
    if (!isActive(S)) return;

    // 两枚粉色魅惑光弹沿弧线飞向目标
    const startA = { x: from.x + dir * 42, y: from.y - 12 };
    const p1 = FX.projectile(startA, to, { duration: 310 / sp, color: '#ff6a9a', core: '#fff0ff', size: 14, shape: 'orb', arc: 34 });
    FX.projectile({ x: startA.x, y: startA.y + 26 }, to, { duration: 360 / sp, color: '#b07bff', core: '#ffffff', size: 11, shape: 'orb', arc: 58 });
    await p1;
    if (!isActive(S)) return;

    FX.ring(to.x, to.y, { r0: 18, r1: 148, color: '#ff6a9a', width: 6, life: 0.56 / sp });
    FX.ring(to.x, to.y, { r0: 84, r1: 28, color: '#ffd1e6', width: 5, life: 0.46 / sp });
    FX.orb(to.x, to.y, { r0: 20, r1: 138, color: '#ff6a9a', core: '#fff0ff', life: 0.58 / sp, alpha: 0.75 });
    FX.burst(to.x, to.y, {
      count: 30, colors: ['#ff6a9a', '#ff9bc8', '#b07bff', '#ffffff'], speed: 280, g: -46, drag: 0.962,
      life: 1.05 / sp, size: 8, shapes: ['heart', 'heart', 'spark', 'diamond'], jitter: 24
    });
    FX.shake(7, 300 / sp);

    const before = t.atk;
    const floorAtk = weakenFloor(t);
    t.atk = Math.max(floorAtk, t.atk - sk.value);
    const actual = before - t.atk;
    updateUnitDom(S, t);
    FX.floatText(to.x, to.y - 106, '魅惑', 'ft-charm', { duration: 1050, fontSize: 34, rise: 56 });
    FX.floatText(to.x, to.y - 58, actual > 0 ? '攻击 -' + actual : '攻击已降至下限', 'ft-debuff', { duration: 1120, delay: 80, fontSize: 32, rise: 62 });
    Audio.play('focus');
    setTicker(S, t.char.name + ' 被「魅惑」· 攻击力 -' + actual + (t.atk <= floorAtk ? '（已降至下限 ' + floorAtk + '）' : '，当前攻击 ' + t.atk), u.side);
    await wt(S, 520);
  }

  /* ---------- 白小可 · 扶持 ---------- */
  async function vfxHeal(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const t = healTarget(S, u);
    if (!t) return;
    const p = unitCenter(S, t);

    Audio.play('shield');
    setTicker(S, c.name + ' 施放「扶持」· 温柔的光辉笼罩 ' + t.char.name + '！', u.side);
    FX.flash('#d6ffe9', 300 / sp, 0.18);
    FX.magicCircle(p.x, p.y + 56, { radius: 112, color: '#8ff0c4', life: 1.05 / sp, spin: 0.9 });
    FX.ring(p.x, p.y + 50, { r0: 20, r1: 172, color: '#8ff0c4', width: 5, life: 0.72 / sp, fill: '#8ff0c4' });
    FX.petals(p.x - 92, p.x + 92, p.y - 86, p.y + 34, { count: 18, colors: ['#b8ffd9', '#8ff0c4', '#fff1b8', '#ffffff'] });
    await wt(S, 240);
    if (!isActive(S)) return;

    FX.pillar(p.x, p.y - 260, p.y + 46, { width: 68, color: '#8ff0c4', core: '#fbfff2', life: 0.78 / sp });
    FX.orb(p.x, p.y, { r0: 22, r1: 136, color: '#8ff0c4', core: '#ffffff', life: 0.66 / sp, alpha: 0.65 });
    FX.sparkleField(p.x - 78, p.x + 78, p.y - 98, p.y + 32, 26, ['#d8ffe9', '#8ff0c4', '#fff1b8', '#ffffff'], 1.2 / sp);
    FX.burst(p.x, p.y, {
      count: 22, colors: ['#b8ffd9', '#8ff0c4', '#ffffff', '#fff1b8'], speed: 200, g: -34, drag: 0.97,
      life: 0.85 / sp, size: 5.5, shapes: ['plus', 'diamond', 'circle'], jitter: 20
    });
    await wt(S, 110);
    if (!isActive(S)) return;

    const before = t.hp;
    t.hp = Math.min(t.maxHp, t.hp + sk.value);
    const healed = t.hp - before;
    u.healed += healed;
    S.stats.healing[u.side] = (S.stats.healing[u.side] || 0) + healed;
    updateUnitDom(S, t);
    updateHud(S);
    FX.floatText(p.x + D.randInt(-8, 9), p.y - 100, healed > 0 ? '+' + healed : '生命已满', healed > 0 ? 'ft-heal' : 'ft-guard', {
      duration: 1120, fontSize: healed > 0 ? 46 : 26, rise: 74
    });
    if (t.bodyEl) {
      try {
        t.bodyEl.animate([
          { transform: 'translateY(0px) scale(1)', filter: 'brightness(1)' },
          { transform: 'translateY(-12px) scale(1.05)', filter: 'brightness(1.35)', offset: 0.42 },
          { transform: 'translateY(0px) scale(1)', filter: 'brightness(1)' }
        ], { duration: 520 / sp, easing: 'cubic-bezier(.2,.8,.3,1)' });
      } catch (e) { /* noop */ }
    }
    setTicker(S, c.name + ' 的「扶持」为 ' + t.char.name + ' 恢复了 ' + healed + ' 点生命！', u.side);
    await wt(S, 480);
  }

  /* ---------- 莫得名称 · 打卡 ---------- */
  async function vfxDaka(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const target = chooseBasicTarget(S, u);
    if (!target) return;
    const p = unitCenter(S, u);
    const tp = unitCenter(S, target);
    const dx = tp.x - p.x;
    const dy = tp.y - p.y;
    const dir = dx >= 0 ? 1 : -1;

    Audio.play('whoosh');
    setTicker(S, c.name + ' 施放「打卡」· 极速抢跑，全场第一个行动！', u.side);
    FX.flash('#e8d4ff', 320 / sp, 0.26);
    FX.ring(p.x, p.y + 50, { r0: 20, r1: 164, color: '#b07bff', width: 6, life: 0.52 / sp, fill: '#b07bff' });
    FX.magicCircle(p.x, p.y + 58, { radius: 124, color: '#b07bff', life: 0.82 / sp, spin: 2.4 });
    FX.sparkleField(p.x - 70, p.x + 70, p.y - 78, p.y + 34, 16, ['#b07bff', '#ff6ad5', '#ffffff'], 0.75 / sp);

    // 闪现突进到目标身前再退回
    if (u.bodyEl) {
      try {
        u.bodyEl.animate([
          { transform: 'translate(0px,0px) scale(1)', opacity: 1 },
          { transform: 'translate(' + (dx * 0.34) + 'px,' + (dy * 0.34) + 'px) scale(1.08)', opacity: 0.55, offset: 0.22 },
          { transform: 'translate(' + (dx * 0.72) + 'px,' + (dy * 0.72) + 'px) scale(1.13)', opacity: 1, offset: 0.4 },
          { transform: 'translate(' + (dx * 0.66) + 'px,' + (dy * 0.66) + 'px) scale(1.08)', opacity: 0.7, offset: 0.6 },
          { transform: 'translate(0px,0px) scale(1)', opacity: 1, offset: 0.86 },
          { transform: 'translate(0px,0px) scale(1)', opacity: 1 }
        ], { duration: 560 / sp, easing: 'cubic-bezier(.22,.8,.28,1)' });
      } catch (e) { /* noop */ }
    }
    // 速度线 + 紫粉斩击
    for (let i = 0; i < 5; i++) {
      const k = 0.28 + i * 0.11;
      FX.slash(p.x + dx * k, p.y + dy * k - 52 + i * 24, p.x + dx * Math.min(1, k + 0.36), p.y + dy * Math.min(1, k + 0.36) + 44 - i * 20, {
        width: 20 - i * 2, color: i % 2 ? '#ff6ad5' : '#b07bff', core: '#ffffff', curve: i % 2 ? 34 : -30, life: 0.48 / sp
      });
    }
    FX.beam(p.x + dir * 46, p.y - 8, tp.x, tp.y, { width: 22, color: '#b07bff', core: '#ffffff', jitter: 24, segs: 9, life: 0.42 / sp });
    await wt(S, 210);
    if (!isActive(S)) return;

    FX.ring(tp.x, tp.y, { r0: 106, r1: 34, color: '#ff6ad5', width: 7, life: 0.5 / sp });
    FX.ring(tp.x, tp.y, { r0: 20, r1: 172, color: '#b07bff', width: 5, life: 0.58 / sp });
    FX.orb(tp.x, tp.y, { r0: 16, r1: 150, color: '#b07bff', core: '#ffffff', life: 0.58 / sp });
    FX.burst(tp.x, tp.y, {
      count: 30, colors: ['#b07bff', '#ff6ad5', '#ffffff', '#ffd36e'], speed: 360,
      life: 0.82 / sp, size: 6.5, shapes: ['spark', 'diamond', 'circle'], jitter: 16
    });
    FX.slash(tp.x - 110, tp.y - 88, tp.x + 100, tp.y + 78, { width: 26, color: '#b07bff', core: '#ffffff', curve: 30, life: 0.48 / sp });
    FX.slash(tp.x + 100, tp.y - 88, tp.x - 100, tp.y + 74, { width: 20, color: '#ff6ad5', core: '#ffffff', curve: -26, life: 0.54 / sp });
    FX.shake(13, 420 / sp);
    Audio.play('heavy');

    const res = applyDamage(S, target, sk.value, u, 'skill');
    playHitReaction(S, target, res, { color: '#b07bff', big: true });
    setTicker(S, c.name + ' 的「打卡」抢下全场第一击，对 ' + target.char.name + ' 造成 ' + sk.value + ' 点伤害！', u.side);
    await wt(S, 520);
  }

  /* ---------- 摸鱼睡觉 · 摸鱼 ---------- */
  async function vfxMoyu(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const p = unitCenter(S, u);

    Audio.play('shield');
    setTicker(S, c.name + ' 施放「摸鱼」· 泡泡护盾，先摸为敬！', u.side);
    FX.flash('#d6f4ff', 280 / sp, 0.16);
    FX.swirl(p.x, p.y + 24, { rx: 126, ry: 42, lift: 42, count: 26, dir: 1, color: '#8fe3ff', color2: '#a5f5c8', life: 1.05 / sp });
    FX.magicCircle(p.x, p.y + 58, { radius: 112, color: '#8fe3ff', life: 0.95 / sp, spin: 0.8 });
    FX.ring(p.x, p.y + 50, { r0: 24, r1: 168, color: '#8fe3ff', width: 6, life: 0.72 / sp, fill: '#8fe3ff' });
    FX.burst(p.x, p.y, {
      count: 26, colors: ['#bff3ff', '#a5f5c8', '#ffffff', '#8fe3ff'], speed: 150, g: -52, drag: 0.976,
      life: 1.25 / sp, size: 8.5, shapes: ['ring', 'circle', 'ring'], jitter: 34, additive: true
    });
    await wt(S, 260);
    if (!isActive(S)) return;

    FX.orb(p.x, p.y, { r0: 52, r1: 146, color: '#8fe3ff', core: '#ffffff', life: 0.68 / sp, alpha: 0.52 });
    FX.ring(p.x, p.y, { r0: 122, r1: 72, color: '#a5f5c8', width: 6, life: 0.56 / sp });
    FX.sparkleField(p.x - 72, p.x + 72, p.y - 84, p.y + 36, 18, ['#bff3ff', '#a5f5c8', '#ffffff'], 1.0 / sp);

    u.shield += sk.value;
    updateUnitDom(S, u);
    FX.floatText(p.x, p.y - 98, '护盾 +' + sk.value, 'ft-shield-up', { duration: 1020, rise: 62 });
    FX.floatText(p.x, p.y - 142, '摸鱼中…', 'ft-moyu', { duration: 1050, fontSize: 28, rise: 48, delay: 60 });
    setTicker(S, c.name + ' 的「摸鱼」为自己附加了 ' + sk.value + ' 点护盾（当前护盾 ' + u.shield + '）！', u.side);
    await wt(S, 480);
  }

  /* ---------- 阿斯塔罗斯 · 超光速圣箭（指定单体 1000） ---------- */
  async function vfxSnipe(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const t = chooseDesignatedTarget(S, u);
    if (!t) return;
    const p = unitCenter(S, u);
    const tp = unitCenter(S, t);
    const dir = tp.x >= p.x ? 1 : -1;

    Audio.play('charge');
    setTicker(S, c.name + ' 施放「超光速圣箭」· 锁定 ' + t.char.name + '！', u.side);
    FX.flash('#fff3c4', 260 / sp, 0.2);
    FX.magicCircle(p.x, p.y + 52, { radius: 112, color: c.c1, life: 0.9 / sp, spin: 1.8 });
    FX.ring(p.x, p.y + 44, { r0: 20, r1: 164, color: c.c2, width: 5, life: 0.58 / sp });
    FX.orb(p.x + dir * 44, p.y - 14, { r0: 8, r1: 84, color: c.c2, core: '#ffffff', life: 0.48 / sp, alpha: 0.9 });
    FX.burst(p.x + dir * 44, p.y - 14, {
      count: 18, colors: [c.c1, c.c2, '#ffffff'], speed: 220, life: 0.48 / sp, size: 4.8, shapes: ['spark', 'plus'], jitter: 8
    });
    await wt(S, 230);
    if (!isActive(S) || !t.alive) return;

    FX.beam(p.x + dir * 44, p.y - 10, tp.x, tp.y, { width: 52, color: c.c1, core: '#ffffff', jitter: 16, segs: 9, life: 0.44 / sp });
    FX.beam(p.x + dir * 44, p.y - 10, tp.x, tp.y, { width: 18, color: c.c2, core: '#ffffff', jitter: 34, segs: 7, life: 0.58 / sp });
    FX.flash('#ffffff', 220 / sp, 0.34);
    FX.shake(11, 340 / sp);
    Audio.play('laser');
    await wt(S, 90);
    if (!isActive(S)) return;

    FX.orb(tp.x, tp.y, { r0: 20, r1: 150, color: c.c1, core: '#ffffff', life: 0.58 / sp, alpha: 0.8 });
    FX.ring(tp.x, tp.y, { r0: 18, r1: 168, color: c.c2, width: 6, life: 0.55 / sp });
    FX.ring(tp.x, tp.y, { r0: 104, r1: 32, color: '#ffffff', width: 4, life: 0.46 / sp });
    FX.burst(tp.x, tp.y, {
      count: 34, colors: [c.c1, c.c2, '#ffffff'], speed: 380,
      life: 0.8 / sp, size: 6.5, shapes: ['spark', 'diamond'], jitter: 14
    });
    Audio.play('heavy');
    const res = applyDamage(S, t, sk.value, u, 'skill');
    playHitReaction(S, t, res, { color: c.c1, big: true });
    FX.floatText(tp.x, tp.y - 124, '超光速圣箭', 'ft-snipe', { duration: 1120, fontSize: 28, rise: 54 });
    setTicker(S, c.name + ' 的「超光速圣箭」命中 ' + t.char.name + '，造成 ' + (res.finalAmount || sk.value) + ' 点伤害！', u.side);
    await wt(S, 520);
  }

  /* ---------- 迷津渡 · 心灵（随机控制 1 名敌人，下回合为我方所用） ---------- */
  async function vfxMind(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const allFoes = aliveEnemiesOf(S, u.side);
    if (!allFoes.length) return;
    const pool = allFoes.filter(canControlTarget);
    if (!pool.length) {
      const fp = unitCenter(S, allFoes[0]);
      const immune = allFoes.every(f => f.immuneControl);
      setTicker(S, c.name + ' 的「心灵」无法生效：' + (immune ? '巨兽免疫控制！' : '敌方没有可控制的角色！'), u.side);
      FX.floatText(fp.x, fp.y - 110, immune ? '免疫控制' : '无法控制', 'ft-guard', { duration: 920, fontSize: 26, rise: 44 });
      await wt(S, 480);
      return;
    }
    const t = rngPick(S, pool);
    const p = unitCenter(S, u);
    const tp = unitCenter(S, t);

    Audio.play('charge');
    setTicker(S, c.name + ' 施放「心灵」· 意识潜入 ' + t.char.name + ' 的脑海！', u.side);
    FX.flash('#c9b3ff', 300 / sp, 0.2);
    FX.magicCircle(p.x, p.y + 54, { radius: 108, color: '#b07bff', life: 0.92 / sp, spin: 1.4 });
    FX.ring(p.x, p.y + 44, { r0: 20, r1: 136, color: '#5fe0ff', width: 5, life: 0.56 / sp });
    FX.burst(p.x, p.y, {
      count: 22, colors: ['#b07bff', '#5fe0ff', '#ffffff'], speed: 250, g: -30, drag: 0.97,
      life: 0.85 / sp, size: 6, shapes: ['spark', 'diamond'], jitter: 18
    });
    await wt(S, 220);
    if (!isActive(S)) return;

    await FX.projectile(p, tp, { duration: 320 / sp, color: '#b07bff', core: '#ffffff', size: 16, shape: 'orb', arc: 40 });
    if (!isActive(S)) return;
    FX.ring(tp.x, tp.y, { r0: 20, r1: 162, color: '#b07bff', width: 6, life: 0.56 / sp });
    FX.ring(tp.x, tp.y, { r0: 88, r1: 30, color: '#5fe0ff', width: 5, life: 0.48 / sp });
    FX.orb(tp.x, tp.y, { r0: 18, r1: 134, color: '#b07bff', core: '#ffffff', life: 0.58 / sp, alpha: 0.75 });
    FX.burst(tp.x, tp.y, {
      count: 28, colors: ['#b07bff', '#5fe0ff', '#ffffff'], speed: 280, g: -36, drag: 0.968,
      life: 1.0 / sp, size: 7, shapes: ['spark', 'diamond'], jitter: 20
    });
    FX.shake(7, 300 / sp);
    t.controlledTurns = 1;
    t.controlledSide = u.side;
    updateUnitDom(S, t);
    FX.floatText(tp.x, tp.y - 110, '心灵控制', 'ft-mind', { duration: 1150, fontSize: 34, rise: 58 });
    FX.floatText(tp.x, tp.y - 58, '下回合为我方所用', 'ft-mind', { duration: 1150, delay: 80, fontSize: 22, rise: 48 });
    Audio.play('focus');
    setTicker(S, c.name + ' 的「心灵」控制了 ' + t.char.name + '：下回合它为我方所用，将攻击其原队友！', u.side);
    await wt(S, 560);
  }

  /* ---------- 鱼 · 你被强化了（本队攻击 +200） ---------- */
  async function vfxAtkup(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const allies = teamAlliesOf(S, u);
    if (!allies.length) return;
    const p = unitCenter(S, u);

    Audio.play('charge');
    setTicker(S, c.name + ' 施放「你被强化了」· 本队攻击力 +' + sk.value + '！', u.side);
    FX.flash('#fff3c0', 300 / sp, 0.18);
    FX.magicCircle(p.x, p.y + 54, { radius: 112, color: c.c1, life: 0.95 / sp, spin: 1.3 });
    FX.ring(p.x, p.y + 46, { r0: 20, r1: 172, color: c.c2, width: 5, life: 0.65 / sp, fill: c.c1 });
    await wt(S, 220);
    if (!isActive(S)) return;

    for (let i = 0; i < allies.length; i++) {
      const a = allies[i];
      if (!a.alive) continue;
      const ap = unitCenter(S, a);
      a.atk += sk.value;
      updateUnitDom(S, a);
      FX.pillar(ap.x, ap.y - 220, ap.y + 44, { width: 58, color: c.c1, core: '#fffbe8', life: 0.6 / sp });
      FX.ring(ap.x, ap.y + 42, { r0: 16, r1: 138, color: c.c2, width: 5, life: 0.52 / sp });
      FX.floatText(ap.x + D.randInt(-8, 9), ap.y - 100, '攻击 +' + sk.value, 'ft-atkup', { duration: 1050, fontSize: 30, rise: 62, delay: i * 30 });
    }
    setTicker(S, c.name + ' 的「你被强化了」使我方本队全体攻击力 +' + sk.value + '（持续整场，可叠加）！', u.side);
    await wt(S, 520);
  }

  /* ---------- 美颌龙 · 隐身（下回合敌方无法攻击到自己） ---------- */
  async function vfxStealth(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const p = unitCenter(S, u);

    Audio.play('whoosh');
    setTicker(S, c.name + ' 施放「隐身」· 下回合敌方无法攻击到它！', u.side);
    FX.flash('#c8fff0', 280 / sp, 0.16);
    FX.swirl(p.x, p.y + 18, { rx: 120, ry: 40, lift: 52, count: 26, dir: 1, color: '#8ff0c4', color2: '#4b7bff', life: 0.95 / sp });
    FX.magicCircle(p.x, p.y + 56, { radius: 106, color: '#8ff0c4', life: 0.9 / sp, spin: 1.6 });
    FX.ring(p.x, p.y + 40, { r0: 22, r1: 150, color: '#4b7bff', width: 5, life: 0.6 / sp });
    FX.burst(p.x, p.y, {
      count: 26, colors: ['#8ff0c4', '#4b7bff', '#ffffff'], speed: 220, g: -40, drag: 0.97,
      life: 0.9 / sp, size: 6, shapes: ['spark', 'diamond', 'circle'], jitter: 20
    });
    await wt(S, 240);
    if (!isActive(S)) return;

    u.stealthRound = S.round + 1;
    updateUnitDom(S, u);
    FX.floatText(p.x, p.y - 106, '隐身', 'ft-stealth', { duration: 1150, fontSize: 34, rise: 58 });
    FX.floatText(p.x, p.y - 56, '下回合无法被攻击', 'ft-stealth', { duration: 1150, delay: 80, fontSize: 20, rise: 46 });
    setTicker(S, c.name + ' 进入隐身状态：下回合敌方无法以普通攻击、单体技能或群体技能锁定/命中它！', u.side);
    await wt(S, 500);
  }

  /* ============================================================
   * 巨兽讨伐战 · 巨兽终极技能
   * ============================================================ */
  /* ---------- 巴利安 · 最终湮灭（全体 600） ---------- */
  async function vfxBossFinal(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const targets = aliveEnemiesOf(S, u.side);
    const bp = unitCenter(S, u);

    Audio.play('ult');
    setTicker(S, c.name + ' 施放「最终湮灭」· 纪元之光将湮灭一切！', 'enemy');
    FX.flash('#fff1c9', 520 / sp, 0.42);
    FX.eclipse(285, 360, { radius: 170, color: '#ffd166', core: '#ffffff', life: 1.5 / sp });
    FX.ring(bp.x, bp.y, { r0: 40, r1: 360, color: '#ffd166', width: 9, life: 0.8 / sp });
    FX.ring(285, 360, { r0: 30, r1: 480, color: '#dfe8f4', width: 7, life: 0.9 / sp });
    FX.shake(13, 460 / sp);
    FX.burst(285, 360, {
      count: 44, colors: ['#ffd166', '#dfe8f4', '#fff1c9', '#ffffff'], speed: 460,
      life: 1.0 / sp, size: 6.5, shapes: ['spark', 'diamond'], jitter: 52
    });
    await wt(S, 420);
    if (!isActive(S)) return;

    const many = targets.length > 12;
    Audio.play('heavy');
    FX.shake(12, 320 / sp);
    for (let i = 0; i < targets.length; i++) {
      if (!isActive(S)) return;
      const t = targets[i];
      if (!t.alive) continue;
      const p = unitCenter(S, t);
      FX.pillar(p.x + D.randInt(-20, 21), -40, p.y + 46, { width: many ? 46 : 84, color: '#ffd166', core: '#fffbe8', life: 0.64 / sp });
      FX.ring(p.x, p.y + 42, { r0: 18, r1: 158, color: '#dfe8f4', width: 7, life: 0.56 / sp });
      if (!many) FX.orb(p.x, p.y, { r0: 18, r1: 128, color: '#ffd166', core: '#ffffff', life: 0.56 / sp, alpha: 0.8 });
      FX.burst(p.x, p.y, {
        count: many ? 7 : 24, colors: ['#ffd166', '#dfe8f4', '#ffffff'], speed: 320,
        life: 0.66 / sp, size: 6, shapes: ['spark', 'diamond'], jitter: 16
      });
      const res = applyDamage(S, t, sk.value, u, 'skill');
      playHitReaction(S, t, res, { color: '#ffd166', big: !many });
      await wt(S, many ? 28 : 110);
    }
    if (!isActive(S)) return;
    setTicker(S, c.name + ' 的「最终湮灭」对联军全体造成了 ' + sk.value + ' 点伤害！', 'enemy');
    await wt(S, 420);
  }

  /* ---------- 卡奥斯 · 灭世火焰（全体 300 + 灼烧 100×2） ---------- */
  async function vfxBossFlame(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const targets = aliveEnemiesOf(S, u.side);
    const bp = unitCenter(S, u);

    Audio.play('ult');
    setTicker(S, c.name + ' 施放「灭世火焰」· 余烬将燃烧两回合！', 'enemy');
    FX.flash('#ff8a5c', 480 / sp, 0.38);
    FX.eclipse(285, 360, { radius: 165, color: '#ff5d6c', core: '#ffd166', life: 1.4 / sp });
    FX.ring(bp.x, bp.y, { r0: 40, r1: 340, color: '#ff5d6c', width: 9, life: 0.8 / sp });
    FX.swirl(285, 420, { rx: 240, ry: 86, lift: 130, count: 34, dir: 1, color: '#ff6a3d', color2: '#ffd166', life: 1.15 / sp });
    FX.shake(12, 440 / sp);
    FX.burst(285, 400, {
      count: 42, colors: ['#ff5d6c', '#ff8a5c', '#ffd166', '#ffffff'], speed: 420, g: -60,
      life: 1.05 / sp, size: 7, shapes: ['spark', 'diamond'], jitter: 48
    });
    await wt(S, 420);
    if (!isActive(S)) return;

    const many = targets.length > 12;
    Audio.play('heavy');
    FX.shake(10, 300 / sp);
    for (let i = 0; i < targets.length; i++) {
      if (!isActive(S)) return;
      const t = targets[i];
      if (!t.alive) continue;
      const p = unitCenter(S, t);
      FX.pillar(p.x + D.randInt(-20, 21), -30, p.y + 46, { width: many ? 44 : 78, color: '#ff6a3d', core: '#fff1c9', life: 0.6 / sp });
      if (!many) FX.orb(p.x, p.y, { r0: 18, r1: 132, color: '#ff5d6c', core: '#ffd166', life: 0.56 / sp, alpha: 0.8 });
      FX.burst(p.x, p.y, {
        count: many ? 7 : 22, colors: ['#ff5d6c', '#ff8a5c', '#ffd166'], speed: 250, g: -70,
        life: 0.8 / sp, size: 6, shapes: ['spark', 'circle'], jitter: 18
      });
      const res = applyDamage(S, t, sk.value, u, 'skill');
      playHitReaction(S, t, res, { color: '#ff6a3d', big: !many });
      if (t.alive && sk.burn) {
        t.burnTurns = Math.max(t.burnTurns || 0, sk.burnTurns || 2);
        t.burnValue = sk.burn;
        t.burnFrom = u;
        updateUnitDom(S, t);
        FX.floatText(p.x, p.y - 142, '灼烧 ×' + (sk.burnTurns || 2), 'ft-burn', { duration: 1050, fontSize: many ? 20 : 28, rise: 52, delay: many ? Math.min(420, i * 12) : 60 });
      }
      await wt(S, many ? 30 : 120);
    }
    if (!isActive(S)) return;
    setTicker(S, c.name + ' 的「灭世火焰」对联军全体造成 ' + sk.value + ' 点伤害，并附加 2 回合灼烧（每回合 100）！', 'enemy');
    await wt(S, 440);
  }

  /* ---------- 尼布拉 · 撼天星辰（全体攻击 -100 + 500 伤害） ---------- */
  async function vfxBossStar(S, u, sk) {
    const sp = S.speed;
    const c = u.char;
    const targets = aliveEnemiesOf(S, u.side);
    const bp = unitCenter(S, u);

    Audio.play('ult');
    setTicker(S, c.name + ' 施放「撼天星辰」· 星屑坠落，削弱并重创我方！', 'enemy');
    FX.flash('#c8fff0', 500 / sp, 0.36);
    FX.eclipse(285, 360, { radius: 168, color: '#58f0c2', core: '#ffffff', life: 1.45 / sp });
    FX.ring(285, 360, { r0: 30, r1: 500, color: '#58f0c2', width: 8, life: 0.9 / sp });
    FX.ring(bp.x, bp.y, { r0: 40, r1: 360, color: '#c8fff0', width: 7, life: 0.8 / sp });
    FX.shake(12, 460 / sp);
    FX.burst(285, 360, {
      count: 46, colors: ['#58f0c2', '#c8fff0', '#ffd166', '#ffffff'], speed: 430,
      life: 1.0 / sp, size: 6.5, shapes: ['spark', 'diamond'], jitter: 50
    });
    await wt(S, 420);
    if (!isActive(S)) return;

    const many = targets.length > 12;
    Audio.play('heavy');
    FX.shake(11, 320 / sp);
    for (let i = 0; i < targets.length; i++) {
      if (!isActive(S)) return;
      const t = targets[i];
      if (!t.alive) continue;
      const p = unitCenter(S, t);
      FX.beam(bp.x, bp.y - 120, p.x, p.y, { width: many ? 14 : 26, color: '#58f0c2', core: '#ffffff', jitter: 26, segs: 10, life: 0.46 / sp });
      FX.pillar(p.x + D.randInt(-18, 19), -40, p.y + 46, { width: many ? 40 : 74, color: '#58f0c2', core: '#eafff8', life: 0.6 / sp });
      FX.ring(p.x, p.y + 42, { r0: 18, r1: 160, color: '#58f0c2', width: 7, life: 0.56 / sp });
      if (!many) FX.orb(p.x, p.y, { r0: 18, r1: 132, color: '#58f0c2', core: '#ffffff', life: 0.56 / sp, alpha: 0.8 });
      FX.burst(p.x, p.y, {
        count: many ? 6 : 26, colors: ['#58f0c2', '#c8fff0', '#ffd166', '#ffffff'], speed: 330,
        life: 0.72 / sp, size: 6, shapes: ['spark', 'diamond', 'circle'], jitter: 18
      });
      // 先削弱攻击力（我方角色最低降至 100；基础攻击低于 100 者不低于自身基础攻击），再造成伤害
      const beforeAtk = t.atk;
      if (sk.weaken > 0) t.atk = Math.max(weakenFloor(t), t.atk - sk.weaken);
      const down = beforeAtk - t.atk;
      if (down > 0) {
        updateUnitDom(S, t);
        FX.floatText(p.x + D.randInt(-8, 9), p.y - 150, '攻击 -' + down, 'ft-debuff', { duration: 1080, fontSize: many ? 20 : 28, rise: 54, delay: many ? Math.min(420, i * 12) : 0 });
      }
      const res = applyDamage(S, t, sk.value, u, 'skill');
      playHitReaction(S, t, res, { color: '#58f0c2', big: !many });
      await wt(S, many ? 30 : 120);
    }
    if (!isActive(S)) return;
    setTicker(S, c.name + ' 的「撼天星辰」使联军全体攻击力 -' + sk.weaken + '，并造成 ' + sk.value + ' 点伤害！', 'enemy');
    await wt(S, 440);
  }

  /* ============================================================
   * 结算
   * ============================================================ */
  async function finishBattle(S) {
    if (!isActive(S) || S.finished) return;
    S.finished = true;
    S.phase = 'result';
    S.activeUid = null;
    clearFriendTimer(S);
    clearAutoTimers(S);
    clearFlowTimers(S);

    const win = S.winner === 'ally';
    const outcome = S.mode === 'raid'
      ? Store.recordRaid(S.raidBeastId, win, S.round)
      : (S.mode === 'friend'
        ? { mode: 'friend', win: win, rounds: S.round, crystals: Store.crystals(), reward: 0 }
        : Store.recordBattle(S.mode, win, S.round));
    S.outcome = outcome;
    if (typeof S.onFinished === 'function') {
      try { S.onFinished(outcome); } catch (e) { /* noop */ }
    }
    Audio.play(win ? 'win' : 'lose');
    setTicker(S, win ? '战斗胜利！' : '战斗失败…', win ? 'win' : 'lose');
    refreshCommandUI(S);
    updateHud(S);

    await FX.wait((win ? 640 : 520) / S.speed);
    if (!isActive(S)) return;
    renderResult(S, win, outcome);
  }

  function renderRaidResult(S, win, outcome) {
    const el = ui.result;
    const allyUnits = S.units.filter(u => u.side === 'ally');
    const mvp = allyUnits.slice().sort((a, b) => (b.dealt + b.healed) - (a.dealt + a.healed) || b.kills - a.kills || a.slot - b.slot)[0];
    const beast = outcome.beast || S.raidBeast;
    const timeout = S.reason === 'timeout';
    const title = win ? (timeout ? '判定胜利' : '讨伐成功') : (timeout ? '判定败北' : '讨伐失败');
    const firstClear = !!(win && outcome.firstClear);

    let rewardB, rewardS, unlockHtml = '';
    if (win && firstClear) {
      rewardB = '星钻 +' + outcome.reward + '（' + RU.RAID_REWARD_PULLS + ' 抽）';
      rewardS = '首次讨伐奖励 + 助战幻兽「' + beast.name + '」已解锁并设为助战';
      unlockHtml =
        '<div class="res-beast-unlock">' +
          '<div class="rbu-art rbu-emblem" style="background:linear-gradient(140deg, ' + beast.c1 + ', ' + beast.c2 + ')"><span>' + (beast.glyph || beast.name.charAt(0)) + '</span></div>' +
          '<div class="rbu-info"><span>首次讨伐奖励 · 新助战幻兽解锁</span><b>' + beast.name + ' · ' + beast.assist.name + '</b><small>' + beast.assist.desc + '</small></div>' +
          '<span class="rbu-tag">已解锁</span>' +
        '</div>';
    } else if (win) {
      rewardB = '星钻 +0';
      rewardS = '已击败过「' + beast.name + '」，本次无额外奖励（仍可继续讨伐）';
      unlockHtml = '<div class="res-beast-repeat">已讨伐过该巨兽 · 首通奖励已领取（助战幻兽与 10 抽仅首次发放）</div>';
    } else {
      rewardB = '星钻 +0';
      rewardS = '首次击败「' + beast.name + '」可解锁其助战形态并获得 +' + RU.RAID_REWARD_PULLS + ' 抽';
      unlockHtml = '<div class="res-beast-repeat lose">讨伐失败 · 不会扣除任何进度，调整队伍与助战后可再次挑战</div>';
    }

    el.className = 'battle-result raid ' + (win ? 'win' : 'lose');
    el.innerHTML =
      '<div class="res-rays"></div>' +
      '<div class="res-card raid-card">' +
        '<div class="res-kicker">' + (win ? 'RAID CLEAR' : 'RAID FAILED') + ' · 巨兽讨伐战</div>' +
        '<h2 class="res-title">' + title + '</h2>' +
        '<p class="res-sub">' + (win
          ? (timeout ? '回合耗尽，36 人联军凭剩余血量比例获胜' : (firstClear ? '36 人联军击倒了巨兽，星界再次恢复宁静' : '36 人联军再度将巨兽击退'))
          : (timeout ? '回合耗尽，36 人联军剩余血量比例落后' : '巨兽太过强大，调整队伍与助战后再次挑战')) + '</p>' +
        '<div class="res-mode-row"><span class="res-mode-tag raid"><svg><use href="#i-arena"></use></svg> 巨兽讨伐战 · 1 玩家 + 5 AI 盟军（36 人）</span></div>' +
        unlockHtml +
        '<div class="res-mvp">' +
          '<span class="res-mvp-label">MVP</span>' +
          '<span class="res-mvp-ava" style="background-image:url(\'' + mvp.char.img + '\')"></span>' +
          '<div class="res-mvp-info"><b>' + mvp.char.name + '</b><small>' + mvp.char.rarity + ' · ' + mvp.char.title + ' · ' + (mvp.teamName || '') + '</small></div>' +
          '<div class="res-mvp-stats"><span>造成伤害 <b>' + mvp.dealt + '</b></span><span>治疗 <b>' + mvp.healed + '</b></span><span>击破 <b>' + mvp.kills + '</b></span></div>' +
        '</div>' +
        '<div class="res-stats">' +
          '<div class="res-stat"><span>回合数</span><b>' + S.round + '</b></div>' +
          '<div class="res-stat"><span>我方总伤害</span><b>' + S.stats.damage.ally + '</b></div>' +
          '<div class="res-stat"><span>我方治疗</span><b>' + (S.stats.healing.ally || 0) + '</b></div>' +
          '<div class="res-stat"><span>释放技能</span><b>' + S.stats.skills.ally + '</b></div>' +
          '<div class="res-stat"><span>已讨伐巨兽</span><b>' + (outcome.stats ? outcome.stats.ownedBeasts : Store.ownedBeasts().length) + ' / ' + D.BEASTS.length + '</b></div>' +
        '</div>' +
        '<div class="res-reward ' + (win && firstClear ? '' : 'none') + '"><span class="res-reward-ico"><svg><use href="#i-gem"></use></svg></span><div class="res-reward-text">' +
          '<b>' + rewardB + '</b><small>' + rewardS + '</small></div>' +
          '<div class="res-reward-total"><span>当前星钻</span><b>' + outcome.crystals + '</b><small>≈ ' + Math.floor(outcome.crystals / RU.CRYSTALS_PER_PULL) + ' 抽</small></div></div>' +
        '<div class="res-actions">' +
          '<button class="btn btn-primary btn-lg" data-act="rematch"><svg><use href="#i-arena"></use></svg> 再次讨伐 <svg class="btn-arrow"><use href="#i-arrow"></use></svg></button>' +
          '<button class="btn btn-secondary" data-act="prep"><svg><use href="#i-grid"></use></svg> 调整队伍 / 助战</button>' +
          '<button class="btn btn-ghost" data-act="home"><svg><use href="#i-arrow"></use></svg> 返回大厅</button>' +
        '</div>' +
      '</div>';

    el.classList.remove('hidden');
    try {
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out' });
      const card = el.querySelector('.res-card');
      if (card) card.animate([
        { opacity: 0, transform: 'translateY(26px) scale(.94)' },
        { opacity: 1, transform: 'translateY(0) scale(1)' }
      ], { duration: 460, easing: 'cubic-bezier(.2,.85,.3,1)' });
    } catch (e) { /* noop */ }
    if (win) FX.flash('#ffe2a0', 520, 0.3);
    Audio.play('select');
  }

  function renderFriendResult(S, win, outcome) {
    const el = ui.result;
    const allyUnits = S.units.filter(u => u.side === 'ally');
    const mvp = allyUnits.slice().sort((a, b) => (b.dealt + b.healed) - (a.dealt + a.healed) || b.kills - a.kills || a.slot - b.slot)[0];
    const timeout = S.reason === 'timeout';
    const title = win ? (timeout ? '判定胜利' : '胜利') : (timeout ? '判定败北' : '败北');
    const oppName = (S.enemy && S.enemy.name) ? S.enemy.name : '好友';
    const sub = win
      ? (timeout ? '回合耗尽，你凭剩余血量比例击败了 ' + oppName : '好友切磋胜利！你击败了 ' + oppName)
      : (timeout ? '回合耗尽，你的剩余血量比例落后于 ' + oppName : '惜败于好友 ' + oppName + '，调整指令再战');
    const oppLv = S.units.filter(u => u.side === 'enemy').map(u => u.char.name + ' Lv.' + (u.level || 0)).join(' · ');
    el.className = 'battle-result friend ' + (win ? 'win' : 'lose');
    el.innerHTML =
      '<div class="res-rays"></div>' +
      '<div class="res-card">' +
        '<div class="res-kicker">' + (win ? 'VICTORY' : 'DEFEAT') + ' · FRIEND BATTLE' + (timeout ? ' · ROUND LIMIT' : '') + '</div>' +
        '<h2 class="res-title">' + title + '</h2>' +
        '<p class="res-sub">' + escHtml(sub) + '</p>' +
        '<div class="res-mode-row"><span class="res-mode-tag friend"><svg><use href="#i-users"></use></svg> 好友联机切磋 · 不发放星钻 · 不计段位与战绩</span></div>' +
        '<div class="res-mvp">' +
          '<span class="res-mvp-label">MVP</span>' +
          '<span class="res-mvp-ava" style="background-image:url(\'' + mvp.char.img + '\')"></span>' +
          '<div class="res-mvp-info"><b>' + escHtml(mvp.char.name) + '</b><small>' + mvp.char.rarity + ' · ' + escHtml(mvp.char.title) + '</small></div>' +
          '<div class="res-mvp-stats"><span>造成伤害 <b>' + mvp.dealt + '</b></span><span>治疗 <b>' + mvp.healed + '</b></span><span>击破 <b>' + mvp.kills + '</b></span></div>' +
        '</div>' +
        '<div class="res-stats">' +
          '<div class="res-stat"><span>回合数</span><b>' + S.round + '</b></div>' +
          '<div class="res-stat"><span>我方总伤害</span><b>' + S.stats.damage.ally + '</b></div>' +
          '<div class="res-stat"><span>我方治疗</span><b>' + (S.stats.healing.ally || 0) + '</b></div>' +
          '<div class="res-stat"><span>释放技能</span><b>' + S.stats.skills.ally + '</b></div>' +
          '<div class="res-stat"><span>击破人数</span><b>' + S.stats.kills.ally + '</b></div>' +
        '</div>' +
        '<div class="res-reward none"><span class="res-reward-ico"><svg><use href="#i-users"></use></svg></span><div class="res-reward-text">' +
          '<b>好友切磋 · 无奖励结算</b><small>对手阵容：' + escHtml(oppLv) + '。返回房间后双方再次准备即可再来一局。</small></div></div>' +
        '<div class="res-actions">' +
          '<button class="btn btn-primary btn-lg" data-act="prep"><svg><use href="#i-grid"></use></svg> 返回房间 · 再来一局</button>' +
          '<button class="btn btn-ghost" data-act="home"><svg><use href="#i-arrow"></use></svg> 离开房间</button>' +
        '</div>' +
      '</div>';

    el.classList.remove('hidden');
    try {
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out' });
      const card = el.querySelector('.res-card');
      if (card) card.animate([
        { opacity: 0, transform: 'translateY(26px) scale(.94)' },
        { opacity: 1, transform: 'translateY(0) scale(1)' }
      ], { duration: 460, easing: 'cubic-bezier(.2,.85,.3,1)' });
    } catch (e) { /* noop */ }
    if (win) FX.flash('#ffe2a0', 520, 0.3);
    Audio.play('select');
  }

  function renderResult(S, win, outcome) {
    if (S.mode === 'raid') { renderRaidResult(S, win, outcome); return; }
    if (S.mode === 'friend') { renderFriendResult(S, win, outcome); return; }
    const el = ui.result;
    const allyUnits = S.units.filter(u => u.side === 'ally');
    let mvp = allyUnits.slice().sort((a, b) => (b.dealt + b.healed) - (a.dealt + a.healed) || b.kills - a.kills || a.slot - b.slot)[0];
    const timeout = S.reason === 'timeout';
    const title = win ? (timeout ? '判定胜利' : '胜利') : (timeout ? '判定败北' : '败北');
    const isRanked = S.mode === 'ranked';
    const after = outcome.rankAfter;
    const before = outcome.rankBefore;
    const promoted = outcome.promoted;

    let modeLine = '';
    let rankHtml = '';
    if (isRanked) {
      modeLine = '<span class="res-mode-tag ranked"><svg><use href="#i-spark"></use></svg> 段位 AI 挑战</span>';
      if (promoted) {
        rankHtml =
          '<div class="res-promo">' +
            '<div class="res-promo-badge"><span class="res-rank-emblem" style="--rc1:' + promoted.c1 + ';--rc2:' + promoted.c2 + '">' + promoted.glyph + '</span></div>' +
            '<div class="res-promo-text"><span>段位晋级</span><b>' + before.rank.name + ' <i>→</i> ' + promoted.name + '</b><small>晋级奖励 +' + outcome.promoBonus + ' 星钻（' + outcome.promoPullEquivalent + ' 抽）已发放</small></div>' +
          '</div>';
      } else if (after && after.rank) {
        const prog = after.isMax
          ? '最高段位 · 累计 ' + after.wins + ' 胜'
          : (win ? '胜场 +1 · ' : '败北不扣胜场 · ') + after.wins + ' / ' + after.need + ' 胜';
        const nextTxt = after.nextRank ? '距「' + after.nextRank.name + '」还差 ' + after.remaining + ' 胜' : '已立于星界之巅';
        rankHtml =
          '<div class="res-rankline">' +
            '<span class="res-rank-emblem small" style="--rc1:' + after.rank.c1 + ';--rc2:' + after.rank.c2 + '">' + after.rank.glyph + '</span>' +
            '<div><b>' + after.rank.name + '段位</b><small>' + prog + ' · ' + nextTxt + '</small></div>' +
          '</div>';
      }
    } else {
      modeLine = '<span class="res-mode-tag normal"><svg><use href="#i-users"></use></svg> 普通 AI 对决</span>';
    }

    const rewardSub = win
      ? (isRanked && promoted
          ? '含晋级奖励 +' + outcome.promoBonus + ' 星钻（' + outcome.promoPullEquivalent + ' 抽）· 奖励已存入账户'
          : (isRanked
              ? '段位胜利奖励 +' + RU.RANKED_WIN_REWARD + ' 星钻（' + RU.RANKED_WIN_PULLS + ' 抽）· 已存入账户'
              : '普通 AI 胜利奖励 +' + RU.NORMAL_WIN_REWARD + ' 星钻（' + RU.NORMAL_WIN_PULLS + ' 抽）· 已存入账户'))
      : (isRanked ? '段位胜场不会扣除，可调整阵容再战' : '普通 AI 随时可以再次挑战');

    el.className = 'battle-result ' + (win ? 'win' : 'lose');
    el.innerHTML =
      '<div class="res-rays"></div>' +
      '<div class="res-card">' +
        '<div class="res-kicker">' + (win ? 'VICTORY' : 'DEFEAT') + ' · ' + (timeout ? 'ROUND LIMIT' : 'BATTLE RESULT') + '</div>' +
        '<h2 class="res-title">' + title + '</h2>' +
        '<p class="res-sub">' + (win ? (timeout ? '回合耗尽，我方凭剩余血量比例获胜' : (isRanked ? '段位守关者已被击败，星辉为你加冕' : '随机 AI 对手已被击败，星界战场由你主宰')) : (timeout ? '回合耗尽，我方剩余血量比例落后' : (isRanked ? '段位守关者技高一筹，但胜场不会扣除' : '普通 AI 对手赢下了这一局，调整阵容再战'))) + '</p>' +
        '<div class="res-mode-row">' + modeLine + rankHtml + '</div>' +
        '<div class="res-mvp">' +
          '<span class="res-mvp-label">MVP</span>' +
          '<span class="res-mvp-ava" style="background-image:url(\'' + mvp.char.img + '\')"></span>' +
          '<div class="res-mvp-info"><b>' + mvp.char.name + '</b><small>' + mvp.char.rarity + ' · ' + mvp.char.title + '</small></div>' +
          '<div class="res-mvp-stats"><span>造成伤害 <b>' + mvp.dealt + '</b></span><span>治疗 <b>' + mvp.healed + '</b></span><span>击破 <b>' + mvp.kills + '</b></span></div>' +
        '</div>' +
        '<div class="res-stats">' +
          '<div class="res-stat"><span>回合数</span><b>' + S.round + '</b></div>' +
          '<div class="res-stat"><span>我方总伤害</span><b>' + S.stats.damage.ally + '</b></div>' +
          '<div class="res-stat"><span>我方治疗</span><b>' + (S.stats.healing.ally || 0) + '</b></div>' +
          '<div class="res-stat"><span>释放技能</span><b>' + S.stats.skills.ally + '</b></div>' +
          '<div class="res-stat"><span>击破人数</span><b>' + S.stats.kills.ally + '</b></div>' +
        '</div>' +
        '<div class="res-reward ' + (win ? '' : 'none') + '"><span class="res-reward-ico"><svg><use href="#i-gem"></use></svg></span><div class="res-reward-text">' +
          '<b>' + (win ? '星钻 +' + outcome.reward + '（' + (outcome.reward / RU.CRYSTALS_PER_PULL) + ' 抽）' : '星钻 +0') + '</b><small>' + rewardSub + '</small></div>' +
          '<div class="res-reward-total"><span>当前星钻</span><b>' + outcome.crystals + '</b><small>≈ ' + Math.floor(outcome.crystals / RU.CRYSTALS_PER_PULL) + ' 抽</small></div></div>' +
        '<div class="res-actions">' +
          '<button class="btn btn-primary btn-lg" data-act="rematch"><svg><use href="#i-arena"></use></svg> ' + (promoted ? '继续挑战' + (S.enemy.mode === 'ranked' ? '新段位' : '') : '再战一场') + ' · 新对手 <svg class="btn-arrow"><use href="#i-arrow"></use></svg></button>' +
          '<button class="btn btn-secondary" data-act="edit"><svg><use href="#i-grid"></use></svg> 调整编队</button>' +
          '<button class="btn btn-ghost" data-act="prep"><svg><use href="#i-arrow"></use></svg> 返回准备</button>' +
        '</div>' +
      '</div>';

    el.classList.remove('hidden');
    try {
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out' });
      const card = el.querySelector('.res-card');
      if (card) card.animate([
        { opacity: 0, transform: 'translateY(26px) scale(.94)' },
        { opacity: 1, transform: 'translateY(0) scale(1)' }
      ], { duration: 460, easing: 'cubic-bezier(.2,.85,.3,1)' });
    } catch (e) { /* noop */ }
    if (win) FX.flash('#ffe2a0', 520, 0.3);
    Audio.play('select');
  }

  /* ============================================================
   * 关闭与撤退
   * ============================================================ */
  function closeBattle(S) {
    if (!S || S !== active) return;
    S.aborted = true;
    S.over = true;
    clearFriendTimer(S);
    clearAutoTimers(S);
    clearFlowTimers(S);
    active = null;
    try { FX.clear(); } catch (e) { /* noop */ }
    document.removeEventListener('keydown', S.keyHandler);
    if (ui) {
      ui.root.classList.add('hidden');
      ui.root.setAttribute('aria-hidden', 'true');
      ui.result.classList.add('hidden');
      ui.result.innerHTML = '';
      ui.cutin.className = 'cutin';
      ui.cutin.innerHTML = '';
      ui.unitLayer.innerHTML = '';
      if (ui.coin) { ui.coin.className = 'coin-overlay hidden'; ui.coin.setAttribute('aria-hidden', 'true'); }
      if (ui.assistBar) { ui.assistBar.className = 'assist-bar hidden'; ui.assistBar.innerHTML = ''; }
    }
    document.body.classList.remove('in-battle');
  }

  function abortBattle() {
    const S = active;
    if (!S) return;
    const cb = S.onAbort;
    const mode = S.mode;
    closeBattle(S);
    if (typeof cb === 'function') cb(mode);
  }

  /* ============================================================
   * 事件处理
   * ============================================================ */
  function onUnitLayerClick(e) {
    const S = active;
    if (!isActive(S) || S.phase !== 'command') return;
    if (S.mode === 'friend' && S.friendSubmitted) return;
    const el = e.target.closest ? e.target.closest('.unit') : null;
    if (!el) return;
    const u = S.byUid[el.dataset.uid];
    if (!u) return;
    if (u.side === 'ally') togglePlayerSkill(S, u.uid);
    else toggleFocus(S, u.uid);
  }

  function onChipsClick(e) {
    const S = active;
    if (!isActive(S) || S.phase !== 'command') return;
    if (S.mode === 'friend' && S.friendSubmitted) return;
    const btn = e.target.closest ? e.target.closest('.cmd-chip') : null;
    if (!btn || btn.disabled) return;
    togglePlayerSkill(S, btn.dataset.uid);
  }

  function onUnitLayerContext(e) {
    const S = active;
    if (!isActive(S) || S.phase !== 'command') return;
    if (S.mode === 'friend' && S.friendSubmitted) return;
    const el = e.target.closest ? e.target.closest('.unit') : null;
    if (!el) return;
    const u = S.byUid[el.dataset.uid];
    if (!u || u.side !== 'ally') return;
    e.preventDefault();
    toggleOrderPin(S, u.uid);
  }

  function onChipsContext(e) {
    const S = active;
    if (!isActive(S) || S.phase !== 'command') return;
    if (S.mode === 'friend' && S.friendSubmitted) return;
    const btn = e.target.closest ? e.target.closest('.cmd-chip') : null;
    if (!btn) return;
    const u = S.byUid[btn.dataset.uid];
    if (!u || u.side !== 'ally') return;
    e.preventDefault();
    toggleOrderPin(S, u.uid);
  }

  function onResultClick(e) {
    const S = active;
    if (!S || !S.finished) return;
    const btn = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!btn) return;
    const act = btn.dataset.act;
    const cb = { rematch: S.onRematch, edit: S.onEdit, prep: S.onPrep, home: S.onHome };
    Audio.play('click');
    closeBattle(S);
    if (act === 'rematch' && typeof cb.rematch === 'function') cb.rematch();
    else if (act === 'edit' && typeof cb.edit === 'function') cb.edit();
    else if (act === 'home' && typeof cb.home === 'function') cb.home();
    else if (act === 'prep' && typeof cb.prep === 'function') cb.prep();
  }

  function onRetreatClick() {
    const S = active;
    if (!S || S.finished || S.phase === 'result') return;
    Audio.play('click');
    const doAbort = function () { abortBattle(); };
    const friend = S.mode === 'friend';
    if (window.JT.App && typeof window.JT.App.confirm === 'function') {
      window.JT.App.confirm({
        title: friend ? '确认退出好友切磋？' : '确认撤退？',
        message: friend ? '退出会离开好友房间并结束本局，对手将收到你已离开的提示。' : '撤退会放弃本场对决，不会获得星钻、抽卡次数或段位胜场。',
        confirmText: friend ? '退出房间' : '确认撤退',
        cancelText: '继续战斗',
        danger: true,
        onConfirm: doAbort
      });
    } else if (window.confirm(friend ? '确认退出好友切磋并离开房间？' : '确认撤退？本场不会获得任何奖励。')) {
      doAbort();
    }
  }

  function onKeyDown(S, e) {
    if (!isActive(S)) return;
    const modal = document.getElementById('modalRoot');
    if (modal && !modal.classList.contains('hidden')) return;
    if (S.phase !== 'command') return;
    if (S.mode === 'friend' && S.friendSubmitted) return;
    if (e.key >= '1' && e.key <= '6') {
      e.preventDefault();
      const u = S.units.find(x => x.side === 'ally' && x.slot === Number(e.key) - 1);
      if (u) togglePlayerSkill(S, u.uid);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      confirmPlayerPlan(S);
    } else if (e.key === 'Escape') {
      if (S.focusUid) {
        S.focusUid = null;
        Audio.play('deselect');
        refreshCommandUI(S);
      }
    }
  }

  function bindUI() {
    if (uiBound) return;
    const $ = id => document.getElementById(id);
    ui = {
      root: $('battle'), wrap: $('stageWrap'), stage: $('stage'), canvas: $('fxCanvas'),
      floatLayer: $('floatLayer'), unitLayer: $('unitLayer'), cutin: $('cutin'),
      flash: $('flashLayer'), result: $('battleResult'), ticker: $('battleTicker'),
      tickerText: $('tickerText'), banner: $('turnBanner'), bannerMain: $('bannerMain'), bannerSub: $('bannerSub'),
      hudRound: $('hudRound'), hudPhase: $('hudPhase'),
      allySrcNum: $('allySrcNum'), enemySrcNum: $('enemySrcNum'),
      allySrcPips: $('allySrcPips'), enemySrcPips: $('enemySrcPips'),
      allyHpText: $('allyHpText'), enemyHpText: $('enemyHpText'),
      allyTeamHp: $('allyTeamHp'), enemyTeamHp: $('enemyTeamHp'),
      allySource: $('allySource'), enemySource: $('enemySource'),
      allyHudName: $('allyHudName'), enemyHudName: $('enemyHudName'),
      cmdBar: $('commandBar'), cmdTitle: $('cmdTitle'), cmdCount: $('cmdCount'),
      cmdHint: $('cmdHint'), cmdSubhint: $('cmdSubhint'), cmdChips: $('cmdChips'),
      cmdFocus: $('cmdFocus'), cmdFocusText: $('cmdFocusText'),
      btnStart: $('btnStartRound'), startLabel: $('startRoundLabel'),
      btnSpeed: $('btnSpeed'), speedLabel: $('speedLabel'),
      btnAuto: $('btnAuto'), autoLabel: $('autoLabel'), btnRetreat: $('btnRetreat'),
      btnResetOrder: $('btnResetOrder'), assistBar: $('assistBar'), hudFirst: $('hudFirst'),
      coin: $('coinOverlay'), coin3d: $('coin3d'), coinSub: $('coinSub'), coinResult: $('coinResult')
    };
    ui.unitLayer.addEventListener('click', onUnitLayerClick);
    ui.cmdChips.addEventListener('click', onChipsClick);
    ui.unitLayer.addEventListener('contextmenu', onUnitLayerContext);
    ui.cmdChips.addEventListener('contextmenu', onChipsContext);
    if (ui.btnResetOrder) {
      ui.btnResetOrder.addEventListener('click', function () { if (active) resetManualOrder(active); });
    }
    if (ui.assistBar) {
      ui.assistBar.addEventListener('click', function (e) {
        const S = active;
        if (!isActive(S) || S.phase !== 'command' || !S.assist) return;
        const btn = e.target.closest ? e.target.closest('[data-assist-toggle]') : null;
        if (!btn || btn.disabled) return;
        e.preventDefault();
        if (S.auto) setAuto(S, false);
        S.assistActive = !S.assistActive;
        Audio.play(S.assistActive ? 'select' : 'deselect');
        if (S.assistActive) {
          toast('助战幻兽「' + S.assist.name + '」已就绪：本回合将发动「' + S.assist.assist.name + '」', 'success');
          FX.flash(S.assist.c1, 260, 0.14);
        } else {
          toast('已取消本回合助战发动', 'info');
        }
        refreshCommandUI(S);
      });
    }
    ui.btnStart.addEventListener('click', function () { if (active) confirmPlayerPlan(active); });
    ui.btnSpeed.addEventListener('click', function () { if (active) cycleSpeed(active); });
    ui.btnAuto.addEventListener('click', function () { if (active) setAuto(active, !active.auto); });
    ui.btnRetreat.addEventListener('click', onRetreatClick);
    ui.cmdFocus.addEventListener('click', function () {
      const S = active;
      if (!isActive(S) || S.phase !== 'command' || !S.focusUid) return;
      if (S.mode === 'friend' && S.friendSubmitted) return;
      S.focusUid = null;
      Audio.play('deselect');
      refreshCommandUI(S);
    });
    ui.result.addEventListener('click', onResultClick);
    window.addEventListener('resize', resizeBattle);
    uiBound = true;
  }

  /* ============================================================
   * 对外接口
   * ============================================================ */
  function start(opts) {
    opts = opts || {};
    bindUI();
    if (active) closeBattle(active);

    const allyTeam = (opts.teamIds || []).slice(0, 6).map(id => (id && D.getChar(id)) ? id : null);
    const unique = new Set(allyTeam.filter(Boolean));
    if (allyTeam.length < 6 || unique.size !== 6) {
      const msg = allyTeam.length < 6 || unique.size < 6 ? '需要上阵 6 名不重复的角色才能开始对决' : '编队数据异常';
      if (typeof opts.onError === 'function') opts.onError(msg);
      return false;
    }

    const isRaid = opts.mode === 'raid';
    const isFriend = opts.mode === 'friend';
    let enemy, mode, raidBeast = null, bossChar = null, raidTeams = null;
    if (isRaid) {
      mode = 'raid';
      raidBeast = D.BEAST_MAP[opts.bossId] || D.BEAST_MAP.balian;
      bossChar = D.makeBossChar(raidBeast);
      // 36 人联军 = 玩家自己的 6 人队伍 + 5 名 AI 队友各自的 6 人队伍
      const rawTeams = Array.isArray(opts.raidTeams) ? opts.raidTeams : [];
      raidTeams = [{ name: '我的队伍', title: '玩家', team: allyTeam.slice(), player: true }];
      for (let t = 1; t <= 5; t++) {
        let src = rawTeams[t - 1];
        if (Array.isArray(src)) src = { team: src };
        const aiSrc = src && Array.isArray(src.team) ? src : D.generateAIOpponent('normal', 0);
        raidTeams.push({
          name: aiSrc.name || ('AI 盟友 ' + t),
          title: aiSrc.title || '讨伐盟军',
          team: sanitizeEnemyTeam(aiSrc),
          player: false
        });
      }
      enemy = { name: '巨兽 · ' + raidBeast.title + ' ' + raidBeast.name, team: [], mode: 'raid' };
    } else if (isFriend) {
      mode = 'friend';
      const src = opts.enemy || {};
      const rawTeam = Array.isArray(src.team) ? src.team.slice(0, 6) : [];
      const validTeam = rawTeam.filter(id => !!D.getChar(id));
      const uniq = new Set(validTeam);
      if (rawTeam.length !== 6 || validTeam.length !== 6 || uniq.size !== 6) {
        if (typeof opts.onError === 'function') opts.onError('好友对手阵容数据异常，无法开始对战');
        return false;
      }
      enemy = {
        name: typeof src.name === 'string' && src.name ? src.name.slice(0, 16) : '好友对手',
        title: '好友切磋',
        team: rawTeam.slice(),
        levels: Object.assign({}, src.levels || {}),
        mode: 'friend'
      };
    } else {
      enemy = opts.enemy && Array.isArray(opts.enemy.team) ? opts.enemy : D.generateAIOpponent('normal', 0);
      mode = opts.mode === 'ranked' || enemy.mode === 'ranked' ? 'ranked' : 'normal';
      enemy.mode = mode;
      enemy.team = sanitizeEnemyTeam(enemy);
    }
    const optAssistId = isFriend ? null : (opts.assistId || (Store.assistId || null));
    const assist = (optAssistId && typeof Store.ownsBeast === 'function' && Store.ownsBeast(optAssistId))
      ? (D.BEAST_MAP[optAssistId] || null) : null;

    const S = {
      token: ++tokenSeq,
      mode, enemy, opts,
      isRaid, raidBeastId: raidBeast ? raidBeast.id : null, raidBeast, bossChar,
      raidTeams,
      playerUids: [], playerUidSet: {},
      assist, assistActive: false, kaosActive: false,
      manualOrder: [],
      firstSide: isFriend && (opts.firstSide === 'ally' || opts.firstSide === 'enemy')
        ? opts.firstSide
        : (Math.random() < 0.5 ? 'ally' : 'enemy'),
      rng: isFriend ? makeRng(opts.seed) : null,
      friendSeed: isFriend ? ((opts.seed >>> 0) || 0) : 0,
      friendPlansByRound: {},
      friendSubmitted: false,
      friendRemoteReady: false,
      friendLocalPlan: null,
      friendTimer: null,
      friendLeft: 30,
      friendDeadline: 0,
      focusEnemyUid: null,
      roundDamage: { ally: 0, enemy: 0, player: 0 },
      assistSource: { side: 'ally', team: 0, dealt: 0, healed: 0, kills: 0 },
      units: [], byUid: {},
      allyPlan: [], enemyPlan: [], focusUid: null,
      sources: { ally: RU.BASE_SOURCES, enemy: RU.BASE_SOURCES },
      roundBase: { ally: RU.BASE_SOURCES, enemy: RU.BASE_SOURCES },
      sourcePenalty: { ally: 0, enemy: 0 },
      round: 0, phase: 'intro', order: [], orderIndex: -1, activeUid: null,
      speed: prefSpeed, auto: isFriend ? false : prefAuto, autoTimers: [], autoEpoch: 0, flowTimers: [],
      stats: { damage: { ally: 0, enemy: 0 }, kills: { ally: 0, enemy: 0 }, skills: { ally: 0, enemy: 0 }, healing: { ally: 0, enemy: 0 } },
      over: false, finished: false, aborted: false, winner: null, reason: '',
      onFinished: opts.onFinished, onRematch: opts.onRematch,
      onEdit: opts.onEdit, onPrep: opts.onPrep, onHome: opts.onHome, onAbort: opts.onAbort,
      onFriendPlan: opts.onFriendPlan
    };
    active = S;

    ui.root.classList.remove('hidden');
    ui.root.setAttribute('aria-hidden', 'false');
    document.body.classList.add('in-battle');
    ui.result.className = 'battle-result hidden';
    ui.result.innerHTML = '';
    ui.cutin.className = 'cutin';
    ui.cutin.innerHTML = '';
    ui.bannerMain.textContent = '';
    ui.bannerSub.textContent = '';
    ui.ticker.dataset.tone = '';
    ui.tickerText.textContent = isRaid
      ? '巨兽讨伐战 · 36 人联军已就位'
      : (isFriend ? '好友切磋 · 正在连接双方阵容' : '随机 AI 对手已就位');
    if (ui.coin) { ui.coin.className = 'coin-overlay hidden'; ui.coin.setAttribute('aria-hidden', 'true'); }
    if (ui.assistBar) { ui.assistBar.className = 'assist-bar hidden'; ui.assistBar.innerHTML = ''; }

    FX.init(ui.stage, ui.canvas, ui.floatLayer, ui.flash);
    resizeBattle();

    S.units = buildUnits(S, allyTeam, enemy.team);
    renderUnits(S);
    updateSpeedUI(S);
    updateAutoUI(S);
    updateHud(S);
    refreshCommandUI(S);

    // 入场动画
    S.units.forEach((u, i) => {
      if (!u.bodyEl) return;
      try {
        u.bodyEl.animate([
          { opacity: 0, transform: 'translateY(28px) scale(.82)' },
          { opacity: 1, transform: 'translateY(0px) scale(1)' }
        ], { duration: 460, delay: 40 + i * (S.isRaid ? 14 : 42), easing: 'cubic-bezier(.2,.85,.3,1)', fill: 'backwards' });
      } catch (e) { /* noop */ }
    });

    S.keyHandler = function (e) { onKeyDown(S, e); };
    document.addEventListener('keydown', S.keyHandler);

    runIntro(S);
    return true;
  }

  function close() {
    if (active) closeBattle(active);
  }

  function abort() {
    abortBattle();
  }

  window.JT = window.JT || {};
  /** 好友联机：接收对手本回合指令（可在指令阶段之前到达，按回合暂存） */
  function receiveFriendPlan(plan) {
    const S = active;
    if (!S || S.mode !== 'friend' || !isActive(S)) return false;
    return friendReceivePlan(S, plan);
  }

  window.JT.Battle = {
    start, close, abort, resize: resizeBattle,
    getActive: function () { return active; },
    receiveFriendPlan: receiveFriendPlan,
    _debug: { simulatePlan, aiPlan, effectiveSkillValue, weakenFloor, getSpeed: function () { return prefSpeed; } }
  };
})();
