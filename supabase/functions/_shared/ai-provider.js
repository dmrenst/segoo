/**
 * Provider boundary used by the Edge Function. Implementations must not persist
 * prompts or log request contents. Production adapters are intentionally absent.
 */
export function createMockProvider() {
  return Object.freeze({
    name: 'mock',
    costClass: 'free',
    async generate(_request, { signal } = {}) {
      if (signal?.aborted) throw new Error('provider_aborted')
      return { text: 'Mock provider response. No external AI service was contacted.' }
    }
  })
}

export function isProviderAdapter(provider) {
  return Boolean(provider && typeof provider.generate === 'function')
}

export function createProviderRouter({ primary = null, alternative = null } = {}) {
  const candidates = [primary, alternative]
  const select = async provider => {
    if (!isProviderAdapter(provider) || provider.costClass !== 'free') return false
    if (typeof provider.isAvailable !== 'function') return true
    try { return await provider.isAvailable() === true } catch { return false }
  }
  return Object.freeze({
    name: 'segoo-provider-router',
    costClass: 'free-only',
    async isAvailable() {
      for (const candidate of candidates) if (await select(candidate)) return true
      return false
    },
    async generate(input, options = {}) {
      for (const candidate of candidates) {
        if (!await select(candidate)) continue
        try { return await candidate.generate(input, options) } catch {
          // A later candidate is eligible only when it explicitly declares free cost.
        }
      }
      const error = new Error('provider_paused')
      error.code = 'provider_paused'
      throw error
    }
  })
}
