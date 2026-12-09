import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import ThreeAvatarStage from '../../../src/components/digital-human/three-avatar-stage'
import LiveConversation from '../../../src/components/digital-human/live-conversation'
import type { FacialAnimationAdapter } from '../../../src/lib/digital-human/facial-animation-adapter'
import { startAudioClockPhonemeSync } from '../../../src/lib/digital-human/phoneme-playback'
import type { TimedPhoneme } from '../../../src/lib/voice/phoneme-timing'
import type { LoadedVrmAvatar } from '../../../src/lib/digital-human/vrm-runtime'
import './style.css'

type LocalTestWindow = Window & {
  __aloLocalVrmRuntime?: LoadedVrmAvatar | null
  __aloLocalVrmClockMs?: number
  __startLocalVrmPhonemeSync?: (sequence: number, timings: TimedPhoneme[]) => boolean
  __tickLocalVrmPhonemeSync?: (timeMs: number) => void
  __stopLocalVrmPhonemeSync?: () => void
}
const LOCAL_TEST_VRM_URL = '/__digital-human-local-test/VRM1_Constraint_Twist_Sample.vrm'

function BrowserAcceptanceHarness() {
  const [stageMounted, setStageMounted] = useState(true)
  const [facialAdapter, setFacialAdapter] = useState<FacialAnimationAdapter | null>(null)
  const [vrmRuntime, setVrmRuntime] = useState<LoadedVrmAvatar | null>(null)
  const localVrmTest = new URLSearchParams(window.location.search).get('asset') === 'local-vrm1'

  useEffect(() => {
    if (!localVrmTest) return
    const testWindow = window as LocalTestWindow
    testWindow.__aloLocalVrmRuntime = vrmRuntime
    testWindow.__aloLocalVrmClockMs = 0
    let nextFrameId = 1
    const pendingFrames = new Map<number, FrameRequestCallback>()
    const requestFrame = (callback: FrameRequestCallback) => {
      const id = nextFrameId++
      pendingFrames.set(id, callback)
      return id
    }
    const cancelFrame = (id: number) => { pendingFrames.delete(id) }
    testWindow.__tickLocalVrmPhonemeSync = (timeMs) => {
      testWindow.__aloLocalVrmClockMs = timeMs
      const callbacks = [...pendingFrames.values()]
      pendingFrames.clear()
      callbacks.forEach((callback) => callback(timeMs))
    }
    testWindow.__startLocalVrmPhonemeSync = (sequence, timings) => {
      testWindow.__stopLocalVrmPhonemeSync?.()
      const runtime = testWindow.__aloLocalVrmRuntime
      if (!runtime) return false
      const stop = startAudioClockPhonemeSync({
        adapter: runtime.facialAdapter,
        sequence,
        phonemeTimings: timings,
        currentTimeMs: () => testWindow.__aloLocalVrmClockMs ?? 0,
        requestFrame,
        cancelFrame,
      })
      if (!stop) return false
      testWindow.__stopLocalVrmPhonemeSync = stop
      return true
    }
    return () => {
      testWindow.__stopLocalVrmPhonemeSync?.()
      delete testWindow.__aloLocalVrmRuntime
      delete testWindow.__aloLocalVrmClockMs
      delete testWindow.__startLocalVrmPhonemeSync
      delete testWindow.__tickLocalVrmPhonemeSync
      delete testWindow.__stopLocalVrmPhonemeSync
      pendingFrames.clear()
    }
  }, [localVrmTest, vrmRuntime])

  return (
    <main>
      <h1>Digital Human browser runtime acceptance</h1>
      <button type="button" onClick={() => setStageMounted((mounted) => !mounted)} data-testid="toggle-stage">
        {stageMounted ? 'Unmount stage' : 'Mount stage'}
      </button>
      {localVrmTest && <p data-testid="local-vrm-test-warning">LOCAL TEST ASSET — not a production avatar or public asset route.</p>}
      {stageMounted && (
        <ThreeAvatarStage
          {...(localVrmTest ? { modelUrl: LOCAL_TEST_VRM_URL } : {})}
          onFacialAdapterReady={setFacialAdapter}
          {...(localVrmTest ? { onVrmRuntimeReady: setVrmRuntime } : {})}
        />
      )}
      <LiveConversation facialAdapter={facialAdapter} />
      {localVrmTest && (
        <section aria-label="Local VRM test diagnostics">
          <h2>Local VRM runtime diagnostics</h2>
          <p data-testid="vrm-runtime-ready">{vrmRuntime ? 'VRM runtime ready' : 'Waiting for local VRM runtime'}</p>
          <pre data-testid="vrm-runtime-json" style={{ maxHeight: 480, overflow: 'auto', whiteSpace: 'pre-wrap' }}>
            {vrmRuntime ? JSON.stringify({
              inventory: vrmRuntime.inventory,
              humanoidInspection: vrmRuntime.humanoidInspection,
              morphInspection: vrmRuntime.morphInspection,
              capabilities: vrmRuntime.facialAdapter.capabilities,
            }, null, 2) : 'No model data yet.'}
          </pre>
        </section>
      )}
    </main>
  )
}

const root = document.getElementById('root')
if (!root) throw new Error('Browser acceptance root is missing')
createRoot(root).render(<BrowserAcceptanceHarness />)
