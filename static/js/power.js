import { setPower } from './api.js'
import { getCachedToken, setCachedToken, clearCachedToken } from './token-cache.js'

const prompt = 'Enter the token to control this device'

export async function togglePower({ deviceId, outletId = null, action, hasToken }, promptToken) {
  let token = null
  if (hasToken) {
    token = getCachedToken(deviceId, outletId) || await promptToken(prompt)
    if (!token) return null
  }

  while (true) {
    try {
      const updated = await setPower(deviceId, outletId, action === 'on', token)
      if (token) setCachedToken(deviceId, outletId, token)
      return updated
    } catch (error) {
      if (error.status !== 403) throw error
      if (token) clearCachedToken(deviceId, outletId)
      token = await promptToken(token ? 'Invalid token — try again' : prompt, !!token)
      if (!token) return null
    }
  }
}
