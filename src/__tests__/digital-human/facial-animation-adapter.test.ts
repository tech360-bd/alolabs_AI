import { describe, expect, it, vi } from 'vitest'
import {
  createMorphTargetFacialAnimationAdapter,
  createVrm1FacialAnimationAdapter,
  FacialAnimationFrameSchema,
  FULL_VISEME_NAMES,
  inspectVrm1FacialRig,
  phonemeToViseme,
  PhonemeFrameSchema,
  VRM1_BLINK_PRESETS,
  VRM1_EMOTION_PRESETS,
  VRM1_GAZE_PRESETS,
  VRM1_VOWEL_PRESETS,
  type Vrm1FacialRigInventory,
} from '@/lib/digital-human/facial-animation-adapter'
import type { MorphMeshLike } from '@/lib/digital-human/facial-animation'

const allVrmVisemes = FULL_VISEME_NAMES.map((name) =>
  (VRM1_VOWEL_PRESETS as readonly string[]).includes(name) ? name : `viseme_${name}`,
)

function completeInventory(overrides: Partial<Vrm1FacialRigInventory> = {}): Vrm1FacialRigInventory {
  return {
    presetExpressions: [
      ...VRM1_VOWEL_PRESETS,
      ...VRM1_EMOTION_PRESETS,
      ...VRM1_BLINK_PRESETS,
      ...VRM1_GAZE_PRESETS,
    ],
    customExpressions: [
      ...allVrmVisemes.filter((name) => !VRM1_VOWEL_PRESETS.includes(name as (typeof VRM1_VOWEL_PRESETS)[number])),
      'blinkLeft', 'blinkRight', 'vendor_unmanaged',
    ],
    hasJawBone: true,
    eyeBones: { left: false, right: false },
    lookAtType: 'expression',
    ...overrides,
  }
}

function makeTarget(inventory = completeInventory()) {
  const expressions = new Map<string, number>()
  const setExpression = vi.fn((name: string, weight: number) => expressions.set(name, weight))
  const setJawOpen = vi.fn()
  const setLookAt = vi.fn()
  return {
    inventory,
    expressions,
    setExpression,
    setJawOpen,
    setLookAt,
    adapter: createVrm1FacialAnimationAdapter({ inventory, setExpression, setJawOpen, setLookAt }),
  }
}

describe('replaceable facial-animation adapters', () => {
  it('validates bounded, timed 15-viseme and phoneme frames', () => {
    expect(FacialAnimationFrameSchema.safeParse({ sequence: 1, atMs: 20, visemes: { pp: 0.8, aa: 0.2 } }).success).toBe(true)
    expect(FacialAnimationFrameSchema.safeParse({ sequence: 1, atMs: 20, gaze: { horizontal: 1, vertical: -1 } }).success).toBe(true)
    expect(FacialAnimationFrameSchema.safeParse({ sequence: 1, atMs: 20, visemes: {} }).success).toBe(false)
    expect(FacialAnimationFrameSchema.safeParse({ sequence: 1, atMs: 20, visemes: { unknown: 1 } }).success).toBe(false)
    expect(FacialAnimationFrameSchema.safeParse({ sequence: 1, atMs: 20, jawOpen: 1.01 }).success).toBe(false)
    expect(FacialAnimationFrameSchema.safeParse({ sequence: 1, atMs: 20, blink: { left: 0.5, right: 2 } }).success).toBe(false)
    expect(FacialAnimationFrameSchema.safeParse({ sequence: 1, atMs: 20, emotion: { label: 'happy', intensity: 0.5 }, surprise: true }).success).toBe(false)
    expect(PhonemeFrameSchema.safeParse({ sequence: 1, atMs: 20, phoneme: 'AA1' }).data).toMatchObject({ weight: 1 })
    expect(PhonemeFrameSchema.safeParse({ sequence: 1, atMs: 20, phoneme: 'aa', weight: -0.1 }).success).toBe(false)
    expect(PhonemeFrameSchema.safeParse({ sequence: 0, atMs: 20, phoneme: 'aa' }).success).toBe(false)
  })

  it('maps supplied ARPAbet and IPA tokens coarsely without pretending to infer phonemes', () => {
    expect(phonemeToViseme('AA1')).toBe('aa')
    expect(phonemeToViseme('/t͡ʃ/')).toBe('ch')
    expect(phonemeToViseme('[ɖʰ]')).toBe('dd')
    expect(phonemeToViseme('ŋ')).toBe('kk')
    expect(phonemeToViseme('sil')).toBe('sil')
    expect(phonemeToViseme('not-a-phoneme')).toBeNull()
  })

  it('reports a complete structural profile only when visemes, jaw, blink, gaze and VRM emotions are all present', () => {
    const inventory = completeInventory()
    expect(inspectVrm1FacialRig(inventory)).toMatchObject({
      supported: true,
      structurallyComplete: true,
      targetCount: expect.any(Number),
      visemes: FULL_VISEME_NAMES,
      jaw: true,
      blink: { bilateral: true, left: true, right: true },
      gaze: true,
      emotions: VRM1_EMOTION_PRESETS,
      missingForRequiredProfile: [],
    })

    const partial = inspectVrm1FacialRig({
      presetExpressions: [...VRM1_VOWEL_PRESETS],
      customExpressions: [],
      hasJawBone: false,
      eyeBones: { left: false, right: false },
      lookAtType: 'none',
    })
    expect(partial.supported).toBe(true)
    expect(partial.structurallyComplete).toBe(false)
    expect(partial.missingForRequiredProfile).toContain('viseme:pp')
    expect(partial.missingForRequiredProfile).toContain('jaw')
    expect(partial.missingForRequiredProfile).toContain('blink')
    expect(partial.missingForRequiredProfile).toContain('gaze')
    expect(partial.missingForRequiredProfile).toContain('emotion:happy')

    expect(inspectVrm1FacialRig({ ...inventory, customExpressions: [...inventory.customExpressions, 'VISEME-PP'] }))
      .toMatchObject({ supported: false, structurallyComplete: false, missingForRequiredProfile: ['invalid_vrm1_inventory'] })
  })

  it('checks that declared jaw and eye-bone capabilities have working renderer bindings', () => {
    const inventory = completeInventory({
      presetExpressions: [...VRM1_VOWEL_PRESETS, ...VRM1_EMOTION_PRESETS, ...VRM1_BLINK_PRESETS],
      hasJawBone: true,
      eyeBones: { left: true, right: true },
      lookAtType: 'bone',
    })
    const adapter = createVrm1FacialAnimationAdapter({
      inventory,
      setExpression: vi.fn(),
    })
    expect(adapter.capabilities.supported).toBe(true)
    expect(adapter.capabilities.structurallyComplete).toBe(false)
    expect(adapter.capabilities.jaw).toBe(false)
    expect(adapter.capabilities.gaze).toBe(false)
    expect(adapter.capabilities.missingForRequiredProfile).toContain('jaw')
    expect(adapter.capabilities.missingForRequiredProfile).toContain('gaze')
  })

  it('applies phoneme-aligned visemes only for the current sequence and monotonic audio offset', () => {
    const target = makeTarget()
    expect(target.adapter.applyPhoneme({ sequence: 7, atMs: 10, phoneme: 'P' }, 7)).toEqual({ applied: true })
    expect(target.expressions.get('viseme_pp')).toBe(1)
    expect(target.adapter.applyPhoneme({ sequence: 6, atMs: 20, phoneme: 'AA' }, 7))
      .toEqual({ applied: false, reason: 'stale_sequence' })
    expect(target.adapter.applyPhoneme({ sequence: 7, atMs: 20, phoneme: 'AA' }, 7))
      .toEqual({ applied: true })
    expect(target.expressions.get('aa')).toBe(1)
    expect(target.adapter.applyPhoneme({ sequence: 7, atMs: 19, phoneme: 'AA' }, 7))
      .toEqual({ applied: false, reason: 'stale_frame' })
    expect(target.adapter.applyPhoneme({ sequence: 7, atMs: 30, phoneme: 'unsupported' }, 7))
      .toEqual({ applied: false, reason: 'unsupported_phoneme' })
  })

  it('fails atomically when a mapped viseme is absent and does not consume its audio timestamp', () => {
    const inventory = completeInventory({
      customExpressions: allVrmVisemes.filter((name) =>
        name !== 'viseme_pp' && !(VRM1_VOWEL_PRESETS as readonly string[]).includes(name)),
    })
    const target = makeTarget(inventory)
    expect(target.adapter.applyFrame({ sequence: 2, atMs: 80, visemes: { pp: 1, aa: 0.5 } }, 2))
      .toEqual({ applied: false, reason: 'unsupported_target' })
    expect(target.setExpression).not.toHaveBeenCalled()
    expect(target.adapter.applyFrame({ sequence: 2, atMs: 50, visemes: { aa: 0.5 } }, 2))
      .toEqual({ applied: true })
    expect(target.expressions.get('aa')).toBe(0.5)
  })

  it('transitions emotions and gaze, supports bilateral or independent blinking, and resets only managed outputs', () => {
    const target = makeTarget()
    const adapter = target.adapter
    expect(adapter.applyFrame({
      sequence: 3, atMs: 0, transitionMs: 100,
      emotion: { label: 'happy', intensity: 1 },
      blink: { left: 0.4, right: 0.9 },
      gaze: { horizontal: 1, vertical: -1 },
    }, 3)).toEqual({ applied: true })
    expect(target.expressions.get('happy')).toBeUndefined()
    adapter.update(50)
    expect(target.expressions.get('happy')).toBeCloseTo(0.875)
    expect(target.expressions.get('blinkLeft')).toBeCloseTo(0.35)
    expect(target.expressions.get('blinkRight')).toBeCloseTo(0.7875)
    expect(target.expressions.get('lookRight')).toBeCloseTo(0.875)
    expect(target.expressions.get('lookDown')).toBeCloseTo(0.875)
    adapter.update(50)
    expect(target.expressions.get('happy')).toBe(1)
    expect(target.expressions.get('blinkLeft')).toBe(0.4)
    expect(target.expressions.get('lookRight')).toBe(1)

    target.setExpression.mockClear()
    adapter.reset()
    expect(target.setJawOpen).toHaveBeenCalledWith(0)
    expect(target.setLookAt).not.toHaveBeenCalled()
    expect(target.setExpression).not.toHaveBeenCalledWith('vendor_unmanaged', 0)
    expect(adapter.applyPhoneme({ sequence: 3, atMs: 1, phoneme: 'AA' }, 3))
      .toEqual({ applied: false, reason: 'stale_frame' })
    expect(adapter.applyPhoneme({ sequence: 4, atMs: 0, phoneme: 'AA' }, 4)).toEqual({ applied: true })
  })

  it('preserves signed gaze coordinates when transitioning through humanoid eye bones', () => {
    const inventory = completeInventory({
      presetExpressions: [...VRM1_VOWEL_PRESETS, ...VRM1_EMOTION_PRESETS, ...VRM1_BLINK_PRESETS],
      hasJawBone: true,
      eyeBones: { left: true, right: true },
      lookAtType: 'bone',
    })
    const target = makeTarget(inventory)
    expect(target.adapter.capabilities.gaze).toBe(true)
    expect(target.adapter.applyFrame({
      sequence: 5, atMs: 0, transitionMs: 100,
      gaze: { horizontal: -1, vertical: 1 },
    }, 5)).toEqual({ applied: true })
    target.adapter.update(100)
    expect(target.setLookAt).toHaveBeenLastCalledWith(-1, 1)
  })

  it('keeps audio-envelope fallback separate from phoneme visemes and requires a jaw target', () => {
    const target = makeTarget()
    const moved = target.adapter.applyAudioEnvelope(0.8, 1 / 60)
    expect(moved).toBeGreaterThan(0)
    expect(target.setJawOpen).toHaveBeenCalledWith(moved)
    expect(target.expressions.get('aa')).toBeUndefined()

    const aaOnly = createMorphTargetFacialAnimationAdapter({
      traverse(visitor) {
        const mesh: MorphMeshLike = {
          morphTargetDictionary: { aa: 0 },
          morphTargetInfluences: [0],
        }
        visitor(mesh)
      },
    })
    expect(aaOnly.capabilities).toMatchObject({ supported: true, jaw: false, structurallyComplete: false })
    expect(aaOnly.applyAudioEnvelope(1, 0.1)).toBe(0)
  })

  it('uses the generic morph adapter only for targets the loaded mesh actually provides', () => {
    const influences = [0, 0]
    const adapter = createMorphTargetFacialAnimationAdapter({
      traverse(visitor) {
        const mesh: MorphMeshLike = {
          morphTargetDictionary: { jawOpen: 0, viseme_aa: 1 },
          morphTargetInfluences: influences,
        }
        visitor(mesh)
      },
    })
    expect(adapter.capabilities).toMatchObject({ supported: true, structurallyComplete: false, jaw: true, visemes: ['aa'] })
    expect(adapter.applyPhoneme({ sequence: 1, atMs: 0, phoneme: 'AA' }, 1)).toEqual({ applied: true })
    expect(influences).toEqual([0, 1])
    expect(adapter.applyPhoneme({ sequence: 1, atMs: 10, phoneme: 'P' }, 1))
      .toEqual({ applied: false, reason: 'unsupported_target' })
    expect(influences).toEqual([0, 1])
    expect(adapter.applyFrame({ sequence: 1, atMs: 10, jawOpen: 0 }, 1)).toEqual({ applied: true })
    expect(adapter.applyFrame({ sequence: 1, atMs: 5, jawOpen: 1 }, 1))
      .toEqual({ applied: false, reason: 'stale_frame' })
    adapter.reset()
    expect(influences).toEqual([0, 0])
    expect(adapter.applyPhoneme({ sequence: 1, atMs: 11, phoneme: 'AA' }, 1))
      .toEqual({ applied: false, reason: 'stale_frame' })
  })
})
