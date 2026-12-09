import { z } from 'zod'
import { resolveBodyMotion } from './motion-catalog'

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@_-]{0,127}$/

export const avatarSessionIdSchema = z.string().min(1).max(128).regex(SAFE_ID).refine(
  (value) => !value.includes('://') && !value.includes('?') && !value.includes('#'),
  'session IDs must be opaque references, not URLs',
)
const identifierSchema = z.string().min(1).max(128).regex(SAFE_ID)
const sequenceSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)

export const AVATAR_EMOTIONS = ['neutral', 'happy', 'sad', 'angry', 'relaxed', 'surprised', 'confident', 'thinking', 'excited', 'caring', 'serious'] as const
export const AVATAR_BODY_STATES = [
  'idle', 'standing', 'sitting', 'walking', 'turning', 'greeting', 'speaking', 'listening', 'thinking', 'laughing', 'celebrating', 'resting',
] as const
export const AVATAR_GESTURES = [
  'right_hand_wave', 'left_hand_wave', 'both_hands_wave', 'open_palm', 'pointing', 'hand_explanation',
  'hand_clasp', 'nod', 'head_shake', 'shoulder_shrug', 'thumbs_up', 'arms_crossed',
] as const
export const AVATAR_FACIAL_EXPRESSIONS = [
  'neutral', 'warm_smile', 'smile', 'sad', 'confident', 'thinking', 'listening', 'speaking', 'excited', 'caring', 'serious',
] as const
export const AVATAR_GAZES = ['camera', 'user', 'left', 'right', 'up', 'down'] as const
export const AVATAR_MOTION_IDS = [
  'idle_breathing', 'standing_idle', 'stand_up', 'sit_down', 'sitting_idle',
  'walk_forward', 'walk_backward', 'step_left', 'step_right', 'turn_left', 'turn_right',
  'wave_right', 'wave_left', 'wave_both', 'open_palm', 'pointing', 'hand_explanation', 'hands_clasped',
  'nod', 'head_shake', 'shoulder_shrug', 'thumbs_up', 'arms_crossed', 'listening_idle', 'thinking_pose',
  'laugh', 'celebrate', 'rest',
] as const

const eventBaseShape = {
  version: z.literal('1.0'),
  sessionId: avatarSessionIdSchema,
  sequence: sequenceSchema,
  emittedAtMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
}

export const SpeechCommandSchema = z.object({
  language: z.enum(['bn-BD', 'bn-IN', 'en-US', 'en-GB', 'bn-en']),
  text: z.string().trim().min(1).max(4000),
  voiceId: identifierSchema.optional(),
  stream: z.boolean().default(false),
}).strict()

export const EmotionCommandSchema = z.object({
  label: z.enum(AVATAR_EMOTIONS),
  intensity: z.number().min(0).max(1),
}).strict()

export const FaceAnimationCommandSchema = z.object({
  expression: z.enum(AVATAR_FACIAL_EXPRESSIONS).optional(),
  gaze: z.enum(AVATAR_GAZES).optional(),
  blink: z.boolean().optional(),
}).strict().refine((face) => Object.keys(face).length > 0, 'face command must set at least one property')

export const BodyAnimationCommandSchema = z.object({
  state: z.enum(AVATAR_BODY_STATES),
  gesture: z.enum(AVATAR_GESTURES).optional(),
  motionId: z.enum(AVATAR_MOTION_IDS).optional(),
  transitionMs: z.number().int().min(0).max(5000).optional(),
}).strict().superRefine((body, ctx) => {
  try {
    resolveBodyMotion(body)
  } catch (error) {
    ctx.addIssue({
      code: 'custom',
      message: error instanceof Error ? error.message : 'body motion is not valid for this state',
      path: ['motionId'],
    })
  }
})

export const CameraCommandSchema = z.object({
  framing: z.enum(['full_body', 'half_body', 'close_up']),
  viewport: z.enum(['portrait', 'landscape']),
}).strict()

export const AvatarCommandEventSchema = z.object({
  ...eventBaseShape,
  kind: z.literal('command'),
  speech: SpeechCommandSchema.optional(),
  emotion: EmotionCommandSchema.optional(),
  face: FaceAnimationCommandSchema.optional(),
  body: BodyAnimationCommandSchema.optional(),
  camera: CameraCommandSchema.optional(),
  timing: z.object({
    startAtMs: z.number().int().nonnegative().max(60_000).optional(),
    durationMs: z.number().int().positive().max(600_000).optional(),
  }).strict().optional(),
}).strict().refine(
  (event) => Boolean(event.speech || event.emotion || event.face || event.body || event.camera),
  'command must include speech, emotion, face, body, or camera intent',
)

export const AvatarCancelEventSchema = z.object({
  ...eventBaseShape,
  kind: z.literal('cancel'),
  cancelThroughSequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  reason: z.string().trim().min(1).max(160).optional(),
}).strict().refine(
  (event) => event.cancelThroughSequence < event.sequence,
  'cancelThroughSequence must be less than the cancellation event sequence',
)

export const AvatarErrorEventSchema = z.object({
  ...eventBaseShape,
  kind: z.literal('error'),
  code: z.enum(['speech_unavailable', 'face_unavailable', 'motion_unavailable', 'render_failed', 'session_expired', 'internal_error']),
  message: z.string().trim().min(1).max(240),
}).strict()

export const AvatarEventSchema = z.discriminatedUnion('kind', [
  AvatarCommandEventSchema,
  AvatarCancelEventSchema,
  AvatarErrorEventSchema,
])

export type SpeechCommand = z.infer<typeof SpeechCommandSchema>
export type EmotionCommand = z.infer<typeof EmotionCommandSchema>
export type FaceAnimationCommand = z.infer<typeof FaceAnimationCommandSchema>
export type BodyAnimationCommand = z.infer<typeof BodyAnimationCommandSchema>
export type AvatarCommandEvent = z.infer<typeof AvatarCommandEventSchema>
export type AvatarCancelEvent = z.infer<typeof AvatarCancelEventSchema>
export type AvatarErrorEvent = z.infer<typeof AvatarErrorEventSchema>
export type AvatarEvent = z.infer<typeof AvatarEventSchema>

export type AvatarEventDecision =
  | { status: 'accepted'; event: AvatarEvent; cancelThroughSequence?: number }
  | { status: 'invalid'; issues: string[] }
  | { status: 'wrong_session' }
  | { status: 'stale'; lastAcceptedSequence: number }
  | { status: 'closed' }

/** Per-session monotonic sequence and cancellation guard. No global session state. */
export class AvatarSessionEventGate {
  readonly sessionId: string
  private lastAcceptedSequence = 0
  private cancelledThroughSequence = 0
  private closed = false

  constructor(sessionId: string) {
    this.sessionId = avatarSessionIdSchema.parse(sessionId)
  }

  accept(input: unknown): AvatarEventDecision {
    if (this.closed) return { status: 'closed' }

    const parsed = AvatarEventSchema.safeParse(input)
    if (!parsed.success) {
      return { status: 'invalid', issues: parsed.error.issues.map((issue) => issue.message) }
    }

    const event = parsed.data
    if (event.sessionId !== this.sessionId) return { status: 'wrong_session' }
    if (event.sequence <= this.lastAcceptedSequence) {
      return { status: 'stale', lastAcceptedSequence: this.lastAcceptedSequence }
    }

    this.lastAcceptedSequence = event.sequence
    if (event.kind === 'cancel') {
      this.cancelledThroughSequence = Math.max(this.cancelledThroughSequence, event.cancelThroughSequence)
      return { status: 'accepted', event, cancelThroughSequence: this.cancelledThroughSequence }
    }
    return { status: 'accepted', event }
  }

  isCancelled(sequence: number): boolean {
    return Number.isInteger(sequence) && sequence > 0 && sequence <= this.cancelledThroughSequence
  }

  close(): void {
    this.closed = true
  }

  snapshot(): { sessionId: string; lastAcceptedSequence: number; cancelledThroughSequence: number; closed: boolean } {
    return {
      sessionId: this.sessionId,
      lastAcceptedSequence: this.lastAcceptedSequence,
      cancelledThroughSequence: this.cancelledThroughSequence,
      closed: this.closed,
    }
  }
}
