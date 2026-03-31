/**
 * Provider initialization: registers all available LLM providers with the registry.
 * Import this module once at startup to make all providers available.
 */

import { registerProvider } from '../services/api/providerRegistry.js'
import { AnthropicProvider } from '../services/api/AnthropicProvider.js'
import { OllamaProvider } from '../services/api/OllamaProvider.js'
import { OpenAIProvider } from '../services/api/OpenAIProvider.js'

let initialized = false

/**
 * Initialize all LLM providers.
 * Call this once at application startup.
 */
export function initializeProviders(): void {
  if (initialized) return
  initialized = true

  registerProvider('anthropic', () => new AnthropicProvider())
  registerProvider('ollama', () => new OllamaProvider())
  registerProvider('openai', () => new OpenAIProvider())
}
