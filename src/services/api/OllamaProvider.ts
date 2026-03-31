/**
 * Ollama provider implementation.
 * Communicates with Ollama's OpenAI-compatible /v1/chat/completions endpoint.
 */

import type {
  ChatEvent,
  ChatParams,
  LLMProvider,
  NormalizedTool,
  ProviderFeature,
  ProviderInfo,
} from './LLMProvider.js'
import {
  normalizedMessagesToOpenAI,
  normalizedToolToOpenAI,
  type OpenAIMessage,
  type OpenAITool,
} from './messageFormatUtils.js'

export class OllamaProvider implements LLMProvider {
  readonly id = 'ollama'
  readonly name = 'Ollama'
  readonly info: ProviderInfo

  private readonly baseUrl: string

  constructor() {
    this.baseUrl = process.env.OLLAMA_BASE_URL || 'http://localhost:11434'
    this.info = {
      name: 'Ollama',
      baseUrl: this.baseUrl,
      supportsStreaming: true,
    }
  }

  // Ollama doesn't support Anthropic-specific features
  private readonly supportedFeatures: Set<ProviderFeature> = new Set([
    'tool_choice',
  ])

  supportsFeature(feature: ProviderFeature): boolean {
    return this.supportedFeatures.has(feature)
  }

  async *chatStream(params: ChatParams): AsyncGenerator<ChatEvent, void, unknown> {
    const messages: OpenAIMessage[] = normalizedMessagesToOpenAI(params.messages)

    // Prepend system message if provided
    if (params.system) {
      messages.unshift({ role: 'system', content: params.system })
    }

    const tools: OpenAITool[] | undefined = params.tools?.map(normalizedToolToOpenAI)

    const body: Record<string, unknown> = {
      model: params.model,
      messages,
      stream: true,
      ...(params.max_tokens && { max_tokens: params.max_tokens }),
      ...(params.temperature !== undefined && { temperature: params.temperature }),
      ...(params.top_p !== undefined && { top_p: params.top_p }),
      ...(tools && tools.length > 0 && { tools }),
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    }

    const apiKey = process.env.OLLAMA_API_KEY
    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`
    }

    let response: Response
    try {
      response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: params.signal,
      })
    } catch (error) {
      yield {
        type: 'error',
        error: {
          message: `Failed to connect to Ollama at ${this.baseUrl}: ${error instanceof Error ? error.message : String(error)}`,
          type: 'connection_error',
        },
      }
      return
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unknown error')
      yield {
        type: 'error',
        error: {
          message: `Ollama API error (${response.status}): ${errorText}`,
          type: 'api_error',
        },
      }
      return
    }

    if (!response.body) {
      yield {
        type: 'error',
        error: {
          message: 'No response body from Ollama',
          type: 'api_error',
        },
      }
      return
    }

    yield { type: 'message_start' }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let contentBlockIndex = 0
    let hasEmittedContentBlockStart = false

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''

        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed || !trimmed.startsWith('data: ')) continue

          const data = trimmed.slice(6)
          if (data === '[DONE]') {
            continue
          }

          let parsed: Record<string, unknown>
          try {
            parsed = JSON.parse(data)
          } catch {
            continue
          }

          const choice = (parsed.choices as Array<Record<string, unknown>>)?.[0]
          if (!choice) continue

          const delta = choice.delta as Record<string, unknown> | undefined
          const finishReason = choice.finish_reason as string | null | undefined

          if (delta) {
            // Emit content_block_start on first content
            if (!hasEmittedContentBlockStart && (delta.content || delta.tool_calls)) {
              hasEmittedContentBlockStart = true
              yield {
                type: 'content_block_start',
                content_block: { type: 'text', text: '' },
              }
            }

            // Handle tool calls
            if (delta.tool_calls) {
              const toolCalls = delta.tool_calls as Array<Record<string, unknown>>
              for (const tc of toolCalls) {
                const index = (tc.index as number) ?? 0
                const fn = tc.function as Record<string, string> | undefined
                if (fn?.name && fn.arguments !== undefined) {
                  yield {
                    type: 'content_block_delta',
                    delta: {
                      type: 'input_json_delta',
                      partial_json: fn.arguments,
                    },
                    index: index + 1, // offset by 1 since text is index 0
                  }
                }
              }
            }

            // Handle text content
            if (delta.content && typeof delta.content === 'string') {
              yield {
                type: 'content_block_delta',
                delta: {
                  type: 'text_delta',
                  text: delta.content as string,
                },
                index: contentBlockIndex,
              }
            }
          }

          if (finishReason) {
            yield {
              type: 'content_block_stop',
              index: contentBlockIndex,
            }
          }
        }
      }
    } finally {
      reader.releaseLock()
    }

    // Extract usage if available
    const usage = (parsed as Record<string, unknown>)?.usage as Record<string, number> | undefined
    if (usage) {
      yield {
        type: 'message_delta',
        usage: {
          input_tokens: usage.prompt_tokens ?? 0,
          output_tokens: usage.completion_tokens ?? 0,
        },
      }
    }

    yield {
      type: 'message_stop',
      stop_reason: 'end_turn',
    }
  }

  async listModels(): Promise<string[]> {
    try {
      const response = await fetch(`${this.baseUrl}/api/tags`)
      if (!response.ok) return []
      const data = await response.json()
      const models = (data.models as Array<Record<string, string>>) || []
      return models.map(m => m.name).filter(Boolean)
    } catch {
      return []
    }
  }
}
