/**
 * Fetch adapter that translates Anthropic API requests to OpenAI-compatible format
 * and translates responses back to Anthropic SSE format.
 *
 * This allows the existing queryModel() function to work unchanged with
 * OpenAI-compatible providers (Ollama, OpenAI, Groq, Grok) by intercepting
 * the fetch call and handling protocol translation.
 */

import type { ClientOptions } from '@anthropic-ai/sdk'
import type { APIProvider } from '../../utils/model/providers.js'

type OpenAIMessage = {
  role: string
  content?: string | Array<{ type: string; text?: string; image_url?: { url: string } }>
  tool_calls?: Array<{
    id: string
    type: string
    function: { name: string; arguments: string }
  }>
  tool_call_id?: string
}

type OpenAITool = {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

/**
 * Get the base URL and auth headers for the given provider.
 */
function getProviderConfig(provider: APIProvider): {
  baseUrl: string
  headers: Record<string, string>
  isReasoningModel: (model: string) => boolean
} {
  switch (provider) {
    case 'ollama':
      return {
        baseUrl: process.env.OLLAMA_BASE_URL || 'http://localhost:11434',
        headers: process.env.OLLAMA_API_KEY
          ? { Authorization: `Bearer ${process.env.OLLAMA_API_KEY}` }
          : {},
        isReasoningModel: () => false,
      }
    case 'openai':
      return {
        baseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com',
        headers: {
          Authorization: `Bearer ${process.env.OPENAI_API_KEY || ''}`,
          ...(process.env.OPENAI_ORGANIZATION && { 'OpenAI-Organization': process.env.OPENAI_ORGANIZATION }),
        },
        isReasoningModel: (model: string) =>
          model.startsWith('o1') || model.startsWith('o3') || model.startsWith('o4') || model.startsWith('o5'),
      }
    case 'groq':
      return {
        baseUrl: 'https://api.groq.com/openai',
        headers: {
          Authorization: `Bearer ${process.env.GROQ_API_KEY || ''}`,
        },
        isReasoningModel: () => false,
      }
    case 'grok':
      return {
        baseUrl: 'https://api.x.ai',
        headers: {
          Authorization: `Bearer ${process.env.XAI_API_KEY || ''}`,
        },
        isReasoningModel: () => false,
      }
    default:
      throw new Error(`Unsupported provider for OpenAI adapter: ${provider}`)
  }
}

/**
 * Convert Anthropic message format to OpenAI format.
 */
function anthropicMessageToOpenAI(msg: Record<string, unknown>): OpenAIMessage[] {
  const role = msg.role as string
  const content = msg.content

  if (role === 'system') {
    const text = typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .filter((b: Record<string, unknown>) => b.type === 'text')
            .map((b: Record<string, unknown>) => b.text)
            .join('\n')
        : ''
    return text ? [{ role: 'system', content: text }] : []
  }

  if (role === 'user') {
    if (typeof content === 'string') {
      return [{ role: 'user', content }]
    }
    if (Array.isArray(content)) {
      const parts: Array<{ type: string; text?: string; image_url?: { url: string; detail?: string } }> = []
      const toolResultMessages: OpenAIMessage[] = []

      for (const block of content as Array<Record<string, unknown>>) {
        if (block.type === 'tool_result') {
          toolResultMessages.push({
            role: 'tool',
            tool_call_id: block.tool_use_id as string,
            content: typeof block.content === 'string'
              ? block.content
              : Array.isArray(block.content)
                ? block.content.map((b: Record<string, unknown>) => b.text || '').join('')
                : String(block.content || ''),
          })
        } else if (block.type === 'text') {
          parts.push({ type: 'text', text: block.text as string })
        } else if (block.type === 'image') {
          const source = block.source as Record<string, string>
          parts.push({
            type: 'image_url',
            image_url: {
              url: `data:${source.media_type};base64,${source.data}`,
              detail: 'auto',
            },
          })
        }
      }

      const result: OpenAIMessage[] = [...toolResultMessages]
      if (parts.length > 0) {
        result.push({
          role: 'user',
          content: parts.length === 1 && parts[0]!.type === 'text'
            ? parts[0]!.text!
            : parts,
        })
      }
      return result
    }
    return [{ role: 'user', content: '' }]
  }

  if (role === 'assistant') {
    if (typeof content === 'string') {
      return [{ role: 'assistant', content }]
    }
    if (Array.isArray(content)) {
      const textParts: string[] = []
      const toolCalls: Array<{ id: string; type: string; function: { name: string; arguments: string } }> = []

      for (const block of content as Array<Record<string, unknown>>) {
        if (block.type === 'text') {
          textParts.push(block.text as string)
        } else if (block.type === 'thinking') {
          textParts.push(block.thinking as string)
        } else if (block.type === 'tool_use') {
          toolCalls.push({
            id: block.id as string,
            type: 'function',
            function: {
              name: block.name as string,
              arguments: JSON.stringify(block.input || {}),
            },
          })
        }
      }

      const result: OpenAIMessage = { role: 'assistant' }
      if (textParts.length > 0) {
        result.content = textParts.join('\n')
      }
      if (toolCalls.length > 0) {
        result.tool_calls = toolCalls
      }
      return [result]
    }
    return [{ role: 'assistant', content: '' }]
  }

  return []
}

/**
 * Convert Anthropic tool schema to OpenAI tool format.
 */
function anthropicToolToOpenAI(tool: Record<string, unknown>): OpenAITool {
  return {
    type: 'function',
    function: {
      name: tool.name as string,
      description: (tool.description as string) || '',
      parameters: (tool.input_schema as Record<string, unknown>) || { type: 'object', properties: {} },
    },
  }
}

/**
 * Create an OpenAI-compatible SSE event from a text delta.
 */
function createSSEEvent(
  type: string,
  data: Record<string, unknown>,
): string {
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`
}

/**
 * Create a fetch adapter that translates Anthropic API calls to OpenAI-compatible format.
 */
export function createOpenAICompatibleFetchAdapter(
  provider: APIProvider,
  innerFetch: typeof fetch = globalThis.fetch,
): ClientOptions['fetch'] {
  const config = getProviderConfig(provider)

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    // Parse the request
    const url = input instanceof Request ? input.url : String(input)
    const isMessagesEndpoint = url.includes('/messages')

    if (!isMessagesEndpoint) {
      // Pass through non-messages requests unchanged
      return innerFetch(input, init)
    }

    // Parse the Anthropic request body
    const body = init?.body
    if (!body || typeof body !== 'string') {
      return innerFetch(input, init)
    }

    let anthropicBody: Record<string, unknown>
    try {
      anthropicBody = JSON.parse(body)
    } catch {
      return innerFetch(input, init)
    }

    // Convert messages
    const messages = (anthropicBody.messages || []) as Array<Record<string, unknown>>
    const openaiMessages: OpenAIMessage[] = []

    // Handle system prompt
    let systemPrompt: string | undefined
    if (anthropicBody.system) {
      if (typeof anthropicBody.system === 'string') {
        systemPrompt = anthropicBody.system
      } else if (Array.isArray(anthropicBody.system)) {
        systemPrompt = (anthropicBody.system as Array<Record<string, string>>)
          .map(block => block.text || '')
          .join('\n')
      }
    }

    if (systemPrompt) {
      openaiMessages.push({ role: 'system', content: systemPrompt })
    }

    for (const msg of messages) {
      openaiMessages.push(...anthropicMessageToOpenAI(msg))
    }

    // Convert tools
    const tools = (anthropicBody.tools || []) as Array<Record<string, unknown>>
    const openaiTools = tools.length > 0 ? tools.map(anthropicToolToOpenAI) : undefined

    // Build OpenAI request body
    const openaiBody: Record<string, unknown> = {
      model: anthropicBody.model,
      messages: openaiMessages,
      stream: true,
    }

    // Handle max_tokens (reasoning models use max_completion_tokens)
    if (anthropicBody.max_tokens) {
      if (config.isReasoningModel(String(anthropicBody.model))) {
        openaiBody.max_completion_tokens = anthropicBody.max_tokens
      } else {
        openaiBody.max_tokens = anthropicBody.max_tokens
      }
    }

    // Handle temperature (reasoning models don't support it)
    if (anthropicBody.temperature !== undefined && !config.isReasoningModel(String(anthropicBody.model))) {
      openaiBody.temperature = anthropicBody.temperature
    }

    // Handle tools
    if (openaiTools && openaiTools.length > 0) {
      openaiBody.tools = openaiTools
    }

    // Make the OpenAI-compatible request
    const response = await innerFetch(`${config.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...config.headers,
      },
      body: JSON.stringify(openaiBody),
      signal: init?.signal,
    })

    if (!response.ok) {
      // Return error in Anthropic format
      const errorText = await response.text().catch(() => 'Unknown error')
      return new Response(
        `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'api_error', message: errorText } })}\n\n`,
        {
          status: response.status,
          headers: {
            'Content-Type': 'text/event-stream',
            'Request-Id': `ollama-${Date.now()}`,
          },
        },
      )
    }

    // If not streaming, convert non-streaming response
    if (!anthropicBody.stream) {
      const data = await response.json()
      const choice = data.choices?.[0]
      const message = choice?.message || {}
      const content: Array<Record<string, unknown>> = []

      if (message.content) {
        content.push({ type: 'text', text: message.content })
      }

      if (message.tool_calls) {
        for (const tc of message.tool_calls) {
          let input: Record<string, unknown> = {}
          try {
            input = JSON.parse(tc.function.arguments)
          } catch {
            input = { _raw: tc.function.arguments }
          }
          content.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.function.name,
            input,
          })
        }
      }

      return new Response(JSON.stringify({
        id: `msg_${Date.now()}`,
        type: 'message',
        role: 'assistant',
        content,
        model: anthropicBody.model,
        stop_reason: choice?.finish_reason === 'stop' ? 'end_turn' : choice?.finish_reason,
        usage: data.usage || { input_tokens: 0, output_tokens: 0 },
      }), {
        headers: {
          'Content-Type': 'application/json',
          'Request-Id': `ollama-${Date.now()}`,
        },
      })
    }

    // Stream: translate OpenAI SSE to Anthropic SSE
    if (!response.body) {
      return new Response('', { status: 500 })
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let requestId = `ollama-${Date.now()}`

    const stream = new ReadableStream({
      async start(controller) {
        // Emit message_start
        controller.enqueue(
          new TextEncoder().encode(
            createSSEEvent('message_start', {
              type: 'message_start',
              message: {
                id: requestId,
                type: 'message',
                role: 'assistant',
                content: [],
                model: anthropicBody.model,
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 0, output_tokens: 0 },
              },
            }),
          ),
        )

        let contentBlockIndex = 0
        let hasContent = false
        let toolCallAccumulator: Array<{ id: string; name: string; arguments: string }> = []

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
                // Emit content_block_stop and message_stop
                if (hasContent) {
                  controller.enqueue(
                    new TextEncoder().encode(
                      createSSEEvent('content_block_stop', {
                        type: 'content_block_stop',
                        index: contentBlockIndex,
                      }),
                    ),
                  )
                }
                controller.enqueue(
                  new TextEncoder().encode(
                    createSSEEvent('message_stop', {
                      type: 'message_stop',
                    }),
                  ),
                )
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
                // Handle tool calls
                if (delta.tool_calls) {
                  const toolCalls = delta.tool_calls as Array<Record<string, unknown>>
                  for (const tc of toolCalls) {
                    const index = (tc.index as number) ?? 0
                    const fn = tc.function as Record<string, string> | undefined

                    if (fn?.name) {
                      // New tool call
                      const toolCallId = (tc.id as string) || `tool_${index}`
                      toolCallAccumulator.push({
                        id: toolCallId,
                        name: fn.name,
                        arguments: fn.arguments || '',
                      })

                      if (!hasContent && toolCallAccumulator.length === 1) {
                        hasContent = true
                        controller.enqueue(
                          new TextEncoder().encode(
                            createSSEEvent('content_block_start', {
                              type: 'content_block_start',
                              index: contentBlockIndex,
                              content_block: {
                                type: 'tool_use',
                                id: toolCallId,
                                name: fn.name,
                                input: {},
                              },
                            }),
                          ),
                        )
                      }

                      if (fn.arguments) {
                        controller.enqueue(
                          new TextEncoder().encode(
                            createSSEEvent('content_block_delta', {
                              type: 'content_block_delta',
                              index: contentBlockIndex,
                              delta: {
                                type: 'input_json_alpha',
                                partial_json: fn.arguments,
                              },
                            }),
                          ),
                        )
                      }
                    } else if (fn?.arguments !== undefined) {
                      // Continuing tool call arguments
                      if (toolCallAccumulator.length > 0) {
                        const lastTc = toolCallAccumulator[toolCallAccumulator.length - 1]
                        if (lastTc) {
                          lastTc.arguments += fn.arguments
                        }
                        controller.enqueue(
                          new TextEncoder().encode(
                            createSSEEvent('content_block_delta', {
                              type: 'content_block_delta',
                              index: contentBlockIndex,
                              delta: {
                                type: 'input_json_alpha',
                                partial_json: fn.arguments,
                              },
                            }),
                          ),
                        )
                      }
                    }
                  }
                }

                // Handle text content
                if (delta.content && typeof delta.content === 'string') {
                  if (!hasContent) {
                    hasContent = true
                    controller.enqueue(
                      new TextEncoder().encode(
                        createSSEEvent('content_block_start', {
                          type: 'content_block_start',
                          index: contentBlockIndex,
                          content_block: {
                            type: 'text',
                            text: '',
                          },
                        }),
                      ),
                    )
                  }

                  controller.enqueue(
                    new TextEncoder().encode(
                      createSSEEvent('content_block_delta', {
                        type: 'content_block_delta',
                        index: contentBlockIndex,
                        delta: {
                          type: 'text_delta',
                          text: delta.content,
                        },
                      }),
                    ),
                  )
                }
              }

              if (finishReason) {
                if (hasContent) {
                  controller.enqueue(
                    new TextEncoder().encode(
                      createSSEEvent('content_block_stop', {
                        type: 'content_block_stop',
                        index: contentBlockIndex,
                      }),
                    ),
                  )
                }

                // Emit usage if available
                const usage = parsed.usage as Record<string, number> | undefined
                if (usage) {
                  controller.enqueue(
                    new TextEncoder().encode(
                      createSSEEvent('message_delta', {
                        type: 'message_delta',
                        delta: {
                          stop_reason: finishReason === 'stop' ? 'end_turn' : finishReason,
                          stop_sequence: null,
                        },
                        usage: {
                          input_tokens: usage.prompt_tokens ?? 0,
                          output_tokens: (usage.completion_tokens ?? 0) + (usage.reasoning_tokens ?? 0),
                        },
                      }),
                    ),
                  )
                } else {
                  controller.enqueue(
                    new TextEncoder().encode(
                      createSSEEvent('message_delta', {
                        type: 'message_delta',
                        delta: {
                          stop_reason: finishReason === 'stop' ? 'end_turn' : finishReason,
                          stop_sequence: null,
                        },
                      }),
                    ),
                  )
                }

                controller.enqueue(
                  new TextEncoder().encode(
                    createSSEEvent('message_stop', {
                      type: 'message_stop',
                    }),
                  ),
                )
              }
            }
          }
        } finally {
          reader.releaseLock()
          controller.close()
        }
      },
    })

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Request-Id': requestId,
        'X-Request-Id': requestId,
      },
    })
  }
}
