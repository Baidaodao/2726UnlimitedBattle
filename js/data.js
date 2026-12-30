/* ============================================================
 * 纪堂 2726 · 无限制格斗 — 数据层
 * 角色属性 / 技能严格依据《角色卡.docx》，抽取概率依据《概率.docx》。
 * 战斗资源统一为「源石」：每回合基础 8 颗，每个特殊技能消耗 2 颗。
 * ============================================================ */
(function () {
  'use strict';

  const IMG = 'assets/characters/';

  /** 角色顺序：按稀有度从高到低，同稀有度按文档顺序 */
  const CHARS = [
    {
      id: 'beiliya', name: '贝利亚', rarity: 'UR', title: '神临降世', role: '全体裁决',
      hp: 2000, atk: 800, spd: 108, img: IMG + 'beiliya.jpg',
      c1: '#ff6a3d', c2: '#ffd166', glow: 'rgba(255,106,61,.58)',
      quote: '当那双眼睛亮起，战场只剩神谕。',
      skill: { name: '神临', type: 'aoe', value: 300, theme: 'shenlin', short: '全体 300 伤害', desc: '对敌方全体造成 300 点伤害。' }
    },
    {
      id: 'astaroth', name: '阿斯塔罗斯', rarity: 'UR', title: '超光速圣箭', role: '单体狙杀',
      hp: 3000, atk: 600, spd: 114, img: IMG + 'astaroth.jpg',
      c1: '#ffe08a', c2: '#8fe8ff', glow: 'rgba(255,224,138,.55)',
      quote: '光抵达之前，胜负早已写好。',
      skill: { name: '超光速圣箭', type: 'snipe', value: 1000, theme: 'snipe', short: '指定单体 1000', desc: '对敌方指定单体造成 1000 点伤害（优先攻击集火目标；未标记时攻击敌方最靠前排中血量最低者）。' }
    },
    {
      id: 'laobai', name: '老白', rarity: 'SSR', title: '执棋者', role: '禁锢控制',
      hp: 1500, atk: 300, spd: 118, img: IMG + 'laobai.jpg',
      c1: '#f6e7b4', c2: '#b9c8ff', glow: 'rgba(246,231,180,.46)',
      quote: '黑白之间，落子无声。',
      skill: { name: '天道意志', type: 'stun', value: 1, theme: 'tiandao', short: '禁锢敌方 1 名下回合无法行动', desc: '随机禁锢 1 名敌方角色，使其下回合无法行动；随角色强化提升禁锢时长，最多不超过 2 回合。' }
    },
    {
      id: 'xizi', name: '戏子', rarity: 'SSR', title: '帷幕守护', role: '群体护盾',
      hp: 1500, atk: 250, spd: 112, img: IMG + 'xizi.jpg',
      c1: '#ff86b7', c2: '#66e6d2', glow: 'rgba(255,134,183,.5)',
      quote: '好戏开场，先为诸位披上华幕。',
      skill: { name: '大卫戴', type: 'shield', value: 200, theme: 'david', short: '全体护盾 200', desc: '为我方全体施加 1 层可抵抗 200 点伤害的护盾（可叠加）。' }
    },
    {
      id: 'qiuzhang', name: '酋长', rarity: 'SSR', title: '荒原巨兽', role: '前排偷晶',
      hp: 3000, atk: 100, spd: 96, img: IMG + 'qiuzhang.jpg',
      c1: '#d7b06a', c2: '#7ed6a5', glow: 'rgba(215,176,106,.45)',
      quote: '你的源石，现在归部落了。',
      skill: { name: '我偷', type: 'steal', value: 2, theme: 'steal', short: '偷取源石 · 敌方下回合 -2', desc: '偷取敌方 2 颗源石并转移给我方，同时使敌方下回合起始源石数量 -2；偷取数量随强化提升（Lv.0 2 / Lv.1 3 / Lv.2 3 / Lv.3 4 / Lv.4 4 / Lv.5 5 颗，最高级使敌方下回合 -5）。当前回合敌方源石不被直接扣除。' }
    },
    {
      id: 'mijindu', name: '迷津渡', rarity: 'SSR', title: '渡心者', role: '心灵控制',
      hp: 1800, atk: 300, spd: 109, img: IMG + 'mijindu.jpg',
      c1: '#b07bff', c2: '#5fe0ff', glow: 'rgba(176,123,255,.5)',
      quote: '迷途的人，把心交给我就好。',
      skill: { name: '心灵', type: 'control', value: 1, theme: 'mind', short: '控制 1 名敌人下回合', desc: '随机控制 1 名敌方角色，使其下回合（下一次行动）为我方所用：该次行动会攻击其原队友；巨兽免疫控制。' }
    },
    {
      id: 'nanfeng', name: '南风', rarity: 'SR', title: '白风充能', role: '源石充能',
      hp: 1200, atk: 150, spd: 115, img: IMG + 'nanfeng.jpg',
      c1: '#9edcff', c2: '#ffffff', glow: 'rgba(158,220,255,.5)',
      quote: '风起了，源石也该到账了。',
      skill: { name: '扣6', type: 'charge', value: 2, theme: 'charge', short: '源石净增 2', desc: '施放后我方源石净增 2 颗（上限 10 颗），可让队伍本回合多释放一个技能。' }
    },
    {
      id: 'c450', name: '450', rarity: 'SR', title: '无差别执行', role: '全体压制',
      hp: 1500, atk: 100, spd: 104, img: IMG + 'c450.jpg',
      c1: '#b4ef9f', c2: '#f2ffcf', glow: 'rgba(180,239,159,.48)',
      quote: '编号 450，任务：无差别清除。',
      skill: { name: '无差别', type: 'aoe', value: 150, theme: 'wubie', short: '全体 150 伤害', desc: '对敌方全体造成 150 点伤害。' }
    },
    {
      id: 'ty', name: 'TY', rarity: 'SR', title: '雷猫娘', role: '单体爆发',
      hp: 1100, atk: 150, spd: 122, img: IMG + 'ty.jpg',
      c1: '#67e8ff', c2: '#ffe27a', glow: 'rgba(103,232,255,.52)',
      quote: '喵——接得住这道光吗？',
      skill: { name: '雷霆激光', type: 'laser', value: 300, theme: 'laser', short: '随机单体 300', desc: '对敌方随机单体造成 300 点伤害。' }
    },
    {
      id: 'xiaogui', name: '小鬼', rarity: 'SR', title: '暗夜低语', role: '削弱',
      hp: 1200, atk: 200, spd: 110, img: IMG + 'xiaogui.jpg',
      c1: '#ff6a9a', c2: '#b07bff', glow: 'rgba(255,106,154,.46)',
      quote: '嘘——别靠太近，会受伤的。',
      skill: { name: '魅惑', type: 'weaken', value: 100, theme: 'weaken', short: '随机敌人攻击 -100', desc: '随机魅惑 1 名敌人，使其攻击力降低 100 点（持续整场；巨兽免疫减攻；我方角色最低降至 100，普通敌人最低为 0）。' }
    },
    {
      id: 'baixiaoke', name: '白小可', rarity: 'SR', title: '温柔守护', role: '单体治疗',
      hp: 1000, atk: 300, spd: 106, img: IMG + 'baixiaoke.jpg',
      c1: '#8ff0c4', c2: '#fff1b8', glow: 'rgba(143,240,196,.46)',
      quote: '受伤了别逞强，先让我看看。',
      skill: { name: '扶持', type: 'heal', value: 200, theme: 'heal', short: '治疗最虚弱队友 200', desc: '为我方当前血量比例最低的受伤角色恢复 200 点生命；我方无人受伤时无法施放。' }
    },
    {
      id: 'modemingcheng', name: '莫得名称', rarity: 'SR', title: '极速打卡', role: '先手突袭',
      hp: 1000, atk: 150, spd: 105, img: IMG + 'modemingcheng.jpg',
      c1: '#b07bff', c2: '#ff6ad5', glow: 'rgba(176,123,255,.48)',
      quote: '第一个到，第一个出手。',
      skill: { name: '打卡', type: 'firststrike', value: 400, theme: 'daka', short: '全场首位行动 · 单体 400', desc: '本回合优先于全场所有角色第一个行动，对敌方单体（优先集火目标）造成 400 点伤害。' }
    },
    {
      id: 'moyushuijiao', name: '摸鱼睡觉', rarity: 'SR', title: '摸鱼哲学', role: '自身护盾',
      hp: 1200, atk: 100, spd: 92, img: IMG + 'moyushuijiao.jpg',
      c1: '#8fe3ff', c2: '#a5f5c8', glow: 'rgba(143,227,255,.44)',
      quote: '工作可以等下做，鱼不能等下摸。',
      skill: { name: '摸鱼', type: 'selfshield', value: 200, theme: 'moyu', short: '自身护盾 200', desc: '为自身附加 1 层可抵抗 200 点伤害的护盾（可叠加）。' }
    },
    {
      id: 'yu', name: '鱼', rarity: 'SR', title: '强化教官', role: '攻击增益',
      hp: 1300, atk: 150, spd: 107, img: IMG + 'yu.jpg',
      c1: '#7fe9ff', c2: '#ffe27a', glow: 'rgba(127,233,255,.48)',
      quote: '别怕，只是让你变得更强一点。',
      skill: { name: '你被强化了', type: 'atkup', value: 200, theme: 'atkup', short: '本队攻击 +200', desc: '使我方本队所有存活角色攻击力提高 200（持续整场，可叠加；对普通攻击与依赖攻击力的效果生效）。' }
    },
    {
      id: 'meihelong', name: '美颌龙', rarity: 'SR', title: '隐秘猎手', role: '隐身规避',
      hp: 1000, atk: 250, spd: 113, img: IMG + 'meihelong.jpg',
      c1: '#8ff0c4', c2: '#4b7bff', glow: 'rgba(143,240,196,.48)',
      quote: '等你看见我的时候，已经晚了。',
      skill: { name: '隐身', type: 'stealth', value: 1, theme: 'stealth', short: '下回合敌方无法攻击自己', desc: '进入隐身状态：下回合敌方无法以普通攻击、单体技能或群体技能锁定/命中自己。' }
    },
    {
      id: 'zhugan', name: '猪肝', rarity: 'R', title: '夕阳旅人', role: '均衡',
      hp: 800, atk: 100, spd: 100, img: IMG + 'zhugan.jpg',
      c1: '#ffb15c', c2: '#ffe0a3', glow: 'rgba(255,177,92,.38)',
      quote: '今天的夕阳，也很适合赶路。',
      skill: null
    },
    {
      id: 'xushao', name: '徐少', rarity: 'R', title: '黑白行者', role: '迅捷',
      hp: 700, atk: 100, spd: 108, img: IMG + 'xushao.jpg',
      c1: '#cfd7ff', c2: '#8fa4ff', glow: 'rgba(207,215,255,.38)',
      quote: '世界非黑即白，出手只需一瞬。',
      skill: null
    },
    {
      id: 'gezi', name: '鸽子', rarity: 'R', title: '掠影', role: '灵敏',
      hp: 900, atk: 100, spd: 112, img: IMG + 'gezi.jpg',
      c1: '#e9eef7', c2: '#b9c2d6', glow: 'rgba(233,238,247,.36)',
      quote: '别眨眼，鸽子从不迟到。',
      skill: null
    },
    {
      id: 'canglao', name: '苍老', rarity: 'R', title: '岁月磐石', role: '铁壁',
      hp: 1500, atk: 50, spd: 78, img: IMG + 'canglao.jpg',
      c1: '#c9c9c9', c2: '#8a8a8a', glow: 'rgba(201,201,201,.32)',
      quote: '我老了，但还能再挡一会儿。',
      skill: null
    },
    {
      id: 'zhuzhuxia', name: '猪猪侠', rarity: 'R', title: '超星萌侠', role: '活力',
      hp: 800, atk: 120, spd: 102, img: IMG + 'zhuzhuxia.jpg',
      c1: '#ff9fc4', c2: '#ffe27a', glow: 'rgba(255,159,196,.4)',
      quote: '看我的超级棒棒糖！',
      skill: null
    },
    {
      id: 'ggbao', name: 'GG爆', rarity: 'R', title: '爆破新星', role: '爆发',
      hp: 750, atk: 110, spd: 104, img: IMG + 'ggbao.jpg',
      c1: '#ffb35c', c2: '#ff6a5c', glow: 'rgba(255,179,92,.4)',
      quote: 'Boom！这一发可别眨眼。',
      skill: null
    }
  ];

  /**
   * 卡牌对决（普通 / 段位 / 好友联机）规则与《角色卡(4).docx》部署 / 技能花费。
   * 巨兽讨伐战仍使用旧 6V6 规则，技能数值保持原逻辑不变；本表仅用于卡牌对决模式。
   */
  const CARD_COSTS = {
    beiliya: { deploy: 4, skill: 2 },
    astaroth: { deploy: 4, skill: 1 },
    laobai: { deploy: 3, skill: 2 },
    xizi: { deploy: 3, skill: 2 },
    qiuzhang: { deploy: 3, skill: 2 },
    mijindu: { deploy: 3, skill: 1 },
    nanfeng: { deploy: 2, skill: 1 },
    c450: { deploy: 2, skill: 1 },
    ty: { deploy: 2, skill: 1 },
    xiaogui: { deploy: 2, skill: 1 },
    baixiaoke: { deploy: 2, skill: 2 },
    modemingcheng: { deploy: 2, skill: 2 },
    moyushuijiao: { deploy: 2, skill: 1 },
    yu: { deploy: 2, skill: 2 },
    meihelong: { deploy: 2, skill: 1 },
    zhugan: { deploy: 1, skill: 0 },
    xushao: { deploy: 1, skill: 0 },
    gezi: { deploy: 1, skill: 0 },
    canglao: { deploy: 1, skill: 0 },
    zhuzhuxia: { deploy: 1, skill: 0 },
    ggbao: { deploy: 1, skill: 0 }
  };
  CHARS.forEach(c => {
    const cc = CARD_COSTS[c.id] || { deploy: 1, skill: 0 };
    c.deployCost = cc.deploy;
    c.skillCost = cc.skill;
  });

  /** 卡牌对决模式中的技能调整（角色卡 4）：戏子护盾 300、酋长偷 1 颗、南风增加下回合 1 颗 */
  const CARD_MODE_SKILL_OVERRIDES = {
    xizi: {
      name: '大卫戴', type: 'shield', value: 300, short: '全体护盾 300',
      desc: '为我方所有部署卡牌施加 300 点护盾（可叠加；随强化百分比提升）。'
    },
    qiuzhang: {
      name: '我偷', type: 'steal', value: 1, short: '偷取源石 · 我方下回合 +1 / 敌方下回合 -1',
      desc: '偷取敌方 1 颗源石：我方下回合源石 +1、敌方下回合源石 -1；偷取数量随强化提升（Lv.0 1 / Lv.1 2 / Lv.2 3 / Lv.3 3 / Lv.4 4 / Lv.5 5）。'
    },
    nanfeng: {
      name: '扣6', type: 'nextsource', value: 1, short: '下回合我方源石 +1',
      desc: '增加下回合我方 1 颗源石（不占用当前回合额外资源；多张南风可叠加）。'
    }
  };

  function cardSkillOf(c) {
    if (!c || !c.skill) return null;
    const ov = CARD_MODE_SKILL_OVERRIDES[c.id];
    return ov ? Object.assign({}, c.skill, ov) : c.skill;
  }

  const DECK_RULES = {
    size: 10,
    maxRarity: { UR: 1, SSR: 2, SR: 3 },
    boardMax: 7,
    handMax: 10,
    playerHp: 10000,
    firstRoundSources: 2,
    maxBaseSources: 6,
    sourceCap: 10,
    attackSeconds: 30,
    maxRounds: 30
  };

  /** 校验牌库：10 张、全部为合法角色、UR ≤ 1、SSR ≤ 2、SR ≤ 3（允许同名重复，剩余由 R 补足） */
  function validateDeck(deck) {
    const errors = [];
    const counts = { UR: 0, SSR: 0, SR: 0, R: 0 };
    const arr = Array.isArray(deck) ? deck : [];
    if (arr.length !== DECK_RULES.size) errors.push('牌库必须正好 ' + DECK_RULES.size + ' 张卡牌');
    arr.forEach((id, i) => {
      const c = getChar(id);
      if (!c) { errors.push('第 ' + (i + 1) + ' 张卡牌无效'); return; }
      counts[c.rarity] += 1;
    });
    if (counts.UR > DECK_RULES.maxRarity.UR) errors.push('UR 卡牌最多 ' + DECK_RULES.maxRarity.UR + ' 张');
    if (counts.SSR > DECK_RULES.maxRarity.SSR) errors.push('SSR 卡牌最多 ' + DECK_RULES.maxRarity.SSR + ' 张');
    if (counts.SR > DECK_RULES.maxRarity.SR) errors.push('SR 卡牌最多 ' + DECK_RULES.maxRarity.SR + ' 张');
    return { ok: errors.length === 0 && arr.length === DECK_RULES.size, errors, counts };
  }

  /** 从已拥有角色自动构造合法 10 张牌库（优先填满 UR 1 / SSR 2 / SR 3，其余用 R 补足；允许重复） */
  function buildDeckFromOwned(ownedIdList) {
    const ownedSet = new Set(Array.isArray(ownedIdList) ? ownedIdList : []);
    let source = CHARS.filter(c => ownedSet.has(c.id));
    if (!source.length) source = CHARS.filter(c => STARTERS.indexOf(c.id) >= 0);
    if (!source.length) source = CHARS.slice();
    const out = [];
    const limits = DECK_RULES.maxRarity;
    ['UR', 'SSR', 'SR'].forEach(rarity => {
      const pool = source.filter(c => c.rarity === rarity);
      if (!pool.length) return;
      for (let i = 0; i < limits[rarity]; i++) out.push(pool[i % pool.length].id);
    });
    const rPool = source.filter(c => c.rarity === 'R');
    let ri = 0;
    while (out.length < DECK_RULES.size && rPool.length) {
      out.push(rPool[ri % rPool.length].id);
      ri += 1;
    }
    let guard = 0;
    while (out.length < DECK_RULES.size && source.length && guard < 200) {
      const c = source[guard % source.length];
      guard += 1;
      const cnt = out.reduce((n, id) => n + (getChar(id) && getChar(id).rarity === c.rarity ? 1 : 0), 0);
      if (c.rarity !== 'R' && cnt >= limits[c.rarity]) continue;
      out.push(c.id);
    }
    return out.slice(0, DECK_RULES.size);
  }

  /** AI 对手牌库：固定 1 UR + 2 SSR + 3 SR + 4 R（随机角色与顺序，允许同名重复） */
  function generateAIDeck() {
    const deck = [];
    [['UR', 1], ['SSR', 2], ['SR', 3], ['R', 4]].forEach(pair => {
      const pool = CHARS.filter(c => c.rarity === pair[0]);
      for (let i = 0; i < pair[1]; i++) deck.push(pool[randInt(pool.length)].id);
    });
    return shuffle(deck);
  }

  const CHAR_MAP = {};
  CHARS.forEach((c, i) => { c.order = i; c.rate = 0; CHAR_MAP[c.id] = c; });

  const TIER_ORDER = { UR: 0, SSR: 1, SR: 2, R: 3 };
  const TIERS = ['UR', 'SSR', 'SR', 'R'];
  const TIER_RATES = { UR: 0.5, SSR: 2.0, SR: 10.0, R: 87.5 };
  const TIER_COUNTS = { UR: 0, SSR: 0, SR: 0, R: 0 };
  CHARS.forEach(c => { TIER_COUNTS[c.rarity] += 1; });
  CHARS.forEach(c => { c.rate = TIER_RATES[c.rarity] / TIER_COUNTS[c.rarity]; });

  const DUP_REFUND = { UR: 1500, SSR: 300, SR: 60, R: 20 };

  /**
   * 角色强化规则（按重复卡数量自动强化，最多 5 级）：
   *  R：每 5 张重复卡强化 1 次，每次 +10% 生命/攻击；满级 +50%
   *  SR：每 3 张重复卡强化 1 次，每次 +20%；满级 +100%
   *  SSR：每 2 张重复卡强化 1 次，每次 +30%；满级 +150%
   *  UR：每 1 张重复卡强化 1 次，每次 +50%；满级 +250%
   * 强化 5 次后解锁彩色边框；满级后多余的重复卡按 DUP_REFUND 分解为星钻。
   */
  const ENHANCE_RULES = {
    UR: { need: 1, pct: 50 },
    SSR: { need: 2, pct: 30 },
    SR: { need: 3, pct: 20 },
    R: { need: 5, pct: 10 }
  };
  const ENHANCE_MAX_LEVEL = 5;

  /** 抽卡保底：SSR 70 抽、UR 160 抽；抽到对应品质清空计数 */
  const PITY = { SSR: 70, UR: 160 };

  /** 兑换码（每个存档每个码限一次；1 抽 = 100 星钻；beiliya 为隐藏兑换码，不在界面提示中公开） */
  const REDEEM_CODES = {
    jt2726: { diamonds: 20000, pulls: 200, label: '200 抽' },
    beiliya: { diamonds: 100000, pulls: 1000, label: '1000 抽', hidden: true }
  };

  /**
   * 三幻兽 / 巨兽讨伐战
   *  - 讨伐战：1 名玩家 + 5 名 AI 队友各自携带 6 人队伍（共 36 名角色）共同挑战 1 只巨兽 Boss；玩家指挥自己编队的 6 人，5 支 AI 盟军队伍自动作战。
   *  - 首次击败每只 Boss：解锁该巨兽的助战版 + 10 抽（1000 星钻）。
   *  - 助战版：每局战斗携带 1 位，每回合可发动 1 次助战技能。
   *  - Boss 免疫禁锢，特殊技能按冷却回合释放，不会频繁施放；三只巨兽生命均为 54000，普通攻击会对敌方所有角色同时造成伤害。
   */
  const BEASTS = [
    {
      id: 'balian', name: '巴利安', title: '纪元始祖', en: 'BALIAN', element: '金 · 银白装甲', glyph: '祖',
      c1: '#ffd166', c2: '#dfe8f4', glow: 'rgba(255,209,102,.52)',
      lore: '披覆银白重甲的黄金南方巨兽龙，自纪元之初便守望星界。它的吐息不是火，而是让万物归于寂静的终末之光。',
      quote: '纪元终会落幕，而始祖仍在。',
      difficulty: '★★★',
      boss: {
        hp: 54000, atk: 520, spd: 110, firstRound: 2, cooldown: 3,
        skillName: '最终湮灭', skillShort: '全体 600 伤害', value: 600,
        skillDesc: '对所有敌人造成 600 点伤害。', type: 'boss_final', theme: 'boss_final'
      },
      assist: {
        name: '始祖庇护', short: '回复玩家队伍全体 500 生命', timing: 'start',
        desc: '回合开始时（结算前），仅回复玩家自己队伍的存活角色各 500 点生命（不作用于 5 支 AI 盟军）；每回合限发动 1 次。'
      }
    },
    {
      id: 'kaos', name: '卡奥斯', title: '终焉巨兽', en: 'KAOS', element: '暗 · 红黑装甲', glyph: '终',
      c1: '#ff5d6c', c2: '#ffb35c', glow: 'rgba(255,74,94,.52)',
      lore: '红黑装甲覆盖的暗黑渡渡霸王龙，兼具渡渡的诡谲与霸王龙的暴虐。它踏过之处，余烬久久不熄。',
      quote: '终焉不是一瞬间，而是烧不尽的两回合。',
      difficulty: '★★★★',
      boss: {
        hp: 54000, atk: 460, spd: 104, firstRound: 2, cooldown: 3,
        skillName: '灭世火焰', skillShort: '全体 300 + 灼烧 100×2', value: 300, burn: 100, burnTurns: 2,
        skillDesc: '对所有敌人造成 300 点伤害，并附加 2 回合灼烧（每回合结束受到 100 点灼烧伤害）。', type: 'boss_flame', theme: 'boss_flame'
      },
      assist: {
        name: '终焉解放', short: '本回合玩家队伍伤害 +200', timing: 'start',
        desc: '本回合仅玩家自己队伍的角色每次普攻/技能伤害额外 +200（不作用于 5 支 AI 盟军）；每回合限发动 1 次。'
      }
    },
    {
      id: 'nibula', name: '尼布拉', title: '瀚宇星光', en: 'NIBULA', element: '墨绿 · 星光', glyph: '星',
      c1: '#58f0c2', c2: '#c8fff0', glow: 'rgba(88,240,194,.5)',
      lore: '墨绿色装甲的喷火龙，双翼之间流转着瀚宇星光。它吐出的不是寻常烈焰，而是由星屑凝聚的璀璨星火。',
      quote: '星光不问归途，只问今夜谁在仰望。',
      difficulty: '★★★★★',
      boss: {
        hp: 54000, atk: 500, spd: 116, firstRound: 3, cooldown: 4,
        skillName: '撼天星辰', skillShort: '全体攻击 -100 · 500 伤害', value: 500, weaken: 100,
        skillDesc: '对所有敌人降低 100 点攻击力（持续整场；我方角色最低降至 100），并对所有敌人造成 500 点伤害。', type: 'boss_star', theme: 'boss_star'
      },
      assist: {
        name: '星光璀璨', short: '追加玩家队伍本回合 50% 伤害', timing: 'end',
        desc: '回合结束时，对敌方随机存活角色额外造成玩家自己队伍本回合总伤害 50% 的伤害（不计入 5 支 AI 盟军伤害）；每回合限发动 1 次。'
      }
    }
  ];
  const BEAST_MAP = {};
  BEASTS.forEach(b => { BEAST_MAP[b.id] = b; });

  /** 由巨兽数据生成战斗中的 Boss 角色对象（不进入抽卡池与图鉴） */
  function makeBossChar(beast) {
    const b = (typeof beast === 'string' ? BEAST_MAP[beast] : beast);
    if (!b) return null;
    return {
      id: 'boss_' + b.id, beastId: b.id, name: b.name, title: b.title, role: '巨兽 · 免疫禁锢',
      rarity: 'BOSS', hp: b.boss.hp, atk: b.boss.atk, spd: b.boss.spd, en: b.en, glyph: b.glyph || b.name.charAt(0),
      c1: b.c1, c2: b.c2, glow: b.glow, quote: b.quote, isBoss: true, beast: b,
      skill: {
        name: b.boss.skillName, type: b.boss.type, value: b.boss.value, theme: b.boss.theme,
        short: b.boss.skillShort, desc: b.boss.skillDesc, burn: b.boss.burn || 0, burnTurns: b.boss.burnTurns || 0,
        weaken: b.boss.weaken || 0
      }
    };
  }

  const SUMMON_COST = { single: 100, ten: 1000 };
  const CRYSTALS_PER_PULL = 100;
  const INITIAL_PULLS = 50;
  const INITIAL_CRYSTALS = INITIAL_PULLS * CRYSTALS_PER_PULL; // 初始 50 抽 = 5000 星钻
  const STARTERS = ['nanfeng', 'c450', 'canglao', 'gezi', 'zhugan', 'xushao'];

  /** 阵位顺序：前排上/下、中排上/下、后排上/下（col 0 = 前排，最靠近战场中央） */
  const SLOTS = [
    { key: 'front-top', col: 0, row: 0, colName: '前排', rowName: '上' },
    { key: 'front-bottom', col: 0, row: 1, colName: '前排', rowName: '下' },
    { key: 'mid-top', col: 1, row: 0, colName: '中排', rowName: '上' },
    { key: 'mid-bottom', col: 1, row: 1, colName: '中排', rowName: '下' },
    { key: 'back-top', col: 2, row: 0, colName: '后排', rowName: '上' },
    { key: 'back-bottom', col: 2, row: 1, colName: '后排', rowName: '下' }
  ];

  /** 初始编队：苍老、猪肝顶前排，南风、鸽子居中，450、徐少在后排 */
  const DEFAULT_TEAM = ['canglao', 'zhugan', 'nanfeng', 'gezi', 'c450', 'xushao'];

  /** 战斗资源与奖励规则 */
  const RULES = {
    BASE_SOURCES: 8,            // 每队每回合基础源石
    SOURCE_CAP: 10,             // 南风充能后的临时上限
    SKILL_COST: 2,              // 每个特殊技能消耗 2 颗源石
    MAX_ROUNDS: 30,             // 最大回合数
    CRYSTALS_PER_PULL: 100,     // 1 抽 = 100 星钻
    INITIAL_PULLS: 50,          // 初始 50 抽
    NORMAL_WIN_REWARD: 500,     // 普通 AI 胜利：5 抽（500 星钻）
    NORMAL_WIN_PULLS: 5,
    RANKED_WIN_REWARD: 500,     // 段位 AI 胜利：5 抽（500 星钻）
    RANKED_WIN_PULLS: 5,
    PROMO_BONUS: 1000,          // 晋级奖励：10 抽（1000 星钻）
    PROMO_BONUS_PULLS: 10,
    RAID_REWARD: 1000,          // 巨兽讨伐战首次击败：10 抽（1000 星钻）+ 对应助战兽
    RAID_REWARD_PULLS: 10,
    LOSE_REWARD: 0              // 失败无奖励，段位也不扣胜场
  };

  /** 六个段位：初始「远古」，晋级所需胜场依次为 3 / 6 / 12 / 24 / 48（每次翻倍） */
  const RANKS = [
    { name: '远古', en: 'ANCIENT', glyph: '古', need: 3, c1: '#9db8ff', c2: '#4c63ff', desc: '初入星界的挑战者' },
    { name: '非凡', en: 'EXTRAORDINARY', glyph: '凡', need: 6, c1: '#84f0cd', c2: '#159c82', desc: '超越常人的斗士' },
    { name: '神圣', en: 'SACRED', glyph: '圣', need: 12, c1: '#ffd76a', c2: '#ff8a2e', desc: '被星辉加冕的强者' },
    { name: '幻影', en: 'PHANTOM', glyph: '幻', need: 24, c1: '#d9a6ff', c2: '#6f3dff', desc: '来去无踪的幽影' },
    { name: '深渊', en: 'ABYSS', glyph: '渊', need: 48, c1: '#ff859a', c2: '#7a1847', desc: '凝视深渊的征服者' },
    { name: '苍穹', en: 'ZENITH', glyph: '穹', need: null, c1: '#a6ecff', c2: '#ffd36e', desc: '立于星界之巅的传说' }
  ];

  const FEATURED = ['beiliya', 'astaroth', 'laobai', 'mijindu', 'xizi', 'ty', 'nanfeng', 'qiuzhang', 'xiaogui', 'baixiaoke', 'modemingcheng', 'moyushuijiao', 'yu', 'meihelong', 'c450'];

  const AI_NAMES = [
    '星海棋手', '无相旅人', '赤月猎手', '黄昏棋士', '量子幽灵', '命运赌徒',
    '雾隐剑客', '终焉观测者', '昼白行者', '逆风信使', '零号陪练员', '深空看门人'
  ];
  const AI_TITLES = [
    '随机配队 · 即时生成', '这一局，我执黑先行', '你的阵容，我随机应变',
    '胜负之外，只求尽兴', '刚刚重组好的六人小队', '据说胜率五五开'
  ];

  /* ---------------- 工具函数 ---------------- */
  function getChar(id) { return CHAR_MAP[id] || null; }

  function charsByRarity(rarity) {
    return CHARS.filter(c => c.rarity === rarity);
  }

  function formatRate(rate) {
    // 稀有度总概率保留 1~2 位小数，单角色均分后的概率保留 3 位小数（合计正好 100%）
    if (Math.abs(rate - Math.round(rate)) < 1e-9 && rate >= 1) return rate.toFixed(2) + '%';
    return rate.toFixed(3) + '%';
  }

  function random() {
    if (window.crypto && window.crypto.getRandomValues) {
      const buf = new Uint32Array(1);
      window.crypto.getRandomValues(buf);
      return buf[0] / 4294967296;
    }
    return Math.random();
  }

  function randInt(n) { return Math.floor(random() * n); }

  function pick(arr) { return arr[randInt(arr.length)]; }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = randInt(i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  /** 普通单抽：UR 0.5% / SSR 2% / SR 10% / R 87.5% */
  function rollTierBase() {
    const r = random() * 100;
    if (r < TIER_RATES.UR) return 'UR';
    if (r < TIER_RATES.UR + TIER_RATES.SSR) return 'SSR';
    if (r < TIER_RATES.UR + TIER_RATES.SSR + TIER_RATES.SR) return 'SR';
    return 'R';
  }

  /** 十连保底（前 9 抽无 SR+ 时）：UR 0.5% / SSR 2.0% / SR 97.5% */
  function rollTierGuaranteed() {
    const r = random() * 100;
    if (r < TIER_RATES.UR) return 'UR';
    if (r < TIER_RATES.UR + TIER_RATES.SSR) return 'SSR';
    return 'SR';
  }

  function rollCharOfTier(tier) {
    const pool = charsByRarity(tier);
    return pool[randInt(pool.length)];
  }

  function tierRank(rarity) { return TIER_ORDER[rarity] ?? 99; }

  /** 编队战力估值 */
  function teamPower(ids) {
    const chars = (ids || []).map(getChar).filter(Boolean);
    let hp = 0, atk = 0, spd = 0;
    chars.forEach(c => { hp += c.hp; atk += c.atk; spd += c.spd; });
    return Math.round(hp + atk * 2.2 + spd * 1.5);
  }

  function teamStats(ids) {
    let hp = 0, atk = 0, spd = 0, count = 0;
    (ids || []).forEach(id => {
      const c = getChar(id);
      if (!c) return;
      hp += c.hp; atk += c.atk; spd += c.spd; count += 1;
    });
    return { hp, atk, spd, count, power: teamPower(ids) };
  }

  function threatOfPower(power) {
    if (power >= 14200) return { grade: 'S', label: '极限', color: '#ff7a5c' };
    if (power >= 12200) return { grade: 'A', label: '强劲', color: '#ffc857' };
    if (power >= 10200) return { grade: 'B', label: '均衡', color: '#8be3ff' };
    return { grade: 'C', label: '新锐', color: '#9ff0c4' };
  }

  function getRank(tier) { return RANKS[Math.max(0, Math.min(RANKS.length - 1, tier | 0))]; }

  let aiSerial = 0;

  /** 段位赛 AI 强化等级：随段位提高，远古 Lv.0 → 非凡 Lv.1 → 神圣 Lv.2 → 幻影 Lv.3 → 深渊 Lv.4 → 苍穹 Lv.5 */
  function rankAIEnhanceLevel(rankTier) {
    const tier = Math.max(0, Math.min(RANKS.length - 1, (rankTier == null ? 0 : rankTier) | 0));
    return Math.min(ENHANCE_MAX_LEVEL, tier);
  }

  /** 按强化等级计算角色属性（适用于 AI 对手 / 展示；玩家使用 Store.statsOf） */
  function enhancedStatsOf(c, level) {
    if (!c) return null;
    const rule = ENHANCE_RULES[c.rarity] || { pct: 0 };
    const lv = Math.max(0, Math.min(ENHANCE_MAX_LEVEL, (level == null ? 0 : level) | 0));
    const mult = 1 + (rule.pct * lv) / 100;
    return {
      hp: Math.round(c.hp * mult), atk: Math.round(c.atk * mult), spd: c.spd,
      level: lv, pct: rule.pct, mult, maxed: lv >= ENHANCE_MAX_LEVEL
    };
  }

  /**
   * 随机生成一个 AI 对手：
   *  - 卡牌对决模式（normal / ranked）使用合法 10 张牌库（1 UR / 2 SSR / 3 SR / 4 R，允许同名重复）；
   *  - 保留 6 人 team 字段用于巨兽讨伐战 AI 队友/旧逻辑兼容；
   *  - 段位 AI 强化等级随段位提高（Lv.0~Lv.5），每级提升按角色稀有度计算，生命、攻击与技能同步强化。
   */
  function generateAIOpponent(mode, rankTier) {
    mode = mode === 'ranked' ? 'ranked' : 'normal';
    const rank = getRank(rankTier == null ? 0 : rankTier);
    aiSerial += 1;
    const enhLevel = mode === 'ranked' ? rankAIEnhanceLevel(rankTier) : 0;
    const deck = generateAIDeck();
    // 讨伐战 AI 队友沿用 6 名不重复角色
    const pool = mode === 'ranked' ? CHARS.filter(c => c.rarity !== 'R') : CHARS;
    const team = shuffle(pool).slice(0, 6).map(c => c.id);
    const powerRaw = deck.reduce((sum, id) => {
      const c = getChar(id);
      if (!c) return sum;
      const st = enhancedStatsOf(c, enhLevel);
      return sum + st.hp + st.atk * 2.2 + c.spd * 1.5;
    }, 0);
    const power = Math.round((powerRaw / DECK_RULES.size) * 6);
    const threat = threatOfPower(power);
    const baseName = pick(AI_NAMES);
    return {
      uid: 'ai_' + Date.now() + '_' + aiSerial,
      mode,
      rankTier: mode === 'ranked' ? Math.max(0, Math.min(RANKS.length - 1, rankTier | 0)) : null,
      rankName: mode === 'ranked' ? rank.name : null,
      enhanceLevel: enhLevel,
      name: mode === 'ranked' ? 'AI · ' + rank.name + '守关者' : 'AI · ' + baseName,
      title: mode === 'ranked'
        ? rank.name + '段位守关 AI · 牌库 1 UR / 2 SSR / 3 SR / 4 R · 全员强化 Lv.' + enhLevel
        : '牌库 1 UR / 2 SSR / 3 SR / 4 R · 无强化',
      deck,
      team,
      power,
      threat,
      createdAt: Date.now()
    };
  }

  window.JT = window.JT || {};
  window.JT.Data = {
    CHARS, CHAR_MAP, TIERS, TIER_ORDER, TIER_RATES, TIER_COUNTS, DUP_REFUND,
    CARD_COSTS, CARD_MODE_SKILL_OVERRIDES, DECK_RULES, cardSkillOf, validateDeck, buildDeckFromOwned, generateAIDeck,
    ENHANCE_RULES, ENHANCE_MAX_LEVEL, PITY, REDEEM_CODES,
    BEASTS, BEAST_MAP, makeBossChar,
    SUMMON_COST, CRYSTALS_PER_PULL, INITIAL_PULLS, INITIAL_CRYSTALS, STARTERS,
    SLOTS, DEFAULT_TEAM, RULES, RANKS, FEATURED,
    getChar, charsByRarity, formatRate, random, randInt, pick, shuffle,
    rollTierBase, rollTierGuaranteed, rollCharOfTier, tierRank,
    teamPower, teamStats, threatOfPower, getRank, generateAIOpponent,
    rankAIEnhanceLevel, enhancedStatsOf
  };
})();
