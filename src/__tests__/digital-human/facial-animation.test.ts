import { describe, expect, it } from 'vitest'
import {
  applyAudioEnvelope,
  applyVisemeFrame,
  inspectFacialRig,
  resetFacialRig,
  VisemeFrameSchema,
  type MorphMeshLike,
} from '@/lib/digital-human/facial-animation'

function rootOf(...objects: MorphMeshLike[]) {
  return { traverse(visitor: (object: unknown) => void) { objects.forEach(visitor) } }
}

describe('audio-driven facial animation contract', () => {
  it('validates bounded sparse viseme frames and rejects unknown or empty weights', () => {
    expect(VisemeFrameSchema.safeParse({ sequence: 2, atMs: 40, weights: { jawOpen: 0.6 } }).success).toBe(true)
    expect(VisemeFrameSchema.safeParse({ sequence: 2, atMs: 40, weights: { aa: 0.2, oh: 0.8 } }).success).toBe(true)
    expect(VisemeFrameSchema.safeParse({ sequence: 2, atMs: 40, weights: {} }).success).toBe(false)
    expect(VisemeFrameSchema.safeParse({ sequence: 2, atMs: 40, weights: { blink: 1 } }).success).toBe(false)
    expect(VisemeFrameSchema.safeParse({ sequence: 0, atMs: 40, weights: { aa: 0.2 } }).success).toBe(false)
    expect(VisemeFrameSchema.safeParse({ sequence: 2, atMs: 600_001, weights: { aa: 0.2 } }).success).toBe(false)
    expect(VisemeFrameSchema.safeParse({ sequence: 2, atMs: 40, weights: { aa: 1.01 } }).success).toBe(false)
  })

  it('detects only compatible mouth morph targets whose indices exist on a loaded mesh', () => {
    const mesh: MorphMeshLike = {
      morphTargetDictionary: { jawOpen: 0, viseme_aa: 1, blinkLeft: 2, mouthOh: 9 },
      morphTargetInfluences: [0, 0, 0],
    }
    const rig = inspectFacialRig(rootOf(mesh))
    expect(rig).toMatchObject({ supported: true, targetCount: 2 })
    expect(rig.bindings.jawOpen).toHaveLength(1)
    expect(rig.bindings.aa).toHaveLength(1)
    expect(rig.bindings.oh).toHaveLength(0)

    const unsupported = inspectFacialRig(rootOf({ morphTargetDictionary: { blinkLeft: 0 }, morphTargetInfluences: [0] }))
    expect(unsupported).toMatchObject({ supported: false, targetCount: 0, reason: 'no_compatible_viseme_or_mouth_morphs' })
  })

  it('smoothly maps a bounded real audio envelope to jaw opening and resets on silence', () => {
    const mesh: MorphMeshLike = {
      morphTargetDictionary: { jawOpen: 0, aa: 1 },
      morphTargetInfluences: [0, 0],
    }
    const rig = inspectFacialRig(rootOf(mesh))
    const opened = applyAudioEnvelope(rig, 1, 1 / 60, 0)
    expect(opened).toBeGreaterThan(0)
    expect(opened).toBeLessThan(1)
    expect(mesh.morphTargetInfluences?.[0]).toBe(opened)
    expect(mesh.morphTargetInfluences?.[1]).toBe(0)

    const clamped = applyAudioEnvelope(rig, 8, 1, opened)
    expect(clamped).toBeGreaterThan(0.9)
    expect(clamped).toBeLessThanOrEqual(1)
    const closed = applyAudioEnvelope(rig, -1, 1, clamped)
    expect(closed).toBeGreaterThanOrEqual(0)
    expect(closed).toBeLessThan(0.1)
    expect(applyAudioEnvelope(rig, Number.NaN, 0.1, 0)).toBe(0)
    expect(applyAudioEnvelope(rig, 0.5, 0.1, Number.NaN)).toBe(0)

    resetFacialRig(rig)
    expect(mesh.morphTargetInfluences).toEqual([0, 0])
  })

  it('rejects stale or rig-incompatible visemes and applies matching bounded frames', () => {
    const mesh: MorphMeshLike = {
      morphTargetDictionary: { jawOpen: 0, viseme_aa: 1 },
      morphTargetInfluences: [0, 0],
    }
    const rig = inspectFacialRig(rootOf(mesh))
    expect(applyVisemeFrame(rig, { sequence: 3, atMs: 50, weights: { aa: 0.7 } }, 4))
      .toEqual({ applied: false, reason: 'stale_sequence' })
    expect(applyVisemeFrame(rig, { sequence: 4, atMs: 50, weights: { ih: 0.7 } }, 4))
      .toEqual({ applied: false, reason: 'unsupported_viseme' })
    expect(applyVisemeFrame(rig, { sequence: 4, atMs: 50, weights: { aa: 0.7 } }, 4))
      .toEqual({ applied: true })
    expect(mesh.morphTargetInfluences).toEqual([0, 0.7])

    const noFaceRig = inspectFacialRig(rootOf({ morphTargetDictionary: { blinkLeft: 0 }, morphTargetInfluences: [0] }))
    expect(applyVisemeFrame(noFaceRig, { sequence: 4, atMs: 50, weights: { aa: 0.7 } }, 4))
      .toEqual({ applied: false, reason: 'unsupported_viseme' })
  })
})
