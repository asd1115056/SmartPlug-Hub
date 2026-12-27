import { esc, fmtTime } from './common.js'

const tabsNav = document.getElementById('tabs-nav')
const devicesContainer = document.getElementById('devices-container')

export function renderTabs({ tabs, active }, onSelect) {
  tabsNav.innerHTML = tabs.map(t => `
    <button data-group="${esc(t.id)}" aria-pressed="${active === t.id}">
      ${esc(t.id || 'All devices')} <span>${t.count}</span>
    </button>`).join('')
  tabsNav.onclick = event => {
    const button = event.target.closest('button')
    if (button) onSelect(button.dataset.group)
  }
}

export function renderDevices({ tabs, singles, strips }, pending) {
  const devices = [...singles, ...strips]
  const online = devices.filter(d => d.is_online).length
  document.getElementById('summary').textContent = devices.length
    ? `${online} online  ·  ${devices.length - online} offline` : ''
  if (!devices.length) {
    devicesContainer.innerHTML = tabs[0].count
      ? '<p>No matching devices.</p>'
      : '<p>No devices yet. <a href="/admin">Add devices in Admin</a></p>'
    return
  }
  function section(title, items, kind) {
    if (!items.length) return ''
    return `<section><h2>${title}</h2><div class="device-grid ${kind}">
      ${items.map(d => deviceCard(d, pending.has(d.id))).join('')}
    </div></section>`
  }
  devicesContainer.innerHTML = section('Single plugs', singles, 'singles')
    + section('Power strips', strips, 'strips')
}

function watts(value) {
  return value == null ? '— W' : `${Number(value.toFixed(3))} W`
}

function lock(target) {
  return target.has_token ? '<i class="bi bi-lock" title="Token required"></i>' : ''
}

function power(d, target, loading) {
  const outlet = target.outlet_id == null ? '' : ` data-outlet-id="${esc(target.outlet_id)}"`
  return `<button class="toggle-switch" role="switch" aria-checked="${!!target.is_on}"
    aria-label="${esc(outlet ? d.name + ' / ' + target.name : d.name)}"
    data-device-id="${esc(d.id)}"${outlet} data-action="${target.is_on ? 'off' : 'on'}"
    data-has-token="${target.has_token ? '1' : ''}" ${!d.is_online || loading ? 'disabled' : ''}></button>`
}

function deviceCard(d, loading) {
  const time = d.last_updated ? fmtTime(d.last_updated) : 'Never'
  const refresh = `<button class="refresh-btn" data-device-id="${esc(d.id)}"
    ${loading ? 'disabled' : ''}>Reconnect</button>`
  const status = '<span class="offline">Offline</span>'
  const header = `<strong>${esc(d.name)} ${lock(d)}</strong>`
  let content
  if (!d.is_strip) {
    content = `<div class="pair">${header}<small>${esc(d.group_name)}</small></div>
      <div class="pair">${d.is_online ? watts(d.watts) + power(d, d, loading) : status + refresh}</div>`
  } else {
    const total = d.watts ?? (d.outlets.some(o => o.watts != null)
      ? d.outlets.reduce((sum, o) => sum + (o.watts ?? 0), 0) : null)
    const count = d.outlets.filter(o => o.is_on).length
    const detail = [d.group_name, d.model || d.type].filter(Boolean).join(' · ')
    content = `<div class="pair">${header}${d.is_online ? watts(total) : status}</div>
      <div class="pair"><small>${esc(detail)}</small>
        ${d.is_online ? `<small>${count} / ${d.outlets.length} on</small>` : refresh}</div>
      ${d.outlets.map((o, i) => `<div class="outlet-row">
        <small>${String(i + 1).padStart(2, '0')}</small>
        <span>${esc(o.name)} ${lock(o)}</span>
        <span>${d.is_online ? watts(o.watts) : '— W'}</span>
        ${o.is_on == null ? '<small>Unavailable</small>' : power(d, o, loading)}
      </div>`).join('') || '<p class="mt-3">No outlet data yet</p>'}`
  }
  return `<article class="device-card ${loading ? 'loading' : ''}" aria-busy="${loading}"
    data-device-id="${esc(d.id)}" title="${esc(d.model || d.type)} · Last seen: ${esc(time)}">${content}</article>`
}
