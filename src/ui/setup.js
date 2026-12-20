/**
 * 开局盒。所有模式、可用动作和房间反馈共用一处渲染。
 * 不连接网络，也不改对局，只有用户明确操作时才调用传入的方法。
 */
(function (root) {
  'use strict';
  const $ = id => document.getElementById(id);
  const DIFFICULTY = {
    easy: '喜欢冒险，有时会留着跳过直接抽牌。',
    normal: '懂得看牌和躲避，也会有判断失误的时候。',
    hard: '会记住看过的牌，寻找合适的攻击和否决时机。'
  };
  const nicknames = ['你', 'AI 阿猫', 'AI 二狗', 'AI 三花', 'AI 四喜'];
  const rooms = document.documentElement.dataset.rooms === 'enabled' &&
    /^https?:$/.test(location.protocol) && !!location.host && !!root.WebSocket;

  function pressed(id, value) {
    const group = $(id);
    group.dataset.value = value;
    group.querySelectorAll('button').forEach(b => {
      const on = b.dataset.v === value;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  function names(n) {
    const wrap = $('names');
    wrap.querySelectorAll('input').forEach((el, i) => { nicknames[i] = el.value; });
    wrap.replaceChildren();
    for (let i = 0; i < n; i++) {
      const row = document.createElement('label');
      row.className = 'name-row';
      const avatar = document.createElement('img');
      avatar.src = root.BombCats.View.catArt(i, true);
      avatar.alt = '';
      const inp = document.createElement('input');
      inp.id = 'name' + i;
      inp.type = 'text';
      inp.autocomplete = 'off';
      inp.maxLength = 10;
      inp.value = nicknames[i];
      inp.placeholder = i === 0 ? '你' : 'AI ' + i;
      inp.setAttribute('aria-label', i === 0 ? '你的昵称' : 'AI ' + i + ' 的昵称');
      const tag = document.createElement('span');
      tag.textContent = i === 0 ? '本人' : 'AI ' + i;
      row.append(avatar, inp, tag);
      wrap.appendChild(row);
    }
  }

  function updateOptions() {
    const count = $('setupPlayers').dataset.value;
    const diff = $('setupDiff').dataset.value;
    $('setupSummary').textContent = count + ' 人 · ' + $('setupDiff').querySelector('.on').textContent;
    $('diffHint').textContent = DIFFICULTY[diff];
  }

  function hint(text, error) {
    $('netHint').hidden = !text;
    $('netHint').classList.toggle('error', !!error);
    $('netHint').textContent = text || '';
  }

  function lobbyRoster(lobby, seat) {
    $('lobbyCode').textContent = lobby.code;
    const wrap = $('lobbyPlayers');
    wrap.replaceChildren();
    lobby.players.forEach(p => {
      const chip = document.createElement('span');
      chip.className = 'lobby-chip' + (p.connected ? '' : ' off');
      const nm = document.createElement('b');
      nm.textContent = p.name;
      chip.appendChild(nm);
      const tag = document.createElement('small');
      tag.textContent = [p.seat === lobby.host && '房主', seat === p.seat && '你', !p.connected && '掉线'].filter(Boolean).join(' · ');
      if (tag.textContent) chip.appendChild(tag);
      wrap.appendChild(chip);
    });
  }

  function mode(local, online, error) {
    const lobby = online && online.lobby;
    const host = lobby && online.host;
    const connecting = !!online && !lobby;
    const canPlay = !!(host && lobby.players.length > 1 && !online.reconnecting &&
      !online.starting && lobby.players.every(p => p.connected));
    pressed('setupMode', local ? 'local' : 'online');
    $('offlineFields').hidden = !local;
    $('netPanel').hidden = local || !!lobby;
    $('lobbyPanel').hidden = local || !lobby;
    $('netFields').hidden = !rooms;
    $('noRooms').hidden = !!rooms;
    $('btnBackSolo').hidden = local;
    $('btnBackSolo').textContent = lobby ? '离开房间' : connecting ? '取消连接' : '返回单机';
    $('btnStart').hidden = !local && !host;
    $('btnStart').disabled = !local && !canPlay;
    $('btnStart').textContent = local || !lobby ? '开始对局' :
      online.starting ? '正在开局…' : '开始对局 · ' + lobby.players.length + ' 人';
    $('modalSetup').dataset.mode = local ? 'solo' : lobby ? 'lobby' : 'online';
    for (const id of ['btnCreateRoom','btnJoinRoom','netName','netCode']) $(id).disabled = connecting || !rooms;
    if (lobby) lobbyRoster(lobby, online.seat);
    let status = '';
    if (!local && rooms) {
      if (connecting) status = '正在连接房间…';
      else if (online && online.reconnecting) status = '连接中断，正在尝试重连…';
      else if (!lobby) status = '创建房间后，把 4 位房间码发给朋友。';
      else if (lobby.players.some(p => !p.connected)) status = '有玩家掉线，等大家回来再开始。';
      else if (!host) status = '已加入房间，等待房主开始。';
      else if (lobby.players.length < 2) status = '把房间码发给朋友。至少 2 人就能开始。';
      else status = '已到 ' + lobby.players.length + ' 人，最多可坐 5 人。';
    }
    hint(error || status, !!error);
  }

  function showGuide() {
    const list = $('ruleCards');
    if (!list.children.length) {
      for (const card of Object.values(root.BombCats.CARDS)) {
        const row = document.createElement('div');
        const title = document.createElement('dt');
        const body = document.createElement('dd');
        const image = document.createElement('img');
        image.src = root.BombCats.View.artOf(card.id, 'icon');
        image.alt = '';
        title.append(image, card.name);
        body.textContent = card.text;
        row.append(title, body);
        list.appendChild(row);
      }
    }
    $('gameGuide').showModal();
    $('gameGuide').querySelector('.book-body').scrollTop = 0;
  }

  // 在线离开会结束其他人的牌局，触发前明确说明。局内不会暂停联机时限。
  function exitButton(online) {
    const btn = $('btnRestart');
    const label = online ? '离开房间' : '重开一局';
    btn.querySelector('span').textContent = online ? '离开' : '重开';
    btn.classList.toggle('room', online);
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }
  function askExit(online, lobby) {
    const dialog = $('exitGame');
    if (dialog.open) return;
    $('exitTitle').textContent = online ? '离开房间？' : '重新开一局？';
    $('exitNote').textContent = lobby ? '离开会解散房间，其他玩家也会返回大厅。' :
      online ? '这会结束所有人的对局并解散房间。考虑期间，联机计时仍会继续。' :
      '确定后将返回开局设置。本局的手牌和进度不会保留。';
    $('btnStay').textContent = online ? '留在房间' : '继续玩';
    $('btnExit').textContent = online ? '离开并解散' : '结束本局';
    dialog.showModal();
  }
  function closeExit() {
    if ($('exitGame').open) $('exitGame').close();
  }

  function bind(handlers) {
    $('btnStay').addEventListener('click', closeExit);
    $('btnExit').addEventListener('click', () => {
      if (!$('exitGame').open) return;
      closeExit();
      handlers.exit();
    });

    ['setupDiff','setupPlayers','setupMode'].forEach(id => {
      const el = $(id);
      pressed(id, el.dataset.value);
      el.addEventListener('click', ev => {
        const b = ev.target.closest('button');
        if (!b || b.dataset.v === el.dataset.value) return;
        const value = b.dataset.v;
        if (id === 'setupMode') { handlers.change(value); return; }
        pressed(id, value);
        if (id === 'setupDiff') handlers.difficulty(value);
        else names(Number(value));
        updateOptions();
      });
    });
    names(4);
    updateOptions();
    $('customGame').addEventListener('toggle', () => {
      if ($('customGame').open) $('customGame').scrollIntoView({block: 'start'});
      else $('boxScroll').scrollTop = 0;
    });
    $('btnRules').addEventListener('click', showGuide);
    const guide = $('gameGuide');
    guide.querySelector('.close-book').addEventListener('click', () => guide.close());
    guide.addEventListener('click', ev => { if (ev.target === guide) guide.close(); });
    $('btnBackSolo').addEventListener('click', () => {
      handlers.change('local');
      $('btnStart').focus();
    });
    const name = () => $('netName').value.trim().slice(0, 10) || '玩家';
    $('btnCreateRoom').addEventListener('click', () => handlers.connect({ t: 'create', name: name() }));
    $('btnJoinRoom').addEventListener('click', () => {
      const code = $('netCode').value.trim().toUpperCase();
      if (code.length !== 4) {
        hint('请输入 4 位房间码。', true);
        $('netCode').focus();
        return;
      }
      handlers.connect({ t: 'join', name: name(), code });
    });
    $('netCode').addEventListener('keydown', ev => {
      if (!ev.isComposing && ev.key === 'Enter' && !ev.repeat) {
        ev.preventDefault();
        $('btnJoinRoom').click();
      }
    });
    $('btnCopyCode').addEventListener('click', async () => {
      const code = $('lobbyCode').textContent;
      try {
        await navigator.clipboard.writeText(code);
        if (!$('lobbyPanel').hidden) hint('房间码已复制。');
      } catch (e) {
        const range = document.createRange();
        range.selectNodeContents($('lobbyCode'));
        root.getSelection().removeAllRanges();
        root.getSelection().addRange(range);
        hint('请手动复制房间码 ' + code + '。');
      }
    });
    $('btnStart').addEventListener('click', handlers.start);
  }

  root.BombCats.Setup = { bind, rooms, mode, hint, showGuide, askExit, closeExit, exitButton };
})(window);
