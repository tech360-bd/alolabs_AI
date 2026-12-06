#!/usr/bin/env node
/**
 * Real Chromium/WebGL smoke test for the shipped ThreeAvatarStage component.
 *
 * Dependencies are deliberately supplied by the test environment, not added
 * to the product bundle: set PLAYWRIGHT_CORE_PATH and CHROMIUM_EXECUTABLE_PATH.
 * Example: provision a compatible Chromium + playwright-core, then run this
 * script. It starts a short-lived Vite harness that imports the actual app
 * components and serves the actual public GLB; it does not mock Three.js, the
 * loader, animation mixer, or WebGL.
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '..')
const harnessRoot = resolve(repoRoot, 'tests/browser/digital-human')
const playwrightPath = process.env.PLAYWRIGHT_CORE_PATH
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH
if (!playwrightPath || !executablePath) {
  throw new Error('Set PLAYWRIGHT_CORE_PATH and CHROMIUM_EXECUTABLE_PATH to provisioned browser-test tools.')
}
const { chromium } = createRequire(import.meta.url)(playwrightPath)

const vite = await createServer({
  configFile: false,
  root: harnessRoot,
  publicDir: resolve(repoRoot, 'public'),
  plugins: [react()],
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
  const failedResponses = []
  const assetResponses = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(message.text())
  })
  page.on('response', (response) => {
    if (response.status() >= 400) failedResponses.push(`${response.status()} ${response.url()}`)
  })
  page.on('response', (response) => {
    if (response.url().endsWith('/models/rigged-figure/RiggedFigure.glb')) {
      assetResponses.push({ status: response.status(), bytes: response.headers()['content-length'] ?? 'unknown' })
    }
  })

  const response = await page.goto(url, { waitUntil: 'networkidle' })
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
  await page.waitForFunction(() => {
    const status = document.querySelector('[data-testid="avatar-stage-status"]')
    return status?.textContent?.trim() !== 'Loading model'
  }, undefined, { timeout: 30_000 })
  const stageMessage = await stageStatus.innerText()
  assert.equal(stageMessage, 'Renderer ready', `stage failed before runtime acceptance: ${stageMessage}; browser errors: ${pageErrors.join(' | ')}`)
  await page.locator('canvas[data-testid="digital-human-canvas"]').waitFor({ state: 'visible' })
  assert.equal(assetResponses.at(-1)?.status, 200, 'the bundled GLB was not fetched successfully')

  const contextInfo = await page.locator('canvas[data-testid="digital-human-canvas"]').evaluate((canvas) => {
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl')
    if (!gl) return { supported: false, width: canvas.width, height: canvas.height }
    return {
      supported: true,
      width: canvas.width,
      height: canvas.height,
      renderer: gl.getParameter(gl.RENDERER),
      version: gl.getParameter(gl.VERSION),
    }
  })
  assert.equal(contextInfo.supported, true, 'Chromium did not create a WebGL context')
  assert(contextInfo.width > 100 && contextInfo.height > 100, 'render canvas dimensions are unexpectedly small')

  const clip = page.getByLabel('Source animation')
  const clipCount = await clip.locator('option').count()
  assert.equal(clipCount, 1, 'expected the real GLB source animation clip')
  const canvas = page.locator('canvas[data-testid="digital-human-canvas"]')
  const frameBefore = await canvas.screenshot()
  await page.waitForTimeout(700)
  const frameAfter = await canvas.screenshot()
  assert.notDeepEqual(frameAfter, frameBefore, 'successive rendered frames did not change during source animation playback')

  const pause = page.getByTestId('avatar-animation-toggle')
  await pause.click()
  await page.getByRole('button', { name: 'Resume animation' }).waitFor()
  await page.getByRole('button', { name: 'Resume animation' }).click()
  await page.getByRole('button', { name: 'Pause animation' }).waitFor()

  const performanceText = await page.getByTestId('avatar-performance').innerText()
  await page.evaluate(() => { window.__stageCanvasForCleanupTest = document.querySelector('canvas[data-testid="digital-human-canvas"]') })
  await page.getByTestId('toggle-stage').click()
  await page.locator('canvas[data-testid="digital-human-canvas"]').waitFor({ state: 'detached' })
  const contextLostOnUnmount = await page.evaluate(() => {
    const canvas = window.__stageCanvasForCleanupTest
    const gl = canvas?.getContext('webgl2') || canvas?.getContext('webgl')
    return gl?.isContextLost() ?? false
  })
  assert.equal(contextLostOnUnmount, true, 'unmount did not release the WebGL context')
  assert.deepEqual(pageErrors, [], `browser console/page errors: ${pageErrors.join(' | ')}`)

  console.log(JSON.stringify({
    result: 'PASS',
    browser: await browser.version(),
    webgl: contextInfo,
    glbResponse: assetResponses.at(-1),
    animationClipCount: clipCount,
    performance: performanceText,
    changingRenderedFrames: true,
    pauseResume: 'PASS',
    webglContextReleasedOnUnmount: contextLostOnUnmount,
    environment: 'headless Chromium; SwiftShader software WebGL; not a physical GPU',
  }, null, 2))
} finally {
  if (browser) await browser.close()
  await vite.close()
}
