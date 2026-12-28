import { createAdaptiveProfile } from './engine/adaptive-profile.mjs';
import { createSocial } from './social.js';
import { createMultiplayer } from './multiplayer.js';
import { makeAdapter } from '@dg/adapter';
import {
  better,
  id,
  optional,
  session,
  stepper,
  storageGet,
  storageSet,
} from './protocol';
import type { Adapter, EventKind, GameEvent } from './protocol';
import { resultLeaderboard } from './leaders';
import { childAdapter } from './frame';
import { createAssets, markMauri } from './assets';
export { bindPortalFrame } from './frame';

declare const __MAURI_FEATURE_SOCIAL__: boolean;
declare const __MAURI_FEATURE_MATCH__: boolean;

export function createSDK(config: DGConfig, innerPortalFrame = false): MauriGamesSDK {
  const adapter: Adapter = innerPortalFrame
    ? childAdapter(config)
    : makeAdapter(config);
  const key = ['dg.best', config.slug, 'default', config.rulesVersion].join(
    '.',
  );
  const launchId = id(),
    sessionId = config.target === 'playgama' ? id() : session();
  const pauses = new Set<string>();
  const bestListeners = new Set<(score: DGScore) => void>();
  const pauseListeners = new Set<(value: boolean) => void>();
  const muteListeners = new Set<(value: boolean) => void>();
  let best: DGScore | null = null,
    ready = false,
    disposed = false,
    muted = false,
    platformPaused = false,
    firstRunMarked = false;
  const assets = createAssets();
  let run: {
    id: string;
    mode: string;
    activeMs: number;
    since: number | null;
  } | null = null;
  let clearLeaderboard: (() => void) | undefined;
  let inAd = false,
    initialized = false;
  const waiting: Array<() => void> = [];
  function dispatch(fn: () => void) {
    if (initialized) optional(fn);
    else if (waiting.length < 256) waiting.push(fn);
  }
  function remember(score: DGScore | null) {
    if (!score || !better(score, best, config.score)) return false;
    best = Object.fromEntries(
      config.score.map(({ field }) => [field, score[field]]),
    );
    if (config.target !== 'playgama') storageSet(key, JSON.stringify(best));
    for (const fn of bestListeners) fn({ ...best });
    return true;
  }
  try {
    if (config.target !== 'playgama') remember(JSON.parse(storageGet(key) || 'null'));
  } catch {}
  let syncing = Promise.resolve();
  let cloudKnown = false;
  let cloudBest: DGScore | null = null;
  function persist() {
    syncing = syncing
      .then(async () => {
        if (!cloudKnown) {
          cloudBest = await adapter.load();
          cloudKnown = true;
          remember(cloudBest);
        }
        if (best && better(best, cloudBest, config.score)) {
          const candidate = { ...best };
          cloudBest = (await adapter.save(candidate)) || candidate;
          remember(cloudBest);
        }
      })
      .catch(() => {
        cloudKnown = false;
      });
  }
  function online() {
    cloudKnown = false;
    dispatch(persist);
  }
  window.addEventListener('online', online);
  function activity() {
    if (!run) return;
    const now = performance.now(),
      playing = !pauses.size;
    if (playing === (run.since !== null)) return;
    if (run.since !== null) run.activeMs += now - run.since;
    run.since = playing ? now : null;
    dispatch(() => adapter.active(playing));
  }
  function paused(reason: string, value: boolean) {
    if (value) pauses.add(reason);
    else pauses.delete(reason);
    activity();
  }
  let resumeAfterAd: (() => void) | undefined;
  function checkAdResume() {
    if (disposed || (!platformPaused && !document.hidden)) resumeAfterAd?.();
  }
  function notifyPlatform() {
    const value = platformPaused || inAd;
    paused('platform', value);
    for (const fn of pauseListeners) fn(value);
    for (const fn of muteListeners) fn(muted || inAd);
    checkAdResume();
  }
  function emit(kind: EventKind, extra: Partial<GameEvent> = {}) {
    const event: GameEvent = {
      kind,
      eventId: id(),
      at: new Date().toISOString(),
      game: config.slug,
      build: config.build,
      launchId,
      sessionId,
      mode: run?.mode || 'default',
      rulesVersion: config.rulesVersion,
      ...extra,
    };
    if (run) event.runId = run.id;
    dispatch(() => adapter.event(event));
  }
  function end(reason: string, score?: DGScore, metrics?: DGScore) {
    if (!run) return false;
    const ranked = run.mode === 'default' && score && remember(score);
    const activeMs = Math.round(
      run.activeMs + (run.since === null ? 0 : performance.now() - run.since),
    );
    emit('run_ended', { reason, activeMs, score, metrics });
    if (run.since !== null) dispatch(() => adapter.active(false));
    run = null;
    if (
      score &&
      config.enableLeaderboard &&
      config.leaderboard &&
      adapter.leaders &&
      (adapter.canShowLeaders?.() ?? true) &&
      !disposed
    ) {
      clearLeaderboard?.();
      clearLeaderboard = resultLeaderboard(() => adapter.leaders!());
    }
    if (ranked) {
      dispatch(persist);
      if (config.leaderboard && adapter.rank) {
        const value = score![config.score[0].field];
        dispatch(() =>
          optional(async () => {
            await syncing;
            if (best && score && !better(best, score, config.score))
              await adapter.rank!(value);
          }),
        );
      }
    }
    return Boolean(ranked);
  }
  async function ad(reward: boolean) {
    if (
      disposed ||
      inAd ||
      !initialized ||
      !adapter.ad ||
      (reward && !adapter.canReward?.())
    )
      return false;
    inAd = true;
    notifyPlatform();
    try {
      const granted = await adapter.ad(reward);
      // Some hosts close the ad before restoring gameplay or tab visibility.
      const creditNow = reward && granted && adapter.creditBeforeResume;
      if (!creditNow && !disposed && (platformPaused || document.hidden))
        await new Promise<void>((resolve) => {
          resumeAfterAd = resolve;
        });
      return !disposed && granted;
    } catch {
      return false;
    } finally {
      resumeAfterAd = undefined;
      inAd = false;
      notifyPlatform();
    }
  }
  function visibility() {
    paused('hidden', document.hidden);
    checkAdResume();
  }
  function onPageHide(e: PageTransitionEvent) {
    if (e.persisted) paused('page-cache', true);
    else end('unload');
  }
  function onPageShow() {
    paused('page-cache', false);
  }
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onPageShow);
  const recheckBest = (e: StorageEvent) => {
    if (e.key === key && e.newValue) {
      try {
        remember(JSON.parse(e.newValue));
      } catch {}
    }
  };
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('storage', recheckBest);
  visibility();
  let social: DGSocial | undefined;
  let multiplayer: DGMultiplayer | undefined;
  // Inline typeof so esbuild folds defines at the callsite (variable indirection does not).
  if (typeof __MAURI_FEATURE_MATCH__ !== 'undefined' ? __MAURI_FEATURE_MATCH__ : true) {
    social = createSocial({
      parentOrigin: innerPortalFrame ? location.origin : undefined,
    });
    multiplayer = createMultiplayer({
      game: config.slug,
      latencyProfile: config.multiplayer?.latencyProfile,
      firstSeatLabels: config.multiplayer?.firstSeatLabels,
      maxSeats: config.multiplayer?.maxSeats,
      spectators: config.multiplayer?.spectators,
      bots: config.multiplayer?.bots,
      origin: config.multiplayer?.origin,
      inviteBase: config.multiplayer?.inviteBase,
      social,
    });
  } else if (
    typeof __MAURI_FEATURE_SOCIAL__ !== 'undefined' ? __MAURI_FEATURE_SOCIAL__ : true
  ) {
    social = createSocial({
      parentOrigin: innerPortalFrame ? location.origin : undefined,
    });
  }
  // DOM-only games never allocate a graphics controller or attach its listener.
  let graphics: ReturnType<typeof createAdaptiveProfile> | undefined;
  let initializationError: unknown;
  let resolveInitialization!: () => void;
  const initialization = new Promise<void>((resolve) => { resolveInitialization = resolve; });
  const dataKey = (name: string) => `dg_data_${config.slug}_${name}`;
  const sdk: MauriGamesSDK = {
    initialized: initialization,
    canUseKey(key) { return !(config.target === 'playgama' && key === 'Escape'); },
    loadingProgress(percent) { dispatch(() => adapter.progress?.(Math.max(0, Math.min(100, Math.round(percent))))); },
    get language() { return adapter.language?.(); },
    get inputMode() { return adapter.inputMode?.() ?? (window.matchMedia?.('(pointer: coarse)').matches ? 'touch' : 'pointer'); },
    async loadData(name) {
      await initialization;
      if (initializationError) throw initializationError;
      const key = dataKey(name);
      if (adapter.loadData) return adapter.loadData(key);
      try { return JSON.parse(storageGet(key) || "null"); } catch { return null; }
    },
    async saveData(name, value) {
      await initialization;
      if (initializationError) throw initializationError;
      const key = dataKey(name);
      if (adapter.saveData) return adapter.saveData(key, value);
      storageSet(key, JSON.stringify(value));
    },
    get graphics() {
      if (!graphics) {
        graphics = createAdaptiveProfile({storageKey: config.target === 'playgama' ? '' : 'dg.graphics.' + config.slug + '.v1'});
        if (disposed) graphics.dispose();
      }
      return graphics;
    },
    social,multiplayer,assets,
    get target() {
      return config.target;
    },
    get best() {
      return best && { ...best };
    },
    ready() {
      if (!ready && !disposed) {
        ready = true;
        markMauri('mauri:ready');
        assets.notifyReady();
        emit('game_ready');
      }
    },
    startRun(mode = 'normal') {
      if (run || disposed) return;
      if (!firstRunMarked) {
        firstRunMarked = true;
        markMauri('mauri:first-run');
      }
      clearLeaderboard?.();
      clearLeaderboard = undefined;
      run = {
        id: id(),
        mode: mode === 'training' ? 'training' : 'default',
        activeMs: 0,
        since: null,
      };
      emit('run_started');
      activity();
    },
    pause(reason) {
      paused(reason, true);
    },
    resume(reason) {
      paused(reason, false);
    },
    finish(score, reason, metrics) {
      return end(reason, score, metrics);
    },
    abandon(reason) {
      end(reason === 'restart' ? 'restart' : 'exit');
    },
    whenExitQueued: () => adapter.whenExitQueued?.() ?? Promise.resolve(),
    setAssisted() {
      if (run) run.mode = 'training';
    },
    importBest(score) {
      if (remember(score)) dispatch(persist);
    },
    onBest(fn) {
      bestListeners.add(fn);
      if (best) fn({ ...best });
      return () => {
        bestListeners.delete(fn);
      };
    },
    onPlatformPause(fn) {
      pauseListeners.add(fn);
      fn(platformPaused || inAd);
      return () => {
        pauseListeners.delete(fn);
      };
    },
    onMute(fn) {
      muteListeners.add(fn);
      fn(muted || inAd);
      return () => {
        muteListeners.delete(fn);
      };
    },
    canReward() {
      return initialized && !!adapter.canReward?.();
    },
    rewarded: () => ad(true),
    async interstitial() {
      await ad(false);
    },
    stepper,
    dispose() {
      if (disposed) return;
      sdk.abandon('exit');
      disposed = true;
      assets.dispose();
      graphics?.dispose();
      multiplayer?.dispose();
      social?.dispose();
      checkAdResume();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('storage', recheckBest);
      clearLeaderboard?.();
      window.removeEventListener('online', online);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      bestListeners.clear();
      pauseListeners.clear();
      muteListeners.clear();
      adapter.dispose?.();
    },
  };
  emit('game_opened');
  Promise.resolve()
    .then(() =>
      adapter.init({
        pause(value) {
          platformPaused = value;
          notifyPlatform();
        },
        mute(value) {
          muted = value;
          notifyPlatform();
        },
      }),
    )
    .catch((error) => { initializationError = error; })
    .then(() => {
      initialized = true;
      resolveInitialization();
      if (disposed) {
        adapter.dispose?.();
        return;
      }
      for (const fn of waiting.splice(0)) optional(fn);
      persist();
      window.dispatchEvent(new Event('dg:capabilities'));
    });
  return sdk;
}
