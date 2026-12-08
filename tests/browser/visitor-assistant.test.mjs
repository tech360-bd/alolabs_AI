import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:net'
import { launchChromium } from './digital-human-support.mjs'

const cwd = fileURLToPath(new URL('../../', import.meta.url))
const artifacts = join(cwd, 'tests/browser/artifacts')
const placeholderCompanyId = 'local-visual-test-company'
const placeholderUserId = 'local-visual-test-service-user'
let temp
let browser
let browserContext
let page
let app
let origin
let appOutput = ''

async function screenshot(targetPage, name) {
  mkdirSync(artifacts, { recursive: true })
  await targetPage.screenshot({ path: join(artifacts, `${name}.png`) })
}

async function choosePort() {
  const sock = createServer()
  await new Promise((resolve) => sock.listen(0, '127.0.0.1', resolve))
  const port = sock.address().port
  await new Promise((resolve) => sock.close(resolve))
  return port
}

before(async () => {
  assert.ok(
    !readdirSync(cwd).some((name) => /^\.env(?:$|\.local$|\.development(?:\.local)?$)/.test(name)),
    'Use a clean checkout without runtime dotenv files',
  )

  temp = mkdtempSync(join(tmpdir(), 'alo-visitor-assistant-'))
  const databasePath = join(temp, 'visitor-assistant.sqlite')
  const env = {
    PATH: process.env.PATH,
    HOME: temp,
    NEXT_TELEMETRY_DISABLED: '1',
    NODE_ENV: 'development',
    DATABASE_URL: `file:${databasePath}`,
    PRISMA_SQLITE_ADAPTER: '1',
    JWT_SECRET: randomBytes(32).toString('hex'),
    // This is a short-lived local visual test server only. The IDs are
    // placeholders, there is no provider/Redis configuration, and the test
    // never submits chat data or contacts an AI provider.
    PUBLIC_SITE_ASSISTANT_ENABLED: 'true',
    PUBLIC_SITE_ASSISTANT_COMPANY_ID: placeholderCompanyId,
    PUBLIC_SITE_ASSISTANT_USER_ID: placeholderUserId,
  }

  execFileSync('npm', ['run', 'db:push:sqlite'], { cwd, env, stdio: 'ignore' })
  const port = await choosePort()
  origin = `http://127.0.0.1:${port}`
  app = spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '-p', String(port)],
    { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  app.stdout.on('data', (chunk) => { appOutput = `${appOutput}${chunk}`.slice(-12_000) })
  app.stderr.on('data', (chunk) => { appOutput = `${appOutput}${chunk}`.slice(-12_000) })

  for (let attempt = 0; attempt < 180; attempt += 1) {
    assert.equal(app.exitCode, null, `isolated dev server exited early:\n${appOutput}`)
    try {
      const response = await fetch(`${origin}/site/services`)
      if (response.ok) break
    } catch {
      // Next.js is still compiling the isolated public page.
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  const ready = await fetch(`${origin}/site/services`).catch(() => null)
  assert.equal(ready?.ok, true, `isolated visitor-assistant dev server did not start:\n${appOutput}`)

  browser = await launchChromium()
  browserContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  page = await browserContext.newPage()
  page.setDefaultTimeout(60_000)
})

after(async () => {
  if (app?.pid) {
    try { process.kill(-app.pid, 'SIGTERM') } catch { /* already gone */ }
  }
  await browser?.close()
  if (temp) rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

async function verifyViewport(name, viewport, isMobile = false) {
  await page.setViewportSize(viewport)
  const pageErrors = []
  const assistantRequests = []
  const onPageError = (error) => pageErrors.push(error.message)
  const onRequest = (request) => {
    if (request.url().includes('/api/public/assistant')) assistantRequests.push(request.url())
  }
  page.on('pageerror', onPageError)
  page.on('request', onRequest)

  await page.goto(`${origin}/site/services`, { waitUntil: 'domcontentloaded' })
  const launcher = page.getByRole('button', { name: 'Ask ALO AI' })
  await launcher.waitFor()
  assert.equal(await page.getByRole('dialog').count(), 0, `${name}: chat must not auto-open`)
  assert.deepEqual(assistantRequests, [], `${name}: page load must not call the assistant API`)

  if (name === 'desktop') await screenshot(page, 'visitor-assistant-launcher-desktop')
  await launcher.click()
  const dialog = page.getByRole('dialog', { name: 'Ask ALO AI' })
  await dialog.waitFor()
  assert.equal(await page.getByRole('textbox', { name: 'Write a message' }).isVisible(), true)
  assert.equal(await page.getByRole('button', { name: 'Turn on voice replies' }).getAttribute('aria-pressed'), 'false')
  assert.deepEqual(assistantRequests, [], `${name}: opening the panel must not submit a chat turn`)

  const panel = await dialog.boundingBox()
  assert.ok(panel, `${name}: panel should have a visible layout box`)
  assert.ok(panel.x >= 0 && panel.y >= 0, `${name}: panel must not extend beyond top/left viewport edges`)
  assert.ok(panel.x + panel.width <= viewport.width + 1, `${name}: panel must fit the viewport width`)
  assert.ok(panel.y + panel.height <= viewport.height + 1, `${name}: panel must fit the viewport height`)
  assert.ok(panel.width <= viewport.width - 16, `${name}: panel must leave a small horizontal content margin`)

  if (isMobile) {
    const dimensions = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
    }))
    assert.ok(dimensions.documentWidth <= dimensions.innerWidth + 1, 'mobile page must not gain horizontal overflow')
  }

  await screenshot(page, `visitor-assistant-${name}`)
  await page.getByRole('button', { name: 'Close assistant' }).click()
  await launcher.waitFor()
  assert.deepEqual(pageErrors, [], `${name}: no uncaught browser errors`)
  page.off('pageerror', onPageError)
  page.off('request', onRequest)
}

test('public launcher and compact chat panel fit desktop, tablet, and mobile without automatic requests', async () => {
  await verifyViewport('desktop', { width: 1440, height: 1000 })
  await verifyViewport('tablet', { width: 768, height: 1024 })
  await verifyViewport('mobile', { width: 390, height: 844 }, true)
})

test('public site pages show the launcher while login and authenticated pages do not', async () => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Ask ALO AI' }).waitFor()

  await page.goto(`${origin}/login`, { waitUntil: 'domcontentloaded' })
  assert.equal(await page.getByRole('button', { name: 'Ask ALO AI' }).count(), 0)
  assert.equal(await page.getByRole('dialog').count(), 0)

  await page.goto(`${origin}/site/pricing`, { waitUntil: 'domcontentloaded' })
  assert.equal(new URL(page.url()).pathname, '/login', 'internal reference pages remain behind the existing login gate')
  assert.equal(await page.getByRole('button', { name: 'Ask ALO AI' }).count(), 0)
})

test('an explicit launcher dismissal is remembered only in the current tab session', async () => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`${origin}/site/services`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Ask ALO AI' }).waitFor()
  await page.getByRole('button', { name: 'Hide assistant for this tab' }).click()
  assert.equal(await page.getByRole('button', { name: 'Ask ALO AI' }).count(), 0)
  await page.reload({ waitUntil: 'domcontentloaded' })
  assert.equal(await page.getByRole('button', { name: 'Ask ALO AI' }).count(), 0)
  assert.equal(await page.evaluate(() => localStorage.getItem('alo-public-assistant-dismissed-for-tab')), null)
})
