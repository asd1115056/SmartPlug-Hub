import { getToken, setToken, clearToken, verifyToken } from './js/admin/auth.js'
import * as adminApi from './js/admin/api.js'
import {
  deviceCards, scanResults, panel, renderDeviceCards, renderScanResults, fillDetailPanel,
  fillPanelInfo, confirmDelete,
} from './js/admin/devices.js?v=2'
import { esc } from './js/common.js'
import { showToast } from './js/notifications.js'
import { connectSSE } from './js/sse.js'

// ── State ─────────────────────────────────────────────────────────────────────

let _devices = []
let editingDevice = null
let loadQueue = Promise.resolve()
let isLiveReloadQueued = false
let isLiveConnected = false

// ── DOM refs ──────────────────────────────────────────────────────────────────

const loginView    = document.getElementById('loginView')
const adminView    = document.getElementById('adminView')
const loginBtn     = document.getElementById('loginBtn')
const loginErr     = document.getElementById('loginErr')
const tokenInput   = document.getElementById('tokenInput')
const logoutBtn    = document.getElementById('logoutBtn')
const adminSearch = document.getElementById('adminSearch')
const scanBtn      = document.getElementById('scanBtn')
const deviceFilter = document.getElementById('deviceFilter')
const detailPanel    = document.getElementById('detailPanel')
const panelClose     = document.getElementById('panelClose')
const panelSaveBtn   = document.getElementById('panelSaveBtn')
const panelDeleteBtn = document.getElementById('panelDeleteBtn')

// ── Auth ──────────────────────────────────────────────────────────────────────

function showLogin(err) {
  clearToken()
  scanResults.replaceChildren()
  adminSearch.hidden = logoutBtn.hidden = true
  closePanel()
  scanResults.hidden = true
  deviceFilter.value = ''
  tokenInput.value = ''
  _devices = []
  deviceCards.replaceChildren()
  adminView.style.display = 'none'
  loginView.style.display = 'flex'
  loginErr.textContent = err || ''
  loginBtn.disabled = false
}

function showAdmin() {
  adminSearch.hidden = logoutBtn.hidden = false
  loginView.style.display = 'none'
  adminView.style.display = 'block'
  loadDevices().then(() => {
    const first = deviceCards.querySelector('.admin-device-card')
    if (first && !editingDevice && getToken()) openPanel(first.dataset.deviceId)
  })
  if (!isLiveConnected) {
    isLiveConnected = true
    connectSSE(onLiveUpdate)
  }
}

function onUnauth() {
  showLogin('Session expired. Please sign in again.')
}

loginBtn.addEventListener('click', async () => {
  const token = tokenInput.value.trim()
  if (!token) return
  loginBtn.disabled = true
  loginErr.textContent = ''
  setToken(token)
  if (await verifyToken()) { showAdmin() }
  else { clearToken(); showLogin('Invalid token.') }
})

tokenInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') loginBtn.click()
})

logoutBtn.addEventListener('click', () => {
  if (canLeaveEditor()) showLogin('')
})

// ── Devices ───────────────────────────────────────────────────────────────────

// Loads run one at a time, so an older response can never overwrite a newer one
function loadDevices() {
  loadQueue = loadQueue.then(fetchDevices)
  return loadQueue
}

async function fetchDevices() {
  try {
    _devices = await adminApi.getDevices()
  } catch (e) {
    if (e.status === 401) onUnauth()
    return
  }
  renderCards()
  syncOpenPanel()
}

// The public SSE stream only says that something changed; the admin view needs the full
// admin rows, so refetch them. A burst of events collapses into one pending reload.
function onLiveUpdate() {
  if (!getToken() || isLiveReloadQueued) return   // signed out: the stream stays open
  isLiveReloadQueued = true
  loadQueue = loadQueue.then(() => {
    isLiveReloadQueued = false
    return fetchDevices()
  })
}

function renderCards() {
  renderDeviceCards(_devices, deviceFilter.value)
  markSelected(editingDevice?.id)
}

function markSelected(deviceId) {
  deviceCards.querySelectorAll('.admin-device-card').forEach(c => {
    c.setAttribute('aria-pressed', String(c.dataset.deviceId === deviceId))
  })
}

function syncOpenPanel() {
  if (!editingDevice) return
  const device = _devices.find(d => d.id === editingDevice?.id)
  if (device) fillPanelInfo(device)
  else closePanel()   // deleted elsewhere
}

deviceFilter.addEventListener('input', renderCards)

deviceCards.addEventListener('click', e => {
  const card = e.target.closest('.admin-device-card')
  if (!card) return
  openPanel(card.dataset.deviceId)
})

// ── Scan ──────────────────────────────────────────────────────────────────────

scanBtn.addEventListener('click', async () => {
  scanBtn.disabled = true
  scanBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Scanning…'
  scanResults.hidden = true
  scanResults.innerHTML = ''

  try {
    const discovered = await adminApi.scanNetwork()
    renderScanResults(discovered, handleScanAdd)
  } catch (err) {
    scanResults.innerHTML = `<p class="text-danger mb-0 mt-2">${esc(err.message || 'Scan failed')}</p>`
    scanResults.hidden = false
  } finally {
    scanBtn.disabled = false
    scanBtn.innerHTML = '<i class="bi bi-radar me-2"></i>Scan network'
  }
})

async function handleScanAdd(deviceData) {
  try {
    const row = await adminApi.addDevice({
      mac: deviceData.mac,
      type: deviceData.type,
      broadcast: deviceData.broadcast,
      ip: deviceData.ip,
      miio_id: deviceData.miio_id,
      miio_token: null,
      tuya_device_id: deviceData.tuya_device_id,
      tuya_local_key: deviceData.tuya_local_key,
      tuya_product_id: deviceData.tuya_product_id,
    })
    showToast('Device added', 'success')
    await loadDevices()
    openPanel(row.id)
    const btn = document.querySelector(`.js-scan-add[data-mac="${deviceData.mac}"]`)
    if (btn) {
      const scanRow = btn.closest('.scan-row')
      if (scanRow) {
        btn.replaceWith(Object.assign(document.createElement('span'), {
          className: 'text-success flex-shrink-0',
          style: 'font-size:.78rem;width:80px;text-align:center',
          innerHTML: '<i class="bi bi-check-lg me-1"></i>Added',
        }))
        scanRow.classList.add('is-registered')
      }
    }
  } catch (err) {
    showToast(err.message || 'Failed to add device', 'danger')
  }
}

// ── Detail panel ──────────────────────────────────────────────────────────────

// Visibility saves immediately. Only compare fields submitted by Save changes.
let initialValues = new Map()
let savingDevice = null

function hasChanges() {
  return Array.from(initialValues).some(([input, value]) => input.value !== value)
}

function canLeaveEditor() {
  return editingDevice === savingDevice || !hasChanges() || window.confirm('Discard unsaved changes?')
}

window.addEventListener('beforeunload', event => {
  if (!hasChanges()) return
  event.preventDefault()
  event.returnValue = true
})

function openPanel(deviceId) {
  if (editingDevice?.id === deviceId || !canLeaveEditor()) return
  const device = _devices.find(d => d.id === deviceId)
  if (!device) return
  for (const input of initialValues.keys()) input.readOnly = false
  document.getElementById('advanced').open = false
  editingDevice = device
  markSelected(deviceId)

  fillDetailPanel(device)
  initialValues = new Map(Array.from(detailPanel.querySelectorAll('input.form-control'),
    input => [input, input.value]))
  document.getElementById('emptyPanel').hidden = true
  setPasswordVisible(false)   // never carry a revealed password over to another device
  detailPanel.classList.add('open')
}

function setPasswordVisible(isVisible) {
  panel.kasaPassword.type = isVisible ? 'text' : 'password'
  panel.kasaPasswordToggle.querySelector('i').className = `bi ${isVisible ? 'bi-eye-slash' : 'bi-eye'}`
  const label = isVisible ? 'Hide password' : 'Show password'
  panel.kasaPasswordToggle.title = label
  panel.kasaPasswordToggle.setAttribute('aria-label', label)
}

panel.kasaPasswordToggle.addEventListener('click', () => {
  setPasswordVisible(panel.kasaPassword.type === 'password')
})

function closePanel() {
  for (const input of initialValues.keys()) {
    input.readOnly = false
    input.value = ''
  }
  initialValues.clear()
  panel.outlets.replaceChildren()
  editingDevice = null
  document.getElementById('emptyPanel').hidden = false
  detailPanel.classList.remove('open')
  markSelected(null)
}

panelClose.addEventListener('click', () => {
  if (canLeaveEditor()) closePanel()
})

// ── Hide switch ───────────────────────────────────────────────────────────────

// Applies at once, unlike the panel's other fields: only is_hidden is sent, so unsaved edits
// elsewhere in the panel stay as they are until Save
panel.hiddenInput.addEventListener('change', async () => {
  const deviceId = editingDevice?.id
  if (!deviceId) return
  const isHidden = !panel.hiddenInput.checked
  panel.hiddenInput.disabled = true
  try {
    await adminApi.updateDevice(deviceId, { is_hidden: isHidden })
    showToast(isHidden ? 'Hidden from dashboard' : 'Shown on dashboard', 'success')
  } catch (err) {
    if (editingDevice?.id === deviceId) panel.hiddenInput.checked = isHidden
    if (err.status === 401) onUnauth()
    else showToast(err.message || 'Failed to change visibility', 'danger')
  } finally {
    panel.hiddenInput.disabled = false
  }
  await loadDevices()
})

// ── Panel save ────────────────────────────────────────────────────────────────

panelSaveBtn.addEventListener('click', async () => {
  // Compare with the row used to populate the form, even after an SSE reload.
  const device = editingDevice
  if (!device) return

  savingDevice = device
  const savedInputs = [...initialValues.keys()]
  for (const input of savedInputs) input.readOnly = true
  panelSaveBtn.disabled = true
  panelSaveBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Saving…'

  const errors = []
  try {
    // Device fields: collect what changed and send it as one partial update
    const patch = {}

    const newName = panel.nameInput.value.trim()
    if (newName !== (device.name ?? '')) patch.name = newName

    const newGroup = panel.groupInput.value.trim() || null
    if (newGroup !== (device.group_name ?? null)) patch.group_name = newGroup

    const newBroadcast = panel.broadcastInput.value.trim()
    if (newBroadcast !== device.broadcast) patch.broadcast = newBroadcast

    if (!panel.tuya.hidden) {
      const tuya = {
        tuya_device_id: panel.tuyaDeviceId.value.trim() || null,
        tuya_local_key: panel.tuyaLocalKey.value.trim() || null,
        tuya_product_id: panel.tuyaProductId.value.trim() || null,
      }
      if (Object.entries(tuya).some(([k, v]) => v !== (device[k] ?? null))) Object.assign(patch, tuya)
    }

    if (!panel.miio.hidden) {
      const miio = {
        miio_id: panel.miioId.value.trim() || null,
        miio_token: panel.miioToken.value.trim() || null,
      }
      if (Object.entries(miio).some(([k, v]) => v !== (device[k] ?? null))) Object.assign(patch, miio)
    }

    if (!panel.kasa.hidden) {
      const kasa = {
        kasa_username: panel.kasaUsername.value.trim() || null,
        kasa_password: panel.kasaPassword.value || null,
      }
      if (Object.entries(kasa).some(([k, v]) => v !== (device[k] ?? null))) Object.assign(patch, kasa)
    }

    // Device token (non-strip only)
    if (!panel.deviceTokenSec.hidden) {
      const newDeviceToken = panel.deviceToken.value.trim() || null
      if (newDeviceToken !== (device.device_token ?? null)) patch.device_token = newDeviceToken
    }

    // Capture all edits before the first await. The panel may switch devices mid-save.
    const changes = []
    if (device.hw_is_strip && !panel.outletsSec.hidden) {
      for (const input of panel.outlets.querySelectorAll('.js-outlet-name, .js-outlet-token')) {
        const outletId = input.dataset.outletId
        const original = device.outlets?.find(o => o.outlet_id === outletId)
        if (!original) continue
        const isName = input.classList.contains('js-outlet-name')
        const field = isName ? 'name' : 'token'
        const value = isName ? input.value : (input.value.trim() || null)
        if (value !== (original[field] ?? null)) {
          changes.push({ outletId, field, value })
        }
      }
    }

    if (Object.keys(patch).length) await adminApi.updateDevice(device.id, patch)
    for (const { outletId, field, value } of changes) {
      try {
        const save = field === 'name' ? adminApi.setOutletName : adminApi.setOutletToken
        await save(device.id, outletId, value)
      } catch (e) {
        errors.push(`Outlet ${outletId} ${field}: ${e.message}`)
      }
    }

    await loadDevices()
    if (errors.length) {
      showToast(`Saved with errors: ${errors.join('; ')}`, 'danger')
    } else {
      showToast('Changes saved', 'success')
      if (editingDevice === device) closePanel()
    }
  } catch (err) {
    showToast(err.message || 'Save failed', 'danger')
  } finally {
    savingDevice = null
    for (const input of savedInputs) input.readOnly = false
    panelSaveBtn.disabled = false
    panelSaveBtn.textContent = 'Save changes'
  }
})

// ── Panel delete ──────────────────────────────────────────────────────────────

panelDeleteBtn.addEventListener('click', async () => {
  const device = editingDevice
  if (!device) return
  if (!await confirmDelete('Delete this device? This cannot be undone.')) return
  try {
    await adminApi.deleteDevice(device.id)
    showToast('Device deleted', 'success')
    if (editingDevice === device) closePanel()
    await loadDevices()
  } catch (err) {
    if (err.status !== 401) showToast(err.message, 'danger')
  }
})

// ── Init ──────────────────────────────────────────────────────────────────────

;(async () => {
  if (getToken() && await verifyToken()) { showAdmin() }
  else { showLogin('') }
})()
