/**
 * Provider registry: detects the active LLM provider from environment variables
 * and settings, and returns the appropriate LLMProvider instance.
 */

import type { LLMProvider, ProviderFeature } from './LLMProvider.js'

type ProviderFactory = () => LLMProvider

const providerRegistry = new Map<string, ProviderFactory>()
let cachedProvider: LLMProvider | null = null
let cachedProviderKey: string | null = null

/**
 * Register a provider factory for a given provider ID.
 */
export function registerProvider(id: string, factory: ProviderFactory): void {
  providerRegistry.set(id, factory)
}

/**
 * Determine the active provider key from environment variables and settings.
 */
export function detectProviderKey(): string {
  // 1. Explicit provider setting
  const explicit = process.env.ATLAS_CODE_PROVIDER
  if (explicit && providerRegistry.has(explicit)) {
    return explicit
  }

  // 2. Ollama detection
  if (process.env.ATLAS_CODE_USE_OLLAMA || process.env.OLLAMA_BASE_URL) {
    if (providerRegistry.has('ollama')) return 'ollama'
  }

  // 3. OpenAI detection
  if (process.env.ATLAS_CODE_USE_OPENAI || process.env.OPENAI_API_KEY) {
    if (providerRegistry.has('openai')) return 'openai'
  }

  // 4. Groq detection
  if (process.env.ATLAS_CODE_USE_GROQ || process.env.GROQ_API_KEY) {
    if (providerRegistry.has('groq')) return 'groq'
  }

  // 5. Grok (xAI) detection
  if (process.env.ATLAS_CODE_USE_GROK || process.env.XAI_API_KEY) {
    if (providerRegistry.has('grok')) return 'grok'
  }

  // 6. Gemini detection
  if (process.env.ATLAS_CODE_USE_GEMINI || process.env.GEMINI_API_KEY) {
    if (providerRegistry.has('gemini')) return 'gemini'
  }

  // 7. Default to Anthropic
  return 'anthropic'
}

/**
 * Get the active LLM provider instance.
 * Caches the result for the lifetime of the process.
 */
export function getProvider(): LLMProvider {
  const key = detectProviderKey()

  if (cachedProvider && cachedProviderKey === key) {
    return cachedProvider
  }

  const factory = providerRegistry.get(key)
  if (!factory) {
    // Fall back to Anthropic if the detected provider isn't registered
    const fallback = providerRegistry.get('anthropic')
    if (!fallback) {
      throw new Error(
        `No LLM provider registered for '${key}' and no Anthropic fallback available. ` +
        `Register providers using registerProvider().`
      )
    }
    cachedProvider = fallback()
    cachedProviderKey = 'anthropic'
    return cachedProvider
  }

  cachedProvider = factory()
  cachedProviderKey = key
  return cachedProvider
}

/**
 * Check if a specific feature is supported by the active provider.
 */
export function providerSupportsFeature(feature: ProviderFeature): boolean {
  return getProvider().supportsFeature(feature)
}

/**
 * Reset the cached provider (useful for testing).
 */
export function resetProviderCache(): void {
  cachedProvider = null
  cachedProviderKey = null
}

/**
 * Get all registered provider IDs.
 */
export function getRegisteredProviderIds(): string[] {
  return Array.from(providerRegistry.keys())
}
