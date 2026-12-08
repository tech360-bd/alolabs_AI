import { createRequire } from 'node:module'
import { chromium as playwrightChromium } from 'playwright'

// @sparticuz/chromium ships the browser executable and a small AL2023 library
// pack inside this isolated browser-test workspace. Its package uses this
// environment marker only to extract and expose those bundled libraries; it is
// never passed to the application process under test.
process.env.AWS_EXECUTION_ENV ??= 'AWS_Lambda_nodejs22.x'

const require = createRequire(import.meta.url)
export const chromiumBinary = require('@sparticuz/chromium')

export async function getBrowserExecutable() {
  const executablePath = await chromiumBinary.executablePath()
  return { executablePath, args: [...chromiumBinary.args] }
}

export async function launchChromium(options = {}) {
  const { executablePath } = await getBrowserExecutable()
  const serverlessArgs = chromiumBinary.args.filter((arg) => arg !== '--disable-web-security')
  const callerArgs = Array.isArray(options.args) ? options.args : []
  return playwrightChromium.launch({
    ...options,
    executablePath: options.executablePath ?? executablePath,
    headless: options.headless ?? true,
    args: [...serverlessArgs, ...callerArgs],
  })
}
