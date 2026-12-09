import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getBrowserExecutable } from './digital-human-support.mjs'

const testDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(testDir, '../..')
const require = createRequire(import.meta.url)
const { executablePath } = await getBrowserExecutable()

process.env.PLAYWRIGHT_CORE_PATH = require.resolve('playwright-core')
process.env.CHROMIUM_EXECUTABLE_PATH = executablePath
process.env.DIGITAL_HUMAN_ARTIFACT_DIR ??= resolve(repoRoot, 'tool-results/digital-human')

// This imports the real product component into a short-lived Vite host. The
// app bundle, Three.js renderer, GLTFLoader, animation mixer, public GLB, and
// WebGL are all real; only the browser harness is isolated from app auth/DB.
await import(resolve(repoRoot, 'scripts/verify-digital-human-browser.mjs'))
