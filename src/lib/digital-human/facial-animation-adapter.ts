import { z } from 'zod'
import { EmotionCommandSchema, FaceAnimationCommandSchema } from './avatar-event'
import {
  applyAudioEnvelope as applyMorphAudioEnvelope,
  applyVisemeFrame,
  inspectFacialRig,
  resetFacialRig,
  VISEME_NAMES as BASIC_VISEMES,
  type MorphRootLike,
  type VisemeName as BasicVisemeName,
} from './facial-animation'

/**
 * Required product target profile: 15 time-aligned phoneme-to-mouth channels.
 * VRM 1.0 supplies the five vowel presets; the ten closure/consonant channels
 * must be authored as custom expressions by a rights-approved asset.
 */
export const FULL_VISEME_NAMES = [
  'sil', 'pp', 'ff', 'th', 'dd', 'kk', 'ch', 'ss', 'nn', 'rr',
  'aa', 'ih', 'ou', 'ee', 'oh',
] as const
export type FullVisemeName = (typeof FULL_VISEME_NAMES)[number]

export const VRM1_VOWEL_PRESETS = ['aa', 'ih', 'ou', 'ee', 'oh'] as const
export const VRM1_EMOTION_PRESETS = ['happy', 'angry', 'sad', 'relaxed', 'surprised'] as const
export const VRM1_BLINK_PRESETS = ['blink'] as const
export const VRM1_GAZE_PRESETS = ['lookUp', 'lookDown', 'lookLeft', 'lookRight'] as const
export const FACIAL_REQUIRED_PROFILE_ID = 'alo-vrm1-full-viseme-v1'

const FullVisemeWeightsSchema = z.object({
  sil: z.number().min(0).max(1).optional(),
  pp: z.number().min(0).max(1).optional(),
  ff: z.number().min(0).max(1).optional(),
  th: z.number().min(0).max(1).optional(),
  dd: z.number().min(0).max(1).optional(),
  kk: z.number().min(0).max(1).optional(),
  ch: z.number().min(0).max(1).optional(),
  ss: z.number().min(0).max(1).optional(),
  nn: z.number().min(0).max(1).optional(),
  rr: z.number().min(0).max(1).optional(),
  aa: z.number().min(0).max(1).optional(),
  ih: z.number().min(0).max(1).optional(),
  ou: z.number().min(0).max(1).optional(),
  ee: z.number().min(0).max(1).optional(),
  oh: z.number().min(0).max(1).optional(),
}).strict().refine((weights) => Object.values(weights).some((weight) => weight !== undefined), 'viseme frame must include a weight')

const EyeWeightsSchema = z.object({
  left: z.number().min(0).max(1).optional(),
  right: z.number().min(0).max(1).optional(),
}).strict().refine((weights) => Object.values(weights).some((weight) => weight !== undefined), 'blink frame must include an eye weight')

const GazeWeightsSchema = z.object({
  horizontal: z.number().min(-1).max(1),
  vertical: z.number().min(-1).max(1),
}).strict()

export const FacialAnimationFrameSchema = z.object({
  sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  atMs: z.number().int().nonnegative().max(600_000),
  transitionMs: z.number().int().min(0).max(5_000).optional(),
  visemes: FullVisemeWeightsSchema.optional(),
  jawOpen: z.number().min(0).max(1).optional(),
  blink: EyeWeightsSchema.optional(),
  gaze: GazeWeightsSchema.optional(),
  face: FaceAnimationCommandSchema.optional(),
  emotion: EmotionCommandSchema.optional(),
}).strict().refine((frame) =>
  frame.visemes !== undefined || frame.jawOpen !== undefined || frame.blink !== undefined ||
  frame.gaze !== undefined || frame.face !== undefined || frame.emotion !== undefined,
'facial frame must contain at least one animation channel')
export type FacialAnimationFrame = z.infer<typeof FacialAnimationFrameSchema>

export const PhonemeFrameSchema = z.object({
  sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  atMs: z.number().int().nonnegative().max(600_000),
  phoneme: z.string().trim().min(1).max(16),
  weight: z.number().min(0).max(1).default(1),
  transitionMs: z.number().int().min(0).max(5_000).optional(),
}).strict()
export type PhonemeFrame = z.infer<typeof PhonemeFrameSchema>

const PHONEME_TO_VISEME: Readonly<Record<string, FullVisemeName>> = {
  // ARPAbet (stress suffixes 0, 1, and 2 are stripped below).
  aa: 'aa', ae: 'aa', ah: 'aa', aw: 'aa', ay: 'aa',
  eh: 'ee', ey: 'ee', iy: 'ee', ih: 'ih',
  ao: 'oh', ow: 'oh', oy: 'oh', uh: 'ou', uw: 'ou',
  p: 'pp', b: 'pp', m: 'pp', f: 'ff', v: 'ff',
  th: 'th', dh: 'th', t: 'dd', d: 'dd',
  k: 'kk', g: 'kk', ng: 'kk',
  ch: 'ch', jh: 'ch', sh: 'ch', zh: 'ch',
  s: 'ss', z: 'ss', n: 'nn', l: 'nn', r: 'rr', er: 'rr',
  sil: 'sil', sp: 'sil', spn: 'sil', pau: 'sil', silence: 'sil',
  // Coarse IPA mappings for common English and Bangla phones. These are
  // articulation approximations, not language-specific phoneme recognition.
  a: 'aa', e: 'ee', i: 'ee', o: 'oh', u: 'ou',
  'ɑ': 'aa', 'æ': 'aa', 'ɐ': 'aa', 'ʌ': 'aa',
  'ɛ': 'ee', 'ɜ': 'ee', 'ɪ': 'ih', 'ɨ': 'ih', 'ə': 'ih', 'ɘ': 'ih',
  'ɔ': 'oh', 'ɒ': 'oh', 'ʊ': 'ou', 'ʉ': 'ou',
  'θ': 'th', 'ð': 'th',
  'ʈ': 'dd', 'ɖ': 'dd', 'ɾ': 'dd', 't̪': 'dd', 'd̪': 'dd',
  'ŋ': 'kk',
  'tʃ': 'ch', 'dʒ': 'ch', 'ʃ': 'ch', 'ʂ': 'ch', 'ɕ': 'ch', 'ʒ': 'ch',
  'ɲ': 'nn',
  'ɹ': 'rr', 'ɽ': 'rr', 'ʋ': 'ff', 'w': 'ou', 'j': 'ee',
}

/**
 * Convert a supplied ARPAbet or IPA token to a coarse viseme. This function
 * does not infer phonemes from audio: callers must provide trusted, timed data.
 */
export function phonemeToViseme(phoneme: string): FullVisemeName | null {
  const token = phoneme.trim().toLowerCase()
    .replace(/^[\[\]{}()/\s]+|[\[\]{}()/\s]+$/g, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[ˈˌːˑʰʱ]/g, '')
    .replace(/[012]$/, '')
  return PHONEME_TO_VISEME[token] ?? null
}

export const Vrm1FacialRigInventorySchema = z.object({
  presetExpressions: z.array(z.string().trim().min(1).max(64)).max(128),
  customExpressions: z.array(z.string().trim().min(1).max(64)).max(256),
  hasJawBone: z.boolean(),
  eyeBones: z.object({ left: z.boolean(), right: z.boolean() }).strict(),
  lookAtType: z.enum(['bone', 'expression', 'none']),
}).strict().superRefine((inventory, ctx) => {
  const normalized = [...inventory.presetExpressions, ...inventory.customExpressions].map(normalizedName)
  if (new Set(normalized).size !== normalized.length) {
    ctx.addIssue({ code: 'custom', message: 'VRM preset/custom expression names must be unique after normalization', path: ['customExpressions'] })
  }
})
export type Vrm1FacialRigInventory = z.infer<typeof Vrm1FacialRigInventorySchema>

export interface FacialAdapterCapabilities {
  profile: 'gltf-morph-targets' | 'vrm1-expressions'
  /** At least one usable facial channel is exposed by this adapter. */
  supported: boolean
  /** Inventory/bindings cover the target profile; not asset approval or quality evidence. */
  structurallyComplete: boolean
  targetCount: number
  visemes: readonly FullVisemeName[]
  jaw: boolean
  blink: { bilateral: boolean; left: boolean; right: boolean }
  gaze: boolean
  emotions: readonly string[]
  missingForRequiredProfile: readonly string[]
}

export type FacialFrameApplyResult =
  | { applied: true }
  | { applied: false; reason: 'invalid_frame' | 'stale_sequence' | 'stale_frame' | 'unsupported_target' | 'unsupported_phoneme' }

export interface FacialAnimationAdapter {
  readonly id: string
  readonly capabilities: FacialAdapterCapabilities
  /** Caller schedules this against the associated audio clock; atMs is not a wall-clock timer. */
  applyFrame(input: unknown, expectedSequence: number): FacialFrameApplyResult
  applyPhoneme(input: unknown, expectedSequence: number): FacialFrameApplyResult
  update(deltaMs: number): void
  /** Optional amplitude-only jaw fallback; never phoneme-aligned lip-sync. */
  applyAudioEnvelope(level: number, deltaSeconds: number): number
  reset(): void
}

function normalizedName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function expressionAliases(viseme: FullVisemeName): readonly string[] {
  return [viseme, `viseme_${viseme}`, `mouth_${viseme}`]
}

function lookupExpression(names: readonly string[], candidates: readonly string[]): string | undefined {
  const accepted = new Set(candidates.map(normalizedName))
  return names.find((name) => accepted.has(normalizedName(name)))
}

function allExpressionNames(inventory: Vrm1FacialRigInventory): string[] {
  return [...inventory.presetExpressions, ...inventory.customExpressions]
}

function resolveVrmVisemes(inventory: Vrm1FacialRigInventory): Map<FullVisemeName, string> {
  const names = allExpressionNames(inventory)
  return new Map(FULL_VISEME_NAMES.flatMap((viseme) => {
    const found = lookupExpression(names, expressionAliases(viseme))
    return found ? [[viseme, found] as const] : []
  }))
}

function emotionCandidates(label: string): readonly string[] {
  const aliases: Record<string, readonly string[]> = {
    neutral: ['neutral'], happy: ['happy'], sad: ['sad'], angry: ['angry'], relaxed: ['relaxed'], surprised: ['surprised'],
    confident: ['confident'], thinking: ['thinking'], excited: ['excited', 'surprised'], caring: ['caring', 'relaxed'],
    serious: ['serious'], warm_smile: ['warm_smile', 'happy'], smile: ['smile', 'happy'], listening: ['listening'], speaking: ['speaking'],
  }
  return aliases[label] ?? [label]
}

function resolveEmotion(inventory: Vrm1FacialRigInventory, label: string): string | undefined {
  return lookupExpression(allExpressionNames(inventory), emotionCandidates(label))
}

function resolveExpression(inventory: Vrm1FacialRigInventory, name: string): string | undefined {
  return lookupExpression(allExpressionNames(inventory), [name])
}

const EMOTION_LABELS = [
  'neutral', 'happy', 'sad', 'angry', 'relaxed', 'surprised', 'confident', 'thinking', 'excited',
  'caring', 'serious', 'warm_smile', 'smile', 'listening', 'speaking',
] as const

function calculateVrmCapabilities(inventory: Vrm1FacialRigInventory): FacialAdapterCapabilities {
  const visemes = resolveVrmVisemes(inventory)
  const blink = {
    bilateral: Boolean(resolveExpression(inventory, 'blink')),
    left: Boolean(resolveExpression(inventory, 'blinkLeft')),
    right: Boolean(resolveExpression(inventory, 'blinkRight')),
  }
  const jaw = inventory.hasJawBone || Boolean(resolveExpression(inventory, 'jawOpen'))
  const gazeExpressions = VRM1_GAZE_PRESETS.every((name) => Boolean(resolveExpression(inventory, name)))
  const gaze = inventory.lookAtType === 'bone'
    ? inventory.eyeBones.left && inventory.eyeBones.right
    : inventory.lookAtType === 'expression' && gazeExpressions
  const emotions = VRM1_EMOTION_PRESETS.filter((name) => inventory.presetExpressions.some((candidate) => normalizedName(candidate) === normalizedName(name)))
  const missing: string[] = []
  for (const name of FULL_VISEME_NAMES) if (!visemes.has(name)) missing.push(`viseme:${name}`)
  if (!jaw) missing.push('jaw')
  if (!(blink.bilateral || (blink.left && blink.right))) missing.push('blink')
  if (!gaze) missing.push('gaze')
  for (const name of VRM1_EMOTION_PRESETS) if (!emotions.includes(name)) missing.push(`emotion:${name}`)
  const targetCount = visemes.size + Number(jaw) + Object.values(blink).filter(Boolean).length + Number(gaze) + emotions.length
  return {
    profile: 'vrm1-expressions',
    supported: targetCount > 0,
    structurallyComplete: missing.length === 0,
    targetCount,
    visemes: [...visemes.keys()],
    jaw,
    blink,
    gaze,
    emotions,
    missingForRequiredProfile: missing,
  }
}

function unsupportedVrmCapabilities(): FacialAdapterCapabilities {
  return {
    profile: 'vrm1-expressions', supported: false, structurallyComplete: false, targetCount: 0,
    visemes: [], jaw: false, blink: { bilateral: false, left: false, right: false }, gaze: false,
    emotions: [], missingForRequiredProfile: ['invalid_vrm1_inventory'],
  }
}

/** Reports structural channel coverage only; it cannot validate quality, rights, or runtime output. */
export function inspectVrm1FacialRig(input: unknown): FacialAdapterCapabilities {
  const parsed = Vrm1FacialRigInventorySchema.safeParse(input)
  return parsed.success ? calculateVrmCapabilities(parsed.data) : unsupportedVrmCapabilities()
}

export interface Vrm1FacialAnimationTarget {
  /** Inventory should be extracted from the loaded VRM expression manager/humanoid/LookAt. */
  inventory: Vrm1FacialRigInventory
  setExpression(name: string, weight: number): void
  /** Apply normalized jaw opening when the asset exposes a humanoid jaw bone. */
  setJawOpen?(weight: number): void
  /** Apply normalized look target in [-1, 1] when LookAt uses eye bones. */
  setLookAt?(horizontal: number, vertical: number): void
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function clampChannel(name: string, value: number): number {
  return name === 'gazeHorizontal' || name === 'gazeVertical'
    ? Math.max(-1, Math.min(1, value))
    : clamp01(value)
}

function makeTransitionController(write: (name: string, weight: number) => void) {
  let values = new Map<string, number>()
  let transition: { from: Map<string, number>; to: Map<string, number>; elapsed: number; duration: number } | null = null

  const schedule = (changes: Map<string, number>, durationMs: number) => {
    const from = new Map(values)
    const to = new Map(values)
    for (const [name, weight] of changes) to.set(name, clampChannel(name, weight))
    if (durationMs <= 0) {
      for (const [name, weight] of to) write(name, weight)
      values = to
      transition = null
      return
    }
    transition = { from, to, elapsed: 0, duration: durationMs }
  }

  const update = (deltaMs: number) => {
    if (!transition || !Number.isFinite(deltaMs) || deltaMs <= 0) return
    transition.elapsed = Math.min(transition.duration, transition.elapsed + Math.min(deltaMs, 250))
    const linear = transition.elapsed / transition.duration
    const eased = 1 - ((1 - linear) ** 3)
    const next = new Map<string, number>()
    for (const name of new Set([...transition.from.keys(), ...transition.to.keys()])) {
      const from = transition.from.get(name) ?? 0
      const to = transition.to.get(name) ?? 0
      const weight = from + (to - from) * eased
      write(name, weight)
      next.set(name, weight)
    }
    values = next
    if (linear >= 1) {
      values = transition.to
      transition = null
    }
  }

  const setImmediate = (name: string, weight: number) => {
    const next = clampChannel(name, weight)
    values.set(name, next)
    if (transition) {
      transition.from.set(name, next)
      transition.to.set(name, next)
    }
    write(name, next)
  }

  const reset = () => {
    const names = new Set([...values.keys(), ...(transition ? [...transition.from.keys(), ...transition.to.keys()] : [])])
    for (const name of names) write(name, 0)
    values = new Map()
    transition = null
  }

  return { schedule, update, setImmediate, reset }
}

function checkFrameOrder(
  sequence: number,
  atMs: number,
  expectedSequence: number,
  lastSequence: number,
  lastAtMs: number,
): FacialFrameApplyResult | null {
  if (sequence !== expectedSequence || sequence < lastSequence) return { applied: false, reason: 'stale_sequence' }
  if (sequence === lastSequence && atMs < lastAtMs) return { applied: false, reason: 'stale_frame' }
  return null
}

function makeUnsupportedAdapter(id: string, capabilities: FacialAdapterCapabilities): FacialAnimationAdapter {
  return {
    id,
    capabilities,
    applyFrame(input) {
      return FacialAnimationFrameSchema.safeParse(input).success
        ? { applied: false, reason: 'unsupported_target' }
        : { applied: false, reason: 'invalid_frame' }
    },
    applyPhoneme(input) {
      const parsed = PhonemeFrameSchema.safeParse(input)
      if (!parsed.success) return { applied: false, reason: 'invalid_frame' }
      return phonemeToViseme(parsed.data.phoneme)
        ? { applied: false, reason: 'unsupported_target' }
        : { applied: false, reason: 'unsupported_phoneme' }
    },
    update() {},
    applyAudioEnvelope() { return 0 },
    reset() {},
  }
}

/**
 * Replaceable VRM 1.0 expression adapter. A thin renderer-specific wrapper can
 * map three-vrm's expression manager, humanoid jaw and LookAt into this port.
 */
export function createVrm1FacialAnimationAdapter(target: Vrm1FacialAnimationTarget): FacialAnimationAdapter {
  const inventoryResult = Vrm1FacialRigInventorySchema.safeParse(target?.inventory)
  if (!inventoryResult.success || typeof target?.setExpression !== 'function') {
    return makeUnsupportedAdapter('vrm1-expression-manager', unsupportedVrmCapabilities())
  }

  const inventory = inventoryResult.data
  const baseCapabilities = calculateVrmCapabilities(inventory)
  const jawExpression = resolveExpression(inventory, 'jawOpen')
  const jawOperational = Boolean((inventory.hasJawBone && target.setJawOpen) || jawExpression)
  const gazeOperational = Boolean(
    (inventory.lookAtType === 'bone' && inventory.eyeBones.left && inventory.eyeBones.right && target.setLookAt) ||
    (inventory.lookAtType === 'expression' && VRM1_GAZE_PRESETS.every((name) => resolveExpression(inventory, name))),
  )
  const missing = baseCapabilities.missingForRequiredProfile.filter((item) => item !== 'jaw' && item !== 'gaze')
  if (!jawOperational) missing.push('jaw')
  if (!gazeOperational) missing.push('gaze')
  const hasBlinkChannel = baseCapabilities.blink.bilateral || baseCapabilities.blink.left || baseCapabilities.blink.right
  const hasGazeChannel = gazeOperational || (
    inventory.lookAtType === 'expression' && VRM1_GAZE_PRESETS.some((name) => resolveExpression(inventory, name))
  )
  const hasEmotionChannel = EMOTION_LABELS.some((label) => label !== 'neutral' && resolveEmotion(inventory, label))
  const capabilities: FacialAdapterCapabilities = {
    ...baseCapabilities,
    supported: baseCapabilities.visemes.length > 0 || jawOperational || hasBlinkChannel || hasGazeChannel || hasEmotionChannel,
    structurallyComplete: missing.length === 0,
    targetCount: baseCapabilities.targetCount - Number(baseCapabilities.jaw && !jawOperational) - Number(baseCapabilities.gaze && !gazeOperational),
    jaw: jawOperational,
    gaze: gazeOperational,
    missingForRequiredProfile: missing,
  }
  if (!capabilities.supported) return makeUnsupportedAdapter('vrm1-expression-manager', capabilities)

  const expressionNames = allExpressionNames(inventory)
  const visemeTargets = resolveVrmVisemes(inventory)
  const blinkTargets = {
    bilateral: resolveExpression(inventory, 'blink'),
    left: resolveExpression(inventory, 'blinkLeft'),
    right: resolveExpression(inventory, 'blinkRight'),
  }
  const gazeTargets = Object.fromEntries(VRM1_GAZE_PRESETS.map((name) => [name, resolveExpression(inventory, name)])) as Record<(typeof VRM1_GAZE_PRESETS)[number], string | undefined>
  const emotionTargets = new Set(EMOTION_LABELS.flatMap((label) => {
    const expression = resolveEmotion(inventory, label)
    return expression ? [expression] : []
  }))
  const managedExpressions = new Set<string>([
    ...visemeTargets.values(),
    ...Object.values(blinkTargets).filter((name): name is string => Boolean(name)),
    ...Object.values(gazeTargets).filter((name): name is string => Boolean(name)),
    ...emotionTargets,
    ...(jawExpression ? [jawExpression] : []),
  ])

  let gazeHorizontal = 0
  let gazeVertical = 0
  let audioWeight = 0
  let lastSequence = 0
  let lastAtMs = -1

  const write = (channel: string, weight: number) => {
    if (channel === 'jawOpen') {
      if (inventory.hasJawBone && target.setJawOpen) target.setJawOpen(clamp01(weight))
      else if (jawExpression) target.setExpression(jawExpression, clamp01(weight))
      return
    }
    if (channel === 'gazeHorizontal') {
      gazeHorizontal = Math.max(-1, Math.min(1, weight))
      target.setLookAt?.(gazeHorizontal, gazeVertical)
      return
    }
    if (channel === 'gazeVertical') {
      gazeVertical = Math.max(-1, Math.min(1, weight))
      target.setLookAt?.(gazeHorizontal, gazeVertical)
      return
    }
    if (channel.startsWith('expression:')) {
      const name = channel.slice('expression:'.length)
      if (managedExpressions.has(name) && expressionNames.includes(name)) target.setExpression(name, clamp01(weight))
    }
  }
  const transition = makeTransitionController(write)

  const addEmotionChanges = (changes: Map<string, number>, label: string, weight: number): boolean => {
    for (const name of emotionTargets) changes.set(`expression:${name}`, 0)
    if (label === 'neutral') return true
    const expression = resolveEmotion(inventory, label)
    if (!expression) return weight === 0
    changes.set(`expression:${expression}`, clamp01(weight))
    return true
  }

  const addGazeChanges = (changes: Map<string, number>, horizontal: number, vertical: number): boolean => {
    if (inventory.lookAtType === 'bone') {
      if (!target.setLookAt || !capabilities.gaze) return horizontal === 0 && vertical === 0
      changes.set('gazeHorizontal', horizontal)
      changes.set('gazeVertical', vertical)
      return true
    }
    if (inventory.lookAtType !== 'expression') return horizontal === 0 && vertical === 0
    const axes: Array<[keyof typeof gazeTargets, number]> = [
      ['lookLeft', Math.max(0, -horizontal)], ['lookRight', Math.max(0, horizontal)],
      ['lookUp', Math.max(0, vertical)], ['lookDown', Math.max(0, -vertical)],
    ]
    for (const [name] of axes) if (gazeTargets[name]) changes.set(`expression:${gazeTargets[name]}`, 0)
    for (const [name, weight] of axes) {
      const expression = gazeTargets[name]
      if (weight > 0 && !expression) return false
      if (expression) changes.set(`expression:${expression}`, weight)
    }
    return true
  }

  const addBlinkChanges = (changes: Map<string, number>, left: number, right: number): boolean => {
    if (blinkTargets.left || blinkTargets.right) {
      if ((left > 0 && !blinkTargets.left) || (right > 0 && !blinkTargets.right)) return false
      if (blinkTargets.bilateral) changes.set(`expression:${blinkTargets.bilateral}`, 0)
      if (blinkTargets.left) changes.set(`expression:${blinkTargets.left}`, clamp01(left))
      if (blinkTargets.right) changes.set(`expression:${blinkTargets.right}`, clamp01(right))
      return true
    }
    if (left === right && blinkTargets.bilateral) {
      changes.set(`expression:${blinkTargets.bilateral}`, clamp01(left))
      return true
    }
    return left === 0 && right === 0
  }

  const applyFrame = (input: unknown, expectedSequence: number): FacialFrameApplyResult => {
    const parsed = FacialAnimationFrameSchema.safeParse(input)
    if (!parsed.success) return { applied: false, reason: 'invalid_frame' }
    const frame = parsed.data
    const stale = checkFrameOrder(frame.sequence, frame.atMs, expectedSequence, lastSequence, lastAtMs)
    if (stale) return stale
    const changes = new Map<string, number>()

    if (frame.visemes !== undefined) {
      for (const name of visemeTargets.values()) changes.set(`expression:${name}`, 0)
      for (const [name, weight] of Object.entries(frame.visemes)) {
        if (weight === undefined) continue
        const expression = visemeTargets.get(name as FullVisemeName)
        if (weight > 0 && !expression) return { applied: false, reason: 'unsupported_target' }
        if (expression) changes.set(`expression:${expression}`, weight)
      }
    }
    if (frame.jawOpen !== undefined) {
      if (frame.jawOpen > 0 && !capabilities.jaw) return { applied: false, reason: 'unsupported_target' }
      if (capabilities.jaw) changes.set('jawOpen', frame.jawOpen)
    }
    if (frame.blink !== undefined) {
      if (!addBlinkChanges(changes, frame.blink.left ?? 0, frame.blink.right ?? 0)) {
        return { applied: false, reason: 'unsupported_target' }
      }
    }
    if (frame.gaze !== undefined && !addGazeChanges(changes, frame.gaze.horizontal, frame.gaze.vertical)) {
      return { applied: false, reason: 'unsupported_target' }
    }
    if (frame.face?.gaze !== undefined) {
      const direction = frame.face.gaze
      const [horizontal, vertical] = direction === 'left' ? [-1, 0] : direction === 'right' ? [1, 0]
        : direction === 'up' ? [0, 1] : direction === 'down' ? [0, -1] : [0, 0]
      if (!addGazeChanges(changes, horizontal, vertical)) return { applied: false, reason: 'unsupported_target' }
    }
    if (frame.face?.blink !== undefined) {
      const value = frame.face.blink ? 1 : 0
      if (!addBlinkChanges(changes, value, value)) return { applied: false, reason: 'unsupported_target' }
    }
    if (frame.face?.expression !== undefined && !addEmotionChanges(changes, frame.face.expression, 1)) {
      return { applied: false, reason: 'unsupported_target' }
    }
    if (frame.emotion !== undefined && !addEmotionChanges(changes, frame.emotion.label, frame.emotion.intensity)) {
      return { applied: false, reason: 'unsupported_target' }
    }

    transition.schedule(changes, frame.transitionMs ?? 0)
    lastSequence = frame.sequence
    lastAtMs = frame.atMs
    return { applied: true }
  }

  const applyPhoneme = (input: unknown, expectedSequence: number): FacialFrameApplyResult => {
    const parsed = PhonemeFrameSchema.safeParse(input)
    if (!parsed.success) return { applied: false, reason: 'invalid_frame' }
    const viseme = phonemeToViseme(parsed.data.phoneme)
    if (!viseme) return { applied: false, reason: 'unsupported_phoneme' }
    return applyFrame({
      sequence: parsed.data.sequence,
      atMs: parsed.data.atMs,
      transitionMs: parsed.data.transitionMs ?? 0,
      visemes: { [viseme]: parsed.data.weight },
    }, expectedSequence)
  }

  return {
    id: 'vrm1-expression-manager',
    capabilities,
    applyFrame,
    applyPhoneme,
    update(deltaMs) { transition.update(deltaMs) },
    applyAudioEnvelope(level, deltaSeconds) {
      if (!capabilities.jaw || !Number.isFinite(level) || !Number.isFinite(deltaSeconds) || deltaSeconds < 0) return 0
      const next = clamp01(level)
      const blend = 1 - Math.exp(-Math.min(deltaSeconds, 0.25) * 14)
      audioWeight = clamp01(audioWeight + (next - audioWeight) * blend)
      transition.setImmediate('jawOpen', audioWeight)
      return audioWeight
    },
    reset() {
      transition.reset()
      audioWeight = 0
      if (capabilities.jaw) write('jawOpen', 0)
      if (inventory.lookAtType === 'bone' && capabilities.gaze && target.setLookAt) {
        gazeHorizontal = 0
        gazeVertical = 0
        target.setLookAt(0, 0)
      }
      for (const name of managedExpressions) target.setExpression(name, 0)
      // Invalidate the active sequence; any later turn has a strictly higher sequence.
      lastAtMs = Number.MAX_SAFE_INTEGER
    },
  }
}

/** Adapter for the current generic GLB path; it never claims full phoneme sync. */
export function createMorphTargetFacialAnimationAdapter(root: MorphRootLike): FacialAnimationAdapter {
  const rig = inspectFacialRig(root)
  const basicVisemes = BASIC_VISEMES.filter((name) => name !== 'jawOpen') as BasicVisemeName[]
  const supportedVisemes = basicVisemes.filter((name) => rig.bindings[name].length > 0)
  const missing = FULL_VISEME_NAMES.filter((name) => !supportedVisemes.includes(name as BasicVisemeName)).map((name) => `viseme:${name}`)
  if (!rig.bindings.jawOpen.length) missing.push('jaw')
  missing.push('blink', 'gaze', ...VRM1_EMOTION_PRESETS.map((name) => `emotion:${name}`))
  const capabilities: FacialAdapterCapabilities = {
    profile: 'gltf-morph-targets',
    supported: rig.supported,
    structurallyComplete: false,
    targetCount: rig.targetCount,
    visemes: supportedVisemes as FullVisemeName[],
    jaw: rig.bindings.jawOpen.length > 0,
    blink: { bilateral: false, left: false, right: false },
    gaze: false,
    emotions: [],
    missingForRequiredProfile: missing,
  }
  let audioWeight = 0
  let lastSequence = 0
  let lastAtMs = -1

  const applyFrame = (input: unknown, expectedSequence: number): FacialFrameApplyResult => {
    const parsed = FacialAnimationFrameSchema.safeParse(input)
    if (!parsed.success) return { applied: false, reason: 'invalid_frame' }
    const frame = parsed.data
    const stale = checkFrameOrder(frame.sequence, frame.atMs, expectedSequence, lastSequence, lastAtMs)
    if (stale) return stale
    if (!capabilities.supported) return { applied: false, reason: 'unsupported_target' }
    if (frame.face || frame.emotion || frame.gaze || frame.blink) return { applied: false, reason: 'unsupported_target' }

    const weights: Partial<Record<BasicVisemeName, number>> = {}
    for (const [name, weight] of Object.entries(frame.visemes ?? {})) {
      if (weight === undefined) continue
      if (!BASIC_VISEMES.includes(name as BasicVisemeName)) {
        if (weight > 0) return { applied: false, reason: 'unsupported_target' }
        continue
      }
      if (weight > 0 && !rig.bindings[name as BasicVisemeName].length) return { applied: false, reason: 'unsupported_target' }
      if (rig.bindings[name as BasicVisemeName].length) weights[name as BasicVisemeName] = weight
    }
    if (frame.jawOpen !== undefined) {
      if (frame.jawOpen > 0 && !capabilities.jaw) return { applied: false, reason: 'unsupported_target' }
      if (capabilities.jaw) weights.jawOpen = frame.jawOpen
    }

    const applied = Object.keys(weights).length === 0
      ? (resetFacialRig(rig), { applied: true as const })
      : applyVisemeFrame(rig, { sequence: frame.sequence, atMs: frame.atMs, weights }, expectedSequence)
    if (!applied.applied) return { applied: false, reason: 'unsupported_target' }
    lastSequence = frame.sequence
    lastAtMs = frame.atMs
    return { applied: true }
  }

  const applyPhoneme = (input: unknown, expectedSequence: number): FacialFrameApplyResult => {
    const parsed = PhonemeFrameSchema.safeParse(input)
    if (!parsed.success) return { applied: false, reason: 'invalid_frame' }
    const viseme = phonemeToViseme(parsed.data.phoneme)
    if (!viseme) return { applied: false, reason: 'unsupported_phoneme' }
    if (!BASIC_VISEMES.includes(viseme as BasicVisemeName) && parsed.data.weight > 0) {
      return { applied: false, reason: 'unsupported_target' }
    }
    return applyFrame({
      sequence: parsed.data.sequence,
      atMs: parsed.data.atMs,
      transitionMs: parsed.data.transitionMs ?? 0,
      visemes: { [viseme]: parsed.data.weight },
    }, expectedSequence)
  }

  return {
    id: 'gltf-morph-targets',
    capabilities,
    applyFrame,
    applyPhoneme,
    update() {},
    applyAudioEnvelope(level, deltaSeconds) {
      if (!capabilities.jaw) return 0
      audioWeight = applyMorphAudioEnvelope(rig, level, deltaSeconds, audioWeight)
      return audioWeight
    },
    reset() {
      resetFacialRig(rig)
      audioWeight = 0
      // Invalidate the active sequence; any later turn has a strictly higher sequence.
      lastAtMs = Number.MAX_SAFE_INTEGER
    },
  }
}
