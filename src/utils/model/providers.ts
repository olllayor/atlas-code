import type { AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS } from '../../services/analytics/index.js'
import { isEnvTruthy } from '../envUtils.js'

export type APIProvider = 'firstParty' | 'bedrock' | 'vertex' | 'foundry' | 'ollama' | 'openai' | 'groq' | 'grok' | 'gemini'

/**
 * Check if the provider is an OpenAI-compatible API provider.
 * These providers share the same message format and streaming protocol.
 */
export function isOpenAICompatibleProvider(provider: APIProvider): boolean {
  return provider === 'ollama' || provider === 'openai' || provider === 'groq' || provider === 'grok'
}

export function getAPIProvider(): APIProvider {
  // Check for explicit provider override first
  const explicit = process.env.ATLAS_CODE_PROVIDER
  if (explicit) {
    const validProviders: APIProvider[] = ['firstParty', 'bedrock', 'vertex', 'foundry', 'ollama', 'openai', 'groq', 'grok', 'gemini']
    if (validProviders.includes(explicit as APIProvider)) {
      return explicit as APIProvider
    }
  }

  // Ollama detection
  if (isEnvTruthy(process.env.ATLAS_CODE_USE_OLLAMA) || process.env.OLLAMA_BASE_URL) {
    return 'ollama'
  }

  // OpenAI detection
  if (isEnvTruthy(process.env.ATLAS_CODE_USE_OPENAI) || process.env.OPENAI_API_KEY) {
    return 'openai'
  }

  // Groq detection
  if (isEnvTruthy(process.env.ATLAS_CODE_USE_GROQ) || process.env.GROQ_API_KEY) {
    return 'groq'
  }

  // Grok (xAI) detection
  if (isEnvTruthy(process.env.ATLAS_CODE_USE_GROK) || process.env.XAI_API_KEY) {
    return 'grok'
  }

  // Gemini detection
  if (isEnvTruthy(process.env.ATLAS_CODE_USE_GEMINI) || process.env.GEMINI_API_KEY) {
    return 'gemini'
  }

  return isEnvTruthy(process.env.ATLAS_CODE_USE_BEDROCK)
    ? 'bedrock'
    : isEnvTruthy(process.env.ATLAS_CODE_USE_VERTEX)
      ? 'vertex'
      : isEnvTruthy(process.env.ATLAS_CODE_USE_FOUNDRY)
        ? 'foundry'
        : 'firstParty'
}

export function getAPIProviderForStatsig(): AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS {
  return getAPIProvider() as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
}

/**
 * Check if ANTHROPIC_BASE_URL is a first-party Anthropic API URL.
 * Returns true if not set (default API) or points to api.anthropic.com
 * (or api-staging.anthropic.com for ant users).
 */
export function isFirstPartyAnthropicBaseUrl(): boolean {
  const baseUrl = process.env.ANTHROPIC_BASE_URL
  if (!baseUrl) {
    return true
  }
  try {
    const host = new URL(baseUrl).host
    const allowedHosts = ['api.anthropic.com']
    if (process.env.USER_TYPE === 'ant') {
      allowedHosts.push('api-staging.anthropic.com')
    }
    return allowedHosts.includes(host)
  } catch {
    return false
  }
}
