/**
 * 确定性随机数工具。
 * 引擎所有随机行为都走这里注入的 rng，方便测试复现。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BombCats = Object.assign(root.BombCats || {}, { RNG: factory() });
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** xorshift32：小而快，给定种子可完全复现 */
  function seeded(seed) {
    let s = (seed >>> 0) || 0x9e3779b9;
    const next = function () {
      s ^= s << 13; s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5; s >>>= 0;
      return s / 0x100000000;
    };
    // 从当前状态派生决策流，AI 多做一次选择不会改变下一次洗牌的顺序。
    next.fork = () => {
      const branch = seeded((s ^ 0x517cc1b7) >>> 0);
      // 避免相邻的小整数种子使第一步选择过于接近。
      for (let i = 0; i < 6; i++) branch();
      return branch;
    };
    return next;
  }

  /** Fisher-Yates 原地洗牌 */
  function shuffle(list, rng) {
    const r = rng || Math.random;
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      const t = list[i]; list[i] = list[j]; list[j] = t;
    }
    return list;
  }

  /** [0, n) 整数 */
  function int(rng, n) {
    return Math.floor((rng || Math.random)() * n);
  }

  /** 从数组中随机取一个元素 */
  function pick(list, rng) {
    return list[int(rng, list.length)];
  }

  return { seeded, shuffle, int, pick };
});
