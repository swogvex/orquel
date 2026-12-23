# connect providers

There are three ways to connect a model: an API key, your own plan, or a model on your PC. You can mix them.

## With an API key
Create a key on the provider's site and paste it in **settings › providers › connect**. You pay the provider for what you use.

| Provider | Good to know |
|---|---|
| Anthropic, OpenAI | prepaid: a new key needs credit before it can chat |
| Google Gemini | has free models |
| OpenRouter | Claude, GPT, Gemini and more with one key · has free models |
| Alibaba Qwen | choose the region of your key |
| xAI, DeepSeek, Mistral, Perplexity, Moonshot Kimi | a key from each one |

A paid ChatGPT or Claude plan does not include API credit. They are billed apart.

## With your own plan
Orquel can run the provider's official command-line app, so your plan does the work instead of API credit. Install it once, sign in once, and restart Orquel. It then offers your plan.

| Plan | Install | Sign in |
|---|---|---|
| Claude | `irm https://claude.ai/install.ps1 \| iex` | `claude auth login` |
| ChatGPT (Codex) | `winget install OpenAI.Codex` | `codex login` |
| GitHub Copilot | `winget install GitHub.Copilot` | `copilot login` |
| Google (Antigravity) | `winget install Google.AntigravityCLI` | `agy` |
| Kimi | `irm https://code.kimi.ai/kimi-code/install.ps1 \| iex` | `kimi login` |

Orquel never sees your password. The app's own tools stay off: the model works through Orquel's tools, with the same permissions and log as the rest. Kimi can only chat for now. Each plan answers one chat at a time.

## On your PC
- **Ollama** is found on its own while it runs.
- **LM Studio:** start its local server, then connect it.
- **Any server that speaks the OpenAI format:** paste its address. The key is optional.

## When a key stops working
A notice at the top offers **paste a new key** and says how many tasks it affects. You do not need to disconnect the account.
