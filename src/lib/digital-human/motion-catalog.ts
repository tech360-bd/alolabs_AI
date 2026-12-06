import type { BodyAnimationCommand } from './avatar-event'

/**
 * First-party semantic action allowlist shared by model planners and renderers.
 * These identifiers are clip slots, not claims that animation assets are installed.
 */
export const BODY_MOTION_CATALOG = {
  idle: ['idle_breathing'],
  standing: ['standing_idle', 'stand_up'],
  sitting: ['sit_down', 'sitting_idle'],
  walking: ['walk_forward', 'walk_backward', 'step_left', 'step_right'],
  turning: ['turn_left', 'turn_right'],
  greeting: ['wave_right', 'wave_left', 'wave_both'],
  speaking: ['open_palm', 'pointing', 'hand_explanation', 'hands_clasped', 'nod', 'head_shake', 'shoulder_shrug', 'thumbs_up', 'arms_crossed'],
  listening: ['listening_idle'],
  thinking: ['thinking_pose'],
  laughing: ['laugh'],
  celebrating: ['celebrate'],
  resting: ['rest'],
} as const satisfies Record<BodyAnimationCommand['state'], readonly string[]>

export type BodyMotionId = (typeof BODY_MOTION_CATALOG)[keyof typeof BODY_MOTION_CATALOG][number]

export interface BodyMotionPlan {
  state: BodyAnimationCommand['state']
  clipId: BodyMotionId
  loop: boolean
  rootMotion: boolean
  transitionMs: number
}

const GESTURE_TO_CLIP = {
  right_hand_wave: 'wave_right',
  left_hand_wave: 'wave_left',
  both_hands_wave: 'wave_both',
  open_palm: 'open_palm',
  pointing: 'pointing',
  hand_explanation: 'hand_explanation',
  hand_clasp: 'hands_clasped',
  nod: 'nod',
  head_shake: 'head_shake',
  shoulder_shrug: 'shoulder_shrug',
  thumbs_up: 'thumbs_up',
  arms_crossed: 'arms_crossed',
} as const satisfies Record<NonNullable<BodyAnimationCommand['gesture']>, BodyMotionId>

const DEFAULT_CLIP: Record<BodyAnimationCommand['state'], BodyMotionId> = {
  idle: 'idle_breathing',
  standing: 'standing_idle',
  sitting: 'sitting_idle',
  walking: 'walk_forward',
  turning: 'turn_left',
  greeting: 'wave_right',
  speaking: 'hand_explanation',
  listening: 'listening_idle',
  thinking: 'thinking_pose',
  laughing: 'laugh',
  celebrating: 'celebrate',
  resting: 'rest',
}

const ONE_SHOT_CLIPS = new Set<BodyMotionId>([
  'stand_up', 'sit_down', 'turn_left', 'turn_right', 'wave_right', 'wave_left', 'wave_both',
  'open_palm', 'pointing', 'hand_explanation', 'hands_clasped', 'nod', 'head_shake',
  'shoulder_shrug', 'thumbs_up', 'arms_crossed', 'laugh', 'celebrate',
])
const ROOT_MOTION_CLIPS = new Set<BodyMotionId>([
  'walk_forward', 'walk_backward', 'step_left', 'step_right', 'turn_left', 'turn_right', 'sit_down', 'stand_up',
])

/**
 * Convert a validated semantic body command to a safe clip slot. This resolves
 * intent only; an animation asset/rig adapter must still be installed to move a
 * character. Unknown or state-incompatible clip IDs fail closed.
 */
export function resolveBodyMotion(command: BodyAnimationCommand): BodyMotionPlan {
  const gestureClip = command.gesture ? GESTURE_TO_CLIP[command.gesture] : undefined
  if (gestureClip && command.motionId && gestureClip !== command.motionId) {
    throw new Error(`gesture "${command.gesture}" conflicts with motion "${command.motionId}"`)
  }
  const clipId = gestureClip ?? command.motionId ?? DEFAULT_CLIP[command.state]
  const allowedClips: readonly string[] = BODY_MOTION_CATALOG[command.state]

  if (!allowedClips.includes(clipId)) {
    throw new Error(`motion "${clipId}" is not allowed while avatar state is "${command.state}"`)
  }

  return {
    state: command.state,
    clipId,
    loop: !ONE_SHOT_CLIPS.has(clipId),
    rootMotion: ROOT_MOTION_CLIPS.has(clipId),
    transitionMs: command.transitionMs ?? 250,
  }
}
