import { z } from 'zod'
import {
  AVATAR_MOTION_IDS,
  BodyAnimationCommandSchema,
  EmotionCommandSchema,
  FaceAnimationCommandSchema,
  SpeechCommandSchema,
  avatarSessionIdSchema,
} from './avatar-event'
import type { BodyAnimationCommand, EmotionCommand, FaceAnimationCommand, SpeechCommand } from './avatar-event'
import { resolveBodyMotion } from './motion-catalog'
import type { BodyMotionPlan } from './motion-catalog'

const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._:/@_-]{0,127}$/
const referenceSchema = z.string().min(1).max(128).regex(SAFE_REF).refine(
  (value) => !value.includes('://') && !value.includes('?') && !value.includes('#'),
  'opaque references must not contain URLs, queries, or fragments',
)
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/i)

export const SPEECH_LANGUAGES = ['bn-BD', 'bn-IN', 'en-US', 'en-GB', 'bn-en'] as const
export type SpeechLanguage = (typeof SPEECH_LANGUAGES)[number]

/**
 * Metadata required before an authorized asset store may hand bytes to a
 * renderer. Passing this schema validates declarations only; it does not
 * certify copyright, source provenance, tenant access, or rig compatibility.
 */
export const CharacterAssetManifestSchema = z.object({
  schemaVersion: z.literal('1.0'),
  assetId: referenceSchema,
  format: z.enum(['vrm0', 'vrm1', 'glb']),
  storageRef: referenceSchema,
  contentSha256: sha256Schema,
  sizeBytes: z.number().int().positive().max(250 * 1024 * 1024),
  rig: z.object({
    humanoid: z.literal(true),
    profile: z.enum(['vrm-humanoid-v1', 'gltf-humanoid-v1']),
    facialBlendShapes: z.boolean(),
    rootMotion: z.boolean(),
  }).strict(),
  rights: z.object({
    reviewStatus: z.literal('approved'),
    licenseRef: referenceSchema,
    provenanceRef: referenceSchema,
    reviewRecordRef: referenceSchema,
  }).strict(),
}).strict().superRefine((manifest, ctx) => {
  const vrmFormat = manifest.format === 'vrm0' || manifest.format === 'vrm1'
  const vrmProfile = manifest.rig.profile === 'vrm-humanoid-v1'
  if (vrmFormat !== vrmProfile) {
    ctx.addIssue({ code: 'custom', path: ['rig', 'profile'], message: 'asset format and humanoid profile do not match' })
  }
})

export type CharacterAssetManifest = z.infer<typeof CharacterAssetManifestSchema>

export type CharacterAssetValidationResult =
  | { ok: true; manifest: CharacterAssetManifest }
  | { ok: false; code: 'invalid_manifest' | 'asset_too_large' | 'size_mismatch' | 'checksum_mismatch' | 'checksum_unavailable'; message: string }

/** Validate declarations, actual byte size and SHA-256 before parsing a rig. */
export async function validateCharacterAsset(
  input: unknown,
  bytes: Uint8Array,
  maxAssetBytes = 250 * 1024 * 1024,
): Promise<CharacterAssetValidationResult> {
  const parsed = CharacterAssetManifestSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, code: 'invalid_manifest', message: parsed.error.issues.map((issue) => issue.message).join('; ') }
  }
  if (!Number.isSafeInteger(maxAssetBytes) || maxAssetBytes <= 0 || maxAssetBytes > 250 * 1024 * 1024) {
    return { ok: false, code: 'asset_too_large', message: 'configured asset byte limit is invalid' }
  }
  if (parsed.data.sizeBytes > maxAssetBytes || bytes.byteLength > maxAssetBytes) {
    return { ok: false, code: 'asset_too_large', message: `character asset exceeds the ${maxAssetBytes}-byte limit` }
  }
  if (bytes.byteLength !== parsed.data.sizeBytes) {
    return { ok: false, code: 'size_mismatch', message: 'character asset size does not match its manifest' }
  }

  if (!globalThis.crypto?.subtle) {
    return { ok: false, code: 'checksum_unavailable', message: 'Web Crypto SHA-256 is unavailable in this runtime' }
  }
  let hashBuffer: ArrayBuffer
  try {
    hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', Uint8Array.from(bytes))
  } catch {
    return { ok: false, code: 'checksum_unavailable', message: 'Web Crypto could not verify this character asset' }
  }
  const actualHash = Array.from(new Uint8Array(hashBuffer), (byte) => byte.toString(16).padStart(2, '0')).join('')
  if (actualHash.toLowerCase() !== parsed.data.contentSha256.toLowerCase()) {
    return { ok: false, code: 'checksum_mismatch', message: 'character asset SHA-256 does not match its manifest' }
  }
  return { ok: true, manifest: parsed.data }
}

export interface LoadedCharacterAsset {
  readonly assetId: string
  readonly format: CharacterAssetManifest['format']
  readonly humanoidProfile: CharacterAssetManifest['rig']['profile']
  readonly availableMotionIds: ReadonlySet<string>
  readonly hasFacialBlendShapes: boolean
}

export interface CharacterAssetLoader {
  /** Implementations must authorize storageRef for the active tenant before reading. */
  load(manifest: CharacterAssetManifest, signal: AbortSignal): Promise<LoadedCharacterAsset>
  unload(assetId: string): Promise<void> | void
}

export interface AvatarMotionRuntime {
  readonly id: string
  initialize(character: LoadedCharacterAsset, signal: AbortSignal): Promise<void>
  transition(plan: BodyMotionPlan, command: BodyAnimationCommand, signal: AbortSignal): Promise<void> | void
  cancel(sessionId: string, throughSequence: number): Promise<void> | void
  dispose(): Promise<void> | void
}

export function validateMotionPlanAvailable(
  plan: BodyMotionPlan,
  character: LoadedCharacterAsset,
): { ok: true } | { ok: false; reason: 'character_mismatch' | 'clip_unavailable'; message: string } {
  if (!character.assetId || !character.humanoidProfile) {
    return { ok: false, reason: 'character_mismatch', message: 'loaded character lacks a validated humanoid identity' }
  }
  if (!character.availableMotionIds.has(plan.clipId)) {
    return { ok: false, reason: 'clip_unavailable', message: `motion clip "${plan.clipId}" is not installed for this character` }
  }
  return { ok: true }
}

export interface AvatarCharacterRenderer {
  readonly id: string
  attach(container: HTMLElement, character: LoadedCharacterAsset, signal: AbortSignal): Promise<void>
  applyFace(input: { expression?: string; gaze?: string; blink?: boolean }, signal: AbortSignal): Promise<void> | void
  setFraming(input: { framing: 'full_body' | 'half_body' | 'close_up'; viewport: 'portrait' | 'landscape' }, signal: AbortSignal): Promise<void> | void
  detach(): Promise<void> | void
}

export const SpeechAdapterCapabilitiesSchema = z.object({
  adapterId: referenceSchema,
  locality: z.enum(['self_hosted', 'remote_approved']),
  languages: z.array(z.enum(SPEECH_LANGUAGES)).min(1).max(SPEECH_LANGUAGES.length),
  streaming: z.boolean(),
  maxTextCharacters: z.number().int().min(1).max(4000),
}).strict().refine((capability) => new Set(capability.languages).size === capability.languages.length, {
  message: 'speech languages must not contain duplicates',
})
export type SpeechAdapterCapabilities = z.infer<typeof SpeechAdapterCapabilitiesSchema>

export interface AvatarSpeechExecutionContext {
  sessionId: string
  sequence: number
  signal: AbortSignal
}

export interface AvatarSpeechExecutionAdapter {
  readonly capabilities: SpeechAdapterCapabilities
  synthesize(command: SpeechCommand, context: AvatarSpeechExecutionContext): AsyncIterable<AvatarSpeechPcmChunk>
  cancel(sessionId: string, throughSequence: number): Promise<void> | void
}

export interface AvatarSpeechPcmChunk {
  sequence: number
  chunkIndex: number
  sampleRateHz: number
  channels: 1 | 2
  /** Interleaved signed 16-bit little-endian PCM. */
  pcmS16le: Uint8Array
  startAtMs: number
  durationMs: number
}

export const AvatarSpeechPcmChunkSchema = z.object({
  sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  chunkIndex: z.number().int().nonnegative().max(1_000_000),
  sampleRateHz: z.number().int().min(8_000).max(96_000),
  channels: z.union([z.literal(1), z.literal(2)]),
  pcmS16le: z.instanceof(Uint8Array).refine((bytes) => bytes.byteLength > 0 && bytes.byteLength <= 4 * 1024 * 1024, 'PCM chunk size must be 1 byte to 4 MiB'),
  startAtMs: z.number().int().nonnegative().max(600_000),
  durationMs: z.number().int().positive().max(10_000),
}).strict().superRefine((chunk, ctx) => {
  const frameBytes = chunk.channels * 2
  if (chunk.pcmS16le.byteLength % frameBytes !== 0) {
    ctx.addIssue({ code: 'custom', path: ['pcmS16le'], message: 'PCM byte length must contain complete interleaved samples' })
    return
  }
  const actualDurationMs = (chunk.pcmS16le.byteLength / frameBytes / chunk.sampleRateHz) * 1000
  if (Math.abs(actualDurationMs - chunk.durationMs) > 2) {
    ctx.addIssue({ code: 'custom', path: ['durationMs'], message: 'durationMs does not match PCM sample count and sample rate' })
  }
})

export type AvatarWorkerKind = 'motion-runtime' | 'speech-tts' | 'face-animation'
export const AvatarWorkerDeploymentSchema = z.object({
  schemaVersion: z.literal('1.0'),
  workerId: referenceSchema,
  kind: z.enum(['motion-runtime', 'speech-tts', 'face-animation']),
  /** Opaque reference resolved by trusted server config; never a URL or credential. */
  privateEndpointRef: referenceSchema,
  authenticationSecretRef: referenceSchema,
  networkScope: z.literal('private'),
  imageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/i),
  artifactReviewRef: referenceSchema,
  maxConcurrentSessions: z.number().int().min(1).max(64),
  requestTimeoutMs: z.number().int().min(500).max(120_000),
  maxRequestBytes: z.number().int().min(1024).max(4 * 1024 * 1024),
  gpuRequired: z.boolean(),
  minVramMiB: z.number().int().positive().max(262_144).optional(),
  speechLanguages: z.array(z.enum(SPEECH_LANGUAGES)).max(SPEECH_LANGUAGES.length).optional(),
}).strict().superRefine((worker, ctx) => {
  if (worker.gpuRequired && worker.minVramMiB === undefined) {
    ctx.addIssue({ code: 'custom', path: ['minVramMiB'], message: 'GPU workers require an explicit minimum VRAM budget' })
  }
  if (!worker.gpuRequired && worker.minVramMiB !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['minVramMiB'], message: 'minimum VRAM must be omitted for CPU-only workers' })
  }
  if (worker.kind !== 'speech-tts' && worker.speechLanguages?.length) {
    ctx.addIssue({ code: 'custom', path: ['speechLanguages'], message: 'speech language capabilities are only valid for speech workers' })
  }
  if (worker.speechLanguages && new Set(worker.speechLanguages).size !== worker.speechLanguages.length) {
    ctx.addIssue({ code: 'custom', path: ['speechLanguages'], message: 'speech languages must not contain duplicates' })
  }
})
export type AvatarWorkerDeployment = z.infer<typeof AvatarWorkerDeploymentSchema>

export const AvatarWorkerHealthSchema = z.object({
  workerId: referenceSchema,
  state: z.enum(['ready', 'warming', 'degraded', 'unavailable']),
  apiVersion: z.literal('1.0'),
  activeSessions: z.number().int().nonnegative().max(64),
  maxConcurrentSessions: z.number().int().min(1).max(64),
  gpu: z.object({ available: z.boolean(), vramTotalMiB: z.number().int().nonnegative().max(262_144).optional() }).strict().optional(),
  checkedAtMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
}).strict()
export type AvatarWorkerHealth = z.infer<typeof AvatarWorkerHealthSchema>

export type AvatarWorkerReadinessResult =
  | { ready: true; health: AvatarWorkerHealth }
  | { ready: false; reason: 'invalid_config' | 'invalid_health' | 'worker_mismatch' | 'stale_health' | 'not_ready' | 'capacity_mismatch' | 'gpu_unavailable' | 'insufficient_vram'; message: string }

/** Fail closed on stale identity/capacity/GPU declarations; does not make a network request. */
export function validateAvatarWorkerReadiness(
  configInput: unknown,
  healthInput: unknown,
  options: { nowMs?: number; maxHealthAgeMs?: number } = {},
): AvatarWorkerReadinessResult {
  const config = AvatarWorkerDeploymentSchema.safeParse(configInput)
  if (!config.success) return { ready: false, reason: 'invalid_config', message: 'worker deployment contract is invalid' }
  const health = AvatarWorkerHealthSchema.safeParse(healthInput)
  if (!health.success) return { ready: false, reason: 'invalid_health', message: 'worker health payload is invalid' }
  if (config.data.workerId !== health.data.workerId) return { ready: false, reason: 'worker_mismatch', message: 'health response belongs to a different worker' }
  const nowMs = options.nowMs ?? Date.now()
  const maxHealthAgeMs = options.maxHealthAgeMs ?? 30_000
  if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(maxHealthAgeMs) || maxHealthAgeMs < 1 || health.data.checkedAtMs > nowMs + 5_000 || nowMs - health.data.checkedAtMs > maxHealthAgeMs) {
    return { ready: false, reason: 'stale_health', message: 'worker health timestamp is stale or outside the allowed clock-skew window' }
  }
  if (health.data.state !== 'ready') return { ready: false, reason: 'not_ready', message: `worker state is ${health.data.state}` }
  if (health.data.maxConcurrentSessions !== config.data.maxConcurrentSessions || health.data.activeSessions >= health.data.maxConcurrentSessions) {
    return { ready: false, reason: 'capacity_mismatch', message: 'worker-reported capacity is exhausted or does not match the deployment contract' }
  }
  if (config.data.gpuRequired) {
    if (!health.data.gpu?.available) return { ready: false, reason: 'gpu_unavailable', message: 'GPU is required but worker health does not report it available' }
    if ((health.data.gpu.vramTotalMiB ?? 0) < (config.data.minVramMiB ?? Number.MAX_SAFE_INTEGER)) {
      return { ready: false, reason: 'insufficient_vram', message: 'worker-reported VRAM is below the configured minimum' }
    }
  }
  return { ready: true, health: health.data }
}

const WorkerRequestBase = {
  sessionId: avatarSessionIdSchema,
  sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}

const WorkerMotionPlanSchema = z.object({
  state: BodyAnimationCommandSchema.shape.state,
  clipId: z.enum(AVATAR_MOTION_IDS),
  loop: z.boolean(),
  rootMotion: z.boolean(),
  transitionMs: z.number().int().min(0).max(5000),
}).strict()

export const AvatarWorkerRequestSchema = z.discriminatedUnion('kind', [
  z.object({ ...WorkerRequestBase, kind: z.literal('motion-runtime'), body: BodyAnimationCommandSchema, motionPlan: WorkerMotionPlanSchema })
    .strict().superRefine((request, ctx) => {
      try {
        const expected = resolveBodyMotion(request.body)
        if (request.motionPlan.state !== expected.state || request.motionPlan.clipId !== expected.clipId || request.motionPlan.loop !== expected.loop || request.motionPlan.rootMotion !== expected.rootMotion || request.motionPlan.transitionMs !== expected.transitionMs) {
          ctx.addIssue({ code: 'custom', path: ['motionPlan'], message: 'motion plan does not match the validated semantic body command' })
        }
      } catch (error) {
        ctx.addIssue({ code: 'custom', path: ['body'], message: error instanceof Error ? error.message : 'invalid body motion' })
      }
    }),
  z.object({ ...WorkerRequestBase, kind: z.literal('speech-tts'), speech: SpeechCommandSchema }).strict(),
  z.object({
    ...WorkerRequestBase,
    kind: z.literal('face-animation'),
    face: FaceAnimationCommandSchema.optional(),
    emotion: EmotionCommandSchema.optional(),
  }).strict().refine((request) => Boolean(request.face || request.emotion), 'face worker request requires face or emotion intent'),
])
export type AvatarWorkerRequest = z.infer<typeof AvatarWorkerRequestSchema>

export interface AvatarWorkerRequestContext {
  signal: AbortSignal
  timeoutMs: number
  maxResponseBytes: number
}

/** A transport seam only; no deployed client, endpoint, credential or worker is supplied. */
export interface AvatarWorkerClient {
  health(worker: AvatarWorkerDeployment, signal: AbortSignal): Promise<unknown>
  execute(worker: AvatarWorkerDeployment, request: AvatarWorkerRequest, context: AvatarWorkerRequestContext): Promise<unknown>
  cancel(worker: AvatarWorkerDeployment, sessionId: string, throughSequence: number, signal: AbortSignal): Promise<void>
}

export type AvatarAdapterFailureCode = 'aborted' | 'timeout' | 'adapter_failed'

export class AvatarAdapterExecutionError extends Error {
  readonly code: AvatarAdapterFailureCode

  constructor(code: AvatarAdapterFailureCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'AvatarAdapterExecutionError'
    this.code = code
  }
}

/** Apply a hard deadline and propagate caller cancellation to replaceable adapters. */
export async function runWithAdapterDeadline<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  options: { signal?: AbortSignal; timeoutMs: number },
): Promise<T> {
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 100 || options.timeoutMs > 120_000) {
    throw new RangeError('adapter timeout must be an integer from 100 to 120000 milliseconds')
  }
  if (options.signal?.aborted) throw new AvatarAdapterExecutionError('aborted', 'adapter operation was already cancelled')

  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let removeParentAbort: () => void = () => {}
  const interruption = new Promise<never>((_resolve, reject) => {
    const rejectAborted = () => {
      controller.abort(options.signal?.reason)
      reject(new AvatarAdapterExecutionError('aborted', 'adapter operation was cancelled'))
    }
    const rejectTimedOut = () => {
      controller.abort('adapter deadline exceeded')
      reject(new AvatarAdapterExecutionError('timeout', `adapter operation exceeded ${options.timeoutMs} milliseconds`))
    }
    if (options.signal) {
      options.signal.addEventListener('abort', rejectAborted, { once: true })
      removeParentAbort = () => options.signal?.removeEventListener('abort', rejectAborted)
    }
    timer = setTimeout(rejectTimedOut, options.timeoutMs)
  })

  try {
    return await Promise.race([
      Promise.resolve().then(() => operation(controller.signal)),
      interruption,
    ])
  } catch (error) {
    if (error instanceof AvatarAdapterExecutionError) throw error
    if (options.signal?.aborted) throw new AvatarAdapterExecutionError('aborted', 'adapter operation was cancelled', { cause: error })
    throw new AvatarAdapterExecutionError('adapter_failed', 'adapter operation failed', { cause: error })
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    removeParentAbort()
  }
}
