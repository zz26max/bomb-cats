/** 牌桌的键盘导航和逐张手牌视图。所有出牌仍走主控的同一组动作。 */
(function (root) {
  'use strict';
  const { CARDS, View } = root.BombCats;
  const $ = id => document.getElementById(id);
  const book = $('handBook');
  const list = $('handList');
  const $all = selector => Array.from(document.querySelectorAll(selector));
  const cards = () => $all('#hand > .card:not(.leaving)');
  const focus = el => { if (el) el.focus({ preventScroll: true }); };
  let previousAction = '';
  let lastUid = null;
  let keyboard = false;
  let handlers;
  let current = null;
  let lastList = '';

  function setRoving(card) {
    if (!card) return;
    $('hand').dataset.focusUid = card.dataset.uid;
    cards().forEach(el => { el.tabIndex = el === card ? 0 : -1; });
  }

  function moveWithKeys(ev, all, rove) {
    let i = all.indexOf(ev.target);
    if (i < 0) return;
    if (ev.key === 'Home') i = 0;
    else if (ev.key === 'End') i = all.length - 1;
    else if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') i++;
    else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') i--;
    else return;
    ev.preventDefault();
    const el = all[(i + all.length) % all.length];
    if (rove) setRoving(el);
    focus(el);
  }

  function renderBook() {
    if (!current || !book.open) return;
    const { hand, playable } = current;
    const key = hand.map(c => c.uid + ':' + c.type + ':' + +playable.has(c.uid)).join();
    if (key === lastList && list.children.length) return;
    lastList = key;
    const uid = document.activeElement.dataset.uid;
    const at = list.scrollTop;
    const count = {}, seen = {};
    hand.forEach(c => { count[c.type] = (count[c.type] || 0) + 1; });
    $('handTitle').textContent = '我的手牌 · ' + hand.length + ' 张';
    list.replaceChildren();
    for (const c of hand) {
      const card = CARDS[c.type];
      seen[c.type] = (seen[c.type] || 0) + 1;
      const n = seen[c.type];
      const row = document.createElement('div');
      row.setAttribute('role', 'listitem');
      const img = document.createElement('img');
      img.src = View.artOf(c.type, 'icon');
      img.alt = '';
      const copy = document.createElement('div');
      const name = document.createElement('strong');
      name.textContent = card.name;
      if (count[c.type] > 1) {
        const marker = document.createElement('small');
        marker.textContent = n + '/' + count[c.type];
        name.appendChild(marker);
      }
      const desc = document.createElement('p');
      desc.textContent = card.text;
      copy.append(name, desc);
      const play = document.createElement('button');
      play.dataset.uid = c.uid;
      play.disabled = !playable.has(c.uid);
      play.textContent = play.disabled ?
        (card.id === 'defuse' ? '自动' : card.id === 'nope' ? '回应' : '等待') :
        (card.need === 'player' ? '选目标' : '出牌');
      play.setAttribute('aria-label', play.textContent + '，' + card.name + '，第 ' + n + ' 张');
      play.addEventListener('click', () => {
        // 列表可能跨越一次房间快照，提交前再核对实体牌。
        if (!current || !current.playable.has(c.uid)) return;
        book.close();
        handlers.bookPlay(c.uid);
      });
      row.append(img, copy, play);
      list.appendChild(row);
      if (uid === String(c.uid) && !play.disabled) focus(play);
    }
    list.scrollTop = at;
  }

  function trapTab(ev, container) {
    if (ev.key !== 'Tab') return;
    const targets = Array.from(container.querySelectorAll('button:not(:disabled),input:not(:disabled),summary,[tabindex="0"]'))
      .filter(n => n.getClientRects().length && !n.closest('[inert]') && n.checkVisibility?.() !== false);
    if (!targets.length) { ev.preventDefault(); return; }
    const i = targets.indexOf(document.activeElement);
    if (i < 0 || (ev.shiftKey ? i === 0 : i === targets.length - 1)) {
      ev.preventDefault();
      focus(targets[ev.shiftKey ? targets.length - 1 : 0]);
    }
  }

  function keydown(ev) {
    if (ev.isComposing || ev.defaultPrevented || ev.altKey || ev.metaKey || ev.ctrlKey) return;
    keyboard = true;
    const target = ev.target instanceof Element ? ev.target : document.activeElement;
    if (document.querySelector('dialog[open]')) return;
    const activate = ev.key === 'Enter' || ev.key === ' ';
    const modal = document.querySelector('.modal-mask.show');
    if (ev.repeat && activate && !target.matches('input,textarea')) { ev.preventDefault(); return; }
    if (modal) {
      trapTab(ev, modal);
      if (ev.target === modal && activate && !$('btnStart').hidden && !$('btnStart').disabled) {
        ev.preventDefault();
        $('btnStart').click();
      }
      return;
    }
    if (handlers.drawerOpen()) {
      trapTab(ev, $('logPanel'));
      if (ev.key === 'Escape') { ev.preventDefault(); handlers.closeLog(); }
      return;
    }
    if (target.matches('input,textarea,select,[contenteditable="true"]')) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      if ($('peekPanel').classList.contains('show')) { View.closePeek(); return; }
      if (handlers.aiming()) {
        const card = document.querySelector('#hand .selected');
        handlers.cancel();
        setRoving(card);
        focus(card);
      } else if (!$('logPanel').classList.contains('hidden')) handlers.closeLog();
      else handlers.cancel();
      return;
    }
    if (target.closest('#hand')) moveWithKeys(ev, cards(), true);
    if (target.matches('.opponent.targetable')) moveWithKeys(ev, $all('.opponent.targetable'));
    if (target.matches('.pb-slot')) moveWithKeys(ev, $all('.pb-slot:not(:disabled)'));
    if (!activate) return;
    if (target.matches('#peekPanel,.opponent.targetable,#pileStack')) {
      ev.preventDefault();
      if (target.getAttribute('aria-disabled') !== 'true') target.click();
      return;
    }
    if (target.matches('#hand .card')) {
      ev.preventDefault();
      if (target.classList.contains('playable')) {
        lastUid = +target.dataset.uid;
        handlers.play(lastUid);
      } else View.floater('这张牌现在不能出', 'var(--gold-3)', {info: true});
      return;
    }
    if (target.closest('button,a,summary,[role="button"]')) return;
    if (!$('btnEnd').disabled && !$('btnEnd').hidden) {
      ev.preventDefault();
      handlers.end();
    }
  }

  function sync(state, myId, playable, online, fast) {
    const me = state.players[myId];
    if (!me) return;
    const watching = state.phase === 'playing' && !me.alive;
    const placing = $('placeBar').classList.contains('show');
    const veto = $('nopeBar').classList.contains('show');
    const action = placing ? 'place' : veto ? 'nope' : handlers.aiming() ? 'target' : '';
    const changed = previousAction !== action;
    previousAction = action;
    current = { hand: me.hand || [], playable };
    $('btnHand').hidden = watching || !current.hand.length;
    $('btnHand').setAttribute('aria-label', '展开手牌，共 ' + current.hand.length + ' 张');
    $('btnHand').disabled = veto || placing;
    $('btnWatch').hidden = !watching || online;
    $('btnWatch').setAttribute('aria-pressed', String(!!fast));
    $('btnWatch').textContent = fast ? '恢复原速' : '加速观战';
    $('btnWatchRestart').hidden = !watching || online;
    $('btnEnd').hidden = watching;
    $('btnHint').hidden = watching;
    $('nopeBar').inert = !veto;
    $('inspect').inert = !$('inspect').classList.contains('show');
    $('placeBar').inert = !placing;
    $('hand').inert = placing || veto || watching;
    document.querySelector('.actions').inert = placing;
    if (book.open && (veto || placing || watching || !current.hand.length)) book.close();
    if (book.open) renderBook();
    if (book.open || document.querySelector('.modal-mask.show')) return;
    if (changed && (veto || placing)) {
      if (handlers.drawerOpen()) handlers.closeLog();
      View.closePeek();
      focus(veto ? $('btnNopePass') : document.querySelector('.pb-slot:not(:disabled)'));
    } else if (keyboard && changed && action === 'target') {
      focus(document.querySelector('.opponent.targetable'));
    } else if (keyboard && !action && document.activeElement === document.body &&
      (lastUid !== null || changed) && me.alive && state.current === myId) {
      focus(document.querySelector('#hand .card[tabindex="0"]') || $('btnEnd'));
      lastUid = null;
    }
  }

  function bind(callbacks) {
    handlers = callbacks;
    list.tabIndex = 0;
    $('btnHand').addEventListener('click', () => {
      if (!current || !current.hand.length) return;
      if (handlers.aiming()) handlers.cancel();
      book.showModal();
      renderBook();
      list.scrollTop = 0;
    });
    book.querySelector('.close-book').addEventListener('click', () => book.close());
    book.addEventListener('click', ev => { if (ev.target === book) book.close(); });
    $('btnWatch').addEventListener('click', handlers.speed);
    $('btnWatchRestart').addEventListener('click', handlers.restart);
    document.addEventListener('pointerdown', () => { keyboard = false; }, true);
    document.addEventListener('keydown', keydown);
  }

  function reset() {
    previousAction = '';
    lastUid = null;
    lastList = '';
    current = null;
    if (book.open) book.close();
    View.closePeek();
  }

  root.BombCats.TableControls = { bind, sync, reset };
})(window);
