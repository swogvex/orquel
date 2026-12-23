# conectar proveedores

Hay tres formas de conectar un modelo: una clave de API, tu propio plan o un modelo en tu PC. Puedes combinarlas.

## Con una clave de API
Crea una clave en la web del proveedor y pégala en **ajustes › proveedores › conectar**. Pagas al proveedor por lo que uses.

| Proveedor | Conviene saber |
|---|---|
| Anthropic, OpenAI | prepago: una clave nueva necesita saldo para conversar |
| Google Gemini | tiene modelos gratis |
| OpenRouter | Claude, GPT, Gemini y más con una clave · tiene modelos gratis |
| Alibaba Qwen | elige la región de tu clave |
| xAI, DeepSeek, Mistral, Perplexity, Moonshot Kimi | una clave de cada uno |

Un plan de pago de ChatGPT o Claude no incluye saldo de API. Se cobran aparte.

## Con tu propio plan
Orquel puede ejecutar la app oficial de línea de comandos del proveedor, y así trabaja tu plan en lugar del saldo de API. Instálala una vez, inicia sesión una vez y reinicia Orquel. Entonces te ofrecerá tu plan.

| Plan | Instalar | Iniciar sesión |
|---|---|---|
| Claude | `irm https://claude.ai/install.ps1 \| iex` | `claude auth login` |
| ChatGPT (Codex) | `winget install OpenAI.Codex` | `codex login` |
| GitHub Copilot | `winget install GitHub.Copilot` | `copilot login` |
| Google (Antigravity) | `winget install Google.AntigravityCLI` | `agy` |
| Kimi | `irm https://code.kimi.ai/kimi-code/install.ps1 \| iex` | `kimi login` |

Orquel nunca ve tu contraseña. Las herramientas propias de esa app quedan apagadas: el modelo trabaja con las de Orquel, con los mismos permisos y registro que el resto. Kimi, de momento, solo conversa. Cada plan responde a un chat cada vez.

## En tu PC
- **Ollama** se detecta solo mientras está en marcha.
- **LM Studio:** arranca su servidor local y conéctalo.
- **Cualquier servidor compatible con el formato de OpenAI:** pega su dirección. La clave es opcional.

## Cuando una clave deja de funcionar
Un aviso arriba te ofrece **pegar clave nueva** y dice a cuántas tareas afecta. No hace falta desconectar la cuenta.
