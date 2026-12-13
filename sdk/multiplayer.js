import { monitorConnection } from './connection-quality.js';
import { connectMatch } from '@mauri-labs/multiplayer-sdk/match';
// Portable browser API. A host may replace either adapter independently.
export function createSocial({ parentOrigin, timeout = 120000 } = {}) {
  let adapter,
    serial = 0;
  const pending = new Map();
  function receive(e) {
    const m = e.data;
    if (
      e.source !== window.parent ||
      e.origin !== parentOrigin ||
      m?.type !== 'dg:social-result' ||
      m.version !== 1
    )
      return;
    const done = pending.get(m.id);
    if (done) done(m);
  }
  function invoke(action, payload = {}) {
    if (adapter) return Promise.resolve().then(() => adapter(action, payload));
    if (!parentOrigin || window.parent === window)
      return action === 'capabilities'
        ? Promise.resolve([])
        : Promise.reject(Error('Unsupported social action'));
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID() + '-' + ++serial;
      const timer = setTimeout(
        () => finish({ error: 'Host did not respond' }),
        action === 'capabilities' ? 2000 : timeout,
      );
      function finish(m) {
        clearTimeout(timer);
        pending.delete(id);
        if (!pending.size) window.removeEventListener('message', receive);
        if (m.error) reject(Error(String(m.error)));
        else resolve(m.result);
      }
      pending.set(id, finish);
      window.addEventListener('message', receive);
      window.parent.postMessage(
        { type: 'dg:social', version: 1, id, action, payload },
        parentOrigin,
      );
    });
  }
  const api = {
    invoke,
    registerSocial(fn) {
      adapter = fn;
    },
    capabilities: () => invoke('capabilities'),
    dispose() {
      for (const done of pending.values()) done({ error: 'Disposed' });
    },
  };
  for (const action of [
    'inviteFriend',
    'openProfile',
    'addFriend',
    'openChat',
    'shareGame',
  ])
    api[action] = (payload) =>
      invoke(
        action,
        typeof payload === 'string' ? { playerId: payload } : payload,
      );
  return api;
}

export function createMultiplayer({
  game,
  origin,
  inviteBase,
  social,
  maxSeats = 2,
  firstSeatLabels,
  latencyProfile,
  bots = false,
  spectators = false,
  request,
  pollMs = 900,
  fetchImpl = globalThis.fetch,
}) {
  if (!Number.isInteger(maxSeats) || maxSeats < 2 || maxSeats > 8)
    throw new RangeError('maxSeats must be an integer from 2 to 8');
  if (firstSeatLabels != null && (!Array.isArray(firstSeatLabels) ||
      firstSeatLabels.length !== 2 || maxSeats !== 2 ||
      firstSeatLabels.some(label => typeof label !== 'string' || !label.trim())))
    throw new RangeError('firstSeatLabels requires two labels for a duel');
  function preference(firstSeat) {
    if (firstSeat == null) return {};
    if (!firstSeatLabels || (firstSeat !== 0 && firstSeat !== 1))
      throw new RangeError('Invalid first seat');
    return { firstSeat };
  }
  function size(seats = 2) {
    if (!Number.isInteger(seats) || seats < 2 || seats > maxSeats)
      throw new RangeError('Invalid room size');
    return maxSeats > 2 ? { seats } : {};
  }
  let room,
    generation = 0,
    dialog,
    rejectDialog;
  const key = 'dg:lobby:' + origin + ':' + game;
  const persist = (value) => {
    room = value;
    try {
      if (value) sessionStorage.setItem(key, JSON.stringify(value));
      else sessionStorage.removeItem(key);
    } catch {}
  };
  try {
    room = JSON.parse(sessionStorage.getItem(key));
  } catch {}
  async function post(action, data = {}) {
    const body = { game, action, ...data };
    if (request) return request(body);
    if (!origin) throw Error('Lobby origin is not configured');
    const r = await fetchImpl(new URL('/lobby', origin), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
    if (!r.ok) throw Error('Lobby HTTP ' + r.status);
    return r.json();
  }
  async function run(action, fields, onWait) {
    const n = ++generation;
    for (;;) {
      const r = await post(action, fields);
      if (n !== generation) {
        if (r.status === 'waiting' && !room)
          void post('cancel', { code: r.code, member: r.member }).catch(
            () => {},
          );
        throw new DOMException('Cancelled', 'AbortError');
      }
      if (r.status === 'cancelled') {
        persist(undefined);
        throw Error('Room closed');
      }
      if (!r.code || !r.member) throw Error('Invalid lobby response');
      persist({
        code: r.code,
        member: r.member,
        ...(action === 'watch' ? { watch: true } : {}),
      });
      if (r.status === 'matched' && r.context) return r.context;
      if (r.status !== 'waiting') throw Error('Unexpected lobby status');
      onWait?.(r.code);
      await new Promise((resolve) => setTimeout(resolve, pollMs));
      if (n !== generation) throw new DOMException('Cancelled', 'AbortError');
      action = 'poll';
      fields = room;
    }
  }
  function inviteURL() {
    if (!room) throw Error('No room');
    const url = new URL(inviteBase || location.href);
    url.hash = '';
    url.search = '';
    url.searchParams.set('room', room.code);
    return url.href;
  }
  async function shareInvite() {
    const url = inviteURL();
    if (navigator.share) return navigator.share({ url });
    await navigator.clipboard.writeText(url);
  }
  let stopMonitor;
  function close() {
    stopMonitor?.();
    stopMonitor = undefined;
    dialog?.close();
    dialog?.remove();
    dialog = undefined;
    rejectDialog = undefined;
  }
  async function cancel() {
    ++generation;
    const old = room;
    persist(undefined);
    if (old && !old.watch) await post('cancel', old);
  }
  function dispose() {
    ++generation;
    rejectDialog?.(new DOMException('Disposed', 'AbortError'));
    close();
  }
  let previousLocal;
  function openLobby({ code, localBot, rematch = false, title = 'Сетевая игра' } = {}) {
    dispose();
    return new Promise((resolve, reject) => {
      rejectDialog = reject;
      const d = document.createElement('dialog');
      dialog = d;
      d.setAttribute('aria-label', title);
      d.style.cssText =
        'box-sizing:border-box;width:min(370px,94vw);max-height:90dvh;overflow:auto;margin:auto;padding:24px;border:1px solid #75938a;border-radius:20px;background:#142922;color:#fff;font:16px/1.45 system-ui;text-align:center;color-scheme:dark';
      const add = (tag, text) => {
        const el = document.createElement(tag);
        el.textContent = text;
        d.append(el);
        return el;
      };
      add('h2', title).style.margin = '0 0 12px';
      const useLocal = localBot && new URLSearchParams(location.search).get('arena') !== 'server';
      if (origin && latencyProfile) stopMonitor = monitorConnection(d, origin, latencyProfile, bots && useLocal);
      const status = add('p', 'Выберите соперника или войдите по коду');
      status.setAttribute('role', 'status');
      function control(el) {
        el.style.cssText =
          'box-sizing:border-box;width:100%;min-height:46px;margin:5px 0;padding:10px;border:1px solid #819d91;border-radius:10px;background:#223d34;color:white;font:inherit;cursor:pointer';
        return el;
      }
      function button(label, fn) {
        const b = control(add('button', label));
        b.onclick = () =>
          Promise.resolve()
            .then(fn)
            .catch((error) => {
              if (dialog === d) status.textContent = error.message;
            });
        return b;
      }
      const label = add('label', 'Число игроков для поиска и новой комнаты');
      const seats = control(document.createElement('select'));
      seats.setAttribute('aria-label', 'Число игроков');
      for (let count = 2; count <= maxSeats; count++)
        seats.add(new Option(String(count), String(count)));
      label.append(seats);
      const sideLabel = add('label', 'Ваша сторона');
      const side = control(document.createElement('select'));
      side.setAttribute('aria-label', 'Ваша сторона');
      side.add(new Option('Любая', ''));
      firstSeatLabels?.forEach((text, index) => side.add(new Option(text, String(index))));
      sideLabel.append(side);
      const choice = () => preference(side.value === '' ? undefined : Number(side.value));
      const roomOptions = () => ({ ...size(Number(seats.value)), ...choice() });
      const quick = button('Найти соперника', () => start('quick', roomOptions()));
      quick.style.background = '#f6cb78';
      quick.style.color = '#15241f';
      const bot = button('Играть с компьютером', () => start(useLocal ? 'local' : 'bot', choice()));
      const create = button('Создать комнату', () => start('create', roomOptions()));
      const input = control(add('input', ''));
      input.placeholder = 'Код комнаты';
      input.setAttribute('aria-label', 'Код комнаты');
      input.maxLength = 64;
      input.value = code || '';
      const join = button('Войти по коду', () => {
        if (input.value.trim())
          return start('join', { code: input.value.trim() });
        input.focus();
      });
      input.onkeydown = (e) => {
        if (e.key === 'Enter') join.click();
      };
      const watch = button('Смотреть по коду', () => {
        if (input.value.trim())
          return start('watch', { code: input.value.trim() });
        input.focus();
      });
      const resume = button('Продолжить партию', () =>
        room.watch ? start('watch', { code: room.code }) : start('poll', room),
      );
      const share = button('Поделиться ссылкой', shareInvite);
      const invite = button('Пригласить друга', () =>
        social.inviteFriend({ url: inviteURL(), code: room.code }),
      );
      const back = button('Отменить поиск', async () => {
        try {
          await cancel();
        } finally {
          mode(false);
          status.textContent = 'Выберите соперника';
        }
      });
      let canInvite = false;
      social
        ?.capabilities()
        .then((list) => {
          canInvite = Array.isArray(list) && list.includes('inviteFriend');
          invite.hidden = share.hidden || !canInvite;
        })
        .catch(() => {});
      function mode(waiting) {
        for (const el of [quick, create, input, join]) el.hidden = waiting;
        sideLabel.hidden = waiting || !firstSeatLabels;
        label.hidden = waiting || maxSeats === 2;
        bot.hidden = waiting || !bots;
        watch.hidden = waiting || !spectators;
        resume.hidden = waiting || !room;
        back.hidden = !waiting;
        share.hidden = true;
        invite.hidden = true;
      }
      async function start(action, fields) {
        mode(true);
        status.textContent = 'Подключаемся…';
        try {
          const attempt = generation;
          const context = action === 'local' ? await localBot(fields) : await run(action, fields, (c) => {
            status.textContent = (maxSeats > 2 ? 'Ждём игроков.' : 'Ждём соперника.') + ' Код комнаты — ' + c;
            share.hidden = false;
            invite.hidden = !canInvite;
          });
          if (dialog === d && (action !== 'local' || generation === attempt)) {
            previousLocal = action === 'local' ? fields : undefined;
            if (previousLocal) persist(undefined);
            close();
            resolve(context);
          }
        } catch (error) {
          if (dialog !== d || error.name === 'AbortError') return;
          mode(false);
          status.textContent =
            action === 'local' ? 'Не удалось загрузить правила на устройство. Обновите страницу.' : 'Не удалось подключиться. Проверьте код или повторите поиск.';
        }
      }
      d.oncancel = (e) => {
        e.preventDefault();
        if (!back.hidden) back.click();
      };
      mode(false);
      document.body.append(d);
      d.showModal();
      if (rematch && previousLocal && useLocal) void start('local', previousLocal);
      else if (rematch && room) void start('rematch', room);
      else if (code && room?.code === code.toUpperCase())
        void start(room.watch ? 'watch' : 'poll', room.watch ? { code } : room);
      else if (code) void start('join', { code });
    });
  }
  return {
    connectMatch: options => options.context?.local ? options.context.connect(options) : connectMatch(options),
    forgetRoom: () => {
      previousLocal = undefined;
      ++generation;
      persist(undefined);
    },
    watch: (code) => run('watch', { code }),
    playBot: async (firstSeat) => run('bot', preference(firstSeat)),
    openLobby,
    inviteURL,
    shareInvite,
    cancel,
    dispose,
    findMatch: async (onWait, seats, firstSeat) =>
      run('quick', { ...size(seats), ...preference(firstSeat) }, onWait),
    createRoom: async (onWait, seats, firstSeat) =>
      run('create', { ...size(seats), ...preference(firstSeat) }, onWait),
    join: (code, onWait) => run('join', { code }, onWait),
    rematch: (onWait) => run('rematch', room, onWait),
    refreshContext: async () => {
      if (!room) throw Error('No room');
      const r = room.watch
        ? await post('watch', { code: room.code })
        : await post('poll', room);
      if (!r.context) throw Error('Match unavailable');
      return r.context;
    },
  };
}
