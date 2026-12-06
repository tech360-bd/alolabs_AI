import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  AvatarAdapterExecutionError,
  AvatarSpeechPcmChunkSchema,
  AvatarWorkerDeploymentSchema,
  AvatarWorkerRequestSchema,
  CharacterAssetManifestSchema,
  runWithAdapterDeadline,
  validateAvatarWorkerReadiness,
  validateCharacterAsset,
  validateMotionPlanAvailable,
} from '@/lib/digital-human/integration-contracts'
import type { AvatarWorkerDeployment } from '@/lib/digital-human/integration-contracts'
import { resolveBodyMotion } from '@/lib/digital-human/motion-catalog'

const assetBytes = new TextEncoder().encode('licensed-avatar-fixture')
const assetManifest = {
  schemaVersion: '1.0',
  assetId: 'avatar-test-01',
  format: 'glb',
  storageRef: 'tenant-assets/avatar-test-01',
  contentSha256: createHash('sha256').update(assetBytes).digest('hex'),
  sizeBytes: assetBytes.byteLength,
  rig: { humanoid: true, profile: 'gltf-humanoid-v1', facialBlendShapes: true, rootMotion: true },
  rights: {
    reviewStatus: 'approved',
    licenseRef: 'licenses/avatar-test-01',
    provenanceRef: 'provenance/avatar-test-01',
    reviewRecordRef: 'reviews/avatar-test-01',
  },
} as const

const workerConfig: AvatarWorkerDeployment = {
  schemaVersion: '1.0',
  workerId: 'avatar-motion-worker',
  kind: 'motion-runtime',
  privateEndpointRef: 'services/avatar-motion/private',
  authenticationSecretRef: 'secrets/avatar-motion-token',
  networkScope: 'private',
  imageDigest: `sha256:${'a'.repeat(64)}`,
  artifactReviewRef: 'reviews/avatar-motion-release-1',
  maxConcurrentSessions: 4,
  requestTimeoutMs: 20_000,
  maxRequestBytes: 1_048_576,
  gpuRequired: true,
  minVramMiB: 8_192,
}

function workerHealth(overrides: Record<string, unknown> = {}) {
  return {
    workerId: workerConfig.workerId,
    state: 'ready',
    apiVersion: '1.0',
    activeSessions: 1,
    maxConcurrentSessions: 4,
    gpu: { available: true, vramTotalMiB: 16_384 },
    checkedAtMs: 9_000,
    ...overrides,
  }
}

describe('Character asset and motion-runtime boundaries', () => {
  it('checks asset metadata, byte size, and SHA-256 before accepting bytes', async () => {
    expect(CharacterAssetManifestSchema.safeParse(assetManifest).success).toBe(true)
    await expect(validateCharacterAsset(assetManifest, assetBytes)).resolves.toMatchObject({ ok: true })
  })

  it('fails closed for bad rights metadata, format/rig mismatch, oversized and changed assets', async () => {
    expect(CharacterAssetManifestSchema.safeParse({
      ...assetManifest,
      format: 'vrm1',
    }).success).toBe(false)
    expect(CharacterAssetManifestSchema.safeParse({
      ...assetManifest,
      rights: { ...assetManifest.rights, reviewStatus: 'pending' },
    }).success).toBe(false)
    expect(CharacterAssetManifestSchema.safeParse({
      ...assetManifest,
      storageRef: 'https://untrusted.example/avatar.glb',
    }).success).toBe(false)
    await expect(validateCharacterAsset(assetManifest, assetBytes, 8)).resolves.toMatchObject({ ok: false, code: 'asset_too_large' })
    await expect(validateCharacterAsset(assetManifest, new TextEncoder().encode('tampered'))).resolves.toMatchObject({ ok: false, code: 'size_mismatch' })
    await expect(validateCharacterAsset({ ...assetManifest, contentSha256: '0'.repeat(64) }, assetBytes)).resolves.toMatchObject({ ok: false, code: 'checksum_mismatch' })
  })

  it('rejects motions that are absent from the loaded character', () => {
    const loaded = {
      assetId: assetManifest.assetId,
      format: assetManifest.format,
      humanoidProfile: assetManifest.rig.profile,
      availableMotionIds: new Set(['idle_breathing']),
      hasFacialBlendShapes: true,
    }
    expect(validateMotionPlanAvailable({ state: 'walking', clipId: 'walk_forward', loop: true, rootMotion: true, transitionMs: 200 }, loaded))
      .toMatchObject({ ok: false, reason: 'clip_unavailable' })
    expect(validateMotionPlanAvailable({ state: 'idle', clipId: 'idle_breathing', loop: true, rootMotion: false, transitionMs: 200 }, loaded))
      .toEqual({ ok: true })
  })
})

describe('Speech adapter PCM resource and format limits', () => {
  it('accepts a bounded, correctly timed mono PCM chunk', () => {
    const parsed = AvatarSpeechPcmChunkSchema.safeParse({
      sequence: 2,
      chunkIndex: 0,
      sampleRateHz: 16_000,
      channels: 1,
      pcmS16le: new Uint8Array(3_200),
      startAtMs: 0,
      durationMs: 100,
    })
    expect(parsed.success).toBe(true)
  })

  it('rejects inconsistent duration, incomplete sample frames, and excessive chunks', () => {
    const valid = {
      sequence: 2, chunkIndex: 0, sampleRateHz: 16_000, channels: 2 as const,
      pcmS16le: new Uint8Array(6_400), startAtMs: 0, durationMs: 100,
    }
    expect(AvatarSpeechPcmChunkSchema.safeParse({ ...valid, durationMs: 300 }).success).toBe(false)
    expect(AvatarSpeechPcmChunkSchema.safeParse({ ...valid, pcmS16le: new Uint8Array(6_399) }).success).toBe(false)
    expect(AvatarSpeechPcmChunkSchema.safeParse({ ...valid, pcmS16le: new Uint8Array(4 * 1024 * 1024 + 1) }).success).toBe(false)
  })
})

describe('Private GPU worker deployment and readiness contract', () => {
  it('requires private opaque references, pinned images, limits, and a reviewed artifact set', () => {
    expect(AvatarWorkerDeploymentSchema.safeParse(workerConfig).success).toBe(true)
    expect(AvatarWorkerDeploymentSchema.safeParse({ ...workerConfig, privateEndpointRef: 'https://worker.example' }).success).toBe(false)
    expect(AvatarWorkerDeploymentSchema.safeParse({ ...workerConfig, imageDigest: 'latest' }).success).toBe(false)
    expect(AvatarWorkerDeploymentSchema.safeParse({ ...workerConfig, gpuRequired: true, minVramMiB: undefined }).success).toBe(false)
    expect(AvatarWorkerDeploymentSchema.safeParse({ ...workerConfig, maxConcurrentSessions: 1000 }).success).toBe(false)
  })

  it('validates typed worker requests and rejects body/plan disagreement or absent intent', () => {
    const body = { state: 'walking' as const, motionId: 'walk_forward' as const, transitionMs: 300 }
    const motionPlan = resolveBodyMotion(body)
    expect(AvatarWorkerRequestSchema.safeParse({
      kind: 'motion-runtime', sessionId: 'session-worker', sequence: 7, body, motionPlan,
    }).success).toBe(true)
    expect(AvatarWorkerRequestSchema.safeParse({
      kind: 'motion-runtime', sessionId: 'session-worker', sequence: 7, body,
      motionPlan: { ...motionPlan, clipId: 'wave_right' },
    }).success).toBe(false)
    expect(AvatarWorkerRequestSchema.safeParse({
      kind: 'speech-tts', sessionId: 'session-worker', sequence: 8,
      speech: { language: 'bn-BD', text: 'শুভ সকাল', stream: true },
    }).success).toBe(true)
    expect(AvatarWorkerRequestSchema.safeParse({
      kind: 'face-animation', sessionId: 'session-worker', sequence: 9,
    }).success).toBe(false)
    expect(AvatarWorkerRequestSchema.safeParse({
      kind: 'speech-tts', sessionId: 'session-worker', sequence: 10,
      speech: { language: 'en-US', text: 'Hello', script: 'throw new Error()' },
    }).success).toBe(false)
  })

  it('reports ready only when identity, freshness, capacity, and GPU budgets match', () => {
    expect(validateAvatarWorkerReadiness(workerConfig, workerHealth(), { nowMs: 10_000 })).toMatchObject({ ready: true })
    expect(validateAvatarWorkerReadiness(workerConfig, workerHealth({ workerId: 'unexpected-worker' }), { nowMs: 10_000 }))
      .toMatchObject({ ready: false, reason: 'worker_mismatch' })
    expect(validateAvatarWorkerReadiness(workerConfig, workerHealth({ checkedAtMs: 1_000 }), { nowMs: 40_000 }))
      .toMatchObject({ ready: false, reason: 'stale_health' })
    expect(validateAvatarWorkerReadiness(workerConfig, workerHealth({ activeSessions: 4 }), { nowMs: 10_000 }))
      .toMatchObject({ ready: false, reason: 'capacity_mismatch' })
    expect(validateAvatarWorkerReadiness(workerConfig, workerHealth({ gpu: { available: false } }), { nowMs: 10_000 }))
      .toMatchObject({ ready: false, reason: 'gpu_unavailable' })
    expect(validateAvatarWorkerReadiness(workerConfig, workerHealth({ gpu: { available: true, vramTotalMiB: 4_096 } }), { nowMs: 10_000 }))
      .toMatchObject({ ready: false, reason: 'insufficient_vram' })
  })
})

describe('Adapter cancellation, deadlines, and error mapping', () => {
  it('returns adapter values and converts thrown failures to a stable error code', async () => {
    await expect(runWithAdapterDeadline(async () => 'ready', { timeoutMs: 500 })).resolves.toBe('ready')
    await expect(runWithAdapterDeadline(async () => { throw new Error('secret/internal detail') }, { timeoutMs: 500 }))
      .rejects.toMatchObject({ name: 'AvatarAdapterExecutionError', code: 'adapter_failed' })
  })

  it('aborts work on timeout and propagates caller cancellation', async () => {
    let timeoutSignal: AbortSignal | undefined
    await expect(runWithAdapterDeadline((signal) => {
      timeoutSignal = signal
      return new Promise<string>(() => {})
    }, { timeoutMs: 100 })).rejects.toMatchObject({ code: 'timeout' })
    expect(timeoutSignal?.aborted).toBe(true)

    const controller = new AbortController()
    const running = runWithAdapterDeadline((signal) => new Promise<string>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    }), { signal: controller.signal, timeoutMs: 5_000 })
    controller.abort('replace')
    await expect(running).rejects.toBeInstanceOf(AvatarAdapterExecutionError)
    await expect(running).rejects.toMatchObject({ code: 'aborted' })
  })

  it('rejects unsafe timeout values before starting adapter work', async () => {
    let started = false
    await expect(runWithAdapterDeadline(async () => { started = true }, { timeoutMs: 1 })).rejects.toThrow(RangeError)
    expect(started).toBe(false)
  })
})
