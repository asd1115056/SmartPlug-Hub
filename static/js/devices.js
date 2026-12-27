import { esc, fmtTime } from './common.js'

const tabsNav = document.getElementById('tabs-nav')
const devicesContainer = document.getElementById('devices-container')

export function renderTabs({ tabs, active }, onSelect) {
  if (!tabs[0].count) { tabsNav.innerHTML = ''; return }

  tabsNav.innerHTML = `<ul class="nav nav-tabs">${tabs.map(t => `
    <li class="nav-item">
      <button class="nav-link ${active === t.id ? 'active' : ''}" data-group="${esc(t.id)}">
        ${esc(t.label)} <span class="badge text-bg-secondary ms-1">${t.count}</span>
      </button>
    </li>`).join('')}</ul>`

  tabsNav.querySelectorAll('[data-group]').forEach(btn =>
    btn.addEventListener('click', () => onSelect(btn.dataset.group))
  )
}

export function renderDevices({ tabs, singles, strips }, pending) {
  if (!tabs[0].count) {
    devicesContainer.innerHTML = `
      <div class="alert alert-info">
        <strong>No devices.</strong> Add devices from the <a href="/admin">Admin panel</a>.
      </div>`
    return
  }

  if (!singles.length && !strips.length) {
    devicesContainer.innerHTML = '<p class="text-muted py-3">No matching devices.</p>'
    return
  }

  const showLabels = singles.length > 0 && strips.length > 0

  let html = ''
  if (singles.length) {
    html += showLabels ? '<div class="section-label">Single plugs</div>' : ''
    html += `<div class="row g-3 ${strips.length ? 'mb-4' : ''}">${singles.map(d => `
      <div class="col-12 col-md-6">${_deviceCard(d, pending.has(d.id))}</div>`).join('')}</div>`
  }
  if (strips.length) {
    html += showLabels ? '<div class="section-label mt-2">Power strips</div>' : ''
    html += `<div class="row g-3">${strips.map(d => `
      <div class="col-12 col-md-6">${_deviceCard(d, pending.has(d.id))}</div>`).join('')}</div>`
  }

  devicesContainer.innerHTML = html
}

function _protocolBadge(type) {
  return `<span class="protocol-badge type-${esc(type)}">${esc(type)}</span>`
}

function _deviceHeader(d) {
  const totalWatts = d.is_online ? _headerWatts(d) : null
  const wattsHtml = !d.is_online
    ? ''
    : `<div class="device-watts"><i class="bi bi-lightning-charge-fill me-1"></i>${totalWatts !== null ? _fmtWatts(totalWatts) : '— W'}</div>`
  const refreshBtn = !d.is_online
    ? `<button class="btn btn-sm refresh-btn" data-device-id="${d.id}" title="Refresh">
         <i class="bi bi-arrow-clockwise"></i>
       </button>`
    : ''
  const abs = d.last_updated ? fmtTime(d.last_updated) : ''
  const timeLabel = d.is_online ? 'Last updated' : 'Last seen'
  const timeHtml = d.last_updated
    ? `<div style="font-size:.72rem;opacity:.4;margin-top:.1rem">
         <span class="${d.is_online ? 'js-last-updated' : 'js-offline-ago'}"
           data-ts="${d.last_updated}" title="${abs}">
           ${timeLabel} ${_fmtAgo(d.last_updated)}
         </span>
       </div>`
    : ''
  const modelHtml = (d.model || d.type)
    ? `<div style="font-size:.8rem;margin-top:.15rem;display:flex;align-items:center;gap:.4rem">
         ${d.model ? `<span style="opacity:.8">${esc(d.model)}</span>` : ''}
         ${_protocolBadge(d.type)}
       </div>`
    : ''

  return `
    <div class="card-header d-flex justify-content-between align-items-end">
      <div>
        <div class="fw-semibold">${esc(d.name)}</div>
        ${modelHtml}
        ${timeHtml}
      </div>
      <div class="d-flex flex-column align-items-end gap-1">
        ${wattsHtml}
        ${refreshBtn}
      </div>
    </div>`
}

function _deviceCard(d, loading) {
  const stateClass = d.is_online ? 'state-online' : 'state-offline'
  const body = d.is_strip ? _outletList(d.id, d.outlets, d.is_online) : _singleControlRow(d)
  return `
    <div class="card device-card ${stateClass}${loading ? ' loading' : ''}" data-device-id="${d.id}">
      ${_deviceHeader(d)}
      <div class="card-body p-0">${body}</div>
    </div>`
}

function _powerSwitch(deviceId, target, online) {
  const outlet = target.outlet_id == null ? '' : ` data-outlet-id="${esc(target.outlet_id)}"`
  return `<button class="toggle-switch ${target.is_on ? 'is-on' : ''}"
    data-device-id="${esc(deviceId)}"${outlet} data-action="${target.is_on ? 'off' : 'on'}"
    data-has-token="${target.has_token ? '1' : ''}" ${online ? '' : 'disabled'}></button>`
}

function _lockIcon(target) {
  return `<i class="bi bi-lock-fill me-1" style="font-size:.8rem;opacity:.75;visibility:${target.has_token ? 'visible' : 'hidden'}"></i>`
}

function _singleControlRow(d) {
  return `
    <div class="control-row ${d.is_on ? 'is-on' : ''}">
      <span class="row-label">${_lockIcon(d)}${esc(d.name)}</span>
      <div class="d-flex align-items-center">
        <span class="row-watts">${d.watts == null ? '— W' : _fmtWatts(d.watts)}</span>
        ${_powerSwitch(d.id, d, d.is_online)}
      </div>
    </div>`
}

function _fmtWatts(w) {
  return `${parseFloat(w.toFixed(3))} W`
}

function _headerWatts(d) {
  if (d.watts !== null && d.watts !== undefined) return d.watts
  if (d.outlets?.some(o => o.watts !== null && o.watts !== undefined))
    return d.outlets.reduce((s, o) => s + (o.watts ?? 0), 0)
  return null
}

function _fmtAgo(iso) {
  try {
    const secs = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000))
    if (secs < 60) return `${secs}s ago`
    const mins = Math.floor(secs / 60)
    if (mins < 60) return `${mins} min ago`
    const hrs = Math.floor(mins / 60)
    if (hrs < 24) return `${hrs} hr ago`
    return `${Math.floor(hrs / 24)} days ago`
  } catch { return '' }
}

setInterval(() => {
  document.querySelectorAll('.js-offline-ago').forEach(el => {
    el.textContent = `Last seen ${_fmtAgo(el.dataset.ts)}`
  })
  document.querySelectorAll('.js-last-updated').forEach(el => {
    el.textContent = `Last updated ${_fmtAgo(el.dataset.ts)}`
  })
}, 10000)

function _outletList(deviceId, outlets, isOnline) {
  if (!outlets.length) {
    // A strip known from its DB snapshot but not reached since startup has no outlet list yet
    const msg = isOnline ? 'No outlets' : 'Outlets appear once the device is reachable'
    return `<p class="text-muted text-center p-3 mb-0">${msg}</p>`
  }
  return outlets.map(o => {
    const tip = o.watts == null ? ' title="Power monitoring not supported for individual outlets"' : ''
    return `
      <div class="outlet-row ${o.is_on ? 'is-on' : ''}">
        <span class="outlet-name">${_lockIcon(o)}${esc(o.name)}</span>
        <span class="outlet-watts"${tip}>${o.watts == null ? '— W' : _fmtWatts(o.watts)}</span>
        ${_powerSwitch(deviceId, o, isOnline)}
      </div>`
  }).join('')
}
