import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { launchChromium } from './digital-human-support.mjs'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const artifactsDir = resolve(repoRoot, 'tool-results/digital-human')
const email = 'digital-human-browser@example.test'
const password = `DH-Browser!${randomBytes(24).toString('hex')}`
let tempDir
let databasePath
let browser
let app
let origin
let appLog = ''
let setupLog = ''
const browserEvidence = {
  consoleErrors: [],
  consoleMessages: [],
  pageErrors: [],
  failedRequests: [],
  expectedCancelledRequests: [],
  unexpectedFailedRequests: [],
  failedResponses: [],
  expectedProviderFailures: [],
  unexpectedFailedResponses: [],
  dashboardPermissionsPolicy: null,
  glbResponses: [],
  speechCapability: null,
  asrJob: null,
  microphoneTracksAfterCapture: [],
}

function runLocalNpm(args, env) {
  try {
    const output = execFileSync('npm', args, {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    setupLog += `\n$ npm ${args.join(' ')}\n${output}`
    return output
  } catch (error) {
    const stdout = String(error.stdout ?? '')
    const stderr = String(error.stderr ?? '')
    setupLog += `\n$ npm ${args.join(' ')}\n${stdout}\n${stderr}`
    throw new Error(`Isolated Digital Human setup failed: npm ${args.join(' ')}\n${stdout}\n${stderr}`)
  }
}

before(async () => {
  const dotenvFiles = [
    '.env', '.env.local', '.env.development', '.env.development.local',
    '.env.production', '.env.production.local', '.env.test', '.env.test.local',
  ]
  assert.ok(
    !dotenvFiles.some((name) => existsSync(join(repoRoot, name))),
    'Browser verification requires a clean checkout without dotenv files; refusing to read or use an existing application database configuration.',
  )

  tempDir = mkdtempSync(join(tmpdir(), 'alo-digital-human-browser-'))
  mkdirSync(artifactsDir, { recursive: true })
  databasePath = join(tempDir, 'digital-human-test.sqlite')
  const env = {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: tempDir,
    NEXT_TELEMETRY_DISABLED: '1',
    NODE_ENV: 'development',
    DATABASE_URL: `file:${databasePath}`,
    PRISMA_SQLITE_ADAPTER: '1',
    PRISMA_SQLITE_DRIVER: 'node',
    JWT_SECRET: randomBytes(32).toString('hex'),
  }

  // The test DB is a new random file under the OS temp directory. This schema
  // setup is deliberately scoped to that disposable DB; it does not read or
  // mutate a developer, staging, or production database.
  runLocalNpm(['run', 'db:push:sqlite'], env)
  runLocalNpm(['run', 'seed:agentos'], {
    ...env,
    SEED_ADMIN_EMAIL: email,
    SEED_ADMIN_PASSWORD: password,
  })

  const socket = createServer()
  await new Promise((resolveListen, reject) => {
    socket.once('error', reject)
    socket.listen(0, '127.0.0.1', resolveListen)
  })
  const address = socket.address()
  assert.ok(address && typeof address === 'object')
  const port = address.port
  await new Promise((resolveClose, reject) => socket.close((error) => error ? reject(error) : resolveClose()))

  origin = `http://127.0.0.1:${port}`
  const appEnv = {
    ...env,
    HOSTNAME: '127.0.0.1',
    PORT: String(port),
  }
  app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '-p', String(port)], {
    cwd: repoRoot,
    env: appEnv,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  app.stdout?.on('data', (chunk) => { appLog += chunk.toString() })
  app.stderr?.on('data', (chunk) => { appLog += chunk.toString() })

  for (let attempt = 0; attempt < 180; attempt += 1) {
    if (app.exitCode !== null) {
      throw new Error(`Isolated Next.js development server exited early.\n${appLog}`)
    }
    try {
      const response = await fetch(`${origin}/login`)
      if (response.ok) return
    } catch {
      // The dev compiler is still starting; retry against this isolated port.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000))
  }
  throw new Error(`Isolated Next.js login page did not start within 180 seconds.\n${appLog}`)
})

after(async () => {
  if (app?.pid) {
    try {
      process.kill(process.platform === 'win32' ? app.pid : -app.pid, 'SIGTERM')
    } catch {
      // The server already exited.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500))
    if (app.exitCode === null) {
      try { process.kill(process.platform === 'win32' ? app.pid : -app.pid, 'SIGKILL') } catch { /* already gone */ }
    }
  }
  await browser?.close()
  if (tempDir) rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })

  writeFileSync(join(artifactsDir, 'dashboard-browser-console.json'), `${JSON.stringify(browserEvidence, null, 2)}\n`)
  writeFileSync(join(artifactsDir, 'dashboard-app.log'), appLog)
  writeFileSync(join(artifactsDir, 'dashboard-setup.log'), setupLog)
})

test('authenticated dashboard opens Avatar & Voice and loads the actual Three.js GLB in Chromium/WebGL', { timeout: 300_000 }, async (t) => {
  browser = await launchChromium({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 })
  t.after(() => context.close())
  await context.grantPermissions(['microphone'], { origin })
  const page = await context.newPage()
  await page.addInitScript(() => {
    const mediaDevices = navigator.mediaDevices
    if (!mediaDevices?.getUserMedia) return
    const getUserMedia = mediaDevices.getUserMedia.bind(mediaDevices)
    window.__digitalHumanCapturedStreams = []
    mediaDevices.getUserMedia = async (...args) => {
      const stream = await getUserMedia(...args)
      window.__digitalHumanCapturedStreams.push(stream)
      return stream
    }
  })
  page.setDefaultTimeout(60_000)
  const glbBodyReads = []
  page.on('console', (message) => {
    browserEvidence.consoleMessages.push({ type: message.type(), text: message.text() })
    if (message.type() === 'error') browserEvidence.consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => browserEvidence.pageErrors.push(error.message))
  page.on('requestfailed', (request) => {
    const errorText = request.failure()?.errorText ?? 'unknown'
    const evidence = `${request.method()} ${request.url()} :: ${errorText}`
    browserEvidence.failedRequests.push(evidence)
    const requestPath = new URL(request.url()).pathname
    if ((request.method() === 'GET' && requestPath === '/api/chat' || request.method() === 'POST' && requestPath === '/api/digital-human/session') && errorText === 'net::ERR_ABORTED') {
      browserEvidence.expectedCancelledRequests.push(evidence)
    } else {
      browserEvidence.unexpectedFailedRequests.push(evidence)
    }
  })
  page.on('response', (response) => {
    if (new URL(response.url()).pathname === '/dashboard') {
      browserEvidence.dashboardPermissionsPolicy = response.headers()['permissions-policy'] ?? browserEvidence.dashboardPermissionsPolicy
    }
    if (response.status() >= 400) {
      const failure = `${response.status()} ${response.url()}`
      browserEvidence.failedResponses.push(failure)
      if (response.status() === 503 && new URL(response.url()).pathname === '/api/digital-human/asr') {
        browserEvidence.expectedProviderFailures.push(failure)
      } else {
        browserEvidence.unexpectedFailedResponses.push(failure)
      }
    }
    if (response.url().endsWith('/models/rigged-figure/RiggedFigure.glb')) {
      const record = {
        status: response.status(),
        contentLength: response.headers()['content-length'] ?? null,
        transferredBytes: null,
        urlPath: new URL(response.url()).pathname,
      }
      browserEvidence.glbResponses.push(record)
      glbBodyReads.push(response.body().then((body) => { record.transferredBytes = body.byteLength }))
    }
  })

  // Verify the real server-side gate first, not just a client redirect.
  await page.goto(`${origin}/dashboard`, { waitUntil: 'domcontentloaded' })
  await page.waitForURL('**/login**')
  assert.equal(new URL(page.url()).pathname, '/login', 'anonymous dashboard access must be redirected to the authenticated login surface')

  await page.locator('#login-email').fill(email)
  await page.locator('#login-password').fill(password)
  await page.locator('button[type="submit"]').click()
  await page.waitForURL('**/dashboard', { timeout: 120_000 })
  assert.equal(new URL(page.url()).pathname, '/dashboard')
  const sessionCookie = (await context.cookies()).find((cookie) => cookie.name === 'session-token')
  assert.ok(sessionCookie?.httpOnly && sessionCookie.path === '/', 'successful login must persist the server-side session cookie')
  const currentUser = await context.request.get(`${origin}/api/auth/me`, {
    headers: { authorization: `Bearer ${sessionCookie.value}` },
  })
  assert.equal(currentUser.status(), 200, 'the authenticated browser session must resolve through ALO auth')
  const currentUserBody = await currentUser.json()
  assert.equal(typeof currentUserBody.user?.id, 'string', 'the authenticated session must resolve to the seeded test user')
  assert.match(browserEvidence.dashboardPermissionsPolicy ?? '', /microphone=\(self\)/, 'the protected dashboard response must permit same-origin microphone capture for the speech component')
  assert.match(browserEvidence.dashboardPermissionsPolicy ?? '', /camera=\(\)/, 'camera access must remain denied')
  assert.match(browserEvidence.dashboardPermissionsPolicy ?? '', /geolocation=\(\)/, 'geolocation access must remain denied')

  const capabilityResponse = await page.evaluate(async () => {
    const token = localStorage.getItem('token') || localStorage.getItem('alo_token')
    if (!token) return { status: 401, body: { error: 'authenticated browser token is missing' } }
    const response = await fetch('/api/voice/health', {
      cache: 'no-store',
      credentials: 'omit',
      headers: { authorization: `Bearer ${token}` },
    })
    return { status: response.status, body: await response.json() }
  })
  assert.equal(capabilityResponse.status, 200, 'the authenticated speech capability endpoint must answer')
  const speech = capabilityResponse.body?.speech
  assert.ok(speech, 'speech capability endpoint must report configured engine status')
  browserEvidence.speechCapability = {
    configured: speech.configured,
    asr: { id: speech.asr.id, available: speech.asr.available, local: speech.asr.local, languages: speech.asr.languages },
    tts: { id: speech.tts.id, available: speech.tts.available, local: speech.tts.local, languages: speech.tts.languages },
  }
  assert.equal(speech.configured, false, 'the isolated browser process must not inherit speech provider configuration')
  assert.equal(speech.asr.available, false, 'real ASR must remain unavailable in this provider-free browser environment')
  assert.equal(speech.tts.available, false, 'real TTS must remain unavailable in this provider-free browser environment')

  const search = page.getByLabel('Search dashboard views')
  await search.fill('Avatar & Voice')
  const avatarVoiceNavigation = page.getByRole('button', { name: 'Avatar & Voice' })
  await avatarVoiceNavigation.waitFor({ state: 'visible' })
  await avatarVoiceNavigation.click()

  await page.getByRole('heading', { name: 'Live 3D rig preview' }).waitFor({ state: 'visible' })
  await page.getByText('Avatar & Voice Generation', { exact: true }).waitFor({ state: 'visible' })
  const stageStatus = page.getByTestId('avatar-stage-status')
  await stageStatus.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.querySelector('[data-testid="avatar-stage-status"]')?.textContent?.trim() === 'Renderer ready', undefined, { timeout: 120_000 })
  const facialCapability = await page.getByTestId('avatar-facial-status').innerText()
  assert.match(facialCapability, /no compatible mouth\/viseme morph targets/i, 'the authenticated dashboard must report the bundled GLB as facial-animation incompatible')
  const facialSyncStatus = await page.getByTestId('digital-human-facial-sync-status').innerText()
  assert.match(facialSyncStatus, /loaded face adapter: 0\/15 viseme channels/i, 'the stage must hand its actual unsupported GLB adapter to the conversation UI')
  assert.match(facialSyncStatus, /RMS amplitude is not phoneme-aligned lip sync/i, 'the dashboard must distinguish amplitude metering from phoneme-aligned animation')
  browserEvidence.facialAdapterStatus = facialSyncStatus

  const canvas = page.locator('canvas[data-testid="digital-human-canvas"]')
  await canvas.waitFor({ state: 'visible' })
  const webgl = await canvas.evaluate((element) => {
    const canvasElement = element
    const gl = canvasElement.getContext('webgl2') || canvasElement.getContext('webgl')
    if (!gl) return { supported: false, width: canvasElement.width, height: canvasElement.height }
    return {
      supported: true,
      width: canvasElement.width,
      height: canvasElement.height,
      renderer: gl.getParameter(gl.RENDERER),
      version: gl.getParameter(gl.VERSION),
      drawingBufferWidth: gl.drawingBufferWidth,
      drawingBufferHeight: gl.drawingBufferHeight,
    }
  })
  assert.equal(webgl.supported, true, 'actual browser canvas must expose a WebGL context')
  assert(webgl.width > 100 && webgl.height > 100, 'rendering canvas must have non-zero device dimensions')
  await Promise.all(glbBodyReads)
  assert(browserEvidence.glbResponses.some((response) => response.status === 200 && Number(response.transferredBytes) > 0), 'actual GLB asset request must transfer a non-empty response body')

  const animationSelect = page.getByLabel('Source animation')
  const animationClipCount = await animationSelect.locator('option').count()
  assert.equal(animationClipCount, 1, 'the test fixture has one named source skeletal clip, not a production motion library')
  const performance = page.getByTestId('avatar-performance')
  await page.waitForFunction(() => /[1-9]\d* draws · [1-9]\d* triangles/.test(document.querySelector('[data-testid="avatar-performance"]')?.textContent ?? ''), undefined, { timeout: 10_000 })
  const performanceText = await performance.innerText()

  // In the integrated, authenticated dashboard—not just the isolated stage—
  // verify that the actual GLB's rendered pixels animate, pause, resume, and
  // respond to the production OrbitControls.
  const frameBefore = await canvas.screenshot()
  await page.waitForTimeout(900)
  const frameAfter = await canvas.screenshot()
  assert.notDeepEqual(frameAfter, frameBefore, 'the authenticated dashboard canvas did not render changing source-animation frames')
  await writeFileSync(join(artifactsDir, 'dashboard-animation-frame-before.png'), frameBefore)
  await writeFileSync(join(artifactsDir, 'dashboard-animation-frame-after.png'), frameAfter)

  const animationToggle = page.getByTestId('avatar-animation-toggle')
  await animationToggle.click()
  await page.getByRole('button', { name: 'Resume animation' }).waitFor({ state: 'visible' })
  const pausedFrame = await canvas.screenshot()
  await page.waitForTimeout(450)
  const pausedFrameAfterDelay = await canvas.screenshot()
  assert.deepEqual(pausedFrameAfterDelay, pausedFrame, 'the authenticated dashboard animation continued changing pixels while paused')
  const cameraBounds = await canvas.boundingBox()
  assert(cameraBounds, 'the authenticated dashboard canvas must be interactable by OrbitControls')
  await page.mouse.move(cameraBounds.x + cameraBounds.width / 2, cameraBounds.y + cameraBounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(cameraBounds.x + cameraBounds.width / 2 + Math.min(120, cameraBounds.width * 0.25), cameraBounds.y + cameraBounds.height / 2 + 18, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(700)
  const orbitFrame = await canvas.screenshot()
  assert.notDeepEqual(orbitFrame, pausedFrameAfterDelay, 'authenticated dashboard OrbitControls did not change the rendered view')
  await writeFileSync(join(artifactsDir, 'dashboard-camera-orbit.png'), orbitFrame)
  await page.getByRole('button', { name: 'Resume animation' }).click()
  await page.getByRole('button', { name: 'Pause animation' }).waitFor({ state: 'visible' })

  mkdirSync(artifactsDir, { recursive: true })
  const panel = page.locator('section[aria-label="Three-dimensional avatar runtime"]')
  await panel.screenshot({ path: join(artifactsDir, 'dashboard-avatar-voice-stage.png') })
  await canvas.screenshot({ path: join(artifactsDir, 'dashboard-avatar-canvas.png') })
  await page.screenshot({ path: join(artifactsDir, 'dashboard-avatar-voice-page.png'), fullPage: true })

  // Verify the authenticated browser can cancel a durable capture before ASR;
  // the synthetic microphone is only a lifecycle fixture, not speech evidence.
  const chatAuthHeaders = { authorization: `Bearer ${sessionCookie.value}` }
  const openedForCancellation = await context.request.post(`${origin}/api/digital-human/session`, {
    headers: chatAuthHeaders,
    data: { action: 'open', language: 'bn-BD' },
  })
  assert.equal(openedForCancellation.status(), 200)
  const cancellationSession = (await openedForCancellation.json()).session
  assert.equal(cancellationSession.sequence, 0)
  const microphoneRecord = page.getByTestId('digital-human-record')
  await microphoneRecord.click()
  await page.getByRole('button', { name: 'Stop & send' }).waitFor({ state: 'visible' })
  const cancelResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url())
    const body = response.request().postDataJSON?.()
    return url.pathname === '/api/digital-human/session' && response.request().method() === 'POST' && body?.action === 'cancel'
  }, { timeout: 60_000 })
  await page.getByTestId('digital-human-interrupt').click()
  const cancelResponse = await cancelResponsePromise
  assert.equal(cancelResponse.status(), 200)
  const cancelBody = await cancelResponse.json()
  assert.deepEqual(cancelBody.session, {
    sessionId: cancellationSession.sessionId, sequence: 1, status: 'cancelled', language: 'bn-BD',
  })
  await page.getByTestId('digital-human-record').waitFor({ state: 'visible' })
  await page.waitForFunction(() => !document.querySelector('[data-testid="digital-human-record"]')?.hasAttribute('disabled'))
  const cancelledMicrophoneTracks = await page.evaluate(() =>
    (window.__digitalHumanCapturedStreams ?? []).flatMap((stream) => stream.getTracks().map((track) => track.readyState)),
  )
  assert.deepEqual(cancelledMicrophoneTracks, ['ended'], 'interrupt must stop local capture and persist cancellation')
  browserEvidence.cancelledTurn = { sequence: cancelBody.session.sequence, status: cancelBody.session.status, microphoneTracks: cancelledMicrophoneTracks }

  // Verify a second explicitly synthetic capture exercises the real
  // MediaRecorder/upload/fail-closed ASR path; it is not real user speech or a
  // fabricated transcript.
  await microphoneRecord.click()
  await page.getByRole('button', { name: 'Stop & send' }).waitFor({ state: 'visible' })
  assert.match(await page.getByTestId('digital-human-turn-status').innerText(), /^Recording /)
  await page.waitForTimeout(1_000)
  const asrResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/digital-human/asr' && response.request().method() === 'POST'
  }, { timeout: 60_000 })
  await page.getByRole('button', { name: 'Stop & send' }).click()
  const asrResponse = await asrResponsePromise
  const asrBody = await asrResponse.json()
  assert.equal(asrResponse.status(), 503, 'unconfigured actual ASR must fail closed instead of returning a transcript')
  assert.equal(asrBody.code, 'SPEECH_PROVIDER_UNAVAILABLE')
  assert.equal(typeof asrBody.jobId, 'string')
  await page.getByTestId('digital-human-turn-status').getByText('No speech recognition provider is configured.', { exact: true }).waitFor({ state: 'visible' })
  assert.equal(await page.getByText('Actual ASR transcript', { exact: true }).count(), 0, 'no transcript may be fabricated when no ASR provider is configured')
  assert.equal(await page.getByTestId('digital-human-response-audio').isVisible(), false, 'no synthetic or mocked speech audio may be presented as TTS output')
  const persistedAsr = await page.evaluate(async (jobId) => {
    const token = localStorage.getItem('token') || localStorage.getItem('alo_token')
    if (!token) return { status: 401, job: null }
    const response = await fetch('/api/voice/asr', {
      cache: 'no-store',
      credentials: 'omit',
      headers: { authorization: `Bearer ${token}` },
    })
    const body = await response.json()
    const job = Array.isArray(body.data) ? body.data.find((item) => item.id === jobId) : null
    return {
      status: response.status,
      job: job ? { id: job.id, status: job.status, error: job.error, provider: job.provider, simulated: job.simulated, transcriptPresent: Boolean(job.transcript) } : null,
    }
  }, asrBody.jobId)
  assert.equal(persistedAsr.status, 200, 'the authenticated ASR audit endpoint must return this tenant’s job')
  assert.deepEqual(persistedAsr.job, {
    id: asrBody.jobId,
    status: 'failed',
    error: 'no_speech_provider_configured',
    provider: 'local-asr',
    simulated: false,
    transcriptPresent: false,
  }, 'the real service must durably record provider unavailability without inventing a transcript')
  browserEvidence.asrJob = persistedAsr.job
  browserEvidence.microphoneTracksAfterCapture = await page.evaluate(() =>
    (window.__digitalHumanCapturedStreams ?? []).flatMap((stream) => stream.getTracks().map((track) => track.readyState)),
  )
  assert.deepEqual(browserEvidence.microphoneTracksAfterCapture, ['ended', 'ended'], 'both cancelled and completed MediaRecorder captures must stop their browser microphone tracks')

  // The text below is a synthetic typed acceptance probe, not an ASR result.
  // Claim the next server-side turn sequence, exercise /api/chat without an AI
  // provider, then verify both the durable ledger and owner-scoped message read.
  const openedSessionResponse = await context.request.post(`${origin}/api/digital-human/session`, {
    headers: chatAuthHeaders,
    data: { action: 'open', language: 'bn-BD' },
  })
  assert.equal(openedSessionResponse.status(), 200, 'the authenticated user must reopen the same durable Digital Human session')
  const openedSessionBody = await openedSessionResponse.json()
  const digitalHumanSession = openedSessionBody.session
  assert.equal(digitalHumanSession.status, 'failed', 'the earlier ASR provider failure must be recorded as a failed turn')
  const foreignTenantSessionId = `dh_session_${createHash('sha256').update(`different-tenant-probe\u0000${currentUserBody.user.id}`).digest('hex')}`
  const foreignSessionResponse = await context.request.post(`${origin}/api/digital-human/session`, {
    headers: chatAuthHeaders,
    data: { action: 'start', sessionId: foreignTenantSessionId, expectedSequence: 0, language: 'bn-BD' },
  })
  assert.equal(foreignSessionResponse.status(), 404, 'a deterministic session ID belonging to another tenant must not be discoverable')
  assert.equal((await foreignSessionResponse.json()).code, 'SESSION_NOT_FOUND')

  const startedSessionResponse = await context.request.post(`${origin}/api/digital-human/session`, {
    headers: chatAuthHeaders,
    data: {
      action: 'start', sessionId: digitalHumanSession.sessionId,
      expectedSequence: digitalHumanSession.sequence, language: 'bn-BD',
    },
  })
  assert.equal(startedSessionResponse.status(), 200, 'the next monotonic turn sequence must start after ASR failure')
  const startedSession = (await startedSessionResponse.json()).session
  assert.equal(startedSession.sequence, digitalHumanSession.sequence + 1)
  assert.equal(startedSession.status, 'capturing')

  const persistenceProbeText = 'Synthetic browser persistence probe; this is not an ASR transcript.'
  const persistenceResponse = await context.request.post(`${origin}/api/chat`, {
    headers: chatAuthHeaders,
    data: {
      message: persistenceProbeText,
      conversationId: digitalHumanSession.sessionId,
      digitalHumanSequence: startedSession.sequence,
      speechLanguage: 'bn-BD',
    },
  })
  const persistenceBody = await persistenceResponse.json()
  assert.equal(persistenceResponse.status(), 503, 'without an AI provider the durable chat turn must fail visibly, not fabricate a reply')
  assert.equal(persistenceBody.failed, true)
  assert.equal(persistenceBody.conversationId, digitalHumanSession.sessionId)
  const persistedConversationResponse = await context.request.get(
    `${origin}/api/chat?id=${encodeURIComponent(digitalHumanSession.sessionId)}`,
    { headers: chatAuthHeaders },
  )
  assert.equal(persistedConversationResponse.status(), 200, 'the authenticated owner must be able to retrieve the persisted Digital Human session')
  const persistedConversationBody = await persistedConversationResponse.json()
  assert.equal(persistedConversationBody.conversation.userId, currentUserBody.user.id)
  assert.equal(persistedConversationBody.conversation.title, 'Digital Human · Session')
  assert(persistedConversationBody.messages.some((message) => message.role === 'user' && message.content === persistenceProbeText))
  assert(persistedConversationBody.messages.some((message) => message.role === 'system' && /failed/i.test(message.content)))
  assert.equal(persistedConversationBody.messages.some((message) => message.role === 'agent'), false, 'provider failure must not be represented as an assistant answer')
  const finalSessionResponse = await context.request.post(`${origin}/api/digital-human/session`, {
    headers: chatAuthHeaders,
    data: { action: 'open', language: 'bn-BD' },
  })
  assert.equal(finalSessionResponse.status(), 200)
  const finalSession = (await finalSessionResponse.json()).session
  assert.deepEqual(
    { sessionId: finalSession.sessionId, sequence: finalSession.sequence, status: finalSession.status, failureCode: finalSession.failureCode },
    { sessionId: digitalHumanSession.sessionId, sequence: startedSession.sequence, status: 'failed', failureCode: 'ai_unavailable' },
    'AI provider failure must close the exact claimed session sequence without inventing a reply',
  )
  browserEvidence.durableConversation = {
    persisted: true,
    ownerScoped: persistedConversationBody.conversation.userId === currentUserBody.user.id,
    sessionId: digitalHumanSession.sessionId,
    sequence: finalSession.sequence,
    status: finalSession.status,
    failureCode: finalSession.failureCode,
    failedTurnRecorded: true,
    fabricatedReply: false,
    probeText: 'Synthetic test input; not a transcript or real user speech.',
  }

  const isolationRows = [
    { id: `dh_session_${randomBytes(32).toString('hex')}`, userId: currentUserBody.user.id, companyId: 'different-tenant-probe' },
    { id: `dh_session_${randomBytes(32).toString('hex')}`, userId: 'different-user-probe', companyId: persistedConversationBody.conversation.companyId },
  ]
  const fixtureDatabase = new DatabaseSync(databasePath)
  try {
    const insertConversation = fixtureDatabase.prepare(
      'INSERT INTO "Conversation" ("id", "userId", "companyId", "title", "status", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    const now = new Date().toISOString()
    for (const row of isolationRows) {
      insertConversation.run(row.id, row.userId, row.companyId, 'Digital Human isolation probe', 'active', now, now)
    }
  } finally {
    fixtureDatabase.close()
  }
  for (const row of isolationRows) {
    const response = await context.request.get(`${origin}/api/chat?id=${encodeURIComponent(row.id)}`, { headers: chatAuthHeaders })
    assert.equal(response.status(), 404, 'cross-tenant and cross-user Digital Human session IDs must be indistinguishable from missing rows')
    const appendResponse = await context.request.post(`${origin}/api/chat`, {
      headers: chatAuthHeaders,
      data: { message: 'Unauthorized append probe', conversationId: row.id, digitalHumanSequence: 1, speechLanguage: 'en-US' },
    })
    assert.equal(appendResponse.status(), 404, 'cross-tenant and cross-user sessions must not accept appended turns')
    const archiveResponse = await context.request.delete(`${origin}/api/chat?id=${encodeURIComponent(row.id)}`, { headers: chatAuthHeaders })
    assert.equal(archiveResponse.status(), 404, 'cross-tenant and cross-user sessions must not be archived by another principal')
  }
  browserEvidence.tenantIsolation = { crossTenantReadAppendArchive: '404/404/404', crossUserReadAppendArchive: '404/404/404' }
  await page.screenshot({ path: join(artifactsDir, 'dashboard-speech-provider-unavailable.png'), fullPage: true })

  // Exercise the real resize observer and forceContextLoss cleanup in the
  // authenticated dashboard, then remount once to catch stale canvas/context
  // retention across dashboard navigation.
  const desktopWidth = webgl.width
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForFunction((initialWidth) => {
    const target = document.querySelector('canvas[data-testid="digital-human-canvas"]')
    return Boolean(target && target.width > 100 && target.width < initialWidth)
  }, desktopWidth, { timeout: 15_000 })
  const mobileCanvas = await canvas.evaluate((element) => ({
    width: element.width,
    height: element.height,
    clientWidth: element.clientWidth,
    clientHeight: element.clientHeight,
  }))
  assert(mobileCanvas.height > 100, 'mobile renderer drawing buffer must retain a visible height')
  browserEvidence.mobileCanvas = mobileCanvas
  await page.screenshot({ path: join(artifactsDir, 'dashboard-avatar-mobile-resize.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.waitForFunction((initialWidth) => document.querySelector('canvas[data-testid="digital-human-canvas"]')?.width === initialWidth, desktopWidth, { timeout: 15_000 })

  await page.evaluate(() => { window.__digitalHumanFirstCanvas = document.querySelector('canvas[data-testid="digital-human-canvas"]') })
  await search.fill('Dashboard')
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click()
  await canvas.waitFor({ state: 'detached' })
  const firstUnmount = await page.evaluate(() => {
    const element = window.__digitalHumanFirstCanvas
    const gl = element?.getContext('webgl2') || element?.getContext('webgl')
    return { detached: Boolean(element && !element.isConnected), contextLost: gl?.isContextLost() ?? false }
  })
  assert.deepEqual(firstUnmount, { detached: true, contextLost: true }, 'dashboard navigation must detach the stage and release its WebGL context')

  await search.fill('Avatar & Voice')
  await page.getByRole('button', { name: 'Avatar & Voice' }).click()
  await page.getByRole('heading', { name: 'Live 3D rig preview' }).waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.querySelector('[data-testid="avatar-stage-status"]')?.textContent?.trim() === 'Renderer ready', undefined, { timeout: 120_000 })
  const restoredStatus = page.getByTestId('digital-human-turn-status')
  await restoredStatus.getByText(/Saved Digital Human session restored/, { exact: false }).waitFor({ state: 'visible', timeout: 60_000 })
  await page.getByText('Saved user turn', { exact: true }).waitFor({ state: 'visible' })
  await page.getByText(persistenceProbeText, { exact: true }).waitFor({ state: 'visible' })
  assert.equal(await page.getByText('Actual ASR transcript', { exact: true }).count(), 0, 'restored synthetic test text must not be mislabeled as a real ASR transcript')
  browserEvidence.conversationRestoration = 'persisted owner-scoped session restored after dashboard navigation; saved user turn remains explicitly labeled as saved, not actual ASR'
  await page.screenshot({ path: join(artifactsDir, 'dashboard-saved-conversation-restored.png'), fullPage: true })
  const remountedCanvas = page.locator('canvas[data-testid="digital-human-canvas"]')
  await remountedCanvas.waitFor({ state: 'visible' })
  const remountContext = await remountedCanvas.evaluate((element) => {
    const gl = element.getContext('webgl2') || element.getContext('webgl')
    return { supported: Boolean(gl), width: element.width, height: element.height }
  })
  assert(remountContext.supported && remountContext.width > 100 && remountContext.height > 100, 'remounted dashboard must create a new drawable WebGL context')
  assert.equal(await remountedCanvas.evaluate((element) => element === window.__digitalHumanFirstCanvas), false, 'remount must not reuse a detached canvas node')
  await page.evaluate(() => { window.__digitalHumanSecondCanvas = document.querySelector('canvas[data-testid="digital-human-canvas"]') })
  await search.fill('Dashboard')
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click()
  await remountedCanvas.waitFor({ state: 'detached' })
  const secondUnmount = await page.evaluate(() => {
    const element = window.__digitalHumanSecondCanvas
    const gl = element?.getContext('webgl2') || element?.getContext('webgl')
    return { detached: Boolean(element && !element.isConnected), contextLost: gl?.isContextLost() ?? false }
  })
  assert.deepEqual(secondUnmount, { detached: true, contextLost: true }, 'second dashboard navigation must also release its WebGL context')
  browserEvidence.resourceLifecycle = { firstUnmount, remountContext, secondUnmount }

  assert.deepEqual(browserEvidence.pageErrors, [], `browser uncaught errors: ${browserEvidence.pageErrors.join(' | ')}`)
  const expectedProviderConsoleError = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)'
  browserEvidence.expectedProviderConsoleErrors = browserEvidence.consoleErrors.filter((message) => message === expectedProviderConsoleError)
  const unexpectedConsoleErrors = browserEvidence.consoleErrors.filter((message) => message !== expectedProviderConsoleError)
  assert.equal(browserEvidence.expectedProviderFailures.length, 1, 'exactly one ASR response must fail closed for the deliberately unconfigured provider')
  assert.deepEqual(browserEvidence.expectedProviderConsoleErrors, [expectedProviderConsoleError], 'the only browser console error must correspond to the expected ASR 503')
  assert.deepEqual(unexpectedConsoleErrors, [], `unexpected browser console errors: ${unexpectedConsoleErrors.join(' | ')}`)
  assert.deepEqual(browserEvidence.unexpectedFailedResponses, [], `unexpected failed browser responses: ${browserEvidence.unexpectedFailedResponses.join(' | ')}`)
  assert.deepEqual(browserEvidence.unexpectedFailedRequests, [], `unexpected failed browser requests: ${browserEvidence.unexpectedFailedRequests.join(' | ')}`)

  const report = {
    result: 'PASS',
    browser: await browser.version(),
    authentication: 'anonymous /dashboard redirected to /login; password login created an HttpOnly session cookie; /api/auth/me returned 200',
    panel: 'Avatar & Voice selected through the authenticated dashboard navigation',
    rendererStatus: 'Renderer ready (two mount cycles)',
    facialCapability,
    glb: browserEvidence.glbResponses,
    webgl,
    sourceAnimationClipCount: animationClipCount,
    rendererPerformance: performanceText,
    animationPlayback: 'successive real source-clip frames differed; pause stabilized pixels; resume restored playback',
    orbitControls: 'drag changed the rendered camera view in the authenticated dashboard',
    speechProviderStatus: 'real ASR/TTS unavailable; synthetic Chromium microphone exercised the actual fail-closed ASR path; no transcript or audio fabricated',
    durableConversation: browserEvidence.durableConversation,
    tenantIsolation: browserEvidence.tenantIsolation,
    conversationRestoration: browserEvidence.conversationRestoration,
    cancelledTurn: browserEvidence.cancelledTurn,
    microphoneTracksAfterCapture: browserEvidence.microphoneTracksAfterCapture,
    webglLifecycle: browserEvidence.resourceLifecycle,
    mobileCanvas: browserEvidence.mobileCanvas,
    screenshots: [
      'tool-results/digital-human/dashboard-avatar-voice-stage.png',
      'tool-results/digital-human/dashboard-avatar-canvas.png',
      'tool-results/digital-human/dashboard-avatar-voice-page.png',
      'tool-results/digital-human/dashboard-animation-frame-before.png',
      'tool-results/digital-human/dashboard-animation-frame-after.png',
      'tool-results/digital-human/dashboard-camera-orbit.png',
      'tool-results/digital-human/dashboard-speech-provider-unavailable.png',
      'tool-results/digital-human/dashboard-saved-conversation-restored.png',
      'tool-results/digital-human/dashboard-avatar-mobile-resize.png',
    ],
    browserErrors: browserEvidence,
    environment: 'isolated development Next.js server + disposable SQLite database; real Chromium 147; SwiftShader software WebGL; fake microphone source only; no speech providers or physical GPU',
  }
  writeFileSync(join(artifactsDir, 'dashboard-browser-evidence.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify(report, null, 2))
})
