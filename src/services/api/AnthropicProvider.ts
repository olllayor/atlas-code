/**
 * Anthropic provider implementation.
 * Wraps the existing Anthropic SDK client and streaming logic behind the LLMProvider interface.
 */

import Anthropic from '@anthropic-ai/sdk'
import type {
  BetaRawMessageStreamEvent,
  BetaMessageStreamParams,
  BetaToolUnion,
} from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { Stream } from '@anthropic-ai/sdk/streaming.mjs'
import { getAnthropicClient } from './client.js'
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
} from './messageFormatUtils.js'

export class AnthropicProvider implements LLMProvider {
  readonly id = 'anthropic'
  readonly name = 'Anthropic'
  readonly info: ProviderInfo = {
    name: 'Anthropic',
    baseUrl: process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
    supportsStreaming: true,
  }

  private readonly supportedFeatures: Set<ProviderFeature> = new Set([
    'prompt_caching',
    'thinking',
    'adaptive_thinking',
    'structured_outputs',
    'tool_choice',
    'effort_levels',
    'fast_mode',
    'context_management',
    'interleaved_thinking',
    'cache_editing',
  ])

  supportsFeature(feature: ProviderFeature): boolean {
    return this.supportedFeatures.has(feature)
  }

  async *chatStream(params: ChatParams): AsyncGenerator<ChatEvent, void, unknown> {
    const client = await getAnthropicClient({
      maxRetries: 0,
      model: params.model,
    })

    const openaiMessages = normalizedMessagesToOpenAI(params.messages)

    // Convert back to Anthropic format for the SDK
    const anthropicMessages = openaiMessages.map(msg => {
      if (msg.role === 'system') {
        return null // System handled separately
      }
      if (msg.role === 'tool') {
        return {
          role: 'user' as const,
          content: [
            {
              type: 'tool_result' as const,
              tool_use_id: msg.tool_call_id!,
              content: msg.content as string,
            },
          ],
        }
      }
      if (msg.role === 'assistant' && msg.tool_calls) {
        const content: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }> = []
        if (msg.content && typeof msg.content === 'string') {
          content.push({ type: 'text', text: msg.content })
        }
        for (const tc of msg.tool_calls) {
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
        return {
          role: 'assistant' as const,
          content,
        }
      }
      return {
        role: msg.role as 'user' | 'assistant',
        content: typeof msg.content === 'string'
          ? msg.content
          : msg.content?.map(part => {
              if (part.type === 'image_url') {
                const url = part.image_url.url
                const match = url.match(/^data:([^;]+);base64,(.+)$/)
                if (match) {
                  return {
                    type: 'image' as const,
                    source: {
                      type: 'base64' as const,
                      media_type: match[1]!,
                      data: match[2]!,
                    },
                  }
                }
                return { type: 'text' as const, text: url }
              }
              return { type: 'text' as const, text: part.text }
            }) || [{ type: 'text' as const, text: '' }],
      }
    }).filter(Boolean)

    const tools: BetaToolUnion[] | undefined = params.tools?.map(t => ({
      name: t.name,
      description: t.description,
      input_schema: t.input_schema,
    }))

    const streamParams: BetaMessageStreamParams = {
      model: params.model,
      messages: anthropicMessages as Parameters<typeof client.beta.messages.create>[0]['messages'],
      max_tokens: params.max_tokens || 8192,
      stream: true,
      ...(params.system && { system: params.system }),
      ...(tools && tools.length > 0 && { tools }),
      ...(params.temperature !== undefined && { temperature: params.temperature }),
      ...(params.top_p !== undefined && { top_p: params.top_p }),
    }

    let stream: Stream<BetaRawMessageStreamEvent>
    try {
      stream = await client.beta.messages.create(streamParams)
    } catch (error) {
      yield {
        type: 'error',
        error: {
          message: error instanceof Error ? error.message : String(error),
          type: 'api_error',
        },
      }
      return
    }

    try {
      for await (const event of stream) {
        yield this.translateEvent(event)
      }
    } finally {
      stream.controller.abort()
    }
  }

  private translateEvent(event: BetaRawMessageStreamEvent): ChatEvent {
    switch (event.type) {
      case 'message_start':
        return {
          type: 'message_start',
          usage_metadata: event.message?.usage,
        }
      case 'content_block_start':
        return {
          type: 'content_block_start',
          content_block: event.content_block
            ? {
                type: event.content_block.type === 'tool_use'
                  ? 'tool_use'
                  : event.content_block.type === 'thinking'
                    ? 'thinking'
                    : 'text',
                ...(event.content_block.type === 'tool_use'
                  ? {
                      id: event.content_block.id,
                      name: event.content_block.name,
                      input: event.content_block.input || {},
                    }
                  : event.content_block.type === 'thinking'
                    ? { thinking: event.content_block.thinking || '' }
                    : { text: event.content_block.text || '' }),
              }
            : undefined,
        }
      case 'content_block_delta':
        return {
          type: 'content_block_delta',
          delta: {
            type: event.delta?.type || 'text_delta',
            text: (event.delta as { text?: string })?.text,
            thinking: (event.delta as { thinking?: string })?.thinking,
            partial_json: (event.delta as { partial_json?: string })?.partial_json,
          },
          index: event.index ?? 0,
        }
      case 'content_block_stop':
        return {
          type: 'content_block_stop',
          index: event.index ?? 0,
        }
      case 'message_delta':
        return {
          type: 'message_delta',
          usage: event.usage
            ? {
                input_tokens: event.usage.input_tokens ?? 0,
                output_tokens: event.usage.output_tokens ?? 0,
              }
            : undefined,
        }
      case 'message_stop':
        return {
          type: 'message_stop',
        }
      default:
        return {
          type: 'content_block_delta',
          delta: { type: 'text_delta', text: '' },
          index: 0,
        }
    }
  }
}
