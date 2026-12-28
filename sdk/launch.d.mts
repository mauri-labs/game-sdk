export type LaunchExecution = 'native' | 'web'
export type LaunchProfile = 'solo' | 'social' | 'match'
export type LaunchFormat = 'html' | 'zip' | 'data-v1'
export type LaunchFeature =
  | 'canvas'
  | 'phaser'
  | 'react'
  | 'wasm'
  | 'webgl'
  | 'webgpu'
  | 'audio'
  | 'graphics'
  | 'social'
  | 'match'
  | 'storage'
  | 'pointer'
  | 'touch'
  | 'vehicle.v1' | 'vehicle.v2' | 'world.v1' | 'objectives.v1'

export interface LaunchLimits {
  memory: number
  width: number
  height: number
}

export interface LaunchRequest {
  protocol: 1
  gameId: string
  version: string
  entry: string
  execution: LaunchExecution
  format: LaunchFormat
  features: LaunchFeature[]
  locale: string
  limits: LaunchLimits
  size: number
  profile: LaunchProfile
  invitationId?: string
  returnId?: string
}

export interface LaunchCapabilities {
  gameId: string
  protocol: 1
  formats: LaunchFormat[]
  features: LaunchFeature[]
  executions: LaunchExecution[]
  entries: string[]
  profiles: LaunchProfile[]
  maxSize: number
  device: LaunchLimits
  versions?: string[]
  offline?: boolean
  standalone?: boolean
}

export interface Launch {
  readonly protocol: 1
  readonly gameId: string
  readonly version: string
  readonly entry: string
  readonly execution: LaunchExecution
  readonly format: LaunchFormat
  readonly features: readonly LaunchFeature[]
  readonly locale: string
  readonly limits: Readonly<LaunchLimits>
  readonly size: number
  readonly profile: LaunchProfile
  readonly invitationId?: string
  readonly returnId?: string
}

export type LaunchReason =
  | 'protocol'
  | 'malformed'
  | 'unknown-field'
  | 'unknown-token'
  | 'traversal'
  | 'format'
  | 'entry'
  | 'execution'
  | 'capability'
  | 'size'
  | 'limits'
  | 'feature'
  | 'version'
  | 'offline'

export type LaunchResult =
  | {ok: true; launch: Launch}
  | {ok: false; reason: LaunchReason}

export function validateLaunch(
  request: unknown,
  capabilities: unknown,
): LaunchResult
