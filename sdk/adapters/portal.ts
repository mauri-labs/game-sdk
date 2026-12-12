import { storageGet, storageSet } from '../protocol';
import type { Adapter, GameEvent } from '../protocol';

const prefix = 'dg.event.';
const disabled = 'dg.analytics.disabled';
const optedOut = () => {
  const stored = storageGet(disabled);
  return stored === null
    ? (window as Window & { dgAnalyticsDisabled?: boolean })
        .dgAnalyticsDisabled === true
    : stored === '1';
};
const maxAge = 7 * 86400000;
const volatile = new Map<string, GameEvent>();
let guest: Promise<void> | undefined, flushing: Promise<void> | undefined;
function keys() {
  try {
    return [
      ...new Set([
        ...Object.keys(localStorage).filter((k) => k.startsWith(prefix)),
        ...volatile.keys(),
      ]),
    ];
  } catch {
    return [...volatile.keys()];
  }
}
function remove(k: string) {
  volatile.delete(k);
  try {
    localStorage.removeItem(k);
  } catch {}
}
function collect() {
  const events: GameEvent[] = [];
  for (const key of keys()) {
    try {
      const e = volatile.get(key) || JSON.parse(storageGet(key) || 'null');
      if (e && Date.parse(e.at) > Date.now() - maxAge) events.push(e);
      else remove(key);
    } catch {
      remove(key);
    }
  }
  events.sort((a, b) => a.at.localeCompare(b.at));
  for (const old of events.splice(0, Math.max(0, events.length - 256)))
    remove(prefix + old.eventId);
  return events;
}
export function makeAdapter(config: DGConfig): Adapter {
  const prod = ['mauri.one', 'www.mauri.one'].includes(location.hostname);
  const api = prod ? 'https://api.mauri.one' : config.apiOrigin;
  const opts = (method: string, data?: unknown): RequestInit => ({
    credentials: 'include',
    // A club return can remove the entire Player while an event or record is in flight.
    keepalive: method !== 'GET',
    method,
    headers: data ? { 'Content-Type': 'application/json' } : {},
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(6500),
  });
  async function establish() {
    const r = await fetch(api + '/v1/guest', opts('POST', {}));
    if (!r.ok) throw Error('Guest unavailable');
  }
  async function request(path: string, method = 'GET', data?: unknown) {
    if (!guest) {
      const locks = navigator.locks;
      guest = (async () => {
        if (locks) await locks.request('dg-guest-cookie', establish);
        else await establish();
      })().catch((err) => {
        guest = undefined;
        throw err;
      });
    }
    await guest;
    const r = await fetch(api + path, opts(method, data));
    if (r.status === 401) guest = undefined;
    return r;
  }
  async function deliver(events: GameEvent[]) {
    if (!events.length || optedOut()) return;
    const r = await request('/v1/events', 'POST', { events });
    if (r.ok) {
      for (const e of events) remove(prefix + e.eventId);
      return;
    }
    if (r.status === 400 || r.status === 422) {
      if (events.length === 1) {
        remove(prefix + events[0].eventId);
        return;
      }
      const mid = Math.floor(events.length / 2);
      await deliver(events.slice(0, mid));
      await deliver(events.slice(mid));
      return;
    }
    throw Error('Delivery deferred');
  }
  async function flush() {
    if (!api || optedOut()) {
      for (const k of keys()) remove(k);
      return;
    }
    if (flushing) return flushing;
    flushing = (async () => {
      for (let batch = 0; batch < 8; batch++) {
        const events = collect().slice(0, 32);
        if (!events.length) break;
        await deliver(events);
      }
    })()
      .catch(() => {})
      .finally(() => {
        flushing = undefined;
      });
    return flushing;
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    async init() {
      if (api) {
        timer = setInterval(flush, 12000);
        window.addEventListener('online', flush);
        window.addEventListener('dg:analytics-preference', flush);
        void flush();
      }
    },
    event(e) {
      if (!api || optedOut()) return;
      const key = prefix + e.eventId;
      storageSet(key, JSON.stringify(e));
      if (!storageGet(key)) volatile.set(key, e);
      collect();
      void flush();
    },
    active() {},
    async load() {
      if (!api) return null;
      const r = await request('/v1/me/records');
      if (!r.ok) throw Error('Records unavailable');
      const data = await r.json();
      return (
        data.records?.find(
          (x: any) =>
            x.game === config.slug &&
            x.mode === 'default' &&
            String(x.rulesVersion) === String(config.rulesVersion),
        )?.score || null
      );
    },
    async save(score) {
      if (!api) return;
      const r = await request(
        '/v1/me/records/' +
          encodeURIComponent(config.slug) +
          '/default/' +
          encodeURIComponent(config.rulesVersion),
        'PUT',
        { score },
      );
      if (!r.ok) throw Error('Record save deferred');
      return (await r.json()).score;
    },
    dispose() {
      clearInterval(timer);
      window.removeEventListener('online', flush);
      window.removeEventListener('dg:analytics-preference', flush);
      void flush();
    },
  };
}
