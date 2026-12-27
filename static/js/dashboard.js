// The empty key represents the All tab. "all" is a valid user-defined group.
export function dashboardView(devices, group, query) {
  const counts = new Map()
  for (const { group_name: name } of devices) {
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  const tabs = [
    { id: '', label: 'All', count: devices.length },
    ...Array.from(counts, ([id, count]) => ({ id, label: id, count })),
  ]
  const selected = counts.has(group) ? group : ''
  const term = query.trim().toLowerCase()
  const matches = name => name.toLowerCase().includes(term)
  const visible = devices.filter(d => term
    ? matches(d.name) || d.outlets.some(o => matches(o.name))
    : !selected || d.group_name === selected)
  return {
    tabs, selected, active: term ? '' : selected,
    singles: visible.filter(d => !d.is_strip),
    strips: visible.filter(d => d.is_strip),
  }
}

export function detectChanges(prev, next, pending, notify) {
  const previous = new Map(prev.map(d => [d.id, d]))
  for (const d of next) {
    const old = previous.get(d.id)
    if (!old) continue

    if (old.is_online !== d.is_online) {
      notify(
        d.is_online ? `${d.name} is back online` : `${d.name} went offline`,
        d.is_online ? 'success' : 'warning',
      )
      continue
    }

    if (!d.is_online || pending.has(d.id)) continue

    if (d.is_strip) {
      for (const o of d.outlets) {
        const prevO = old.outlets.find(p => p.outlet_id === o.outlet_id)
        if (prevO?.is_on != null && o.is_on != null && prevO.is_on !== o.is_on) {
          notify(`${d.name} / ${o.name} turned ${o.is_on ? 'on' : 'off'}`, 'info')
        }
      }
    } else if (old.is_on !== null && old.is_on !== d.is_on && d.is_on !== null) {
      notify(`${d.name} turned ${d.is_on ? 'on' : 'off'}`, 'info')
    }
  }
}
