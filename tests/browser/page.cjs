const { chromium } = require('playwright')
const assert = require('node:assert/strict')

async function openPage(t, path, api) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  t.after(async () => {
    await browser.close()
    assert.deepEqual(errors, [])
  })
  await page.addInitScript(() => {
    window.EventSource = class {
      constructor() { window.stream = this }
      close() { window.stream = null }
    }
  })
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== 'http://localhost') return route.abort()
    if (url.pathname.startsWith('/static/')) return route.fulfill({ path: '.' + url.pathname })
    if (url.pathname === path) {
      return route.fulfill({ path: path === '/' ? 'static/index.html' : 'static/admin.html' })
    }
    return api(route, url.pathname)
  })
  await page.goto('http://localhost' + path)
  return page
}

module.exports = { openPage }
