import { refreshDevice } from './js/api.js'
import { connectSSE } from './js/sse.js'
import { showToast, initNotifBell } from './js/notifications.js'
import { renderDevices, renderTabs } from './js/devices.js?v=2'
import { dashboardView, detectChanges } from './js/dashboard.js'
import { promptToken } from './js/token-modal.js'
import { togglePower } from './js/power.js'

const searchInput = document.getElementById('search-input')
const devicesContainer = document.getElementById('devices-container')
const banner = document.getElementById('server-offline-banner')

let devices = []
let searchQuery = ''
let activeGroup = ''
const pending = new Set()

function render() {
  // The grids are rebuilt on each SSE snapshot. Restore only the same control.
  const focused = document.activeElement
  const view = dashboardView(devices, activeGroup, searchQuery)
  activeGroup = view.selected
  renderTabs(view, onTabSelect)
  renderDevices(view, pending)
  if (focused.matches('[data-group]')) {
    document.querySelector(`[data-group="${CSS.escape(focused.dataset.group)}"]`)?.focus({ preventScroll: true })
  } else if (focused.matches('.toggle-switch, .refresh-btn')) {
    const { deviceId, outletId } = focused.dataset
    const controls = devicesContainer.querySelectorAll('button[data-device-id]')
    const match = Array.from(controls).find(button =>
      button.dataset.deviceId === deviceId && button.dataset.outletId === outletId &&
      button.matches('.refresh-btn') === focused.matches('.refresh-btn'))
    match?.focus({ preventScroll: true })
  }
}

function onTabSelect(group) {
  activeGroup = group
  searchQuery = ''
  searchInput.value = ''
  render()
}

devicesContainer.addEventListener('click', async e => {
  const button = e.target.closest('.toggle-switch:enabled, .refresh-btn:enabled')
  if (!button) return
  const { deviceId, outletId, action } = button.dataset
  if (pending.has(deviceId)) return
  const initial = devices.find(d => d.id === deviceId)
  pending.add(deviceId)
  button.closest('.device-card').classList.add('loading')
  try {
    const updated = action
      ? await togglePower(button.dataset, promptToken)
      : await refreshDevice(deviceId)
    if (!updated) return // token prompt cancelled
    const current = devices.find(d => d.id === deviceId)
    if (!current) return
    // The API emits UTC timestamps. Keep microseconds and normalize whole seconds.
    const stamp = d => (d.last_updated ?? '').replace(/Z$/, '')
    if (current !== initial && stamp(current) > stamp(updated)) return
    const sameReading = current !== initial && stamp(current) === stamp(updated)
    if (sameReading && !current.is_online) return
    if (!sameReading) devices = devices.map(d => d.id === updated.id ? updated : d)
    const target = outletId ? updated.outlets.find(o => o.outlet_id === outletId) : updated
    const label = outletId ? `${updated.name} / ${target?.name ?? outletId}` : updated.name
    if (!updated.is_online || (action && target?.is_on == null)) {
      showToast(`Unable to verify status: ${label}`, 'warning')
    } else if (action && target.is_on !== (action === 'on')) {
      showToast(`${label} is still ${target.is_on ? 'on' : 'off'}`, 'warning')
    } else {
      showToast(action ? `${label} turned ${action}` : `Back online: ${label}`, 'success')
    }
  } catch (error) {
    const name = devices.find(d => d.id === deviceId)?.name ?? deviceId
    showToast(`${error.message}: ${name}`, 'danger')
  } finally {
    pending.delete(deviceId)
    render()
  }
})

searchInput.addEventListener('input', e => {
  searchQuery = e.target.value.trim()
  render()
})

connectSSE(
  updated => {
    detectChanges(devices, updated, pending, showToast)
    devices = updated
    render()
  },
  () => banner.classList.remove('d-none'),
  () => banner.classList.add('d-none'),
)

initNotifBell()
