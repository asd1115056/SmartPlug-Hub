const test = require('node:test')
const assert = require('node:assert/strict')
const { openPage } = require('./page.cjs')

function strip(id, count) {
  return {
    id, type: id, name: id, is_strip: true, is_online: true, watts: null,
    outlets: Array.from({ length: count }, (_, i) => ({
      outlet_id: String(i + 1), name: 'Socket ' + (i + 1), is_on: false, watts: null,
    })),
  }
}

function publish(page, devices) {
  return page.evaluate(ds => stream.onmessage({ data: JSON.stringify(ds) }), devices)
}

test('live updates retain focus, reconnect and handle long labels', async t => {
  const page = await openPage(t, '/', route => route.abort())
  const devices = [strip('kasa', 6), strip('miio', 3)]
  await publish(page, devices)
  assert.equal(await page.locator('.outlet-row').count(), 9)
  assert.match(await page.locator('.outlet-row').first().innerText(), /— W/)
  await page.locator('.toggle-switch').first().focus()
  devices[1].outlets[1].is_on = true
  await publish(page, devices)
  assert.equal(await page.evaluate(() => document.activeElement.dataset.outletId), '1')
  await publish(page, [devices[1]])
  assert.equal(await page.locator('.toggle-switch:focus').count(), 0)
  await page.evaluate(() => stream.onerror())
  await page.waitForSelector('#server-offline-banner')
  await page.waitForFunction(() => !!window.stream)
  await publish(page, Array.from({ length: 64 }, (_, i) => ({
    ...strip(String(i), 6), name: 'X'.repeat(150), group_name: 'Group ' + i,
  })))
  assert.equal(await page.isVisible('#server-offline-banner'), false)
  assert.equal(await page.locator('.device-card').count(), 64)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
})

test('failed power requests release the target, burst notifications are bounded', async t => {
  const page = await openPage(t, '/', route => route.fulfill({status: 503, json: { detail: 'Offline' }}))
  await publish(page, [strip('kasa', 6)])
  await page.locator('.toggle-switch').first().click()
  await page.waitForSelector('.toast.type-danger')
  assert.equal(await page.locator('.loading').count(), 0)
  await page.evaluate(async () => {
    const { showToast } = await import('/static/js/notifications.js')
    for (let i = 0; i < 23; i++) showToast('Event ' + i, 'info')
  })
  await page.waitForSelector('.toast.show:not(.showing)')
  assert.equal(await page.locator('.toast').count(), 2)
  await page.click('#notif-btn')
  assert.equal(await page.locator('.notif-item').count(), 20)
  await page.click('#theme-toggle')
  await page.reload()
  assert.equal(await page.getAttribute('html', 'data-bs-theme'), 'light')
})

test('partial strip readings preserve positions and mismatched power warns', async t => {
  const device = strip('miio', 3)
  device.outlets[1].is_on = null
  const page = await openPage(t, '/', route => route.fulfill({ json: device }))
  await publish(page, [device])
  const rows = page.locator('.outlet-row')
  assert.match(await rows.nth(1).innerText(), /Unavailable/)
  assert.equal(await rows.nth(1).locator('button').count(), 0)
  assert.match(await rows.nth(2).innerText(), /^03/)
  await rows.nth(2).locator('button').click()
  await page.waitForSelector('.toast.type-warning')
  assert.match(await page.locator('.toast').first().innerText(), /Socket 3 is still off/)
})

test('delayed power response cannot overwrite newer SSE or announce stale success', async t => {
  let resolveRequest
  const request = new Promise(resolve => { resolveRequest = resolve })
  const page = await openPage(t, '/', route => resolveRequest(route))
  const snapshot = (time, on) => {
    const device = strip('kasa', 1)
    device.last_updated = '2026-01-01T00:00:00.' + time + 'Z'
    device.outlets[0].is_on = on
    return device
  }
  await publish(page, [snapshot('000001', false)])
  const button = page.locator('.toggle-switch')
  await button.click()
  const route = await request
  await publish(page, [snapshot('000003', false)])
  await route.fulfill({ json: snapshot('000002', true) })
  await page.waitForSelector('.toggle-switch:enabled')
  assert.equal(await button.getAttribute('aria-checked'), 'false')
  assert.equal(await page.locator('.toast.type-success').count(), 0)
})

test('matching SSE before HTTP still confirms the power action once', async t => {
  const device = strip('kasa', 1)
  const page = await openPage(t, '/', async route => {
    device.last_updated = '2026-01-01T00:00:01Z'
    device.outlets[0].is_on = true
    await publish(page, [device])
    await route.fulfill({ json: device })
  })
  await publish(page, [device])
  await page.locator('.toggle-switch').click()
  await page.waitForSelector('.toast.type-success')
  assert.equal(await page.locator('.toast').count(), 1)
})

test('same-name strips identify their rooms and toast stays top center', async t => {
  const page = await openPage(t, '/', route => route.abort())
  await publish(page, ['Office', 'Lab'].map(group_name => ({
    ...strip(group_name, 6), name: 'Bench', group_name,
  })))
  for (const room of ['Office', 'Lab']) {
    const label = `Bench (${room})`
    assert.equal(await page.locator('.group-label').filter({ hasText: room }).count(), 1)
    assert.equal(await page.getByRole('switch', { name: label + ' / Socket 1' }).count(), 1)
  }
  await page.evaluate(async () => {
    const { showToast } = await import('/static/js/notifications.js')
    showToast('Connected', 'success')
  })
  const box = await page.locator('.toast').boundingBox()
  const { width } = page.viewportSize()
  assert.equal(box.y, 16)
  assert.ok(Math.abs(box.x + box.width / 2 - width / 2) < 1)
})

test('dashboard confirmations expire before errors', async t => {
  const page = await openPage(t, '/', route => route.abort())
  await page.clock.install()
  await page.evaluate(async () => {
    const { showToast } = await import('/static/js/notifications.js')
    showToast('Connected', 'success')
    showToast('Unreachable', 'danger')
  })
  await page.clock.runFor(1800)
  assert.equal(await page.locator('.toast').count(), 2)
  await page.clock.runFor(600)
  assert.equal(await page.locator('.toast.type-success').count(), 0)
  await page.clock.runFor(2300)
  assert.equal(await page.locator('.toast.type-danger').count(), 1)
  await page.clock.runFor(800)
  assert.equal(await page.locator('.toast').count(), 0)
})

test('group accents follow server slots across searches and themes', async t => {
  const page = await openPage(t, '/', route => route.abort())
  await publish(page, ['Office', 'Lab', 'Office'].map((group_name, i) => ({
    ...strip('device-' + i, 6), group_name, group_color: i % 2,
  })))
  const colors = () => page.locator('.group-label').evaluateAll(labels => labels.map(label => {
    const color = getComputedStyle(label).color
    return getComputedStyle(label.closest('article')).boxShadow.includes(color) ? color : null
  }))
  const dark = await colors()
  assert.ok(dark.every(Boolean))
  assert.equal(dark[0], dark[2])
  assert.notEqual(dark[0], dark[1])
  await page.fill('#search-input', 'device-1')
  assert.deepEqual(await colors(), [dark[1]])
  await page.click('#theme-toggle')
  const [light] = await colors()
  assert.ok(light && light !== dark[1])
})

test('strip headers retain full names and numbered outlets retain Host text', async t => {
  const page = await openPage(t, '/', route => route.abort())
  await page.setViewportSize({width: 1920, height: 1080})
  const device = strip('03BB', 6)
  device.name = 'TP-LINK_Power Strip_03BB'
  const name = '#398 AST2700-A2-GP EVB’s Host'
  Object.assign(device.outlets[0], {name, watts: 10.03, is_on: true})
  await publish(page, [device, strip('B89B', 6), strip('0171', 6)])
  const card = page.locator('article').first()
  const row = card.locator('.outlet-row').first()
  assert.equal((await card.boundingBox()).width, 580)
  assert.equal((await card.locator('strong').innerText()).trim(), device.name)
  assert.equal((await row.locator('.outlet-name').textContent()).trim(), name)
  assert.equal(await row.locator('.outlet-name b').count(), 0)
  assert.equal(await row.locator('small').innerText(), '01')
  assert.equal(await row.locator('.watts').innerText(), '10.0 W')
  assert.equal(await row.getByRole('switch').getAttribute('aria-checked'), 'true')
  assert.doesNotMatch(await card.innerText(), /\b(ON|OFF)\b/)
  device.is_online = false
  await publish(page, [device])
  assert.ok(await card.locator('.refresh-btn').isVisible())
  assert.ok(await row.getByRole('switch').isDisabled())
  assert.equal(await row.locator('.watts').innerText(), '— W')
})

test('a cached pre-upgrade common module cannot block the first snapshot', async t => {
  const page = await openPage(t, '/', route => route.abort())
  // The former URL exposes only the three exports available before PR #74.
  await page.route('http://localhost/static/js/common.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: "export { esc, fmtTime, request } from './common.js?legacy-implementation'",
  }))
  await page.reload()
  await publish(page, [strip('Bench', 6)])
  assert.equal(await page.locator('.outlet-row').count(), 6)
  assert.equal(await page.getByText('Loading devices…').count(), 0)
})
