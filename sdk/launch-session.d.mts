import type {Launch, LaunchCapabilities, LaunchReason, LaunchRequest} from './launch.mjs'

export type LaunchSessionReason =
  | LaunchReason
  | 'unauthorized'
  | 'consent'
  | 'prepare'
  | 'enter'
  | 'cancelled'
  | 'disposed'
  | 'inactive'
  | 'result'
  | 'revalidate'

export interface LaunchSessionContext {
  readonly signal: AbortSignal
  readonly generation: number
}

export interface LaunchSessionRestoreContext extends LaunchSessionContext {
  readonly launch: Launch | null
  readonly reason: string
  readonly result?: unknown
}

/** UTC milliseconds until handoff. Revocation is live until teardown. */
export type LaunchDecision = boolean | {
  ok: boolean
  expiresAt?: number
  revoked?: boolean
  expired?: boolean
  revocation?: AbortSignal
}

export interface LaunchSessionAdapter {
  authorize(
    launch: Launch,
    context: LaunchSessionContext,
  ): LaunchDecision | Promise<LaunchDecision>
  consent(
    launch: Launch,
    context: LaunchSessionContext,
  ): LaunchDecision | Promise<LaunchDecision>
  prepare(
    launch: Launch,
    context: LaunchSessionContext,
  ): unknown | Promise<unknown>
  enter(
    launch: Launch,
    prepared: unknown,
    context: LaunchSessionContext,
  ): unknown | Promise<unknown>
  leave?(mounted: unknown): unknown | Promise<unknown>
  disposePrepared?(prepared: unknown): unknown | Promise<unknown>
  revalidate(
    launch: Launch,
    result: unknown,
    context: LaunchSessionContext,
  ): LaunchDecision | Promise<LaunchDecision>
  restore?(context: LaunchSessionRestoreContext): unknown | Promise<unknown>
}

export type LaunchSessionStartResult =
  | {ok: true; launch: Launch; generation: number}
  | {ok: false; reason: LaunchSessionReason}

export type LaunchSessionFinishResult =
  | {ok: true; result: unknown; launch: Launch; generation: number}
  | {ok: false; reason: LaunchSessionReason}

export type LaunchSessionCancelResult =
  | {ok: true}
  | {ok: false; reason: LaunchSessionReason}

export function createLaunchSession(adapter: LaunchSessionAdapter): {
  start(
    request: LaunchRequest | unknown,
    capabilities: LaunchCapabilities | unknown,
  ): Promise<LaunchSessionStartResult>
  cancel(): Promise<LaunchSessionCancelResult>
  finish(generation: number, result: unknown): Promise<LaunchSessionFinishResult>
  dispose(): Promise<void>
}
