#!/usr/bin/env node
/**
 * Real Chromium/WebGL acceptance for the shipped ThreeAvatarStage component.
 *
 * This development-only harness imports the application component itself,
 * serves the checked-in GLB, and launches an actual Chromium browser. It does
 * not mock Three.js, GLTFLoader, AnimationMixer, canvas, or WebGL. Browser
 * dependencies live in tests/browser and are not part of the app bundle.
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createReadStream, statSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '..')
const harnessRoot = resolve(repoRoot, 'tests/browser/digital-human')
const artifactDir = resolve(repoRoot, process.env.DIGITAL_HUMAN_ARTIFACT_DIR ?? 'tool-results/digital-human')
const playwrightPath = process.env.PLAYWRIGHT_CORE_PATH
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH
if (!playwrightPath || !executablePath) {
  throw new Error('Use the isolated tests/browser setup: npm run test:digital-human-runtime --prefix tests/browser')
}
await mkdir(artifactDir, { recursive: true })
const { chromium } = createRequire(import.meta.url)(playwrightPath)
const localVrmRoute = '/__digital-human-local-test/VRM1_Constraint_Twist_Sample.vrm'
const localVrmPath = resolve(repoRoot, 'tests/browser/fixtures/digital-human-vrm1-local-test/VRM1_Constraint_Twist_Sample.vrm')
const localVrmSize = statSync(localVrmPath).size

const localVrmFixturePlugin = {
  name: 'alo-local-vrm-test-fixture-only',
  configureServer(server) {
    // This handler exists only in this disposable Vite test host. The fixture is
    // not copied into public/, the Next app, or any production route.
    server.middlewares.use((request, response, next) => {
      if (request.url?.split('?', 1)[0] !== localVrmRoute) return next()
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.statusCode = 405
        response.setHeader('Allow', 'GET, HEAD')
        response.end()
        return
      }
      response.statusCode = 200
      response.setHeader('Content-Type', 'model/gltf-binary')
      response.setHeader('Content-Length', String(localVrmSize))
      response.setHeader('Cache-Control', 'no-store')
      response.setHeader('X-Content-Type-Options', 'nosniff')
      if (request.method === 'HEAD') response.end()
      else createReadStream(localVrmPath).pipe(response)
    })
  },
}

const vite = await createServer({
  configFile: false,
  root: harnessRoot,
  publicDir: resolve(repoRoot, 'public'),
  plugins: [localVrmFixturePlugin, react()],
  // The harness uses plain CSS and must not inherit the app's Tailwind PostCSS config.
  css: { postcss: { plugins: [] } },
  resolve: { alias: { '@': resolve(repoRoot, 'src') } },
  server: {
    host: '127.0.0.1',
    port: 0,
    strictPort: false,
    fs: { allow: [repoRoot] },
  },
})
let browser
let failurePage
let vrmPage
let releaseModelRequest = () => {}
try {
  await vite.listen()
  const address = vite.httpServer?.address()
  assert(address && typeof address === 'object', 'Vite browser harness did not bind a TCP port')
  const url = `http://127.0.0.1:${address.port}/`
  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      '--no-sandbox', '--no-zygote', '--disable-dev-shm-usage',
      '--enable-webgl', '--ignore-gpu-blocklist', '--use-gl=angle',
      '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    ],
  })
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 })
  const pageErrors = []
  const consoleErrors = []
  const failedResponses = []
  const failedRequests = []
  const assetResponses = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('requestfailed', (request) => failedRequests.push(`${request.method()} ${request.url()} :: ${request.failure()?.errorText ?? 'unknown'}`))
  page.on('response', (response) => {
    if (response.status() >= 400) failedResponses.push(`${response.status()} ${response.url()}`)
    if (response.url().endsWith('/models/rigged-figure/RiggedFigure.glb')) {
      assetResponses.push({ status: response.status(), bytes: response.headers()['content-length'] ?? 'unknown' })
    }
  })

  let releaseLoadingGate
  const modelRequestGate = new Promise((resolveGate) => { releaseLoadingGate = resolveGate })
  await page.route('**/models/rigged-figure/RiggedFigure.glb', async (route) => {
    await modelRequestGate
    await route.continue()
  })
  // The isolated renderer harness has no application API server. Return only
  // an empty, ready session so the real conversation component can mount
  // without turning an expected harness-only 404 into browser evidence.
  await page.route('**/api/digital-human/session', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ session: { sessionId: `dh_session_${'a'.repeat(64)}`, sequence: 0, status: 'ready' } }),
  }))
  await page.route('**/api/chat**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ conversation: null, messages: [] }),
  }))

  const response = await page.goto(url, { waitUntil: 'domcontentloaded' })
  assert.equal(response?.status(), 200, 'browser harness did not load')
  try {
    await page.locator('main h1').waitFor({ state: 'visible', timeout: 30_000 })
  } catch {
    throw new Error(`harness React root never rendered; body=${(await page.locator('body').innerText()).slice(0, 2000)}; browser errors=${pageErrors.join(' | ')}; failed responses=${failedResponses.join(' | ')}`)
  }
  const stageStatus = page.getByTestId('avatar-stage-status')
  try {
    await stageStatus.waitFor({ state: 'visible', timeout: 30_000 })
  } catch {
    throw new Error(`stage status never rendered; body=${(await page.locator('body').innerText()).slice(0, 2000)}; browser errors=${pageErrors.join(' | ')}; failed responses=${failedResponses.join(' | ')}`)
  }
  const loadingStatus = await stageStatus.innerText()
  assert.equal(loadingStatus, 'Loading model', `expected the visible loading state, got ${loadingStatus}`)
  await page.screenshot({ path: join(artifactDir, 'runtime-loading-state.png'), fullPage: true })
  releaseLoadingGate()

  try {
    await page.waitForFunction(() => {
      const status = document.querySelector('[data-testid="avatar-stage-status"]')
      return status?.textContent?.trim() !== 'Loading model'
    }, undefined, { timeout: 60_000 })
  } catch {
    throw new Error(`stage never left loading; browser errors=${pageErrors.join(' | ')}; failed responses=${failedResponses.join(' | ')}; requests=${failedRequests.join(' | ')}`)
  }
  const stageMessage = await stageStatus.innerText()
  assert.equal(stageMessage, 'Renderer ready', `stage failed before runtime acceptance: ${stageMessage}; browser errors: ${pageErrors.join(' | ')}`)
  const facialCapability = await page.getByTestId('avatar-facial-status').innerText()
  assert.match(facialCapability, /no compatible mouth\/viseme morph targets/i, 'the current GLB must fail closed for facial speech animation')
  const canvas = page.locator('canvas[data-testid="digital-human-canvas"]')
  await canvas.waitFor({ state: 'visible' })
  assert.equal(assetResponses.at(-1)?.status, 200, 'the bundled GLB was not fetched successfully')

  const contextInfo = await canvas.evaluate((element) => {
    const target = element
    const gl = target.getContext('webgl2') || target.getContext('webgl')
    if (!gl) return { supported: false, width: target.width, height: target.height }
    return {
      supported: true,
      width: target.width,
      height: target.height,
      renderer: gl.getParameter(gl.RENDERER),
      version: gl.getParameter(gl.VERSION),
      drawingBufferWidth: gl.drawingBufferWidth,
      drawingBufferHeight: gl.drawingBufferHeight,
    }
  })
  assert.equal(contextInfo.supported, true, 'Chromium did not create a WebGL context')
  assert(contextInfo.width > 100 && contextInfo.height > 100, 'render canvas dimensions are unexpectedly small')

  const clip = page.getByLabel('Source animation')
  const clipCount = await clip.locator('option').count()
  assert.equal(clipCount, 1, 'the checked-in demonstration GLB should expose its one real source clip')
  const frameBefore = await canvas.screenshot()
  assert(frameBefore.byteLength > 2_000, 'canvas screenshot is unexpectedly empty')
  await writeFile(join(artifactDir, 'runtime-avatar-source-clip.png'), frameBefore)
  await page.waitForTimeout(900)
  const frameAfter = await canvas.screenshot()
  assert.notDeepEqual(frameAfter, frameBefore, 'successive rendered frames did not change during real source-animation playback')
  await writeFile(join(artifactDir, 'runtime-avatar-source-clip-after.png'), frameAfter)

  const pause = page.getByTestId('avatar-animation-toggle')
  await pause.click()
  await page.getByRole('button', { name: 'Resume animation' }).waitFor()
  await page.waitForTimeout(300)
  const cameraFrameBefore = await canvas.screenshot()
  const bounds = await canvas.boundingBox()
  assert(bounds, 'canvas has no hit-testable area for orbit controls')
  const centerX = bounds.x + bounds.width / 2
  const centerY = bounds.y + bounds.height / 2
  await page.mouse.move(centerX, centerY)
  await page.mouse.down()
  await page.mouse.move(centerX + Math.min(120, bounds.width * 0.25), centerY + 20, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(700)
  const cameraFrameAfter = await canvas.screenshot()
  assert.notDeepEqual(cameraFrameAfter, cameraFrameBefore, 'orbit drag did not change the camera-rendered image while animation was paused')
  await writeFile(join(artifactDir, 'runtime-camera-orbit.png'), cameraFrameAfter)
  await page.getByRole('button', { name: 'Resume animation' }).click()
  await page.getByRole('button', { name: 'Pause animation' }).waitFor()

  const performance = page.getByTestId('avatar-performance')
  await page.waitForFunction(() => /[1-9]\d* draws · [1-9]\d* triangles/.test(document.querySelector('[data-testid="avatar-performance"]')?.textContent ?? ''), undefined, { timeout: 10_000 })
  const performanceText = await performance.innerText()
  await page.screenshot({ path: join(artifactDir, 'runtime-avatar-ready.png'), fullPage: true })

  const desktopWidth = contextInfo.width
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForFunction((initialWidth) => {
    const target = document.querySelector('canvas[data-testid="digital-human-canvas"]')
    return Boolean(target && target.width > 100 && target.width < initialWidth)
  }, desktopWidth, { timeout: 10_000 })
  const mobileDimensions = await canvas.evaluate((element) => ({ width: element.width, height: element.height }))
  assert(mobileDimensions.width < desktopWidth, 'renderer did not resize its drawing buffer for the mobile viewport')
  await page.screenshot({ path: join(artifactDir, 'runtime-avatar-mobile-resize.png'), fullPage: true })

  await page.evaluate(() => {
    window.__stageCanvasForCleanupTest = document.querySelector('canvas[data-testid="digital-human-canvas"]')
  })
  await page.getByTestId('toggle-stage').click()
  await canvas.waitFor({ state: 'detached' })
  const contextLostOnUnmount = await page.evaluate(() => {
    const target = window.__stageCanvasForCleanupTest
    const gl = target?.getContext('webgl2') || target?.getContext('webgl')
    return gl?.isContextLost() ?? false
  })
  assert.equal(contextLostOnUnmount, true, 'unmount did not release the WebGL context')
  assert.deepEqual(pageErrors, [], `browser page errors: ${pageErrors.join(' | ')}`)
  assert.deepEqual(consoleErrors, [], `browser console errors: ${consoleErrors.join(' | ')}; failed responses: ${failedResponses.join(' | ')}; failed requests: ${failedRequests.join(' | ')}`)
  assert.deepEqual(failedResponses, [], `unexpected failed browser responses: ${failedResponses.join(' | ')}`)

  vrmPage = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 })
  const vrmPageErrors = []
  const vrmConsoleErrors = []
  const vrmResponses = []
  vrmPage.on('pageerror', (error) => vrmPageErrors.push(error.message))
  vrmPage.on('console', (message) => { if (message.type() === 'error') vrmConsoleErrors.push(message.text()) })
  vrmPage.on('response', (response) => {
    if (response.url().endsWith(localVrmRoute)) {
      vrmResponses.push({ status: response.status(), bytes: response.headers()['content-length'] ?? 'unknown' })
    }
  })
  await vrmPage.route('**/api/digital-human/session', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ session: { sessionId: `dh_session_${'b'.repeat(64)}`, sequence: 0, status: 'ready' } }),
  }))
  await vrmPage.route('**/api/chat**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ conversation: null, messages: [] }),
  }))
  await vrmPage.goto(`${url}?asset=local-vrm1`, { waitUntil: 'domcontentloaded' })
  await vrmPage.getByTestId('local-vrm-test-warning').waitFor({ state: 'visible' })
  await vrmPage.waitForFunction(() => document.querySelector('[data-testid="avatar-stage-status"]')?.textContent?.trim() === 'Renderer ready', undefined, { timeout: 120_000 })
  await vrmPage.getByTestId('vrm-runtime-ready').getByText('VRM runtime ready').waitFor({ state: 'visible' })
  await vrmPage.waitForFunction(() => Boolean(window.__aloLocalVrmRuntime), undefined, { timeout: 30_000 })
  const vrmFacialStatus = await vrmPage.getByTestId('avatar-facial-status').innerText()
  assert.match(vrmFacialStatus, /54 humanoid bone mappings/i, 'the VRM runtime did not map the sample humanoid bones')
  assert.match(vrmFacialStatus, /5\/15 bound viseme expressions/i, 'only five authored vowel channels should be advertised')
  assert.equal(vrmResponses.at(-1)?.status, 200, 'local test-only VRM route did not serve the approved fixture')
  assert.equal(Number(vrmResponses.at(-1)?.bytes), localVrmSize, 'local VRM response size differed from the reviewed fixture')

  const vrmInventory = await vrmPage.evaluate(() => {
    const runtime = window.__aloLocalVrmRuntime
    if (!runtime) throw new Error('local VRM runtime observer was not populated')
    const meta = runtime.vrm.meta
    return {
      meta: {
        metaVersion: meta.metaVersion,
        name: meta.metaVersion === '1' ? meta.name : meta.title,
        authors: meta.metaVersion === '1' ? meta.authors : [meta.author ?? 'unspecified'],
        licenseUrl: meta.metaVersion === '1' ? meta.licenseUrl : meta.otherLicenseUrl,
        avatarPermission: meta.metaVersion === '1' ? meta.avatarPermission : meta.allowedUserName,
        commercialUsage: meta.metaVersion === '1' ? meta.commercialUsage : meta.commercialUssageName,
        allowRedistribution: meta.metaVersion === '1' ? meta.allowRedistribution : undefined,
        modification: meta.metaVersion === '1' ? meta.modification : undefined,
        creditNotation: meta.metaVersion === '1' ? meta.creditNotation : undefined,
      },
      inventory: runtime.inventory,
      humanoidInspection: runtime.humanoidInspection,
      morphInspection: runtime.morphInspection,
      capabilities: runtime.facialAdapter.capabilities,
      lookAtType: runtime.vrm.lookAt?.applier?.constructor?.name ?? 'none',
    }
  })
  assert.equal(vrmInventory.meta.metaVersion, '1', 'the loaded asset must be VRM 1.0')
  assert.equal(vrmInventory.meta.name, 'VRM1_Constraint_Twist_Sample')
  assert.equal(vrmInventory.humanoidInspection.length, 54, 'the VRM runtime should map all 54 humanoid bones')
  for (const bone of ['hips', 'spine', 'head', 'leftEye', 'rightEye']) {
    assert(vrmInventory.humanoidInspection.some((mapping) => mapping.humanBone === bone && mapping.rawNodeName && mapping.normalizedNodeName), `missing raw/normalized mapping for ${bone}`)
  }
  assert.equal(vrmInventory.morphInspection.morphTargetCount, 57, 'the loaded face should expose 57 unique morph target names')
  assert.equal(vrmInventory.morphInspection.morphTargetSlotCount, 399, 'seven face primitives should expose 399 morph influence slots')
  assert.equal(vrmInventory.morphInspection.morphTargetNames.length, 57)
  assert(vrmInventory.morphInspection.morphTargetNames.some((name) => name.includes('Fcl_MTH_A')))
  assert(vrmInventory.morphInspection.morphTargetNames.some((name) => name.includes('Fcl_EYE_Close')))
  assert.deepEqual([...vrmInventory.capabilities.visemes].sort(), ['aa', 'ee', 'ih', 'oh', 'ou'])
  assert.deepEqual([...vrmInventory.capabilities.emotions].sort(), ['angry', 'happy', 'relaxed', 'sad', 'surprised'])
  assert.equal(vrmInventory.capabilities.jaw, false, 'the fixture has no jaw bone or jaw expression')
  assert.deepEqual(vrmInventory.capabilities.blink, { bilateral: true, left: true, right: true })
  assert.equal(vrmInventory.capabilities.gaze, true)
  assert.equal(vrmInventory.inventory.lookAtType, 'bone')
  assert.match(vrmInventory.lookAtType, /BoneApplier/)
  assert(vrmInventory.capabilities.missingForRequiredProfile.includes('jaw'))
  for (const viseme of ['sil', 'pp', 'ff', 'th', 'dd', 'kk', 'ch', 'ss', 'nn', 'rr']) {
    assert(vrmInventory.capabilities.missingForRequiredProfile.includes(`viseme:${viseme}`), `the missing consonant/closure channel ${viseme} must remain unsupported`)
  }
  const vrmCanvas = vrmPage.locator('canvas[data-testid="digital-human-canvas"]')
  await vrmCanvas.waitFor({ state: 'visible' })
  const vrmWebgl = await vrmCanvas.evaluate((element) => {
    const gl = element.getContext('webgl2') || element.getContext('webgl')
    return gl ? { renderer: gl.getParameter(gl.RENDERER), version: gl.getParameter(gl.VERSION), width: element.width, height: element.height } : { renderer: 'unavailable', version: 'unavailable', width: element.width, height: element.height }
  })
  assert.notEqual(vrmWebgl.renderer, 'unavailable', 'the local VRM should render into a real Chromium WebGL context')
  await writeFile(join(artifactDir, 'vrm-runtime-inspection.json'), `${JSON.stringify(vrmInventory, null, 2)}\n`)
  await vrmPage.mouse.move(600, 300)
  await vrmPage.mouse.wheel(0, -900)
  await vrmPage.waitForTimeout(500)
  const neutralFaceFrame = await vrmCanvas.screenshot()
  await writeFile(join(artifactDir, 'vrm-face-neutral.png'), neutralFaceFrame)

  let frameSequence = 0
  let frameAtMs = 0
  const applyVrmFrame = async (channels, transitionMs = 0) => {
    frameSequence += 1
    frameAtMs += 100
    return vrmPage.evaluate(({ sequence, atMs, transitionMs: duration, channels: frameChannels }) => {
      const runtime = window.__aloLocalVrmRuntime
      if (!runtime) throw new Error('local VRM runtime disappeared')
      return runtime.facialAdapter.applyFrame({ sequence, atMs, transitionMs: duration, ...frameChannels }, sequence)
    }, { sequence: frameSequence, atMs: frameAtMs, transitionMs, channels })
  }
  const readVrmState = async (expressionNames, targetExpression) => vrmPage.evaluate(({ names, target }) => {
    const runtime = window.__aloLocalVrmRuntime
    if (!runtime?.vrm.expressionManager) throw new Error('VRM expression manager is missing')
    // Drive the public runtime update once before inspecting the real bind outputs;
    // this is also deterministic when the page's RAF loop is background-throttled.
    runtime.update(1 / 60)
    const manager = runtime.vrm.expressionManager
    const references = runtime.morphInspection.facialExpressions.find((entry) => entry.expression === target)?.morphTargets ?? []
    const first = references[0]
    let morphInfluence = null
    if (first?.name) {
      runtime.vrm.scene.traverse((object) => {
        const mesh = object
        if (mesh.isMesh && mesh.uuid === first.meshUuid && mesh.morphTargetInfluences && morphInfluence === null) {
          morphInfluence = mesh.morphTargetInfluences[first.index] ?? 0
        }
      })
    }
    return {
      expressions: Object.fromEntries(names.map((name) => [name, manager.getValue(name)])),
      morphInfluence,
      morphTargets: references,
      lookAt: runtime.vrm.lookAt ? { yaw: runtime.vrm.lookAt.yaw, pitch: runtime.vrm.lookAt.pitch } : null,
    }
  }, { names: expressionNames, target: targetExpression })

  const advanceVrmRuntime = async (durationMs) => vrmPage.evaluate((elapsedMs) => {
    const runtime = window.__aloLocalVrmRuntime
    if (!runtime) throw new Error('local VRM runtime was not loaded')
    let advancedMs = 0
    while (advancedMs < elapsedMs) {
      const deltaSeconds = Math.min(0.1, (elapsedMs - advancedMs) / 1000)
      runtime.update(deltaSeconds)
      advancedMs += deltaSeconds * 1000
    }
    return advancedMs
  }, durationMs)

  const vowelTests = []
  const vowelPixelFrames = []
  for (const vowel of ['aa', 'ih', 'ou', 'ee', 'oh']) {
    const applied = await applyVrmFrame({ visemes: { [vowel]: 1 } })
    assert.deepEqual(applied, { applied: true }, `${vowel} preset did not accept a facial frame`)
    await advanceVrmRuntime(120)
    const state = await readVrmState([vowel], vowel)
    assert.equal(state.expressions[vowel], 1, `${vowel} expression weight was not applied`)
    assert(state.morphInfluence !== null && state.morphInfluence > 0, `${vowel} did not deform its bound mesh target: ${JSON.stringify(state)}`)
    assert(Math.abs(state.morphInfluence - state.morphTargets[0].weight) < 0.02, `${vowel} morph influence did not match its authored bind weight: ${JSON.stringify(state)}`)
    const image = await vrmCanvas.screenshot()
    await writeFile(join(artifactDir, `vrm-vowel-${vowel}.png`), image)
    vowelPixelFrames.push(image)
    vowelTests.push({ vowel, result: applied, expressionWeight: state.expressions[vowel], morphInfluence: state.morphInfluence, targetBindings: state.morphTargets })
  }
  assert(vowelPixelFrames.some((image) => !image.equals(neutralFaceFrame)), 'vowel expression frames did not alter the rendered WebGL image')

  const naturalBlinkProbe = await vrmPage.evaluate(() => {
    const runtime = window.__aloLocalVrmRuntime
    const manager = runtime?.vrm.expressionManager
    if (!runtime || !manager) throw new Error('natural-blink runtime was not loaded')
    let maxBlinkWeight = 0
    // Advance the real runtime update loop in bounded 100 ms increments. This
    // deterministically exercises its natural blink timer without a long wait.
    for (let index = 0; index < 80; index += 1) {
      runtime.update(0.1)
      maxBlinkWeight = Math.max(maxBlinkWeight, manager.getValue('blink') ?? 0)
    }
    return { simulatedElapsedMs: 8_000, maxBlinkWeight }
  })
  assert(naturalBlinkProbe.maxBlinkWeight > 0, 'natural blink timer never drove the loaded VRM blink expression')
  const manualBlink = await applyVrmFrame({ blink: { left: 0.9, right: 0.9 } })
  assert.deepEqual(manualBlink, { applied: true })
  await vrmPage.waitForTimeout(120)
  const blinkState = await readVrmState(['blink', 'blinkLeft', 'blinkRight'], 'blink')
  assert.equal(blinkState.expressions.blinkLeft, 0.9)
  assert.equal(blinkState.expressions.blinkRight, 0.9)
  await writeFile(join(artifactDir, 'vrm-blink-manual.png'), await vrmCanvas.screenshot())

  const gazeApplied = await applyVrmFrame({ gaze: { horizontal: 0.65, vertical: -0.25 } })
  assert.deepEqual(gazeApplied, { applied: true })
  await vrmPage.waitForTimeout(120)
  const gazeState = await readVrmState([], '')
  assert.equal(gazeState.lookAt?.yaw, 26)
  assert.equal(gazeState.lookAt?.pitch, -6.25)

  const emotionTransitions = []
  for (const emotion of ['happy', 'angry', 'sad', 'relaxed', 'surprised']) {
    const applied = await applyVrmFrame({ emotion: { label: emotion, intensity: 0.85 } }, 400)
    assert.deepEqual(applied, { applied: true }, `${emotion} transition did not start`)
    await advanceVrmRuntime(120)
    const intermediate = await readVrmState([emotion], emotion)
    assert(intermediate.expressions[emotion] > 0 && intermediate.expressions[emotion] < 0.85, `${emotion} transition was not visibly interpolated: ${JSON.stringify(intermediate)}`)
    await advanceVrmRuntime(280)
    const final = await readVrmState([emotion], emotion)
    assert(Math.abs(final.expressions[emotion] - 0.85) < 0.02, `${emotion} transition did not reach its requested weight: ${JSON.stringify(final)}`)
    await writeFile(join(artifactDir, `vrm-emotion-${emotion}.png`), await vrmCanvas.screenshot())
    emotionTransitions.push({ emotion, intermediateWeight: intermediate.expressions[emotion], finalWeight: final.expressions[emotion], morphInfluence: final.morphInfluence })
  }

  const unsupportedPSequence = frameSequence + 1
  frameAtMs += 100
  frameSequence = unsupportedPSequence
  const unsupportedP = await vrmPage.evaluate(({ sequence, atMs }) => {
    const adapter = window.__aloLocalVrmRuntime?.facialAdapter
    if (!adapter) throw new Error('VRM adapter is missing')
    return adapter.applyPhoneme({ sequence, atMs, phoneme: 'P' }, sequence)
  }, { sequence: unsupportedPSequence, atMs: frameAtMs })
  assert.deepEqual(unsupportedP, { applied: false, reason: 'unsupported_target' }, 'unavailable /p/ must not be silently mapped to an authored VRM viseme')
  const unsupportedJaw = await applyVrmFrame({ jawOpen: 0.8 })
  assert.deepEqual(unsupportedJaw, { applied: false, reason: 'unsupported_target' }, 'the asset has no jaw and must fail closed')

  const staleSequence = frameSequence + 1
  frameAtMs += 100
  frameSequence = staleSequence
  const validForOrdering = await vrmPage.evaluate(({ sequence, atMs }) => {
    const adapter = window.__aloLocalVrmRuntime?.facialAdapter
    if (!adapter) throw new Error('VRM adapter is missing')
    return adapter.applyFrame({ sequence, atMs, visemes: { aa: 0.25 } }, sequence)
  }, { sequence: staleSequence, atMs: frameAtMs })
  assert.deepEqual(validForOrdering, { applied: true })
  const staleFrame = await vrmPage.evaluate(({ sequence, atMs }) => {
    const adapter = window.__aloLocalVrmRuntime?.facialAdapter
    if (!adapter) throw new Error('VRM adapter is missing')
    return adapter.applyFrame({ sequence, atMs, visemes: { aa: 0.5 } }, sequence)
  }, { sequence: staleSequence, atMs: frameAtMs - 1 })
  assert.deepEqual(staleFrame, { applied: false, reason: 'stale_frame' })
  const staleSequenceResult = await vrmPage.evaluate(({ sequence, atMs, expectedSequence }) => {
    const adapter = window.__aloLocalVrmRuntime?.facialAdapter
    if (!adapter) throw new Error('VRM adapter is missing')
    return adapter.applyFrame({ sequence, atMs, visemes: { aa: 0.5 } }, expectedSequence)
  }, { sequence: staleSequence - 1, atMs: frameAtMs + 10, expectedSequence: staleSequence })
  assert.deepEqual(staleSequenceResult, { applied: false, reason: 'stale_sequence' })

  const cancelledExpressionFrame = await applyVrmFrame({ emotion: { label: 'happy', intensity: 1 } }, 150)
  assert.deepEqual(cancelledExpressionFrame, { applied: true })
  await vrmPage.waitForTimeout(80)
  const resetResult = await vrmPage.evaluate(() => {
    const runtime = window.__aloLocalVrmRuntime
    if (!runtime?.vrm.expressionManager) throw new Error('VRM runtime is missing')
    runtime.facialAdapter.reset()
    runtime.update(1 / 60)
    return {
      expressions: Object.fromEntries(['aa', 'happy', 'angry', 'sad', 'relaxed', 'surprised', 'blink', 'blinkLeft', 'blinkRight'].map((name) => [name, runtime.vrm.expressionManager?.getValue(name)])),
      lookAt: { yaw: runtime.vrm.lookAt?.yaw, pitch: runtime.vrm.lookAt?.pitch },
    }
  })
  assert(Object.values(resetResult.expressions).every((weight) => weight === 0), 'cancellation/reset must clear all managed VRM expressions')
  assert.equal(resetResult.lookAt.yaw, 0)
  assert.equal(resetResult.lookAt.pitch, 0)
  const staleAfterCancel = await vrmPage.evaluate(({ sequence, atMs }) => {
    const adapter = window.__aloLocalVrmRuntime?.facialAdapter
    if (!adapter) throw new Error('VRM adapter is missing')
    return adapter.applyFrame({ sequence, atMs, visemes: { aa: 1 } }, sequence)
  }, { sequence: frameSequence, atMs: frameAtMs + 1000 })
  assert.deepEqual(staleAfterCancel, { applied: false, reason: 'stale_frame' }, 'cancellation must invalidate queued frames from the cancelled turn')
  const recoveryFrame = await applyVrmFrame({ emotion: { label: 'neutral', intensity: 1 } })
  assert.deepEqual(recoveryFrame, { applied: true }, 'a newer sequence should recover after cancellation')

  const clockSyncSequence = frameSequence + 1
  frameSequence = clockSyncSequence
  const clockSyncTimings = [
    { phoneme: 'AA1', startMs: 0, endMs: 100 },
    { phoneme: 'P', startMs: 100, endMs: 160 },
    { phoneme: 'IH', startMs: 200, endMs: 300 },
  ]
  const clockSyncStarted = await vrmPage.evaluate(({ sequence, timings }) => {
    const testWindow = window
    testWindow.__aloLocalVrmClockMs = 0
    return testWindow.__startLocalVrmPhonemeSync?.(sequence, timings) ?? false
  }, { sequence: clockSyncSequence, timings: clockSyncTimings })
  assert.equal(clockSyncStarted, true, 'audio-clock scheduler did not accept valid provider-style timing data')
  await vrmPage.evaluate(() => window.__tickLocalVrmPhonemeSync?.(0))
  await advanceVrmRuntime(80)
  const clockVowel = await readVrmState(['aa'], 'aa')
  assert(clockVowel.expressions.aa > 0.9, `audio clock at the first phoneme did not drive the VRM vowel expression: ${JSON.stringify(clockVowel)}`)
  await vrmPage.evaluate(() => window.__tickLocalVrmPhonemeSync?.(120))
  await advanceVrmRuntime(60)
  const clockUnsupportedConsonant = await readVrmState(['aa', 'ih'], 'aa')
  assert.equal(clockUnsupportedConsonant.expressions.aa, 0, 'unsupported /p/ must clear the previous vowel instead of holding it')
  await vrmPage.evaluate(() => window.__tickLocalVrmPhonemeSync?.(220))
  await advanceVrmRuntime(60)
  const clockSecondVowel = await readVrmState(['aa', 'ih'], 'ih')
  assert(clockSecondVowel.expressions.ih > 0.9, 'audio clock at the second phoneme did not advance the VRM expression')
  await vrmPage.evaluate(() => window.__tickLocalVrmPhonemeSync?.(320))
  await advanceVrmRuntime(60)
  const clockSilence = await readVrmState(['aa', 'ih'], 'aa')
  assert.equal(clockSilence.expressions.aa, 0)
  assert.equal(clockSilence.expressions.ih, 0)
  await vrmPage.evaluate(() => window.__stopLocalVrmPhonemeSync?.())
  const audioClockSync = {
    started: clockSyncStarted,
    simulatedAudioClockMs: [0, 120, 220, 320],
    vowelAtStart: clockVowel.expressions.aa,
    unsupportedConsonantClearedVowel: clockUnsupportedConsonant.expressions.aa,
    secondVowel: clockSecondVowel.expressions.ih,
    clearAfterFinalEnd: clockSilence.expressions.ih,
    providerSource: 'deterministic test timings only; no real TTS provider was connected',
  }

  await writeFile(join(artifactDir, 'vrm-runtime-inspection.json'), `${JSON.stringify(vrmInventory, null, 2)}\n`)
  const vrmEvidence = {
    result: 'PASS',
    status: 'AUTOMATED-TESTED and BROWSER-VALIDATED for local test fixture only',
    asset: { localOnly: true, upstream: 'pixiv/three-vrm VRM1_Constraint_Twist_Sample.vrm', path: 'tests/browser/fixtures/digital-human-vrm1-local-test/VRM1_Constraint_Twist_Sample.vrm', bytes: localVrmSize, response: vrmResponses.at(-1), sha256: '12c2b97e95e700783a6a550dc0eee2d7880aeedccef9ae67bc4c5a2f0f2631a2' },
    runtime: { stageStatus: 'Renderer ready', facialStatus: vrmFacialStatus, meta: vrmInventory.meta, humanoidBoneMappings: vrmInventory.humanoidInspection.length, faceMorphNames: vrmInventory.morphInspection.morphTargetCount, faceMorphSlots: vrmInventory.morphInspection.morphTargetSlotCount, expressionMorphBindings: vrmInventory.morphInspection.expressionMorphBindingCount, capabilities: vrmInventory.capabilities, lookAtType: vrmInventory.lookAtType, webgl: vrmWebgl },
    vowelTests,
    naturalBlinkProbe,
    manualBlink: { result: manualBlink, left: blinkState.expressions.blinkLeft, right: blinkState.expressions.blinkRight },
    gaze: { result: gazeApplied, yawDegrees: gazeState.lookAt.yaw, pitchDegrees: gazeState.lookAt.pitch },
    emotionTransitions,
    audioClockSync,
    unsupported: { phonemeP: unsupportedP, jawOpen: unsupportedJaw },
    ordering: { acceptedFrame: validForOrdering, staleFrame, staleSequence: staleSequenceResult, staleAfterCancel },
    interruptionAndRecovery: { resetExpressions: resetResult.expressions, resetGaze: resetResult.lookAt, newerSequenceAccepted: recoveryFrame },
    synchronizedAudio: 'No TTS provider or timed provider phonemes were available. This browser run tests timed facial frames and the audio-clock adapter contract only; it is not real speech synchronization.',
    screenshots: [
      'vrm-face-neutral.png',
      ...['aa', 'ih', 'ou', 'ee', 'oh'].map((name) => `vrm-vowel-${name}.png`),
      'vrm-blink-manual.png',
      ...['happy', 'angry', 'sad', 'relaxed', 'surprised'].map((name) => `vrm-emotion-${name}.png`),
    ].map((file) => `tool-results/digital-human/${file}`),
    consoleErrors: vrmConsoleErrors,
    pageErrors: vrmPageErrors,
    environment: 'Chromium 147 / WebGL 2 / SwiftShader software rendering; local Vite-only test fixture route; not production distribution or physical GPU',
  }
  assert.deepEqual(vrmPageErrors, [], `VRM browser page errors: ${vrmPageErrors.join(' | ')}`)
  assert.deepEqual(vrmConsoleErrors, [], `VRM browser console errors: ${vrmConsoleErrors.join(' | ')}`)
  await vrmPage.screenshot({ path: join(artifactDir, 'vrm-runtime-local-test.png'), fullPage: true })
  await writeFile(join(artifactDir, 'vrm-runtime-browser-evidence.json'), `${JSON.stringify(vrmEvidence, null, 2)}\n`)

  failurePage = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 })
  const failureConsoleErrors = []
  const failurePageErrors = []
  failurePage.on('console', (message) => { if (message.type() === 'error') failureConsoleErrors.push(message.text()) })
  failurePage.on('pageerror', (error) => failurePageErrors.push(error.message))
  await failurePage.route('**/api/digital-human/session', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ session: { sessionId: `dh_session_${'a'.repeat(64)}`, sequence: 0, status: 'ready' } }),
  }))
  await failurePage.route('**/api/chat**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ conversation: null, messages: [] }),
  }))
  await failurePage.route('**/models/rigged-figure/RiggedFigure.glb', (route) => route.abort())
  await failurePage.goto(url, { waitUntil: 'domcontentloaded' })
  await failurePage.getByTestId('avatar-stage-status').waitFor({ state: 'visible' })
  await failurePage.waitForFunction(() => document.querySelector('[data-testid="avatar-stage-status"]')?.textContent?.trim() === 'Renderer error', undefined, { timeout: 30_000 })
  const errorText = await failurePage.locator('[data-testid="avatar-stage-canvas-host"]').innerText()
  assert.match(errorText, /could not be loaded/i, 'failed GLB request must produce an explicit visible error state')
  await failurePage.screenshot({ path: join(artifactDir, 'runtime-error-state.png'), fullPage: true })
  assert.deepEqual(failurePageErrors, [], `error-state page threw an uncaught exception: ${failurePageErrors.join(' | ')}`)

  const evidence = {
    result: 'PASS',
    browser: await browser.version(),
    authentication: 'not exercised in this isolated component harness; covered by the dashboard test',
    stageStatus: stageMessage,
    facialCapability,
    loadingState: loadingStatus,
    errorState: errorText,
    webgl: contextInfo,
    glbResponse: assetResponses.at(-1),
    animationClipCount: clipCount,
    animationPlayback: 'real GLB source clip changed successive WebGL canvas frames',
    cameraControls: 'OrbitControls drag changed the rendered view while the animation was paused',
    resize: { desktop: { width: desktopWidth, height: contextInfo.height }, mobile: mobileDimensions },
    performance: performanceText,
    pauseResume: 'PASS',
    webglContextReleasedOnUnmount: contextLostOnUnmount,
    consoleErrors: { successPage: consoleErrors, errorPage: failureConsoleErrors },
    pageErrors: { successPage: pageErrors, errorPage: failurePageErrors },
    failedResponses,
    failedRequests,
    expectedFailureConsole: failureConsoleErrors,
    screenshots: [
      'runtime-loading-state.png',
      'runtime-avatar-source-clip.png',
      'runtime-avatar-source-clip-after.png',
      'runtime-camera-orbit.png',
      'runtime-avatar-ready.png',
      'runtime-avatar-mobile-resize.png',
      'runtime-error-state.png',
    ].map((file) => `tool-results/digital-human/${file}`),
    environment: 'headless Chromium 147; SwiftShader software WebGL; no physical GPU',
  }
  await writeFile(join(artifactDir, 'runtime-browser-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`)
  console.log(JSON.stringify(evidence, null, 2))
} finally {
  releaseModelRequest()
  if (failurePage) await failurePage.close()
  if (vrmPage) await vrmPage.close()
  if (browser) await browser.close()
  await vite.close()
}
