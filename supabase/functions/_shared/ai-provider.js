/**
 * Provider boundary used by the Edge Function. Implementations must not persist
 * prompts or log request contents. Production adapters are intentionally absent.
 */
export function createMockProvider() {
  return Object.freeze({
    name: 'mock',
    async generate(_request, { signal } = {}) {
      if (signal?.aborted) throw new Error('provider_aborted')
      return { text: 'Mock provider response. No external AI service was contacted.' }
    }
  })
}

export function isProviderAdapter(provider) {
  return Boolean(provider && typeof provider.generate === 'function')
}
