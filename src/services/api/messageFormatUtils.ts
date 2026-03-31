/**
 * Utilities for translating between Anthropic and OpenAI message formats.
 *
 * Anthropic format:
 *   { role: 'user' | 'assistant', content: string | ContentBlock[] }
 *
 * OpenAI format:
 *   { role: 'user' | 'assistant' | 'system' | 'tool', content: string | Part[] }
 */

import type {
  NormalizedContentBlock,
  NormalizedMessage,
} from './LLMProvider.js'

// ─── Anthropic → OpenAI ───────────────────────────────────────────────────────

export type OpenAIMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content?: string | OpenAIContentPart[]
  tool_calls?: OpenAIToolCall[]
  tool_call_id?: string
  name?: string
}

export type OpenAIContentPart =
  | { type: 'text'; text: string }
  | {
      type: 'image_url'
      image_url: { url: string; detail?: 'auto' | 'low' | 'high' }
    }

export type OpenAIToolCall = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export type OpenAITool = {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

/**
 * Convert a single normalized content block to OpenAI content parts.
 */
export function contentBlockToOpenAIParts(
  block: NormalizedContentBlock,
): OpenAIContentPart[] {
  switch (block.type) {
    case 'text':
      return [{ type: 'text', text: block.text }]
    case 'image':
      return [
        {
          type: 'image_url',
          image_url: {
            url: `data:${block.source.media_type};base64,${block.source.data}`,
            detail: 'auto',
          },
        },
      ]
    case 'tool_use':
      // Tool use blocks become tool_calls on assistant messages, not content parts
      return []
    case 'tool_result':
      return [{ type: 'text', text: block.content }]
    case 'thinking':
      return [{ type: 'text', text: block.thinking }]
    default:
      return []
  }
}

/**
 * Convert normalized messages to OpenAI message format.
 */
export function normalizedMessagesToOpenAI(
  messages: NormalizedMessage[],
): OpenAIMessage[] {
  const result: OpenAIMessage[] = []

  for (const msg of messages) {
    if (msg.role === 'system') {
      // System messages: flatten content to string
      const text = msg.content
        .filter((b): b is Extract<NormalizedContentBlock, { type: 'text' }> => b.type === 'text')
        .map(b => b.text)
        .join('\n')
      if (text) {
        result.push({ role: 'system', content: text })
      }
      continue
    }

    if (msg.role === 'user') {
      const parts: OpenAIContentPart[] = []
      const textParts: string[] = []

      for (const block of msg.content) {
        if (block.type === 'tool_result') {
          // Tool results become separate messages with role='tool'
          result.push({
            role: 'tool',
            tool_call_id: block.tool_use_id,
            content: block.content,
          })
        } else {
          const openaiParts = contentBlockToOpenAIParts(block)
          if (openaiParts.length > 0) {
            if (openaiParts[0]!.type === 'text') {
              textParts.push(openaiParts[0]!.text)
            } else {
              parts.push(...openaiParts)
            }
          }
        }
      }

      if (textParts.length > 0) {
        parts.unshift({ type: 'text', text: textParts.join('\n') })
      }

      if (parts.length > 0) {
        result.push({
          role: 'user',
          content: parts.length === 1 && parts[0]!.type === 'text'
            ? parts[0]!.text
            : parts,
        })
      }
      continue
    }

    if (msg.role === 'assistant') {
      const textParts: string[] = []
      const toolCalls: OpenAIToolCall[] = []

      for (const block of msg.content) {
        if (block.type === 'text') {
          textParts.push(block.text)
        } else if (block.type === 'thinking') {
          textParts.push(block.thinking)
        } else if (block.type === 'tool_use') {
          toolCalls.push({
            id: block.id,
            type: 'function',
            function: {
              name: block.name,
              arguments: JSON.stringify(block.input),
            },
          })
        }
      }

      const assistantMsg: OpenAIMessage = { role: 'assistant' }

      if (textParts.length > 0) {
        assistantMsg.content = textParts.join('\n')
      }

      if (toolCalls.length > 0) {
        assistantMsg.tool_calls = toolCalls
      }

      if (assistantMsg.content || assistantMsg.tool_calls) {
        result.push(assistantMsg)
      }
      continue
    }
  }

  return result
}

// ─── OpenAI → Normalized (for response parsing) ──────────────────────────────

/**
 * Convert an OpenAI tool call to a normalized tool_use content block.
 */
export function openAIToolCallToToolUse(
  toolCall: OpenAIToolCall,
): NormalizedContentBlock {
  let input: Record<string, unknown> = {}
  try {
    input = JSON.parse(toolCall.function.arguments)
  } catch {
    input = { _raw: toolCall.function.arguments }
  }

  return {
    type: 'tool_use',
    id: toolCall.id,
    name: toolCall.function.name,
    input,
  }
}

/**
 * Convert OpenAI tool schema to normalized tool format.
 */
export function openAIToolToNormalized(
  tool: OpenAITool,
): NormalizedTool {
  return {
    name: tool.function.name,
    description: tool.function.description,
    input_schema: tool.function.parameters,
  }
}

/**
 * Convert normalized tool to OpenAI tool format.
 */
export function normalizedToolToOpenAI(
  tool: NormalizedTool,
): OpenAITool {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.input_schema,
    },
  }
}
