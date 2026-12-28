export type EmbeddedMessageType = 'ready' | 'pause' | 'close' | 'score'

export type EmbeddedReason =
  | 'malformed'
  | 'unknown-field'
  | 'origin'
  | 'source'
  | 'raw'
  | 'size'
  | 'encoding'
  | 'json'
  | 'version'
  | 'session'
  | 'seq'
  | 'type'
  | 'score'
  | 'consent'
  | 'revoked'
  | 'closed'

export interface EmbeddedEvent {
  origin: string
  source: unknown
  data: string | Uint8Array | ArrayBuffer
}

export interface EmbeddedParseContext {
  origins: readonly string[]
  origin?: string
  source?: unknown
  expectedSource?: unknown
  version?: 1
  session: string
  seq: number
  maxBytes?: number
}

export interface EmbeddedReadyMessage {
  readonly version: 1
  readonly session: string
  readonly seq: number
  readonly type: 'ready' | 'pause' | 'close'
}

export interface EmbeddedScoreMessage {
  readonly version: 1
  readonly session: string
  readonly seq: number
  readonly type: 'score'
  readonly score: number
}

export type EmbeddedMessage = EmbeddedReadyMessage | EmbeddedScoreMessage

export type EmbeddedParseResult =
  | {ok: true; message: EmbeddedMessage}
  | {ok: false; reason: EmbeddedReason}

export function parseEmbeddedMessage(
  event: unknown,
  context: unknown,
): EmbeddedParseResult

export interface EmbeddedSessionMeta {
  readonly generation: number
  readonly seq: number
}

export interface EmbeddedSessionOptions {
  origins: readonly string[]
  source: unknown
  session: string
  version?: 1
  maxBytes?: number
  onMessage?(message: EmbeddedMessage, meta: EmbeddedSessionMeta): void
}

export type EmbeddedSessionDecision =
  | {ok: true; generation: number}
  | {ok: false; reason: EmbeddedReason}

export type EmbeddedAcceptResult =
  | {ok: true; message: EmbeddedMessage; generation: number; seq: number}
  | {ok: false; reason: EmbeddedReason}

export function createEmbeddedSession(options: EmbeddedSessionOptions): {
  readonly generation: number
  consent(): EmbeddedSessionDecision
  revoke(): EmbeddedSessionDecision
  close(): EmbeddedSessionDecision
  accept(event: unknown): EmbeddedAcceptResult
  callback(
    handler: (message: EmbeddedMessage, meta: EmbeddedSessionMeta) => void,
  ): (message: EmbeddedMessage, meta: EmbeddedSessionMeta) => void
  current(generation: number): boolean
}
