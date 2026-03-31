/**
 * OpenAI provider implementation.
 * Communicates with OpenAI's /v1/chat/completions endpoint.
 */

import type {
  ChatEvent,
  ChatParams,
  ProviderFeature,
  ProviderInfo,
} from './LLMProvider.js'
import {
  normalizedMessagesToOpenAI,
  normalizedToolToOpenAI,
  type OpenAIMessage,
  type OpenAITool,
} from './messageFormatUtils.js'

export class OpenAIProvider {
  readonly id = 'openai'
  readonly name = 'OpenAI'
  readonly info: ProviderInfo

  private readonly baseUrl: string
  private readonly apiKey: string

  constructor() {
    this.apiKey = process.env.OPENAI_API_KEY || ''
    this.baseUrl = process.env.OPENAI_BASE_URL || 'https://api.openai.com'
    this.info = {
      name: 'OpenAI',
      baseUrl: this.baseUrl,
      supportsStreaming: true,
    }
  }

  // OpenAI supports a subset of features
  private readonly supportedFeatures: Set<ProviderFeature> = new Set([
    'structured_outputs',
    'tool_choice',
  ])

  supportsFeature(feature: ProviderFeature): boolean {
    return this.supportedFeatures.has(feature)
  }

  async *chatStream(params: ChatParams): AsyncGenerator<ChatEvent, void, unknown> {
    if (!this.apiKey) {
      yield {
        type: 'error',
        error: {
          message: 'OPENAI_API_KEY environment variable is not set',
          type: 'auth_error',
        },
      }
      return
    }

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

    // For reasoning models (o1, o3, o4-mini), use max_completion_tokens instead of max_tokens
    if (this.isReasoningModel(params.model)) {
      delete body.max_tokens
      if (params.max_tokens) {
        body.max_completion_tokens = params.max_tokens
      }
      // Reasoning models don't support temperature
      delete body.temperature
    }

    let response: Response
    try {
      response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
          ...(process.env.OPENAI_ORGANIZATION && { 'OpenAI-Organization': process.env.OPENAI_ORGANIZATION }),
        },
        body: JSON.stringify(body),
        signal: params.signal,
      })
    } catch (error) {
      yield {
        type: 'error',
        error: {
          message: `Failed to connect to OpenAI API: ${error instanceof Error ? error.message : String(error)}`,
          type: 'connection_error',
        },
      }
      return
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unknown error')
      let errorType = 'api_error'
      if (response.status === 401) errorType = 'auth_error'
      if (response.status === 429) errorType = 'rate_limit'
      yield {
        type: 'error',
        error: {
          message: `OpenAI API error (${response.status}): ${errorText}`,
          type: errorType,
        },
      }
      return
    }

    if (!response.body) {
      yield {
        type: 'error',
        error: {
          message: 'No response body from OpenAI API',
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
    let lastParsed: Record<string, unknown> | null = null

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
            lastParsed = parsed
          } catch {
            continue
          }

          const choice = (parsed.choices as Array<Record<string, unknown>>)?.[0]
          if (!choice) continue

          const delta = choice.delta as Record<string, unknown> | undefined
          const finishReason = choice.finish_reason as string | null | undefined

          if (delta) {
            // Emit content_block_start on first content
            if (!hasEmittedContentBlockStart && (delta.content || delta.tool_calls || delta.reasoning)) {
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
                if (fn?.name) {
                  yield {
                    type: 'content_block_delta',
                    delta: {
                      type: 'input_json_delta',
                      partial_json: fn.arguments || '',
                    },
                    index: index + 1,
                  }
                }
              }
            }

            // Handle reasoning content (for o-series models)
            if (delta.reasoning && typeof delta.reasoning === 'string') {
              yield {
                type: 'content_block_delta',
                delta: {
                  type: 'thinking_delta',
                  thinking: delta.reasoning as string,
                },
                index: contentBlockIndex,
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
    if (lastParsed) {
      const usage = lastParsed.usage as Record<string, number> | undefined
      if (usage) {
        yield {
          type: 'message_delta',
          usage: {
            input_tokens: usage.prompt_tokens ?? 0,
            output_tokens: (usage.completion_tokens ?? 0) + (usage.reasoning_tokens ?? 0),
          },
        }
      }
    }

    yield {
      type: 'message_stop',
      stop_reason: 'end_turn',
    }
  }

  private isReasoningModel(model: string): boolean {
    return model.startsWith('o1') || model.startsWith('o3') || model.startsWith('o4') || model.startsWith('o5')
  }
}
