// Portable browser API. A host may replace the adapter independently.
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
