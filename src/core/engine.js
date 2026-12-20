/**
 * 炸弹猫 · 规则引擎
 *
 * 设计原则：
 *  1. 纯逻辑，绝不触碰 DOM，可在 Node 里跑几万局压力测试。
 *  2. 状态变更全部通过 API，对外只暴露只读快照（getState）。
 *  3. 每个动作返回统一结构 { ok, error?, events[] }，
 *     events 供 UI 播动画 / AI 读日志，引擎自身不关心谁在消费。
 *  4. 一切随机来自注入的 rng，种子固定即可复现整局。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./cards.js'), require('./rng.js'));
  } else {
    root.BombCats = Object.assign(root.BombCats || {}, {
      Engine: factory(root.BombCats.CardData, root.BombCats.RNG)
    });
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (CARD_DATA, RNG) {
  'use strict';

  const { CARDS, BASE_COUNTS, PLAYER_LIMITS, startHandSize, bombCount } = CARD_DATA;

  // v2 预留拆除、恢复被中断的抽牌。回放必须使用相同的规则版本。
  const RULES_VERSION = 2;
  let uid = 0;
  /** 每张实体牌都有唯一实例 id，用于动画追踪与「秘密放回」定位 */
  function makeCard(typeId) {
    const def = CARDS[typeId];
    if (!def) throw new Error('未知卡牌: ' + typeId);
    return { uid: ++uid, type: typeId, name: def.name, glyph: def.glyph, kind: def.kind };
  }

  function buildDeck(playerCount, rng) {
    const list = [];
    const push = (typeId, n) => { for (let i = 0; i < n; i++) list.push(makeCard(typeId)); };

    push('defuse', BASE_COUNTS.defuse);
    push('bomb', bombCount(playerCount));
    Object.keys(BASE_COUNTS).forEach(k => { if (k !== 'defuse') push(k, BASE_COUNTS[k]); });

    RNG.shuffle(list, rng);
    return list;
  }

  const clone = o => JSON.parse(JSON.stringify(o));

  function createGame(options) {
    const opt = options || {};
    const playerCount = Math.min(PLAYER_LIMITS.max, Math.max(PLAYER_LIMITS.min, opt.playerCount || 4));
    const rng = opt.rng || Math.random;

    const G = {
      rng,
      aiRng: opt.aiRng || (rng.fork ? rng.fork() : RNG.seeded(RNG.int(rng, 0x100000000))),
      rulesVersion: RULES_VERSION,
      drawTask: null,       // 仅在等玩家放回炸弹时跨动作保留
      turnEndPending: false,
      firstSafe: true,      // 首张保护在洗牌或首次抽牌后失效
      turn: 0,              // 回合计数
      players: [],
      deck: [],             // 牌堆，index 0 为顶
      discard: [],
      current: 0,           // 当前玩家索引
      pendingDraws: 1,      // 本回合还需抽几张
      mustDraw: false,      // 本回合是否必须抽牌（打出跳过/攻击后为 false）
      phase: 'playing',     // playing | over
      winner: null,
      log: [],
      seenTop: [],          // 「预测未来」看到的牌（仅本人可见）
      lastAutoEnd: false,
      turnEnded: false,     // 本次「结束回合」是否已经结算过抽牌
      pendingAction: null   // 已打出、等待否决窗口结算的牌
    };

    // 玩家
    for (let i = 0; i < playerCount; i++) {
      G.players.push({
        id: i,
        name: (opt.names && opt.names[i]) || ('玩家 ' + (i + 1)),
        isAI: !(opt.humanIndex === i) && opt.humanIndex != null,
        hand: [],
        alive: true,
        seen: [],           // 本人知道的连续顶牌，不含尚未看过的牌
        uncertain: false,
        revealed: false
      });
    }
    // 若未指定真人座位，默认 0 号为真人（纯 AI 观战场景由视图自行处理）
    if (opt.humanIndex == null) G.players.forEach(p => { p.isAI = true; });

    G.deck = buildDeck(playerCount, rng);

    // 先从实体牌堆拿走每个座位的一张拆除，余下拆除仍可正常发到手里。
    const bombs = G.deck.filter(c => c.type === 'bomb');
    const reserved = G.deck.filter(c => c.type === 'defuse').slice(0, playerCount);
    G.deck = G.deck.filter(c => c.type !== 'bomb' && !reserved.includes(c));
    RNG.shuffle(G.deck, rng);
    const handSize = startHandSize(playerCount);
    G.players.forEach((p, i) => {
      p.hand.push(reserved[i]);
      while (p.hand.length < handSize) p.hand.push(G.deck.pop());
      RNG.shuffle(p.hand, rng);
    });

    // 发牌完成后再把炸弹洗进牌堆
    G.deck = G.deck.concat(bombs);
    RNG.shuffle(G.deck, rng);

    // 本局炸弹总数：只作为界面上的信息展示，不再单独放一张「明牌」在桌上，
    // 那样容易被误解成场上真的躺着一张炸弹。
    G.bombTotal = bombs.length;

    // 若顶牌是炸弹，与等概率选取的一张非炸弹交换。其余位置仍然对称。
    if (G.deck[0].type === 'bomb') {
      const safe = G.deck.filter(c => c.type !== 'bomb');
      const pos = G.deck.indexOf(RNG.pick(safe, rng));
      [G.deck[0], G.deck[pos]] = [G.deck[pos], G.deck[0]];
    }

    G.current = RNG.int(rng, playerCount);
    pushLog(G, 'system', `${G.players[G.current].name} 先手。牌堆剩余 ${G.deck.length} 张。`);
    return G;
  }

  function pushLog(G, kind, text, extra) {
    const entry = Object.assign({ turn: G.turn, kind, text }, extra || {});
    G.log.push(entry);
    if (G.log.length > 200) G.log.shift();
    return entry;
  }

  function alivePlayers(G) { return G.players.filter(p => p.alive); }
  function player(G, id) { return G.players[id]; }
  function cardById(cardUid) {
    return c => c.uid === cardUid;
  }
  function findInHand(G, pid, cardUid) {
    const p = player(G, pid);
    if (!p || !p.alive) return null;
    const idx = p.hand.findIndex(cardById(cardUid));
    return idx >= 0 ? { player: p, index: idx, card: p.hand[idx] } : null;
  }

  /** 结算抽牌：抽到炸弹则触发拆除/爆炸 */
  function resolveDraw(G, pid, events) {
    const p = player(G, pid);
    if (!G.deck.length) reshuffleDiscard(G, events);
    if (!G.deck.length) {
      // 牌堆与弃牌堆都空了：洗回所有出局玩家的牌（极端情况兜底），仍空则跳过本次抽牌
      events.push({ type: 'deck-empty', player: pid });
      pushLog(G, 'system', '牌堆与弃牌堆都已耗尽，本回合跳过抽牌。');
      return { exploded: false, empty: true };
    }

    const card = G.deck.shift();
    p.hand.push(card);
    events.push({ type: 'draw', player: pid, card: clone(card), fromTop: true });
    // 所有人都知道顶牌已移走，保留预览中余下的已知顺序。
    G.firstSafe = false;
    G.players.forEach(other => {
      if (other.seen.length) other.seen = other.seen.slice(1);
      other.uncertain = false;
    });
    G.seenTop = G.seenTop.slice(1);

    // 只有炸弹才进入拆除/爆炸结算。这张提前返回曾经被误删，
    // 导致抽到任何牌都会被当成炸弹、白白消耗掉一张拆除，玩家随后必被真炸弹炸死。
    if (card.type !== 'bomb') return { exploded: false, card };

    // 炸弹处理：先看手上有没有拆除
    const defuseIdx = p.hand.findIndex(c => c.type === 'defuse');
    if (defuseIdx < 0) {
      // 抽到的炸弹本身进弃牌堆，手牌全部弃掉，玩家出局
      p.hand.pop();                       // 移除刚抽进来的这张炸弹
      p.hand.forEach(c => G.discard.push(c));
      p.hand = [];
      G.discard.push(card);
      p.alive = false;
      p.seen = [];
      events.push({ type: 'explode', player: pid, card: clone(card) });
      pushLog(G, 'boom', `💥 ${p.name} 抽到了炸弹猫，出局！`);
      checkVictory(G, events);
      return { exploded: true, card };
    }

    const defuse = p.hand.splice(defuseIdx, 1)[0];
    G.discard.push(defuse);
    // 炸弹先移出手牌，等待玩家通过 placeBomb 决定放回牌堆的哪个位置
    const bi = p.hand.findIndex(c => c.uid === card.uid);
    if (bi >= 0) p.hand.splice(bi, 1);
    G.pendingBomb = { player: pid, card };
    events.push({ type: 'defuse', player: pid, card: clone(defuse), bomb: clone(card) });
    return { exploded: false, defused: true, needsPlacement: true, card };
  }

  /** 存活人数降到 1 时结束对局 */
  function checkVictory(G, events) {
    if (G.phase === 'over') return true;
    const alive = alivePlayers(G);
    if (alive.length <= 1) {
      finish(G, alive.length ? alive[0].id : G.players[0].id, events);
      return true;
    }
    return false;
  }

  function resetKnowledge(G) {
    G.firstSafe = false;
    G.seenTop = [];
    G.players.forEach(p => { p.seen = []; p.uncertain = false; });
  }

  // 只根据公开的剩余数量和本人的预览给提示。绝不读取未翻开的牌序。
  function nextDrawInfo(G, pid) {
    const p = player(G, pid);
    const unknown = {kind:'unknown', risk:null};
    if (!p || !p.alive || !G.deck.length || G.pendingBomb || G.phase !== 'playing') return unknown;
    if (p.seen.length) return {kind:'known', risk:p.seen[0].type === 'bomb' ? 1 : 0};
    if (G.firstSafe) return {kind:'protected', risk:0};
    if (p.uncertain) return unknown;
    const bombs = Math.max(0, G.bombTotal - G.discard.filter(c => c.type === 'bomb').length);
    return {kind:'estimate', risk: Math.min(1, bombs / G.deck.length)};
  }

  function reshuffleDiscard(G, events) {
    if (!G.discard.length) {
      // 弃牌堆也空：把已出局玩家留下的牌重新投入牌堆（正常流程不会走到，作为兜底）
      return;
    }
    resetKnowledge(G);
    G.deck = RNG.shuffle(G.discard.slice(), G.rng);
    G.discard = [];
    events.push({ type: 'reshuffle', count: G.deck.length });
    pushLog(G, 'system', `牌堆用尽，弃牌堆 ${G.deck.length} 张重新洗入牌堆。`);
  }

  /* ------------------------------------------------------------------ */
  /* 公开 API                                                            */
  /* ------------------------------------------------------------------ */

  /** 打出卡牌：先进入否决窗口，窗口结算后效果才真正生效 */
  function playCard(G, pid, cardUid, target) {
    const events = [];
    if (G.phase !== 'playing') return { ok: false, error: '对局已结束', events };
    if (G.pendingAction) return { ok: false, error: '等待否决结算', events };
    if (G.pendingBomb || G.drawTask) return { ok: false, error: '请先完成抽牌', events };
    if (pid !== G.current) return { ok: false, error: '还没轮到你', events };

    const found = findInHand(G, pid, cardUid);
    if (!found) return { ok: false, error: '手上没有这张牌', events };
    const { card } = found;
    const def = CARDS[card.type];

    // 能不能在「必须抽牌」的节点出牌？除拆除外都可以
    if (card.type === 'defuse') return { ok: false, error: '拆除只能在抽到炸弹时使用', events };
    // 炸弹猫不可主动打出（正常情况下它也不会出现在手牌里，这里兜底防止规则被绕过）
    if (card.type === 'bomb') return { ok: false, error: '炸弹猫不能主动打出', events };
    // 否决只在「有人出牌」之后的回应窗口里使用，不能当普通手牌打
    if (card.type === 'nope') return { ok: false, error: '否决只能在别人出牌后使用', events };

    // 需要目标的牌
    let targetPlayer = null;
    if (def.need === 'player') {
      targetPlayer = player(G, target);
      if (!targetPlayer || !targetPlayer.alive || targetPlayer.id === pid) {
        return { ok: false, error: '必须选择一名还活着的对手', events };
      }
      if (!targetPlayer.hand.length) return { ok: false, error: `${targetPlayer.name} 手上没有牌`, events };
      if (targetPlayer.hand.length < 2) {
        return { ok: false, error: `${targetPlayer.name} 只剩最后一张牌，不能成为目标`, events };
      }
    }

    // 从手牌移除并进弃牌堆（即使随后被否决，打出的牌也不收回）
    found.player.hand.splice(found.index, 1);
    G.discard.push(card);

    events.push({ type: 'play', player: pid, card: clone(card), target: target != null ? target : null });

    // 进入否决窗口：从下家起依次询问手持否决的玩家，直到无人再回应。
    // 没人握有否决时同步结算，保持原本「点完就出结果」的手感。
    G.pendingAction = {
      player: pid,
      card: clone(card),
      target: target != null ? target : null,
      nopes: [],
      queue: nopeQueue(G, pid, pid),
      awaiting: null
    };
    G.pendingAction.awaiting = G.pendingAction.queue.length ? G.pendingAction.queue[0] : null;

    if (G.pendingAction.awaiting == null) {
      const res = finishPendingAction(G, events);
      return Object.assign({ ok: true, events, pending: false }, res);
    }
    return { ok: true, events, pending: true };
  }

  /**
   * 否决窗口的候选顺序：从最后出牌的人下家开始绕一圈，
   * 排除最后出牌的人本人（不能否决自己打出的牌）。
   */
  function nopeQueue(G, fromId, excludeId) {
    const out = [];
    const n = G.players.length;
    for (let step = 1; step <= n; step++) {
      const id = (fromId + step) % n;
      if (id === excludeId) continue;
      const p = G.players[id];
      if (p.alive && p.hand.some(c => c.type === 'nope')) out.push(id);
    }
    return out;
  }

  /** 当前轮到谁回应否决（没有窗口时返回 null） */
  function pendingResponder(G) {
    return G.pendingAction ? G.pendingAction.awaiting : null;
  }

  /** 打出一张否决：窗口重置，其他持否决的玩家重新获得一次回应机会 */
  function respondNope(G, pid, cardUid) {
    const events = [];
    if (G.phase !== 'playing') return { ok: false, error: '对局已结束', events };
    const pa = G.pendingAction;
    if (!pa || pa.awaiting !== pid) return { ok: false, error: '现在不能打出否决', events };
    const found = findInHand(G, pid, cardUid);
    if (!found || found.card.type !== 'nope') return { ok: false, error: '请选择一张否决', events };

    found.player.hand.splice(found.index, 1);
    G.discard.push(found.card);
    pa.nopes.push({ player: pid, card: clone(found.card) });
    events.push({ type: 'nope', player: pid, card: clone(found.card), chain: pa.nopes.length });
    pushLog(G, 'action', `${player(G, pid).name} 打出了「否决」（第 ${pa.nopes.length} 张）。`);

    pa.queue = nopeQueue(G, pid, pid);
    pa.awaiting = pa.queue.length ? pa.queue[0] : null;
    if (pa.awaiting == null) {
      const res = finishPendingAction(G, events);
      return Object.assign({ ok: true, events, pending: false }, res);
    }
    return { ok: true, events, pending: true };
  }

  /** 放过：不否决，轮到下一位候选；无人再回应时结算 */
  function passResponse(G, pid) {
    const events = [];
    const pa = G.pendingAction;
    if (!pa || pa.awaiting !== pid) return { ok: false, error: '现在轮不到你回应', events };
    pa.queue.shift();
    pa.awaiting = pa.queue.length ? pa.queue[0] : null;
    if (pa.awaiting == null) {
      const res = finishPendingAction(G, events);
      return Object.assign({ ok: true, events, pending: false }, res);
    }
    return { ok: true, events, pending: true };
  }

  /** 窗口关闭：否决张数为奇数则原牌无效，偶数则正常生效 */
  function finishPendingAction(G, events) {
    const pa = G.pendingAction;
    if (!pa) return { ok: false, error: '没有待结算的牌', events };
    G.pendingAction = null;

    if (pa.nopes.length % 2 === 1) {
      const last = pa.nopes[pa.nopes.length - 1];
      events.push({
        type: 'cancel', player: pa.player, target: pa.card.type,
        by: last ? last.player : null, chain: pa.nopes.length
      });
      pushLog(G, 'action', `「${pa.card.name}」被 ${last ? player(G, last.player).name : '否决'} 否决，没有生效。`);
      return { events };
    }
    return Object.assign({ events }, applyCardEffect(G, pa, events) || {});
  }

  /** 结算一张已通过否决窗口的牌 */
  function applyCardEffect(G, action, events) {
    const pid = action.player;
    const card = action.card;
    const def = CARDS[card.type];
    const targetPlayer = action.target != null ? player(G, action.target) : null;

    switch (card.type) {
      case 'see': {
        const top = G.deck.slice(0, 3).map(clone);
        player(G, pid).seen = top;
        player(G, pid).uncertain = false;
        G.seenTop = top;
        events.push({ type: 'peek', player: pid, cards: top });
        pushLog(G, 'action', `${player(G, pid).name} 使用了「预测未来」。`, { private: pid });
        break;
      }
      case 'attack': {
        G.mustDraw = false;
        G.pendingDraws = 0;
        // 下家要抽 2 次：延迟到下一位玩家开始时生效
        G.attackQueue = 2;
        events.push({ type: 'attack', player: pid, victim: nextAlive(G, pid) });
        pushLog(G, 'action', `${player(G, pid).name} 打出「攻击」，本回合免抽，下家需抽 2 张。`);
        break;
      }
      case 'skip': {
        G.mustDraw = false;
        G.pendingDraws = 0;
        events.push({ type: 'skip', player: pid });
        pushLog(G, 'action', `${player(G, pid).name} 打出「跳过」，本回合免抽。`);
        break;
      }
      case 'shuffle': {
        RNG.shuffle(G.deck, G.rng);
        resetKnowledge(G);
        events.push({ type: 'shuffle', player: pid, deckSize: G.deck.length });
        pushLog(G, 'action', `${player(G, pid).name} 使用了「洗牌」。`);
        break;
      }
      case 'favor':
      case 'help': {
        const t = targetPlayer;
        if (!t) {
          events.push({ type: 'noop', player: pid, reason: '目标已不存在' });
          break;
        }
        // 规则约束：不能让一名存活玩家被掏空手牌。
        // 空手玩家在抽到炸弹时毫无还手之力，等同直接判死，因此最后一张牌不可被要走。
        const giveIdx = chooseGive(t, card.type, G);
        if (giveIdx < 0) {
          events.push({ type: 'noop', player: pid, reason: '对方没有可给的牌' });
          break;
        }
        if (t.hand.length <= 1) {
          events.push({ type: 'noop', player: pid, reason: '对方只剩最后一张牌，不能交出' });
          pushLog(G, 'action', `「${def.name}」未生效：${t.name} 只剩最后一张牌。`);
          break;
        }
        const given = t.hand.splice(giveIdx, 1)[0];
        player(G, pid).hand.push(given);
        events.push({
          type: 'transfer', from: t.id, to: pid, card: clone(given),
          secret: t.isAI === false ? false : true
        });
        pushLog(G, 'action', `${player(G, pid).name} 对 ${t.name} 使用了「${def.name}」，系统代选并转移了 1 张牌。`);
        break;
      }
      case 'draw2': {
        pushLog(G, 'action', player(G, pid).name + ' 使用了「摸两张」，立即抽两张。');
        return startDraws(G, pid, 'draw2', 2, events);
      }
      case 'nothing': {
        pushLog(G, 'action', `${player(G, pid).name} 打出了一张「无效果」。`);
        break;
      }
      default:
        break;
    }
    return {};
  }

  /**
   * 帮忙和求饶都由系统代选，优先保留拆除和否决。
   */
  function chooseGive(target, cardType, G) {
    if (!target.hand.length) return -1;
    // 优先交出最不关键的牌；若只剩炸弹则必须交出
    const score = c => {
      if (c.type === 'bomb') return 100;   // 最不想给
      if (c.type === 'defuse') return 90;
      if (c.type === 'nope') return 60;
      return 20;
    };
    let best = -1, bestScore = Infinity;
    target.hand.forEach((c, i) => {
      const s = score(c) + (G.rng() * 8);
      if (s < bestScore) { bestScore = s; best = i; }
    });
    return best;
  }

  /** 拆除后把炸弹秘密放回牌堆：position 0 = 顶 */
  function placeBomb(G, pid, position) {
    const events = [];
    if (!G.pendingBomb) {
      return { ok: false, error: '当前没有待放回的炸弹', events };
    }
    if (G.pendingBomb.player !== pid) {
      return { ok: false, error: '只能由放回炸弹的玩家本人操作', events };
    }
    const pos = Math.max(0, Math.min(G.deck.length, position | 0));
    const bomb = G.pendingBomb.card;
    G.deck.splice(pos, 0, bomb);
    events.push({ type: 'place-bomb', player: pid, position: pos, deckSize: G.deck.length });
    pushLog(G, 'system', `${player(G, pid).name} 把炸弹猫秘密放回了牌堆。`);
    G.pendingBomb = null;
    G.firstSafe = false;
    G.seenTop = [];
    G.players.forEach(p => {
      if (p.id === pid) {
        if (pos <= p.seen.length) p.seen.splice(pos, 0, clone(bomb));
        p.uncertain = false;
      } else {
        p.seen = [];
        p.uncertain = true;
      }
    });
    return { ok: true, events };
  }

  /** 结束回合：结算必须抽的牌，并推进到下一位玩家 */
  function endTurn(G, pid) {
    const events = [];
    if (G.phase !== 'playing') return { ok: false, error: '对局已结束', events };
    if (G.pendingAction) return { ok: false, error: '等待否决结算', events };
    if (G.pendingBomb) {
      return G.pendingBomb.player === pid
        ? { ok: false, error: '请先把炸弹放回牌堆', events }
        : { ok: false, error: '等待对方把炸弹放回牌堆', events };
    }
    if (pid !== G.current) return { ok: false, error: '还没轮到你', events };

    if (G.drawTask) return { ok: false, error: '请先完成上次抽牌', events };
    return startDraws(G, pid, 'end', G.pendingDraws, events);
  }

  // 每张抽牌只计一次。回合结束和卡牌效果共享一个可暂停的结算过程，
  // 但只有结束回合才消耗 pendingDraws，摸两张后仍允许继续出牌。
  function startDraws(G, pid, source, count, events) {
    G.drawTask = { player: pid, source, remaining: count, cards: [] };
    return continueDraws(G, events);
  }

  function continueDraws(G, events) {
    const task = G.drawTask;
    const pid = task.player;
    const ending = task.source === 'end';
    let exploded = false;
    G.turnEndPending = false;
    while (task.remaining > 0) {
      task.remaining--;
      if (ending) G.pendingDraws = task.remaining;
      const r = resolveDraw(G, pid, events);
      if (r.exploded) { exploded = true; break; }
      if (r.empty) break;
      if (r.needsPlacement) {
        G.turnEndPending = true; // 与既有单机和服务端交接接口兼容
        return { ok: true, events, needsPlacement: true, turnPaused: true };
      }
      if (!ending) task.cards.push(clone(r.card));
    }

    G.drawTask = null;
    if (G.phase !== 'over' && !checkVictory(G, events)) {
      if (exploded || ending) advanceTurn(G, events, exploded);
      else events.push({ type: 'draw2', player: pid, cards: task.cards });
    }
    return { ok: true, events, exploded };
  }

  function resumeAfterPlacement(G, pid) {
    const events = [];
    if (G.pendingBomb || !G.turnEndPending || !G.drawTask ||
        G.current !== pid || G.drawTask.player !== pid || G.phase !== 'playing') {
      return { ok: false, error: '当前无法继续抽牌', events };
    }
    return continueDraws(G, events);
  }

  function advanceTurn(G, events, fromDead) {
    if (G.pendingBomb) return;   // 有炸弹待放回时禁止推进回合
    G.turn++;
    const next = nextAlive(G, G.current);
    if (next == null) return;
    G.current = next;
    const victim = player(G, next);
    if (G.attackQueue && !fromDead) {
      // 攻击只对「正常结束回合」后的下家生效；出局者造成的推进不继承攻击
      G.pendingDraws = G.attackQueue;
      G.attackQueue = 0;
      pushLog(G, 'system', `⚔️ ${victim.name} 被攻击，本回合要抽 ${G.pendingDraws} 次。`);
    } else {
      G.attackQueue = 0;
      G.pendingDraws = 1;
    }
    G.mustDraw = true;
    G.turnEnded = false;
    events.push({ type: 'turn', player: next, pendingDraws: G.pendingDraws });
    pushLog(G, 'turn', `—— 轮到 ${victim.name}（需抽 ${G.pendingDraws} 张）——`);
  }

  function nextAlive(G, fromId) {
    for (let step = 1; step <= G.players.length; step++) {
      const idx = (fromId + step) % G.players.length;
      if (G.players[idx].alive) return idx;
    }
    return null;
  }

  function finish(G, winnerId, events) {
    G.phase = 'over';
    G.winner = winnerId;
    events.push({ type: 'gameover', winner: winnerId });
    pushLog(G, 'system', `🏆 ${player(G, winnerId).name} 成为最后的赢家！`);
  }

  /** 合法动作枚举，AI 与 UI 提示共用 */
  function legalMoves(G, pid) {
    const moves = { playable: [], needTarget: [], canEnd: false };
    if (G.phase !== 'playing' || pid !== G.current) return moves;
    if (G.pendingAction) return moves;
    if (G.pendingBomb || G.drawTask) return moves;

    const me = player(G, pid);
    // 目标必须至少有 2 张手牌：只剩 1 张时不能交出，否则会让对手空手等死
    const opponents = G.players.filter(p => p.alive && p.id !== pid && p.hand.length >= 2);
    const seen = new Set();
    me.hand.forEach(c => {
      // 拆除与炸弹都不能主动打出：拆除只在抽到炸弹时用，炸弹根本不入牌局；
      // 否决只能用于回应别人打出的牌，不走普通出牌流程
      if (c.type === 'defuse' || c.type === 'bomb' || c.type === 'nope') return;
      if (seen.has(c.type)) return;
      seen.add(c.type);
      const def = CARDS[c.type];
      if (def.need === 'player') {
        if (opponents.length) moves.needTarget.push({ type: c.type, cardUid: c.uid, targets: opponents.map(p => p.id) });
      } else {
        moves.playable.push({ type: c.type, cardUid: c.uid });
      }
    });
    moves.canEnd = !G.pendingBomb;
    return moves;
  }

  /** 只读快照，供 UI 渲染；隐藏他人手牌细节 */
  function getState(G) {
    const viewer = G.players.find(p => !p.isAI);
    return {
      rulesVersion: RULES_VERSION,
      nextDraw: viewer ? nextDrawInfo(G, viewer.id) : null,
      turn: G.turn,
      phase: G.phase,
      winner: G.winner,
      current: G.current,
      pendingDraws: G.pendingDraws,
      deckSize: G.deck.length,
      discardSize: G.discard.length,
      discardTop: G.discard.length ? clone(G.discard[G.discard.length - 1]) : null,
      bombTotal: G.bombTotal || 0,
      pendingBomb: G.pendingBomb ? {
        player: G.pendingBomb.player,
        remaining: G.drawTask ? G.drawTask.remaining : 0,
        source: G.drawTask ? G.drawTask.source : 'end'
      } : null,
      // 公开信息：谁打了什么、已经打出几张否决。不暴露「下一个该谁回应」，
      // 否则等于告诉所有人谁手里攥着否决。
      pendingAction: G.pendingAction ? {
        player: G.pendingAction.player,
        card: clone(G.pendingAction.card),
        target: G.pendingAction.target,
        nopes: G.pendingAction.nopes.map(n => ({ player: n.player, card: clone(n.card) }))
      } : null,
      seenTop: viewer ? viewer.seen.map(clone) : [],
      log: G.log.slice(-40),
      players: G.players.map(p => ({
        id: p.id, name: p.name, isAI: p.isAI, alive: p.alive,
        handSize: p.hand.length,
        hand: p.isAI === false || p.revealHand ? p.hand.map(clone) : null
      }))
    };
  }

  /** 完整状态（含所有手牌），仅供测试与存档 */
  function dump(G) {
    return {
      turn: G.turn, phase: G.phase, winner: G.winner, current: G.current,
      pendingDraws: G.pendingDraws, deckSize: G.deck.length, discardSize: G.discard.length,
      pendingAction: G.pendingAction ? { player: G.pendingAction.player, card: G.pendingAction.card.type, nopes: G.pendingAction.nopes.length } : null,
      players: G.players.map(p => ({ id: p.id, name: p.name, alive: p.alive, hand: p.hand.map(c => c.type) })),
      deck: G.deck.map(c => c.type)
    };
  }

  return {
    RULES_VERSION, createGame, playCard, endTurn, placeBomb, resumeAfterPlacement,
    respondNope, passResponse, pendingResponder,
    legalMoves, getState, nextDrawInfo, dump,
    _internal: { buildDeck, nextAlive, resolveDraw, makeCard, applyCardEffect }
  };
});
