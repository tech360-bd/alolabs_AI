import * as THREE from 'three'
import {
  VRMExpression,
  VRMExpressionManager,
  VRMExpressionMorphTargetBind,
  type VRM,
} from '@pixiv/three-vrm'
import { describe, expect, it, vi } from 'vitest'
import {
  createLoadedVrmFacialAdapter,
  inspectVrmFacialMorphTargets,
  inspectVrmHumanoidBones,
} from '@/lib/digital-human/vrm-runtime'
import { FULL_VISEME_NAMES, VRM1_EMOTION_PRESETS } from '@/lib/digital-human/facial-animation-adapter'

function makeRuntimeFixture() {
  const scene = new THREE.Group()
  const geometry = new THREE.BufferGeometry()
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
  mesh.name = 'FaceMesh'
  mesh.morphTargetInfluences = [0, 0, 0]
  mesh.morphTargetDictionary = { Fcl_MTH_A: 0, Fcl_EYE_Close: 1, unused: 2 }
  scene.add(mesh)

  const manager = new VRMExpressionManager()
  const registerBoundExpression = (name: string, index: number) => {
    const expression = new VRMExpression(name)
    expression.addBind(new VRMExpressionMorphTargetBind({
      primitives: [mesh],
      index,
      weight: 1,
    }))
    manager.registerExpression(expression)
    return expression
  }
  registerBoundExpression('aa', 0)
  registerBoundExpression('blink', 1)
  for (const emotion of VRM1_EMOTION_PRESETS) registerBoundExpression(emotion, 2)
  // A declared expression without a real morph binding must not be exposed as a
  // usable viseme channel or inflate structural coverage.
  manager.registerExpression(new VRMExpression('viseme_pp'))

  const rawHips = new THREE.Bone()
  rawHips.name = 'hips-node'
  const normalizedHips = new THREE.Bone()
  normalizedHips.name = 'normalized-hips'
  const humanoid = {
    humanBones: { hips: { node: rawHips } },
    getRawBoneNode: vi.fn((name: string) => name === 'hips' ? rawHips : null),
    getNormalizedBoneNode: vi.fn((name: string) => name === 'hips' ? normalizedHips : null),
  }
  const vrm = {
    meta: { metaVersion: '1' },
    scene,
    expressionManager: manager,
    humanoid,
    update: vi.fn(() => manager.update()),
  } as unknown as VRM

  return { vrm, manager, mesh }
}

describe('three-vrm runtime bindings', () => {
  it('reports raw and normalized humanoid bone-node mappings', () => {
    const { vrm } = makeRuntimeFixture()
    expect(inspectVrmHumanoidBones(vrm)).toEqual([
      { humanBone: 'hips', rawNodeName: 'hips-node', normalizedNodeName: 'normalized-hips' },
    ])
  })

  it('inspects only real morph-bound expressions and resolves target names from the loaded face mesh', () => {
    const { vrm } = makeRuntimeFixture()
    const inspection = inspectVrmFacialMorphTargets(vrm, {
      presetExpressions: ['aa', 'blink', ...VRM1_EMOTION_PRESETS],
      customExpressions: ['viseme_pp'],
      hasJawBone: false,
      eyeBones: { left: false, right: false },
      lookAtType: 'none',
    })

    expect(inspection).toMatchObject({
      meshCount: 1,
      morphTargetCount: 3,
      morphTargetNames: ['Fcl_EYE_Close', 'Fcl_MTH_A', 'unused'],
      morphTargetSlotCount: 3,
      expressionMorphBindingCount: 7,
      visemes: {
        aa: { expression: 'aa', morphTargets: [{ mesh: 'FaceMesh', index: 0, name: 'Fcl_MTH_A', weight: 1 }] },
        pp: { expression: null, morphTargets: [] },
        sil: { expression: null, morphTargets: [] },
      },
    })
    expect(FULL_VISEME_NAMES).toHaveLength(15)
    expect(inspection.facialExpressions.map(({ expression }) => expression)).not.toContain('viseme_pp')
  })

  it('excludes expression names with no applicable morph bind and deforms the mesh via the VRM manager', () => {
    const { vrm, manager, mesh } = makeRuntimeFixture()
    const runtime = createLoadedVrmFacialAdapter(vrm)
    expect(runtime.inventory.presetExpressions).toContain('aa')
    expect(runtime.inventory.customExpressions).not.toContain('viseme_pp')
    expect(runtime.adapter.capabilities.visemes).toEqual(['aa'])
    expect(runtime.adapter.capabilities.visemes).not.toContain('pp')
    expect(runtime.adapter.capabilities.structurallyComplete).toBe(false)

    expect(runtime.adapter.applyPhoneme({ sequence: 1, atMs: 0, phoneme: 'AA1' }, 1)).toEqual({ applied: true })
    runtime.update(1 / 60)
    expect(manager.getValue('aa')).toBe(1)
    expect(mesh.morphTargetInfluences?.[0]).toBe(1)
    expect(vrm.update).toHaveBeenCalledWith(1 / 60)

    expect(runtime.adapter.applyPhoneme({ sequence: 1, atMs: 30, phoneme: 'P' }, 1))
      .toEqual({ applied: false, reason: 'unsupported_target' })
    expect(mesh.morphTargetInfluences?.[0]).toBe(1)
  })

  it('does not advertise morph expressions whose bind index is outside the target mesh influence array', () => {
    const { vrm, manager, mesh } = makeRuntimeFixture()
    const orphan = new VRMExpression('viseme_ff')
    orphan.addBind(new VRMExpressionMorphTargetBind({
      primitives: [mesh],
      index: 20,
      weight: 1,
    }))
    manager.registerExpression(orphan)
    const runtime = createLoadedVrmFacialAdapter(vrm)

    expect(runtime.inventory.customExpressions).not.toContain('viseme_ff')
    expect(runtime.adapter.capabilities.visemes).not.toContain('ff')
  })
})
