/**
 * Normalized LLM provider interface that abstracts over Anthropic, OpenAI-compatible,
 * and other API formats. All providers implement this interface so the query pipeline
 * can work with any backend without knowing the specifics.
 */

import type { Tool } from '../../Tool.js'

/**
 * A single content block in a message, normalized across providers.
 */
export type NormalizedContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: string; media_type: string; data: string } }
  | {
      type: 'tool_use'
      id: string
      name: string
      input: Record<string, unknown>
    }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }
  | { type: 'thinking'; thinking: string }

/**
 * A message in the normalized format used by the provider interface.
 */
export type NormalizedMessage = {
  role: 'user' | 'assistant' | 'system'
  content: NormalizedContentBlock[]
}

/**
 * A tool definition in normalized format.
 */
export type NormalizedTool = {
  name: string
  description: string
  input_schema: Record<string, unknown>
}

/**
 * Parameters for a chat completion request.
 */
export type ChatParams = {
  model: string
  messages: NormalizedMessage[]
  system?: string
  tools?: NormalizedTool[]
  max_tokens?: number
  temperature?: number
  top_p?: number
  /** Whether to stream the response */
  stream?: boolean
  /** Optional abort signal */
  signal?: AbortSignal
}

/**
 * Events emitted during streaming. Each event represents a delta or state change.
 */
export type ChatEvent =
  | { type: 'message_start'; usage_metadata?: Record<string, unknown> }
  | { type: 'content_block_start'; content_block?: NormalizedContentBlock }
  | { type: 'content_block_delta'; delta: { type: string; text?: string; thinking?: string; partial_json?: string }; index: number }
  | { type: 'content_block_stop'; index: number }
  | { type: 'message_delta'; usage?: { input_tokens: number; output_tokens: number } }
  | { type: 'message_stop'; stop_reason?: string }
  | { type: 'error'; error: { message: string; type?: string } }

/**
 * Features that a provider may or may not support.
 */
export type ProviderFeature =
  | 'prompt_caching'
  | 'thinking'
  | 'adaptive_thinking'
  | 'structured_outputs'
  | 'tool_choice'
  | 'effort_levels'
  | 'fast_mode'
  | 'context_management'
  | 'interleaved_thinking'
  | 'cache_editing'

/**
 * Provider metadata for diagnostics and analytics.
 */
export type ProviderInfo = {
  name: string
  baseUrl: string
  supportsStreaming: boolean
}

/**
 * Core interface that all LLM providers must implement.
 */
export interface LLMProvider {
  /** Unique provider identifier */
  readonly id: string

  /** Human-readable provider name */
  readonly name: string

  /** Provider metadata */
  readonly info: ProviderInfo

  /**
   * Execute a chat completion request and yield streaming events.
   */
  chatStream(params: ChatParams): AsyncGenerator<ChatEvent, void, unknown>

  /**
   * Check if this provider supports a given feature.
   */
  supportsFeature(feature: ProviderFeature): boolean

  /**
   * List available models (if the provider supports it).
   * Returns null if not supported.
   */
  listModels?(): Promise<string[]>
}
