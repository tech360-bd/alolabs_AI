import { z } from 'zod'

export const VISEME_NAMES = ['jawOpen', 'aa', 'ih', 'ou', 'ee', 'oh'] as const
export type VisemeName = (typeof VISEME_NAMES)[number]

const VisemeWeightsSchema = z.object({
  jawOpen: z.number().min(0).max(1).optional(),
  aa: z.number().min(0).max(1).optional(),
  ih: z.number().min(0).max(1).optional(),
  ou: z.number().min(0).max(1).optional(),
  ee: z.number().min(0).max(1).optional(),
  oh: z.number().min(0).max(1).optional(),
}).strict().refine(
  (weights) => Object.keys(weights).length > 0,
  'viseme frame must provide at least one known bounded weight',
)

export const VisemeFrameSchema = z.object({
  sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  atMs: z.number().int().nonnegative().max(600_000),
  weights: VisemeWeightsSchema,
}).strict()
export type VisemeFrame = z.infer<typeof VisemeFrameSchema>

/** Minimal Three.js-compatible surface; keeps the animation contract renderer-agnostic. */
export interface MorphMeshLike {
  morphTargetDictionary?: Record<string, number>
  morphTargetInfluences?: number[]
}

export interface MorphRootLike {
  traverse(visitor: (object: unknown) => void): void
}

export interface MorphBinding {
  mesh: MorphMeshLike
  index: number
}

export interface FacialRigCapability {
  supported: boolean
  targetCount: number
  bindings: Readonly<Record<VisemeName, readonly MorphBinding[]>>
  reason?: 'no_compatible_viseme_or_mouth_morphs'
}

const TARGET_ALIASES: Record<VisemeName, ReadonlySet<string>> = {
  jawOpen: new Set(['jawopen', 'mouthopen', 'mouthopening', 'jawopen01']),
  aa: new Set(['aa', 'visemeaa', 'mouthaa']),
  ih: new Set(['ih', 'visemeih', 'mouthih']),
  ou: new Set(['ou', 'visemeou', 'mouthou']),
  ee: new Set(['ee', 'visemee', 'visemeee', 'mouthee']),
  oh: new Set(['oh', 'visemeoh', 'mouthoh']),
}

function normalizedName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function emptyBindings(): Record<VisemeName, MorphBinding[]> {
  return { jawOpen: [], aa: [], ih: [], ou: [], ee: [], oh: [] }
}

/**
 * Inspect the loaded avatar itself. Skeletal bones alone do not satisfy this
 * capability; a compatible mouth/viseme morph target must be present.
 */
export function inspectFacialRig(root: MorphRootLike): FacialRigCapability {
  const bindings = emptyBindings()
  root.traverse((value) => {
    if (!value || typeof value !== 'object') return
    const mesh = value as MorphMeshLike
    if (!mesh.morphTargetDictionary || !Array.isArray(mesh.morphTargetInfluences)) return
    const seen = new Set<string>()
    for (const [name, index] of Object.entries(mesh.morphTargetDictionary)) {
      if (!Number.isInteger(index) || index < 0 || index >= mesh.morphTargetInfluences.length) continue
      const normalized = normalizedName(name)
      for (const viseme of VISEME_NAMES) {
        if (TARGET_ALIASES[viseme].has(normalized) && !seen.has(`${viseme}:${index}`)) {
          bindings[viseme].push({ mesh, index })
          seen.add(`${viseme}:${index}`)
        }
      }
    }
  })
  const targetCount = VISEME_NAMES.reduce((total, name) => total + bindings[name].length, 0)
  return {
    supported: targetCount > 0,
    targetCount,
    bindings,
    ...(targetCount === 0 ? { reason: 'no_compatible_viseme_or_mouth_morphs' as const } : {}),
  }
}

function setBinding(binding: MorphBinding, weight: number): void {
  const influences = binding.mesh.morphTargetInfluences
  if (!influences || binding.index >= influences.length) return
  influences[binding.index] = Math.max(0, Math.min(1, weight))
}

/** Smoothly animate jaw/mouth opening from the real playback RMS envelope. */
export function applyAudioEnvelope(
  capability: FacialRigCapability,
  level: number,
  deltaSeconds: number,
  previousWeight: number,
): number {
  if (!capability.supported || !Number.isFinite(level) || !Number.isFinite(deltaSeconds) || !Number.isFinite(previousWeight) || deltaSeconds < 0) return 0
  const targets = capability.bindings.jawOpen.length > 0 ? capability.bindings.jawOpen : capability.bindings.aa
  const target = Math.max(0, Math.min(1, level))
  const blend = 1 - Math.exp(-Math.min(deltaSeconds, 0.25) * 14)
  const weight = Math.max(0, Math.min(1, previousWeight + (target - previousWeight) * blend))
  for (const binding of targets) setBinding(binding, weight)
  for (const name of VISEME_NAMES) {
    if (name === 'jawOpen' || (capability.bindings.jawOpen.length === 0 && name === 'aa')) continue
    for (const binding of capability.bindings[name]) setBinding(binding, 0)
  }
  return weight
}

export type VisemeApplyResult = { applied: true } | { applied: false; reason: 'stale_sequence' | 'unsupported_viseme' }

/** Apply a provider-supplied, time-aligned viseme frame only to a compatible rig. */
export function applyVisemeFrame(
  capability: FacialRigCapability,
  frameInput: unknown,
  expectedSequence: number,
): VisemeApplyResult {
  const parsed = VisemeFrameSchema.safeParse(frameInput)
  if (!parsed.success || !capability.supported) return { applied: false, reason: 'unsupported_viseme' }
  const frame = parsed.data
  if (frame.sequence !== expectedSequence) return { applied: false, reason: 'stale_sequence' }
  const missing = Object.entries(frame.weights).some(([name, weight]) => weight > 0 && capability.bindings[name as VisemeName].length === 0)
  if (missing) return { applied: false, reason: 'unsupported_viseme' }
  for (const name of VISEME_NAMES) {
    const weight = frame.weights[name] ?? 0
    for (const binding of capability.bindings[name]) setBinding(binding, weight)
  }
  return { applied: true }
}

/** Reset a compatible rig after speech stops or a turn is cancelled. */
export function resetFacialRig(capability: FacialRigCapability): void {
  for (const name of VISEME_NAMES) {
    for (const binding of capability.bindings[name]) setBinding(binding, 0)
  }
}
