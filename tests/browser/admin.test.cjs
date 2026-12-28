const test = require('node:test')
const assert = require('node:assert/strict')
const { openPage } = require('./page.cjs')

test('admin protects unsaved edits, handles failed saves and targets the selected outlet', async t => {
  const devices = ['Desk', 'Rack'].map(name => ({
    id: name, name, mac: '001122334455', broadcast: '192.0.2.255',
    type: 'kasa', hw_is_strip: true, outlets: [{ outlet_id: '1', name: 'Lamp' }],
  }))
  const writes = []
  const page = await openPage(t, '/admin', (route, path) => {
    const request = route.request()
    if (request.headers().authorization !== 'Bearer demo') return route.fulfill({ status: 401, json: {} })
    if (path.endsWith('/scan')) return route.fulfill({ json: [] })
    if (request.method() === 'PATCH') {
      writes.push([path, request.postDataJSON()])
      if (writes.length === 1) return route.fulfill({ status: 503, json: { detail: 'Offline' } })
    }
    return route.fulfill({ json: devices })
  })
  await page.fill('#tokenInput', 'wrong')
  await page.click('#loginBtn')
  await page.waitForSelector('#loginErr:text("Invalid token.")')
  await page.fill('#tokenInput', 'demo')
  await page.click('#loginBtn')
  await page.click('#scanBtn')
  await page.waitForSelector('#scanResults:has-text("No devices")')
  await page.click('[data-device-id="Desk"]')
  await page.fill('.js-outlet-name', 'Monitor')
  await page.evaluate(() => stream.onmessage({ data: '[]' }))
  await page.click('[data-device-id="Desk"]')
  assert.equal(await page.inputValue('.js-outlet-name'), 'Monitor')
  page.once('dialog', dialog => dialog.dismiss())
  await page.click('[data-device-id="Rack"]')
  assert.equal(await page.inputValue('.js-outlet-name'), 'Monitor')
  await page.click('#panelSaveBtn')
  await page.waitForSelector('.toast.type-danger')
  assert.equal(await page.inputValue('.js-outlet-name'), 'Monitor')
  await page.click('#panelSaveBtn')
  await page.waitForSelector('#detailPanel', {state:'hidden'})
  const expected = ['/admin/api/devices/Desk/outlets/1/name', { name: 'Monitor' }]
  assert.deepEqual(writes, [expected, expected])
  await page.click('#logoutBtn')
  await page.waitForSelector('#loginBtn')
  assert.equal(await page.evaluate(() => sessionStorage.getItem('adminToken')), null)
})

test('six-outlet editor fits the desktop in both themes', async t => {
  const device = {
    id: 'bench', name: 'Bench 03', type: 'kasa', hw_is_strip: true, hw_model: 'HS300',
    mac: '001122334455', broadcast: '192.0.2.255', is_online: true,
    outlets: Array.from({ length: 6 }, (_, i) => ({ outlet_id: String(i + 1), name: 'Plug ' + i })),
  }
  const page = await openPage(t, '/admin', route => route.fulfill({ json: [device] }))
  await page.setViewportSize({ width: 1240, height: 754 })
  await page.fill('#tokenInput', 'demo')
  await page.click('#loginBtn')
  await page.click('[data-device-id="bench"]')
  for (const theme of ['dark', 'light']) {
    assert.equal(await page.getAttribute('html', 'data-bs-theme'), theme)
    assert.equal(await page.locator('.js-outlet-token').count(), 6)
    const group = await page.locator('#panelGroupInput').boundingBox()
    const token = await page.locator('.js-outlet-token').last().boundingBox()
    assert.ok(Math.abs(group.x - token.x) < 1)
    const save = await page.locator('#panelSaveBtn').boundingBox()
    assert.ok(save.y + save.height <= page.viewportSize().height)
    await page.click('#theme-toggle')
  }
})
