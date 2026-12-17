type DGScore = Record<string, number>;
interface DGMatchContext {
  matchId: string;
  release?: string;
  role: number;
  spectator?: boolean;
  ticket: string;
  wsUrl: string;
  wtUrl?: string;
  wtPin?: string;
}
interface DGLocalContext {
  local: true;
  matchId: string;
  role: number;
  spectator: false;
  connect(options: Parameters<DGMultiplayer["connectMatch"]>[0]): ReturnType<DGMultiplayer["connectMatch"]>;
}
interface DGMultiplayer {
  forgetRoom(): void;
  watch(code: string): Promise<DGMatchContext>;
  playBot(firstSeat?: 0 | 1): Promise<DGMatchContext>;
  connectMatch<T = unknown>(options: {
    encoding?: "auto" | "json" | "protobuf";
    inputDelivery?: "latest";
    context?: DGMatchContext | DGLocalContext;
    refreshContext?: () => Promise<DGMatchContext>;
    onContext?: (context: DGMatchContext | DGLocalContext) => void;
    onInputSent?: (sequence: number, delivery?: "latest") => void;
    onAck?: (processedSequence: number, delivery?: "latest") => void;
    onSavedAck?: (durableSequence: number) => void;
    onState: (view: T, message: { type: "state"; tick: number; processedAck?: number; ack?: number; view: T }) => void;
    onReaction?: (event: { seat: number; emoji: string }) => void;
    onSignal?: (event: { seat: number; signal: string }) => void;
    onStatus?: (status: string) => void;
    onFinished?: (result: unknown, message?: unknown) => void;
  }): {
    react(emoji: string, teamOnly?: boolean): boolean;
    signal(signal: string, teamOnly?: boolean): boolean;
    sendInput(payload: unknown): boolean;
    leave(): void;
    returnToClub(): void;
    dispose(): void;
  };
  openLobby(options: {
    localBot: (fields: {firstSeat?: 0 | 1}) => Promise<DGLocalContext>;
    code?: string;
    rematch?: boolean;
    title?: string;
  }): Promise<DGMatchContext | DGLocalContext>;
  openLobby(options?: {
    code?: string;
    rematch?: boolean;
    title?: string;
  }): Promise<DGMatchContext>;
  findMatch(wait?: (code: string) => void, seats?: number, firstSeat?: 0 | 1): Promise<DGMatchContext>;
  createRoom(wait?: (code: string) => void, seats?: number, firstSeat?: 0 | 1): Promise<DGMatchContext>;
  join(code: string, wait?: (code: string) => void): Promise<DGMatchContext>;
  rematch(wait?: (code: string) => void): Promise<DGMatchContext>;
  refreshContext(): Promise<DGMatchContext>;
  inviteURL(): string;
  shareInvite(): Promise<void>;
  cancel(): Promise<void>;
  dispose(): void;
}
type DGSocialAdapter = (action: string, payload: unknown) => Promise<unknown>;
interface DGSocial {
  registerSocial(adapter: DGSocialAdapter): void;
  invoke: DGSocialAdapter;
  capabilities(): Promise<string[]>;
  inviteFriend(payload: object): Promise<unknown>;
  openProfile(id: string): Promise<unknown>;
  addFriend(id: string): Promise<unknown>;
  openChat(id: string): Promise<unknown>;
  shareGame(payload: object): Promise<unknown>;
  dispose(): void;
}
interface DGConfig {
  multiplayer?: {
    hosting: string;
    latencyProfile?: 'realtime' | 'timed' | 'turn';
    bots?: boolean;
    firstSeatLabels?: [string, string];
    maxSeats?: number;
    spectators?: boolean;
    origin?: string;
    inviteBase?: string;
  };
  slug: string;
  build: string;
  rulesVersion: string;
  target: string;
  score: { field: string; order: 'asc' | 'desc' }[];
  leaderboard?: string;
  enableLeaderboard?: boolean;
  enableAds?: boolean;
  metricaId?: number;
  leaderboardEncryptionKey?: string;
  apiOrigin?: string;
}
type DGQualityMode = 'auto' | 'low' | 'normal' | 'high';
interface DGGraphics {
  readonly tier: number;
  readonly initial: number;
  readonly mode: DGQualityMode;
  readonly mobile: boolean;
  readonly compact: boolean;
  readonly forceWebGL: boolean;
  readonly scale: number;
  dimensions(width: number, height: number, dpr?: number, options?: {maxDpr?: number}): [number, number];
  frame(now: number, options?: {loading?: boolean; moving?: boolean}): {
    tier: number;
    avg: number;
    p95: number;
    recentP95: number;
    changed: boolean;
  } | null;
  setMode(mode: DGQualityMode): boolean;
  pause(): void;
}
type DGAssetPhase = 'critical' | 'background' | 'demand';
type DGAssetStatus = 'queued' | 'loading' | 'ready' | 'error';
interface DGAssetStat {
  phase: DGAssetPhase;
  status: DGAssetStatus;
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
}
interface DGAssets {
  load<T>(
    key: string,
    phase: DGAssetPhase,
    factory: () => Promise<T>,
  ): Promise<T>;
  stats(): Record<string, DGAssetStat>;
}
interface MauriGamesSDK {
  readonly graphics: DGGraphics;
  /** Present in match builds and when createSDK is used directly. */
  readonly multiplayer?: DGMultiplayer;
  /** Present in social/match builds and when createSDK is used directly. */
  readonly social?: DGSocial;
  readonly assets: DGAssets;
  readonly best: DGScore | null;
  readonly target: string;
  readonly initialized: Promise<void>;
  readonly language: string | undefined;
  readonly inputMode: 'touch' | 'pointer';
  loadingProgress(percent: number): void;
  canUseKey(key: string): boolean;
  loadData(key: string): Promise<unknown>;
  saveData(key: string, value: unknown): Promise<void>;
  ready(): void;
  startRun(mode?: 'normal' | 'training'): void;
  pause(reason: string): void;
  resume(reason: string): void;
  finish(score: DGScore, reason: string, metrics?: DGScore): boolean;
  abandon(reason: string): void;
  whenExitQueued?(): Promise<void>;
  setAssisted(): void;
  importBest(score: DGScore): void;
  onBest(fn: (score: DGScore) => void): () => void;
  onPlatformPause(fn: (paused: boolean) => void): () => void;
  onMute(fn: (muted: boolean) => void): () => void;
  canReward(): boolean;
  rewarded(): Promise<boolean>;
  interstitial(): Promise<void>;
  stepper(
    stepSeconds: number,
    maxDeltaSeconds: number,
  ): {
    reset(): void;
    advance(seconds: number, step: () => boolean | void): number;
  };
  dispose(): void;
}
interface Window {
  MauriGames?: MauriGamesSDK;
  DG_CONFIG?: DGConfig;
}
