/**
 * 卡牌定义表
 * 纯数据，无逻辑依赖，浏览器与 Node 共用。
 *
 * 字段说明：
 *   id      唯一标识，也是 CSS/绘图选取的 key
 *   name    卡面名称
 *   kind    bomb | defuse | action | passive
 *   glyph   卡面主图形（unicode，避免引入图片资源）
 *   need    'none' 无需目标 | 'player' 必须指定一名其他玩家
 *   key     是否计入「关键牌」（AI 估值用）
 *   text    卡面效果说明
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    // 浏览器端约定：
    //   BombCats.CARDS     → 卡牌定义表本身（视图直接按 type 取用）
    //   BombCats.CardData  → 整个模块（含 BASE_COUNTS / startHandSize 等辅助函数）
    const mod = factory();
    root.BombCats = Object.assign(root.BombCats || {}, {
      CARDS: mod.CARDS,
      CardData: mod
    });
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const CARDS = {
    bomb: {
      id: 'bomb',
      name: '炸弹猫',
      kind: 'bomb',
      glyph: '💣',
      need: 'none',
      key: true,
      text: '抽到时自动使用一张拆除。没有拆除就出局。'
    },
    defuse: {
      id: 'defuse',
      name: '拆除',
      kind: 'defuse',
      glyph: '✂️',
      need: 'none',
      key: true,
      text: '抽到炸弹时自动使用。选好位置放回，接着抽完剩余的牌。'
    },
    see: {
      id: 'see',
      name: '预测未来',
      kind: 'action',
      glyph: '🔮',
      need: 'none',
      key: false,
      text: '查看牌堆顶部最多 3 张牌，顺序不变。'
    },
    attack: {
      id: 'attack',
      name: '攻击',
      kind: 'action',
      glyph: '⚔️',
      need: 'none',
      key: false,
      text: '本回合免抽，仍需结束回合。下家要抽 2 张。'
    },
    skip: {
      id: 'skip',
      name: '跳过',
      kind: 'action',
      glyph: '⏭️',
      need: 'none',
      key: false,
      text: '本回合免抽，仍可出牌。点结束回合换人。'
    },
    shuffle: {
      id: 'shuffle',
      name: '洗牌',
      kind: 'action',
      glyph: '🌀',
      need: 'none',
      key: false,
      text: '打乱牌堆。顶部已知的牌也会被洗进去。'
    },
    favor: {
      id: 'favor',
      name: '求饶',
      kind: 'action',
      glyph: '🙏',
      need: 'player',
      key: false,
      text: '指定一位对手。系统代选 1 张交给你，保留最后一张。'
    },
    help: {
      id: 'help',
      name: '帮忙',
      kind: 'action',
      glyph: '🤝',
      need: 'player',
      key: false,
      text: '选一位有至少 2 张牌的对手，系统代选 1 张交给你。'
    },
    nope: {
      id: 'nope',
      name: '否决',
      kind: 'action',
      glyph: '🚫',
      need: 'none',
      key: true,
      text: '取消上一张牌的效果。否决本身也可以被否决。'
    },
    draw2: {
      id: 'draw2',
      name: '摸两张',
      kind: 'action',
      glyph: '🎴',
      need: 'none',
      key: false,
      text: '立即抽 2 张，抽完继续出牌。回合结束仍要按提示抽牌。'
    },
    nothing: {
      id: 'nothing',
      name: '无效果',
      kind: 'passive',
      glyph: '🃏',
      need: 'none',
      key: false,
      text: '可以打出，减少 1 张手牌。没有其他效果。'
    }
  };

  /**
   * 基础版牌堆构成（4 人局共 44 张）。
   * 炸弹随人数变化，拆除固定 6 张。
   */
  const BASE_COUNTS = {
    defuse: 6,
    see: 5,
    attack: 4,
    skip: 4,
    shuffle: 4,
    favor: 4,
    help: 4,
    nope: 4,
    draw2: 1,
    nothing: 5
  };

  const PLAYER_LIMITS = { min: 2, max: 5 };

  /** 每个玩家开局手牌数：按人数递增，保证前期有操作空间又不至于太肥 */
  function startHandSize(playerCount) {
    if (playerCount <= 2) return 5;
    if (playerCount === 3) return 5;
    if (playerCount === 4) return 5;
    return 4;
  }

  /** 进入牌堆的炸弹数 = 玩家人数 - 1 */
  function bombCount(playerCount) {
    return Math.max(1, playerCount - 1);
  }

  return {
    CARDS,
    BASE_COUNTS,
    PLAYER_LIMITS,
    startHandSize,
    bombCount
  };
});
