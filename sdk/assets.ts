export type AssetPhase = 'critical' | 'background' | 'demand';
export type AssetStatus = 'queued' | 'loading' | 'ready' | 'error';

export type AssetStat = {
  phase: AssetPhase;
  status: AssetStatus;
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
};

type Settle = {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
};

type Entry = {
  key: string;
  phase: AssetPhase;
  status: AssetStatus;
  factory: () => Promise<unknown>;
  value?: unknown;
  promise?: Promise<unknown>;
  settle?: Settle;
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
  cancel?: () => void;
};

const IDLE_TIMEOUT_MS = 2000;

function now() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/** Performance mark helper; no-ops when the API is missing or throws. */
export function markMauri(name: string) {
  try {
    if (typeof performance !== 'undefined' && typeof performance.mark === 'function')
      performance.mark(name);
  } catch {}
}

function scheduleIdle(task: () => void): () => void {
  const g = typeof window !== 'undefined' ? window : globalThis;
  const ric = typeof g.requestIdleCallback === 'function' ? g.requestIdleCallback.bind(g) : null;
  const cic =
    typeof g.cancelIdleCallback === 'function' ? g.cancelIdleCallback.bind(g) : null;
  if (ric) {
    const id = ric(() => task(), { timeout: IDLE_TIMEOUT_MS });
    return () => cic?.(id);
  }
  const id = setTimeout(task, 0);
  return () => clearTimeout(id);
}

function statOf(entry: Entry): AssetStat {
  const durationMs =
    entry.startedAt != null && entry.endedAt != null
      ? entry.endedAt - entry.startedAt
      : undefined;
  return {
    phase: entry.phase,
    status: entry.status,
    queuedAt: entry.queuedAt,
    startedAt: entry.startedAt,
    endedAt: entry.endedAt,
    durationMs,
  };
}

export function createAssets() {
  const entries = new Map<string, Entry>();
  let ready = false;
  let disposed = false;

  function execute(entry: Entry) {
    if (entry.status === 'loading' || entry.status === 'ready') return;
    entry.cancel?.();
    entry.cancel = undefined;
    entry.status = 'loading';
    entry.startedAt = now();
    (async () => entry.factory())()
      .then(
        (value) => {
          entry.value = value;
          entry.status = 'ready';
          entry.endedAt = now();
          entry.settle?.resolve(value);
          entry.settle = undefined;
        },
        (error) => {
          entry.status = 'error';
          entry.endedAt = now();
          entry.promise = undefined;
          entry.settle?.reject(error);
          entry.settle = undefined;
        },
      );
  }

  function armBackground(entry: Entry) {
    if (disposed || entry.status !== 'queued') return;
    entry.cancel?.();
    entry.cancel = scheduleIdle(() => {
      entry.cancel = undefined;
      if (!disposed && entry.status === 'queued') execute(entry);
    });
  }

  function promote(entry: Entry, phase: AssetPhase) {
    if (phase !== 'background') entry.phase = phase;
    if (entry.status === 'queued' && phase !== 'background') execute(entry);
  }

  function load<T>(
    key: string,
    phase: AssetPhase,
    factory: () => Promise<T>,
  ): Promise<T> {
    if (disposed) return Promise.reject(new Error('assets disposed'));

    const existing = entries.get(key);
    if (existing?.status === 'ready') return Promise.resolve(existing.value as T);
    if (existing?.promise && existing.status !== 'error') {
      promote(existing, phase);
      return existing.promise as Promise<T>;
    }

    const entry: Entry = {
      key,
      phase,
      status: 'queued',
      factory: factory as () => Promise<unknown>,
      queuedAt: now(),
    };
    entry.promise = new Promise<unknown>((resolve, reject) => {
      entry.settle = { resolve, reject };
    });
    entries.set(key, entry);

    if (phase === 'critical' || phase === 'demand') execute(entry);
    else if (ready) armBackground(entry);

    return entry.promise as Promise<T>;
  }

  function notifyReady() {
    if (ready) return;
    ready = true;
    for (const entry of entries.values()) {
      if (entry.status === 'queued' && entry.phase === 'background') armBackground(entry);
    }
  }

  function stats(): Record<string, AssetStat> {
    const out: Record<string, AssetStat> = Object.create(null);
    for (const [key, entry] of entries) out[key] = statOf(entry);
    return out;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const entry of entries.values()) {
      entry.cancel?.();
      entry.cancel = undefined;
      if (entry.status === 'queued') {
        entry.status = 'error';
        entry.endedAt = now();
        entry.promise = undefined;
        entry.settle?.reject(new Error('assets disposed'));
        entry.settle = undefined;
      }
    }
  }

  return { load, stats, notifyReady, dispose };
}

export type Assets = ReturnType<typeof createAssets>;
