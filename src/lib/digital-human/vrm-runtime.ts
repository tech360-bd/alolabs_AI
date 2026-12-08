import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import {
  VRM,
  VRMLoaderPlugin,
  VRMLookAtBoneApplier,
  VRMLookAtExpressionApplier,
  VRMHumanBoneName,
  VRMExpressionMorphTargetBind,
  VRMUtils,
} from '@pixiv/three-vrm'
import {
  createVrm1FacialAnimationAdapter,
  FULL_VISEME_NAMES,
  type FacialAnimationAdapter,
  type FullVisemeName,
  type Vrm1FacialRigInventory,
} from './facial-animation-adapter'

export interface VrmMorphTargetReference {
  mesh: string
  meshUuid: string
  index: number
  name: string | null
  weight: number
}

export interface VrmFacialMorphInspection {
  /** Three.js mesh primitives traversed in this VRM scene. */
  meshCount: number
  /** Unique morph-target dictionary names across the scene. */
  morphTargetCount: number
  morphTargetNames: string[]
  /** Sum of morph-target influence slots across all mesh primitives. */
  morphTargetSlotCount: number
  expressionMorphBindingCount: number
  facialExpressions: Array<{ expression: string; morphTargets: VrmMorphTargetReference[] }>
  visemes: Record<FullVisemeName, { expression: string | null; morphTargets: VrmMorphTargetReference[] }>
}

export interface VrmHumanoidBoneInspection {
  humanBone: string
  rawNodeName: string | null
  normalizedNodeName: string | null
}

export interface LoadedVrmAvatar {
  gltf: GLTF
  vrm: VRM
  inventory: Vrm1FacialRigInventory
  humanoidInspection: VrmHumanoidBoneInspection[]
  morphInspection: VrmFacialMorphInspection
  facialAdapter: FacialAnimationAdapter
  update(deltaSeconds: number): void
  dispose(): void
}

function normalizedName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function hasUsableMorphBinding(expression: NonNullable<VRM['expressionManager']>['expressions'][number] | null): boolean {
  return Boolean(expression?.binds.some((bind) => bind instanceof VRMExpressionMorphTargetBind &&
    bind.index >= 0 && bind.primitives.some((mesh) => (mesh.morphTargetInfluences?.length ?? 0) > bind.index)))
}

export function inspectVrmHumanoidBones(vrm: VRM): VrmHumanoidBoneInspection[] {
  return Object.entries(vrm.humanoid.humanBones)
    .map(([humanBone]) => {
      const name = humanBone as VRMHumanBoneName
      return {
        humanBone,
        rawNodeName: vrm.humanoid.getRawBoneNode(name)?.name ?? null,
        normalizedNodeName: vrm.humanoid.getNormalizedBoneNode(name)?.name ?? null,
      }
    })
    .sort((left, right) => left.humanBone.localeCompare(right.humanBone))
}

function createInventory(vrm: VRM): Vrm1FacialRigInventory {
  const expressions = vrm.expressionManager
  const presetExpressions = expressions
    ? Object.keys(expressions.presetExpressionMap).filter((name) => hasUsableMorphBinding(expressions.getExpression(name)))
    : []
  const customExpressions = expressions
    ? Object.keys(expressions.customExpressionMap).filter((name) => hasUsableMorphBinding(expressions.getExpression(name)))
    : []
  const lookAtType = vrm.lookAt?.applier instanceof VRMLookAtBoneApplier
    ? 'bone'
    : vrm.lookAt?.applier instanceof VRMLookAtExpressionApplier
      ? 'expression'
      : 'none'

  return {
    presetExpressions,
    customExpressions,
    hasJawBone: vrm.humanoid.getNormalizedBoneNode(VRMHumanBoneName.Jaw) !== null,
    eyeBones: {
      left: vrm.humanoid.getNormalizedBoneNode(VRMHumanBoneName.LeftEye) !== null,
      right: vrm.humanoid.getNormalizedBoneNode(VRMHumanBoneName.RightEye) !== null,
    },
    lookAtType,
  }
}

function findExpressionName(names: readonly string[], wanted: string): string | undefined {
  return names.find((name) => normalizedName(name) === normalizedName(wanted))
}

export function inspectVrmFacialMorphTargets(vrm: VRM, inventory: Vrm1FacialRigInventory): VrmFacialMorphInspection {
  const targetNames = new Map<THREE.Mesh, Map<number, string>>()
  const uniqueTargetNames = new Set<string>()
  let meshCount = 0
  let morphTargetSlotCount = 0
  vrm.scene.traverse((object) => {
    const mesh = object as THREE.Mesh
    if (!mesh.isMesh) return
    meshCount += 1
    const dictionary = mesh.morphTargetDictionary ?? {}
    const entries = Object.entries(dictionary).filter((entry): entry is [string, number] => Number.isInteger(entry[1]))
    const indices = new Set(entries.map(([, index]) => index))
    morphTargetSlotCount += indices.size
    for (const [name] of entries) uniqueTargetNames.add(name)
    targetNames.set(mesh, new Map(entries.map(([name, index]) => [index, name])))
  })

  const manager = vrm.expressionManager
  const allNames = [...inventory.presetExpressions, ...inventory.customExpressions]
  const bindings = new Map<string, VrmMorphTargetReference[]>()
  let expressionMorphBindingCount = 0
  for (const expression of manager?.expressions ?? []) {
    const refs: VrmMorphTargetReference[] = []
    for (const bind of expression.binds) {
      if (!(bind instanceof VRMExpressionMorphTargetBind)) continue
      for (const mesh of bind.primitives) {
        const dictionary = targetNames.get(mesh)
        refs.push({
          mesh: mesh.name || 'unnamed-mesh',
          meshUuid: mesh.uuid,
          index: bind.index,
          name: dictionary?.get(bind.index) ?? null,
          weight: bind.weight,
        })
        expressionMorphBindingCount += 1
      }
    }
    if (refs.length > 0) bindings.set(expression.expressionName, refs)
  }

  const visemes = Object.fromEntries(FULL_VISEME_NAMES.map((viseme) => {
    const aliases = new Set([viseme, `viseme_${viseme}`, `mouth_${viseme}`].map(normalizedName))
    const candidate = allNames.find((name) => aliases.has(normalizedName(name)))
    const expression = candidate && bindings.has(candidate) ? candidate : null
    return [viseme, { expression, morphTargets: expression ? bindings.get(expression) ?? [] : [] }]
  })) as Record<FullVisemeName, { expression: string | null; morphTargets: VrmMorphTargetReference[] }>

  return {
    meshCount,
    morphTargetCount: uniqueTargetNames.size,
    morphTargetNames: [...uniqueTargetNames].sort((left, right) => left.localeCompare(right)),
    morphTargetSlotCount,
    expressionMorphBindingCount,
    facialExpressions: [...bindings.entries()].map(([expression, morphTargets]) => ({ expression, morphTargets })),
    visemes,
  }
}

function createNaturalBlinkController(
  vrm: VRM,
  inventory: Vrm1FacialRigInventory,
  manualBlinkSuppressedUntil: () => number,
): { update(deltaMs: number, elapsedMs: number): void } {
  const manager = vrm.expressionManager
  const names = [...inventory.presetExpressions, ...inventory.customExpressions]
  const bilateral = findExpressionName(names, 'blink')
  const left = findExpressionName(names, 'blinkLeft')
  const right = findExpressionName(names, 'blinkRight')
  const outputs = bilateral ? [bilateral] : left && right ? [left, right] : []
  let nextBlinkAt = 2_800 + Math.random() * 2_400
  let blinkStartedAt: number | null = null

  return {
    update(deltaMs, elapsedMs) {
      if (!manager || outputs.length === 0 || elapsedMs < manualBlinkSuppressedUntil()) return
      // A natural blink lasts about 160 ms; randomized intervals avoid a robotic cadence.
      if (blinkStartedAt === null && elapsedMs >= nextBlinkAt) blinkStartedAt = elapsedMs
      if (blinkStartedAt === null) return
      const progress = Math.min(1, Math.max(0, (elapsedMs - blinkStartedAt) / 160))
      const weight = progress < 0.5 ? progress * 2 : (1 - progress) * 2
      for (const name of outputs) manager.setValue(name, weight)
      if (progress >= 1) {
        blinkStartedAt = null
        nextBlinkAt = elapsedMs + 2_400 + Math.random() * 3_100
      }
      void deltaMs
    },
  }
}

/**
 * Creates a real three-vrm binding from the loaded VRM expression manager,
 * normalized jaw, and VRM LookAt applier. No names are assumed to exist: the
 * actual asset inventory drives the existing adapter's supported-channel set.
 */
export function createLoadedVrmFacialAdapter(vrm: VRM): {
  inventory: Vrm1FacialRigInventory
  adapter: FacialAnimationAdapter
  update(deltaSeconds: number): void
} {
  if (vrm.meta.metaVersion !== '1') throw new Error('Digital Human requires a VRM 1.0 asset; VRM 0.x is not accepted.')

  const inventory = createInventory(vrm)
  const manager = vrm.expressionManager
  const managedNames = [...inventory.presetExpressions, ...inventory.customExpressions]
  const blinkNames = new Set(
    ['blink', 'blinkLeft', 'blinkRight']
      .map((name) => findExpressionName(managedNames, name))
      .filter((name): name is string => Boolean(name)),
  )
  let elapsedMs = 0
  let manualBlinkSuppressedUntilMs = 0
  const jawNode = vrm.humanoid.getNormalizedBoneNode(VRMHumanBoneName.Jaw)
  const jawRestQuaternion = jawNode?.quaternion.clone()
  const jawDeltaQuaternion = new THREE.Quaternion()
  const jawAxis = new THREE.Vector3(1, 0, 0)
  const lookAt = vrm.lookAt
  if (lookAt && inventory.lookAtType === 'bone') lookAt.autoUpdate = false

  const adapter = createVrm1FacialAnimationAdapter({
    inventory,
    setExpression(name, weight) {
      if (blinkNames.has(name)) manualBlinkSuppressedUntilMs = elapsedMs + 550
      manager?.setValue(name, weight)
    },
    ...(jawNode && jawRestQuaternion ? {
      setJawOpen(weight: number) {
        // Normalized VRM jaw hinge; exact axis/range must be visually calibrated per approved asset.
        jawDeltaQuaternion.setFromAxisAngle(jawAxis, Math.max(0, Math.min(1, weight)) * 0.28)
        jawNode.quaternion.copy(jawRestQuaternion).multiply(jawDeltaQuaternion)
      },
    } : {}),
    ...(lookAt && inventory.lookAtType === 'bone' ? {
      setLookAt(horizontal: number, vertical: number) {
        // VRMLookAt takes signed degrees and applies its own per-avatar eye range maps.
        lookAt.yaw = Math.max(-1, Math.min(1, horizontal)) * 40
        lookAt.pitch = Math.max(-1, Math.min(1, vertical)) * 25
      },
    } : {}),
  })
  const naturalBlink = createNaturalBlinkController(vrm, inventory, () => manualBlinkSuppressedUntilMs)

  return {
    inventory,
    adapter,
    update(deltaSeconds) {
      if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return
      const boundedDelta = Math.min(deltaSeconds, 0.1)
      elapsedMs += boundedDelta * 1000
      adapter.update(boundedDelta * 1000)
      naturalBlink.update(boundedDelta * 1000, elapsedMs)
      vrm.update(boundedDelta)
    },
  }
}

/** Load and initialize an actual VRM file through Pixiv's glTF/VRM runtime. */
export async function loadVrmAvatar(url: string): Promise<LoadedVrmAvatar> {
  const loader = new GLTFLoader()
  loader.register((parser) => new VRMLoaderPlugin(parser))
  const gltf = await loader.loadAsync(url)
  const vrm = gltf.userData.vrm instanceof VRM ? gltf.userData.vrm : null
  if (!vrm) {
    VRMUtils.deepDispose(gltf.scene)
    throw new Error('The selected .vrm file did not produce a VRM runtime object.')
  }
  if (vrm.meta.metaVersion !== '1') {
    VRMUtils.deepDispose(vrm.scene)
    throw new Error('Digital Human requires a VRM 1.0 asset; this file is VRM 0.x.')
  }

  try {
    const { inventory, adapter, update } = createLoadedVrmFacialAdapter(vrm)
    const humanoidInspection = inspectVrmHumanoidBones(vrm)
    const morphInspection = inspectVrmFacialMorphTargets(vrm, inventory)
    let disposed = false
    return {
      gltf,
      vrm,
      inventory,
      humanoidInspection,
      morphInspection,
      facialAdapter: adapter,
      update,
      dispose() {
        if (disposed) return
        disposed = true
        adapter.reset()
        VRMUtils.deepDispose(vrm.scene)
      },
    }
  } catch (error) {
    VRMUtils.deepDispose(vrm.scene)
    throw error
  }
}
