'use client'

import { useEffect, useRef, useState } from 'react'
import type { AnimationAction, AnimationMixer, WebGLRenderer } from 'three'
import {
  createMorphTargetFacialAnimationAdapter,
  type FacialAnimationAdapter,
} from '@/lib/digital-human/facial-animation-adapter'
import type { LoadedVrmAvatar } from '@/lib/digital-human/vrm-runtime'

const MODEL_URL = '/models/rigged-figure/RiggedFigure.glb'

type Runtime = {
  renderer: WebGLRenderer
  mixer: AnimationMixer
  actions: AnimationAction[]
  animationNames: string[]
  play(index: number): void
  pause(paused: boolean): void
  setSpeed(speed: number): void
}

type StageState =
  | { status: 'loading'; message: string }
  | { status: 'ready'; message: string }
  | { status: 'error'; message: string }

type PerformanceStats = { fps: number; frameMs: number; drawCalls: number; triangles: number }
type AudioLevelRef = { current: number }

type StageProps = {
  audioLevel?: number
  audioLevelRef?: AudioLevelRef
  /** A same-origin, rights-approved local asset path; `.vrm` selects the VRM 1.0 runtime. */
  modelUrl?: string
  /** Exposes the loaded adapter to speech/phoneme producers and clears it on teardown. */
  onFacialAdapterReady?: (adapter: FacialAnimationAdapter | null) => void
  /** Optional runtime observer used by local browser acceptance harnesses. */
  onVrmRuntimeReady?: (runtime: LoadedVrmAvatar | null) => void
}

function isWithinSubtree(object: import('three').Object3D, root: import('three').Object3D): boolean {
  let current: import('three').Object3D | null = object
  while (current) {
    if (current === root) return true
    current = current.parent
  }
  return false
}

function disposeRenderableResources(root: import('three').Object3D, skipSubtree?: import('three').Object3D | null): void {
  root.traverse((object) => {
    if (skipSubtree && isWithinSubtree(object, skipSubtree)) return
    const mesh = object as import('three').Mesh
    if (!mesh.isMesh) return
    mesh.geometry.dispose()
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    for (const material of materials) {
      for (const value of Object.values(material)) {
        if (value && typeof value === 'object' && 'isTexture' in value && value.isTexture) {
          (value as import('three').Texture).dispose()
        }
      }
      material.dispose()
    }
  })
}

/** Renders the checked-in GLB or an explicitly supplied same-origin VRM 1.0 asset. */
export default function ThreeAvatarStage({ audioLevel = 0, audioLevelRef, modelUrl = MODEL_URL, onFacialAdapterReady, onVrmRuntimeReady }: StageProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const runtimeRef = useRef<Runtime | null>(null)
  const speedRef = useRef(1)
  const [stage, setStage] = useState<StageState>({ status: 'loading', message: 'Loading humanoid 3D character and animation…' })
  const [clipNames, setClipNames] = useState<string[]>([])
  const [selectedClip, setSelectedClip] = useState(0)
  const [isPlaying, setIsPlaying] = useState(true)
  const [speed, setSpeed] = useState(1)
  const [stats, setStats] = useState<PerformanceStats>({ fps: 0, frameMs: 0, drawCalls: 0, triangles: 0 })
  const [facialStatus, setFacialStatus] = useState('Inspecting the loaded character for facial expressions and visemes…')
  const [assetAttribution, setAssetAttribution] = useState('Demo rig: Cesium “Rigged Figure” (2017), CC BY 4.0. This body-only test asset has no facial morph targets and is not the production avatar or a lip-sync asset.')
  const propAudioLevelRef = useRef(audioLevel)
  const externalAudioLevelRef = useRef(audioLevelRef)
  const facialAdapterRef = useRef<FacialAnimationAdapter | null>(null)

  useEffect(() => {
    propAudioLevelRef.current = audioLevel
    externalAudioLevelRef.current = audioLevelRef
  }, [audioLevel, audioLevelRef])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    let disposed = false
    let animationFrame = 0
    let statsInterval: ReturnType<typeof setInterval> | undefined
    let rendererInstance: WebGLRenderer | null = null
    let controls: { update(): void; dispose(): void } | null = null
    let resizeObserver: ResizeObserver | null = null
    let resizeHandler: (() => void) | null = null
    let scene: import('three').Scene | null = null
    let mixer: AnimationMixer | null = null
    let activeVrmAvatar: import('@/lib/digital-human/vrm-runtime').LoadedVrmAvatar | null = null
    let previousFrame = 0
    let frames = 0
    let frameMs = 0
    let currentStats: PerformanceStats = { fps: 0, frameMs: 0, drawCalls: 0, triangles: 0 }

    const cleanup = () => {
      disposed = true
      cancelAnimationFrame(animationFrame)
      if (statsInterval) clearInterval(statsInterval)
      resizeObserver?.disconnect()
      if (resizeHandler) window.removeEventListener('resize', resizeHandler)
      controls?.dispose()
      mixer?.stopAllAction()
      const activeFacialAdapter = facialAdapterRef.current
      if (onFacialAdapterReady && activeFacialAdapter) onFacialAdapterReady(null)
      if (onVrmRuntimeReady && activeVrmAvatar) onVrmRuntimeReady(null)
      const vrmScene = activeVrmAvatar?.vrm.scene ?? null
      if (activeVrmAvatar) {
        activeVrmAvatar.dispose()
        activeVrmAvatar = null
      } else {
        facialAdapterRef.current?.reset()
      }
      facialAdapterRef.current = null
      if (scene) disposeRenderableResources(scene, vrmScene)
      rendererInstance?.domElement.remove()
      rendererInstance?.dispose()
      rendererInstance?.forceContextLoss()
      runtimeRef.current = null
    }

    const init = async () => {
      setStage({ status: 'loading', message: 'Loading humanoid 3D character and animation…' })
      try {
        const [THREE, { GLTFLoader }, { OrbitControls }] = await Promise.all([
          import('three'),
          import('three/examples/jsm/loaders/GLTFLoader.js'),
          import('three/examples/jsm/controls/OrbitControls.js'),
        ])
        if (disposed) return
        const width = Math.max(1, host.clientWidth)
        const height = Math.max(1, host.clientHeight)
        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' })
        rendererInstance = renderer
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
        renderer.setSize(width, height)
        renderer.outputColorSpace = THREE.SRGBColorSpace
        renderer.toneMapping = THREE.ACESFilmicToneMapping
        renderer.toneMappingExposure = 1.05
        renderer.shadowMap.enabled = true
        renderer.shadowMap.type = THREE.PCFSoftShadowMap
        renderer.domElement.setAttribute('aria-label', 'Interactive three-dimensional humanoid character preview')
        renderer.domElement.dataset.testid = 'digital-human-canvas'
        // Keep React-owned loading/status nodes intact; imperative replacement makes React's
        // next commit try to remove nodes that Three.js already detached.
        host.appendChild(renderer.domElement)

        const activeScene = new THREE.Scene()
        scene = activeScene
        activeScene.background = new THREE.Color('#0b1220')
        activeScene.fog = new THREE.Fog('#0b1220', 8, 18)
        const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 80)
        camera.position.set(3.1, 2.2, 4.2)
        const orbit = new OrbitControls(camera, renderer.domElement)
        controls = orbit
        orbit.target.set(0, 1.05, 0)
        orbit.enableDamping = true
        orbit.dampingFactor = 0.08
        orbit.minDistance = 1.4
        orbit.maxDistance = 8
        orbit.maxPolarAngle = Math.PI * 0.49
        orbit.update()

        activeScene.add(new THREE.HemisphereLight(0xc9e5ff, 0x172033, 2.0))
        const key = new THREE.DirectionalLight(0xfff1dc, 3.2)
        key.position.set(3.5, 5, 3)
        key.castShadow = true
        key.shadow.mapSize.set(1024, 1024)
        key.shadow.camera.near = 0.1
        key.shadow.camera.far = 15
        activeScene.add(key)
        const fill = new THREE.DirectionalLight(0x78c8ff, 1.2)
        fill.position.set(-3, 2.5, -2)
        activeScene.add(fill)

        const floor = new THREE.Mesh(
          new THREE.PlaneGeometry(30, 30),
          new THREE.MeshStandardMaterial({ color: '#121d2d', roughness: 0.94, metalness: 0.02 }),
        )
        floor.rotation.x = -Math.PI / 2
        floor.position.y = -0.015
        floor.receiveShadow = true
        activeScene.add(floor)

        const isVrmAsset = modelUrl.split(/[?#]/, 1)[0]?.toLowerCase().endsWith('.vrm') ?? false
        let assetScene: import('three').Group
        let animationClips: import('three').AnimationClip[]
        if (isVrmAsset) {
          const { loadVrmAvatar } = await import('@/lib/digital-human/vrm-runtime')
          activeVrmAvatar = await loadVrmAvatar(modelUrl)
          assetScene = activeVrmAvatar.vrm.scene
          animationClips = activeVrmAvatar.gltf.animations
        } else {
          const gltf = await new GLTFLoader().loadAsync(modelUrl)
          assetScene = gltf.scene
          animationClips = gltf.animations
        }
        if (disposed) {
          if (activeVrmAvatar) {
            activeVrmAvatar.dispose()
            activeVrmAvatar = null
          } else {
            disposeRenderableResources(assetScene)
          }
          return
        }
        const bounds = new THREE.Box3().setFromObject(assetScene)
        const size = bounds.getSize(new THREE.Vector3())
        const center = bounds.getCenter(new THREE.Vector3())
        if (!Number.isFinite(size.y) || size.y <= 0) throw new Error('The selected character asset has no measurable humanoid geometry.')
        const scale = 2.05 / size.y
        const modelRoot = new THREE.Group()
        modelRoot.name = 'licensed-humanoid-model'
        modelRoot.scale.setScalar(scale)
        modelRoot.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale)
        modelRoot.add(assetScene)
        assetScene.traverse((object) => {
          const mesh = object as import('three').Mesh
          if (mesh.isMesh) {
            mesh.castShadow = true
            mesh.receiveShadow = true
            mesh.frustumCulled = true
          }
        })
        activeScene.add(modelRoot)

        let facialAdapter: FacialAnimationAdapter
        if (activeVrmAvatar) {
          facialAdapter = activeVrmAvatar.facialAdapter
          const capabilities = facialAdapter.capabilities
          const vrmMeta = activeVrmAvatar.vrm.meta
          const modelName = vrmMeta.metaVersion === '1' ? vrmMeta.name : (vrmMeta.title ?? 'Untitled VRM')
          const authors = vrmMeta.metaVersion === '1' ? vrmMeta.authors.join(', ') : (vrmMeta.author ?? 'unspecified')
          const licenseUrl = vrmMeta.metaVersion === '1' ? vrmMeta.licenseUrl : (vrmMeta.otherLicenseUrl ?? 'unspecified')
          const missing = capabilities.missingForRequiredProfile.join(', ') || 'none'
          setFacialStatus(`VRM 1.0 runtime loaded: ${activeVrmAvatar.humanoidInspection.length} humanoid bone mappings; ${activeVrmAvatar.morphInspection.morphTargetCount} unique morph target name(s) across ${activeVrmAvatar.morphInspection.morphTargetSlotCount} mesh slots; ${capabilities.visemes.length}/15 bound viseme expressions; missing: ${missing}. Structural inventory is not visual-quality or rights approval.`)
          setAssetAttribution(`VRM: ${modelName} · Author(s): ${authors} · Embedded license URL: ${licenseUrl}. Confirm rights before redistribution or production use.`)
        } else {
          facialAdapter = createMorphTargetFacialAnimationAdapter(assetScene)
          setFacialStatus(facialAdapter.capabilities.supported
            ? `Audio-envelope animation enabled: ${facialAdapter.capabilities.targetCount} compatible mouth/viseme target(s). Provider phoneme alignment is not claimed.`
            : 'This bundled GLB has no compatible mouth/viseme morph targets; facial speech animation is unsupported for this rig.')
          setAssetAttribution('Demo rig: Cesium “Rigged Figure” (2017), CC BY 4.0. This body-only test asset has no facial morph targets and is not the production avatar or a lip-sync asset.')
        }
        facialAdapterRef.current = facialAdapter
        onFacialAdapterReady?.(facialAdapter)
        if (activeVrmAvatar) onVrmRuntimeReady?.(activeVrmAvatar)

        const activeMixer = new THREE.AnimationMixer(assetScene)
        mixer = activeMixer
        const actions = animationClips.map((clip) => activeMixer.clipAction(clip))
        const animationNames = animationClips.map((clip, index) => clip.name || `Skeletal clip ${index + 1}`)
        const play = (index: number) => {
          actions.forEach((action, actionIndex) => {
            if (actionIndex !== index) action.fadeOut(0.16)
          })
          const action = actions[index]
          if (!action) return
          action.reset().fadeIn(0.16).play()
          action.setEffectiveTimeScale(speedRef.current)
        }
        if (actions.length > 0) play(0)

        const onResize = () => {
          if (!host.isConnected) return
          const nextWidth = Math.max(1, host.clientWidth)
          const nextHeight = Math.max(1, host.clientHeight)
          camera.aspect = nextWidth / nextHeight
          camera.updateProjectionMatrix()
          renderer.setSize(nextWidth, nextHeight)
          renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
        }
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(onResize)
          resizeObserver.observe(host)
        } else {
          resizeHandler = onResize
          window.addEventListener('resize', onResize)
        }

        const clock = new THREE.Clock()
        const draw = (now: number) => {
          if (disposed) return
          const start = performance.now()
          const delta = Math.min(clock.getDelta(), 0.1)
          activeMixer.update(delta)
          if (facialAdapterRef.current) {
            const level = externalAudioLevelRef.current?.current ?? propAudioLevelRef.current
            facialAdapterRef.current.applyAudioEnvelope(level, delta)
          }
          if (activeVrmAvatar) activeVrmAvatar.update(delta)
          else facialAdapterRef.current?.update(delta * 1000)
          orbit.update()
          renderer.render(activeScene, camera)
          frameMs += performance.now() - start
          frames += 1
          if (!previousFrame) previousFrame = now
          if (now - previousFrame >= 1000) {
            currentStats = {
              fps: Math.round((frames * 1000) / (now - previousFrame)),
              frameMs: Number((frameMs / Math.max(1, frames)).toFixed(1)),
              drawCalls: renderer.info.render.calls,
              triangles: renderer.info.render.triangles,
            }
            frames = 0
            frameMs = 0
            previousFrame = now
          }
          animationFrame = requestAnimationFrame(draw)
        }
        animationFrame = requestAnimationFrame(draw)
        statsInterval = setInterval(() => setStats(currentStats), 1000)

        runtimeRef.current = {
          renderer,
          mixer: activeMixer,
          actions,
          animationNames,
          play,
          pause: (paused) => actions.forEach((action) => { action.paused = paused }),
          setSpeed: (value) => actions.forEach((action) => action.setEffectiveTimeScale(value)),
        }
        setClipNames(animationNames)
        setSelectedClip(0)
        setIsPlaying(actions.length > 0)
        setStage({
          status: 'ready',
          message: activeVrmAvatar
            ? `VRM 1.0 character loaded; ${activeVrmAvatar.humanoidInspection.length} humanoid mappings and ${activeVrmAvatar.morphInspection.morphTargetCount} unique morph target names inventoried. This is a local-only test asset.`
            : actions.length > 0
              ? `Character loaded. ${actions.length} source skeletal ${actions.length === 1 ? 'clip' : 'clips'} available.`
              : 'Character loaded; this asset contains no skeletal animation clips.',
        })
      } catch (error) {
        if (disposed) return
        cleanup()
        const message = error instanceof Error ? error.message : 'Unknown renderer error.'
        setStage({ status: 'error', message: `3D character could not be loaded: ${message}` })
      }
    }

    void init()
    return cleanup
  }, [modelUrl, onFacialAdapterReady, onVrmRuntimeReady])

  const playSelected = () => {
    runtimeRef.current?.play(selectedClip)
    runtimeRef.current?.pause(false)
    setIsPlaying(true)
  }
  const togglePlayback = () => {
    const next = !isPlaying
    runtimeRef.current?.pause(!next)
    setIsPlaying(next)
  }

  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm" aria-label="Three-dimensional avatar runtime">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Live 3D rig preview</h2>
          <p className="text-xs text-slate-500">Three.js · GLB / VRM 1.0 · skeletal animation · facial adapter · orbit controls</p>
        </div>
        <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${stage.status === 'ready' ? 'bg-emerald-50 text-emerald-700' : stage.status === 'error' ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700'}`} role="status" data-testid="avatar-stage-status">
          {stage.status === 'ready' ? 'Renderer ready' : stage.status === 'error' ? 'Renderer error' : 'Loading model'}
        </span>
      </div>
      <div className="relative h-[min(62vh,520px)] min-h-[320px] bg-[#0b1220]" ref={hostRef} data-testid="avatar-stage-canvas-host">
        {stage.status !== 'ready' && (
          <div className="absolute inset-0 z-10 grid place-items-center bg-[#0b1220]/90 p-6 text-center" aria-live="polite">
            <p className={`max-w-lg text-sm ${stage.status === 'error' ? 'text-rose-200' : 'text-slate-200'}`}>{stage.message}</p>
          </div>
        )}
        {stage.status === 'ready' && clipNames.length === 0 && (
          <div className="absolute bottom-3 left-3 rounded bg-black/60 px-3 py-2 text-xs text-amber-100">No skeletal animation clips are present in this character asset.</div>
        )}
      </div>
      <p className="border-t border-slate-100 px-4 py-2 text-[11px] leading-5 text-slate-600" role="status" data-testid="avatar-facial-status">{facialStatus}</p>
      <div className="grid gap-3 border-t border-slate-200 p-4 md:grid-cols-[1fr_auto_auto] md:items-center">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="avatar-animation-clip" className="text-xs font-medium text-slate-600">Source animation</label>
          <select id="avatar-animation-clip" value={selectedClip} onChange={(event) => { const next = Number(event.target.value); setSelectedClip(next); runtimeRef.current?.play(next); setIsPlaying(true) }} disabled={clipNames.length === 0} className="h-9 max-w-[260px] rounded-md border border-slate-300 bg-white px-2 text-sm disabled:opacity-50" data-testid="avatar-animation-select">
            {clipNames.map((name, index) => <option key={`${name}-${index}`} value={index}>{name}</option>)}
          </select>
          <button type="button" onClick={togglePlayback} disabled={stage.status !== 'ready' || clipNames.length === 0} className="h-9 rounded-md border border-slate-300 px-3 text-sm font-medium text-slate-700 disabled:opacity-50" data-testid="avatar-animation-toggle">
            {isPlaying ? 'Pause animation' : 'Resume animation'}
          </button>
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-600">Playback speed
          <input aria-label="Playback speed" type="range" min="0.5" max="1.5" step="0.1" value={speed} onChange={(event) => { const next = Number(event.target.value); speedRef.current = next; setSpeed(next); runtimeRef.current?.setSpeed(next) }} className="w-24" />
          <span className="w-8 tabular-nums">{speed.toFixed(1)}×</span>
        </label>
        <p className="text-xs tabular-nums text-slate-500" aria-label="Renderer performance" data-testid="avatar-performance">{stats.fps} FPS · {stats.frameMs} ms/frame · {stats.drawCalls} draws · {stats.triangles.toLocaleString()} triangles</p>
      </div>
      <p className="border-t border-slate-100 px-4 py-2 text-[11px] leading-5 text-slate-500" data-testid="avatar-asset-attribution">{assetAttribution}</p>
    </section>
  )
}
