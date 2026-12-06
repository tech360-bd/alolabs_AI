import type {
  AvatarCommandEvent,
  BodyAnimationCommand,
  EmotionCommand,
  FaceAnimationCommand,
} from './avatar-event'
import type { BodyMotionPlan } from './motion-catalog'
import type {
  AvatarSpeechExecutionAdapter,
  AvatarSpeechExecutionContext,
  AvatarSpeechPcmChunk,
} from './integration-contracts'

/** Correlation and cancellation context supplied to every replaceable worker. */
export type AvatarAdapterContext = AvatarSpeechExecutionContext

/** Existing import name retained as an alias to the bounded PCM contract. */
export type AvatarSpeechChunk = AvatarSpeechPcmChunk
export type AvatarSpeechAdapter = AvatarSpeechExecutionAdapter

export interface AvatarFaceAdapter {
  readonly id: string
  readonly local: boolean
  apply(input: { face?: FaceAnimationCommand; emotion?: EmotionCommand }, context: AvatarAdapterContext): Promise<void> | void
  cancel(sessionId: string, throughSequence: number): Promise<void> | void
}

export interface AvatarBodyMotionAdapter {
  readonly id: string
  readonly local: boolean
  /** Applies a semantic clip plan to the active character rig. */
  transition(plan: BodyMotionPlan, command: BodyAnimationCommand, context: AvatarAdapterContext): Promise<void> | void
  cancel(sessionId: string, throughSequence: number): Promise<void> | void
}

export interface AvatarCommandAdapters {
  speech?: AvatarSpeechAdapter
  face?: AvatarFaceAdapter
  body?: AvatarBodyMotionAdapter
}

/**
 * Shared adapter request. The event has already passed the versioned schema and
 * session sequence gate before any worker receives it.
 */
export interface AvatarAdapterRequest {
  event: AvatarCommandEvent
  context: AvatarAdapterContext
}

/** Browser renderer contract; implementations may use Three.js/R3F or a remote stream. */
export interface AvatarRendererAdapter {
  readonly id: string
  readonly local: boolean
  connect(container: HTMLElement, options: { sessionId: string; characterAssetId: string }): Promise<void>
  apply(event: AvatarCommandEvent, signal: AbortSignal): Promise<void> | void
  disconnect(): Promise<void> | void
}
