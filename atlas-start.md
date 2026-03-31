# Atlas Code — Getting Started

## What is Atlas Code?

Atlas Code is a powerful AI-powered CLI tool for software engineering tasks. It's a rebranded fork of Anthropic's Claude Code, rebuilt to support **multiple AI providers** out of the box — not just Anthropic's API.

## Before vs After

### Before (Original Claude Code)
- **Single provider**: Only worked with Anthropic's API (`api.anthropic.com`)
- **Auth**: Required Anthropic API key or claude.ai OAuth
- **CLI name**: `claude`
- **Config dir**: `~/.claude/`
- **Memory file**: `CLAUDE.md`
- **Env vars**: `CLAUDE_CODE_*`
- **Supported providers**: Anthropic first-party, Bedrock, Vertex, Foundry (all Anthropic-hosted)

### After (Atlas Code)
- **Multi-provider**: Works with Ollama, OpenAI, Groq, Grok (xAI), Gemini, **and** Anthropic
- **Auth**: Provider-specific API keys or env vars
- **CLI name**: `atlas`
- **Config dir**: `~/.atlas/`
- **Memory file**: `ATLAS.md`
- **Env vars**: `ATLAS_CODE_*`
- **Supported providers**: All of the above + any OpenAI-compatible endpoint

## Quick Start

### Using with Anthropic (default)

```bash
# Set your API key
export ATLAS_CODE_API_KEY=sk-ant-...

# Or use OAuth login
atlas login

# Start a session
atlas "Explain the codebase in this directory"
```

### Using with Ollama (local models)

```bash
# Make sure Ollama is running locally
ollama serve

# Pull a model
ollama pull llama3.1:70b

# Start Atlas with Ollama
ATLAS_CODE_USE_OLLAMA=1 atlas "Hello"

# Or specify a custom model
OLLAMA_MODEL=llama3.1:70b ATLAS_CODE_USE_OLLAMA=1 atlas "Write a Python script"

# Or use settings
atlas --set-provider ollama --set-ollama-model llama3.1:70b
```

### Using with OpenAI

```bash
export OPENAI_API_KEY=sk-proj-...
export ATLAS_CODE_USE_OPENAI=1

atlas "Explain this code"

# Use a specific model
OPENAI_MODEL=gpt-4o ATLAS_CODE_USE_OPENAI=1 atlas "Write tests"
```

### Using with Groq

```bash
export GROQ_API_KEY=gsk_...
export ATLAS_CODE_USE_GROQ=1

atlas "Hello"
```

### Using with Grok (xAI)

```bash
export XAI_API_KEY=xai-...
export ATLAS_CODE_USE_GROK=1

atlas "Hello"
```

### Using with Gemini

```bash
export GEMINI_API_KEY=...
export ATLAS_CODE_USE_GEMINI=1

atlas "Hello"
```

## Provider Priority

Atlas automatically detects which provider to use based on environment variables:

1. Explicit provider: `ATLAS_CODE_PROVIDER=ollama`
2. Ollama: `ATLAS_CODE_USE_OLLAMA=1` or `OLLAMA_BASE_URL` set
3. OpenAI: `ATLAS_CODE_USE_OPENAI=1` or `OPENAI_API_KEY` set
4. Groq: `ATLAS_CODE_USE_GROQ=1` or `GROQ_API_KEY` set
5. Grok: `ATLAS_CODE_USE_GROK=1` or `XAI_API_KEY` set
6. Gemini: `ATLAS_CODE_USE_GEMINI=1` or `GEMINI_API_KEY` set
7. Default: Anthropic

## Configuration

### Settings File (`~/.atlas/settings.json`)

```json
{
  "provider": "ollama",
  "ollamaModel": "llama3.1:70b",
  "ollamaBaseUrl": "http://localhost:11434",
  "openaiApiKey": "sk-...",
  "openaiModel": "gpt-4o",
  "groqApiKey": "gsk_...",
  "groqModel": "llama-3.3-70b-versatile",
  "grokApiKey": "xai-...",
  "grokModel": "grok-3",
  "geminiApiKey": "...",
  "geminiModel": "gemini-2.5-pro"
}
```

### Memory File (`ATLAS.md`)

Create an `ATLAS.md` file in your project root (like the old `CLAUDE.md`) to give Atlas persistent instructions:

```markdown
# ATLAS.md

Always write tests first.
Use TypeScript.
Never use eval().
```

## Key Differences from Original

| Feature | Original | Atlas Code |
|---|---|---|
| CLI binary | `claude` | `atlas` |
| Config directory | `~/.claude/` | `~/.atlas/` |
| Memory file | `CLAUDE.md` | `ATLAS.md` |
| Env var prefix | `CLAUDE_CODE_*` | `ATLAS_CODE_*` |
| Ollama support | No | Yes |
| OpenAI support | No | Yes |
| Groq support | No | Yes |
| Grok support | No | Yes |
| Gemini support | No | Yes |
| URLs | claude.ai, code.claude.com | Same (uses real services) |

## Architecture

Atlas Code uses a **fetch adapter pattern** to support multiple providers:

1. The existing Anthropic SDK client is used for all providers
2. A fetch adapter intercepts API calls and translates:
   - Anthropic message format → OpenAI-compatible format
   - OpenAI streaming response → Anthropic SSE format
3. This means zero changes to the core query loop — it works unchanged

### Supported Providers

| Provider | API Format | Auth | Default Models |
|---|---|---|---|
| Anthropic | Anthropic Messages | API key / OAuth | claude-sonnet-4-6 |
| Ollama | OpenAI-compatible | None (localhost) | llama3.1:70b |
| OpenAI | OpenAI Chat | API key | gpt-4o |
| Groq | OpenAI-compatible | API key | llama-3.3-70b-versatile |
| Grok (xAI) | OpenAI-compatible | API key | grok-3 |
| Gemini | OpenAI-compatible | API key | gemini-2.5-pro |

## Commands

All standard commands work the same way:

```bash
atlas                    # Interactive session
atlas "Write a test"     # One-shot query
atlas -p "Explain this"  # Print mode (non-interactive)
atlas --model llama3.1:70b  # Override model
atlas /help              # Show all commands
```

## Important Notes

- **URLs unchanged**: Atlas still uses claude.ai, code.claude.com, etc. for documentation and services — only the local branding changed
- **SDK packages unchanged**: Still uses `@anthropic-ai/sdk` internally (the fetch adapter handles translation)
- **Bedrock/Vertex/Foundry**: Still supported for Anthropic-hosted models
- **All tools work**: Bash, file editing, grep, web search, agents — everything works with any provider
