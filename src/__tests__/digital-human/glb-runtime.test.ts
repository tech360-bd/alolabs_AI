import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AnimationMixer, LoopRepeat } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { inspectFacialRig } from '@/lib/digital-human/facial-animation'
import { createMorphTargetFacialAnimationAdapter } from '@/lib/digital-human/facial-animation-adapter'

function loadGltf(bytes: ArrayBuffer): Promise<GLTF> {
  return new Promise((resolveGltf, reject) => {
    new GLTFLoader().parse(bytes, '/models/rigged-figure/', resolveGltf, reject)
  })
}

function arrayBufferOf(bytes: Buffer): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

describe('bundled licensed GLB runtime asset', () => {
  it('parses the actual bundled GLB into a skinned human figure and source animation', async () => {
    const bytes = readFileSync(resolve(process.cwd(), 'public/models/rigged-figure/RiggedFigure.glb'))
    const gltf = await loadGltf(arrayBufferOf(bytes))
    const meshes: Array<{ isSkinnedMesh?: boolean; skeleton?: { bones: unknown[] }; morphTargetInfluences?: number[] }> = []
    const pbrMaterials: boolean[] = []
    gltf.scene.traverse((object) => {
      const candidate = object as typeof object & { isSkinnedMesh?: boolean; skeleton?: { bones: unknown[] }; morphTargetInfluences?: number[]; material?: unknown | unknown[] }
      if (candidate.isSkinnedMesh) meshes.push(candidate)
      if (candidate.type === 'SkinnedMesh' && candidate.material) {
        const materials = Array.isArray(candidate.material) ? candidate.material : [candidate.material]
        pbrMaterials.push(...materials.map((material) => Boolean((material as { isMeshStandardMaterial?: boolean }).isMeshStandardMaterial)))
      }
    })

    expect(gltf.asset.version).toBe('2.0')
    expect(meshes.length).toBeGreaterThan(0)
    expect(meshes[0]?.skeleton?.bones.length).toBeGreaterThan(0)
    expect(gltf.animations.length).toBeGreaterThan(0)
    expect(pbrMaterials.length).toBeGreaterThan(0)
    expect(pbrMaterials.every(Boolean)).toBe(true)
    // This asset has no morph targets; do not mistake its skeletal clips for lip sync.
    expect(meshes.every((mesh) => !mesh.morphTargetInfluences?.length)).toBe(true)
  })

  it('fails closed for facial animation because the bundled rig has no compatible morph targets', async () => {
    const bytes = readFileSync(resolve(process.cwd(), 'public/models/rigged-figure/RiggedFigure.glb'))
    const gltf = await loadGltf(arrayBufferOf(bytes))
    const capability = inspectFacialRig(gltf.scene)
    expect(capability).toMatchObject({
      supported: false,
      targetCount: 0,
      reason: 'no_compatible_viseme_or_mouth_morphs',
    })
    const adapter = createMorphTargetFacialAnimationAdapter(gltf.scene)
    expect(adapter.capabilities).toMatchObject({
      supported: false,
      structurallyComplete: false,
      targetCount: 0,
      jaw: false,
      missingForRequiredProfile: expect.arrayContaining(['viseme:pp', 'jaw', 'blink', 'gaze', 'emotion:happy']),
    })
    expect(adapter.applyPhoneme({ sequence: 1, atMs: 0, phoneme: 'AA' }, 1))
      .toEqual({ applied: false, reason: 'unsupported_target' })
    expect(adapter.applyAudioEnvelope(0.8, 0.1)).toBe(0)
  })

  it('advances the loaded source skeletal clip through Three.js AnimationMixer', async () => {
    const bytes = readFileSync(resolve(process.cwd(), 'public/models/rigged-figure/RiggedFigure.glb'))
    const gltf = await loadGltf(arrayBufferOf(bytes))
    const meshes: Array<{ skeleton: { bones: Array<{ position: { x: number; y: number; z: number }; quaternion: { x: number; y: number; z: number; w: number } }> } }> = []
    gltf.scene.traverse((object) => {
      const candidate = object as typeof object & { isSkinnedMesh?: boolean; skeleton?: (typeof meshes)[number]['skeleton'] }
      if (candidate.isSkinnedMesh && candidate.skeleton) meshes.push(candidate as (typeof meshes)[number])
    })
    const mesh = meshes[0]
    expect(mesh).toBeDefined()

    const mixer = new AnimationMixer(gltf.scene)
    const action = mixer.clipAction(gltf.animations[0]!)
    action.setLoop(LoopRepeat, Infinity).play()
    mixer.update(0)
    const before = mesh!.skeleton.bones
      .map((bone) => [bone.position.x, bone.position.y, bone.position.z, bone.quaternion.x, bone.quaternion.y, bone.quaternion.z, bone.quaternion.w])
    mixer.update(Math.min(0.25, gltf.animations[0]!.duration / 3))
    const after = mesh!.skeleton.bones
      .map((bone) => [bone.position.x, bone.position.y, bone.position.z, bone.quaternion.x, bone.quaternion.y, bone.quaternion.z, bone.quaternion.w])
    expect(after).not.toEqual(before)
    mixer.stopAllAction()
  })
})
