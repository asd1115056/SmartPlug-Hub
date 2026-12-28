import { esc, fmtTime } from './common.js'

const tabsNav = document.getElementById('tabs-nav')
const devicesContainer = document.getElementById('devices-container')

export function renderTabs({ tabs, active }, onSelect) {
  tabsNav.innerHTML = tabs.map(t => `
    <button data-group="${esc(t.id)}" aria-pressed="${active === t.id}">
      ${esc(t.id || 'All devices')}
    </button>`).join('')
  tabsNav.onclick = event => {
    const button = event.target.closest('button')
    if (button) onSelect(button.dataset.group)
  }
}

export function renderDevices({ tabs, singles, strips }, pending) {
  if (!singles.length && !strips.length) {
    devicesContainer.innerHTML = tabs[0].count
      ? '<p>No matching devices.</p>'
      : '<p>No devices yet. <a href="/admin">Add devices in Admin</a></p>'
    return
  }
  const names = new Set()
  const duplicates = new Set()
  for (const { name } of [...singles, ...strips]) {
    if (names.has(name)) duplicates.add(name)
    names.add(name)
  }
  function section(title, items, kind) {
    if (!items.length) return ''
    return `<section><h2 class="${kind === 'strips' && !singles.length ? 'visually-hidden' : ''}">${title}</h2><div class="device-grid ${kind}">
      ${items.map(d => deviceCard(d, pending.has(d.id), duplicates.has(d.name))).join('')}
    </div></section>`
  }
  devicesContainer.innerHTML = section('Single plugs', singles, 'singles')
    + section('Power strips', strips, 'strips')
}

function watts(value) {
  return value == null ? '— W' : `${value.toFixed(1)} W`
}

// A strip without a room still needs a recognizable header after filtering.
function cardColor(d) {
  if (d.group_color != null || !d.is_strip) return d.group_color ?? ''
  let hash = 0
  for (const ch of d.id) hash = (hash * 31 + ch.charCodeAt(0)) % 12
  return hash
}

function outletName(name) {
  const prefix = name.match(/^#\d+(?=\s)/)?.[0]
  if (!prefix) return esc(name)
  return `<b>${prefix}</b>${esc(name.slice(prefix.length))}`
}

function lock(target) {
  return target.has_token ? '<i class="bi bi-lock" title="Token required"></i>' : ''
}

function power(d, target, loading, label) {
  const outlet = target.outlet_id == null ? '' : ` data-outlet-id="${esc(target.outlet_id)}"`
  const state = d.is_online ? (target.is_on ? 'ON' : 'OFF') : '—'
  return `<span class="power-control"><span aria-hidden="true">${state}</span>
    <button class="toggle-switch" role="switch" aria-checked="${!!target.is_on}"
    aria-label="${esc(outlet ? label + ' / ' + target.name : label)}"
    data-device-id="${esc(d.id)}"${outlet} data-action="${target.is_on ? 'off' : 'on'}"
    data-has-token="${target.has_token ? '1' : ''}" ${!d.is_online || loading ? 'disabled' : ''}></button></span>`
}

function deviceCard(d, loading, duplicate) {
  const time = d.last_updated ? fmtTime(d.last_updated) : 'Never'
  const refresh = `<button class="refresh-btn" data-device-id="${esc(d.id)}"
    ${loading ? 'disabled' : ''}>Reconnect</button>`
  const status = '<span class="offline">Offline</span>'
  const label = duplicate ? `${d.name} (${d.group_name || d.id})` : d.name
  const group = d.group_name ? `<span class="group-label">${esc(d.group_name)}</span>` : ''
  const header = `<strong><span>${esc(d.group_name ? d.name : label)} ${lock(d)}</span>${group}</strong>`
  let content
  if (!d.is_strip) {
    content = `${header}
      <div class="pair">${d.is_online ? watts(d.watts) + power(d, d, loading, label) : status + refresh}</div>`
  } else {
    const total = d.watts ?? (d.outlets.some(o => o.watts != null)
      ? d.outlets.reduce((sum, o) => sum + (o.watts ?? 0), 0) : null)
    content = `<div class="pair">${header}
        ${d.is_online ? `<span class="watts">${watts(total)}</span>` : status + refresh}</div>
      ${d.outlets.map((o, i) => `<div class="outlet-row">
        <small>${String(i + 1).padStart(2, '0')}</small>
        <span class="outlet-name">${outletName(o.name)} ${lock(o)}</span>
        <span class="watts">${d.is_online ? watts(o.watts) : '— W'}</span>
        ${o.is_on == null ? '<small>Unavailable</small>' : power(d, o, loading, label)}
      </div>`).join('') || '<p class="mt-3">No outlet data yet</p>'}`
  }
  return `<article class="device-card ${loading ? 'loading' : ''}" aria-busy="${loading}"
    data-color="${esc(cardColor(d))}" data-device-id="${esc(d.id)}" title="${esc([d.group_name, d.model || d.type].filter(Boolean).join(' · '))} · Last seen: ${esc(time)}">${content}</article>`
}
