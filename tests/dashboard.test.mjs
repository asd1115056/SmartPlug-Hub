import test from 'node:test'
import assert from 'node:assert/strict'
import { dashboardView, detectChanges } from '../static/js/dashboard.js'
import { togglePower } from '../static/js/power.js'

const plug = { id: 'p', name: 'Lamp', group_name: 'all', outlets: [] }
const outlet = { outlet_id: '2', name: 'Monitor', is_on: false }
const strip = { id: 's', name: 'Desk', group_name: 'Room', is_online: true, is_strip: true, outlets: [outlet] }
const devices = [plug, strip]

test('a group named all stays distinct from the All tab', () => {
  const view = dashboardView(devices, 'all', '')
  assert.deepEqual(view.tabs.map(t => t.count), [2, 1, 1])
  assert.deepEqual(view.singles, [plug])
  assert.deepEqual(view.strips, [])
})

test('a removed group falls back to the full list', () => {
  const view = dashboardView([plug], 'Room', '')
  assert.equal(view.selected, '')
  assert.deepEqual(view.singles, [plug])
})

test('outlet search spans groups without discarding the selection', () => {
  const view = dashboardView(devices, 'all', ' MONITOR ')
  assert.equal(view.active, '')
  assert.equal(view.selected, 'all')
  assert.deepEqual(view.strips, [strip])
  assert.deepEqual(view.singles, [])
})

test('remote outlet changes notify once, local echoes stay silent', () => {
  const updated = [{ ...strip, outlets: [{ ...outlet, is_on: true }] }]
  const messages = []
  for (const pending of [new Set(['s']), new Set()]) {
    detectChanges(devices, updated, pending, message => messages.push(message))
  }
  assert.deepEqual(messages, ['Desk / Monitor turned on'])
})

test('cancelled token prompt sends no command', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail())
  const result = await togglePower({ deviceId: 'p', hasToken: '1', action: 'off' }, () => null)
  assert.equal(result, null)
  assert.equal(fetch.mock.callCount(), 0)
})

test('a retry keeps the original outlet and intended power state', async t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/v1/devices/s')
    requests.push(JSON.parse(options.body))
    return requests.length === 1 ? Response.json({}, {status: 403}) : Response.json(strip)
  })
  await togglePower({ deviceId: 's', outletId: '2', action: 'on' }, () => 'test')
  assert.deepEqual(requests, [null, 'test'].map(token => ({ outlet_id: '2', on: true, token })))
})
