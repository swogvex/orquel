<p align="center">
  <img src="assets/readme/banner.svg" alt="orquel_ — every model, one desk" width="100%">
</p>

<p align="center">
  <b>Claude, GPT, Gemini, DeepSeek and your local models working side by side on your PC.</b><br>
  You delegate. They run in parallel. Nothing touches your files without your yes.
</p>

<p align="center">
  <img alt="status" src="https://img.shields.io/badge/status-in%20development-5eead4?style=flat-square&labelColor=131416">
  <img alt="platform" src="https://img.shields.io/badge/windows-10%20%7C%2011-e8e6e1?style=flat-square&labelColor=131416">
  <img alt="license" src="https://img.shields.io/badge/license-PolyForm%20Strict%201.0.0-8d8f94?style=flat-square&labelColor=131416">
  <img alt="ci" src="https://img.shields.io/github/actions/workflow/status/swogvex/orquel/ci.yml?event=pull_request&style=flat-square&labelColor=131416&label=ci">
  <img alt="telemetry" src="https://img.shields.io/badge/telemetry-none-5eead4?style=flat-square&labelColor=131416">
  <img alt="languages" src="https://img.shields.io/badge/ui-english%20%7C%20espa%C3%B1ol-e8e6e1?style=flat-square&labelColor=131416">
</p>

<p align="center">
  <a href="#-install">install</a> ·
  <a href="CHANGELOG.md">changelog</a> ·
  <a href="SECURITY.md">security</a> ·
  <a href="PRIVACY.md">privacy</a> ·
  <a href="README.es.md">español</a>
</p>

---

## ── contents

| start | use | trust |
|---|---|---|
| [what it is](#-what-it-is) | [shortcuts](#-shortcuts) | [security & privacy](#-security--privacy) |
| [demo](#-demo) | [how it works](#-how-it-works) | [faq](#-faq) |
| [features](#-features) | [roadmap](#-roadmap) | [support](#-support) |
| [install](#-install) | [tech stack](#-tech-stack) | [license](#-license) |

## ── what it is

Orquel is a desktop workspace for people who already use more than one AI model.

- **Every model in its own panel.** Up to four side by side, each with its own queue, so a rate limit
  at one provider never stalls the others.
- **One request, several models.** A coordinator turns your request into a plan of small tasks; you
  approve it, the tasks run in parallel and wait for each other where they must.
- **One permission manager for all of them.** What any model may read, write or run on your PC is
  decided in one place, and the sensitive things always ask you first.
- **Yours, on your disk.** Conversations, logs and settings live in an encrypted database on your PC.
  There is no Orquel account and no Orquel server.

You bring your own access: an API key from each provider, or the official CLI of a plan you already
pay for. Orquel adds no markup.

> **Not** a chat website, a model reseller, or a cloud service. It never signs in for you and never
> reads another app's sessions, tokens or cookies.

## ── demo

<p align="center">
  <img src="assets/readme/demo.svg" alt="Illustration: in orquel, Claude reads and edits files of a task, asks before creating a test file, you allow it once, the tests pass, and GPT, which waited for Claude, reviews the change." width="100%">
</p>

<p align="center"><sub>an illustration of the real flow · a recording from a release build replaces it at launch</sub></p>

## ── features

Everything here works in the development build.

| | feature | what you get |
|:-:|---|---|
| `✓` | **parallel panels** | up to 4 panels, tabs, detachable windows, focus mode, session restore |
| `✓` | **compare** | one prompt to several models side by side, with a blind mode to pick the best answer |
| `✓` | **coordinator & tasks** | a plan of subtasks you approve, dependencies, retries, recipes to run again, pause all |
| `✓` | **per-provider queues** | each provider has its own queue and back-off; one limit never blocks the rest |
| `✓` | **honest capabilities** | each model shows what it really supports; unknown stays unknown |
| `✓` | **search & import** | full-text search over every conversation; import your ChatGPT and Claude exports |
| `✓` | **local & encrypted** | encrypted database, automatic backups, restore, recycle bin for conversations |
| `✓` | **permission manager** | one set of rules for every model: free, ask or blocked, per project and provider |
| `✓` | **approvals inbox** | every sensitive action waits for your answer, with the diff or the command in front of you |
| `✓` | **undo agent changes** | a copy before an agent changes a file; one click puts everything back |
| `✓` | **activity log** | who did what, when, on which file, under which rule · export to CSV or JSON |
| `✓` | **integrated browser** | isolated profiles; watch the agent act; forms and downloads ask first |
| `✓` | **skills & mcp** | SKILL.md skills and MCP tools shared by every model that supports tools |
| `✓` | **spend & caps** | local spend per key, monthly caps and the limits each provider reports |

<details>
<summary><b>providers</b></summary>

| how you connect | providers |
|---|---|
| **API key** | Anthropic · OpenAI · Google Gemini · xAI · DeepSeek · Mistral · Perplexity · Qwen · Moonshot (Kimi) · OpenRouter |
| **your own plan**, through the provider's official CLI | Claude Code · Codex (ChatGPT) · GitHub Copilot · Antigravity (Google AI) · Kimi Code |
| **local**, works offline | Ollama · LM Studio · any OpenAI-compatible server by URL |

With a plan, Orquel runs the CLI you installed and signed in to, so your plan does the work instead of
API credit. The CLI's own tools stay switched off: it works with your files, commands and web pages
through Orquel's, under the same permissions, approvals and log as every other model (Kimi Code only
chats for now).
</details>

## ── how it works

<p align="center"><img src="assets/readme/how-it-works.svg" alt="Claude, GPT-5, Gemini, DeepSeek and Ollama send requests to orquel, which queues them per provider, coordinates, checks permissions and logs every action before it reaches your files, browser, terminal, you and the activity log" width="100%"></p>

<p align="center"><img src="assets/readme/task-flow.svg" alt="Example: you ask orquel to refactor auth and review it. Orquel proposes a plan, you approve it, Claude does the refactor and asks before creating a file, GPT-5 reviews it, and you get a summary, diffs and the spend" width="100%"></p>

## ── install

The first beta for Windows 10 and 11 is on the [releases page](https://github.com/swogvex/orquel/releases).
The installer needs no admin rights and the app updates itself: [how to install](INSTALL.md).

You can also build it yourself to evaluate it:

```powershell
# needs Node.js 22.12 or newer and pnpm (corepack enable)
git clone https://github.com/swogvex/orquel.git
cd orquel
pnpm install
pnpm dev
```

Then, inside the app:

1. Connect one provider: paste an API key, sign in to a provider's CLI, or point it at Ollama.
2. Open a conversation with <kbd>Ctrl</kbd> <kbd>T</kbd> and pick a model with <kbd>Ctrl</kbd> <kbd>K</kbd>.
3. Add a project folder when you want agents to work with files. They can only touch files inside it.

## ── shortcuts

| keys | action | | keys | action |
|---|---|---|---|---|
| <kbd>Ctrl</kbd> <kbd>T</kbd> | new tab | | <kbd>Ctrl</kbd> <kbd>K</kbd> | pick a model |
| <kbd>Ctrl</kbd> <kbd>W</kbd> | close tab | | <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>F</kbd> | search conversations |
| <kbd>Ctrl</kbd> <kbd>Tab</kbd> | next tab | | <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>P</kbd> | pause every task |
| <kbd>Ctrl</kbd> <kbd>\\</kbd> | add a panel | | <kbd>Ctrl</kbd> <kbd>.</kbd> | focus mode |
| <kbd>Ctrl</kbd> <kbd>1</kbd>–<kbd>4</kbd> | go to panel | | <kbd>Ctrl</kbd> <kbd>,</kbd> | settings |

## ── roadmap

<p align="center"><img src="assets/readme/roadmap.svg" alt="Roadmap: foundation, models, agents and extend are done; ship is in progress, starting with the beta" width="100%"></p>

- [x] specification and design
- [x] foundation · models · workspace · task engine
- [x] permissions & undo · browser · skills & mcp · accounts & spend
- [x] beta (Windows)
- [ ] public launch
- [ ] 1.x — desktop control, scheduled tasks, global launcher
- [ ] later — sync between PCs, macOS

## ── tech stack

<p>
  <img alt="Electron" src="https://img.shields.io/badge/electron-131416?style=flat-square&logo=electron&logoColor=e8e6e1">
  <img alt="TypeScript" src="https://img.shields.io/badge/typescript-131416?style=flat-square&logo=typescript&logoColor=e8e6e1">
  <img alt="React" src="https://img.shields.io/badge/react-131416?style=flat-square&logo=react&logoColor=e8e6e1">
  <img alt="SQLite" src="https://img.shields.io/badge/sqlite-131416?style=flat-square&logo=sqlite&logoColor=e8e6e1">
  <img alt="pnpm" src="https://img.shields.io/badge/pnpm-131416?style=flat-square&logo=pnpm&logoColor=e8e6e1">
  <img alt="Vitest" src="https://img.shields.io/badge/vitest-131416?style=flat-square&logo=vitest&logoColor=e8e6e1">
  <img alt="Playwright" src="https://img.shields.io/badge/playwright-131416?style=flat-square&logo=playwright&logoColor=e8e6e1">
</p>

```text
orquel/
├─ apps/desktop            electron app: main · preload · renderer · core process
├─ apps/web                website: home · docs · changelog (en · es)
├─ packages/core           providers · queues · tasks · permissions · storage
├─ packages/ipc-contract   validated bridge between the ui and the core
├─ packages/ui             what the app and the website share: Obi · markdown
├─ packages/tokens         design tokens
└─ packages/i18n           en (source) · es
```

The UI never touches the disk, the network or your keys: it asks the core process through a small,
validated set of commands, and the core does the work.

<details>
<summary><b>scripts</b></summary>

Source is visible for transparency and security review. Building it for your own evaluation is fine;
using, redistributing or selling builds needs a licence (see [license](#-license)).

```powershell
pnpm dev        # run the app
pnpm check      # lint · types · tests · audit · legacy scan (same as CI)
pnpm build      # compile the app
pnpm package    # make the Windows installer (unsigned)
```
</details>

## ── security & privacy

| | |
|---|---|
| **keys** | sealed with Windows DPAPI for your Windows user · never in plain text, logs or backups |
| **data** | encrypted database on your disk · no Orquel account · no telemetry |
| **network** | the providers, MCP servers and pages you use · GitHub for updates (can be switched off) · [full list](PRIVACY.md) |
| **agents** | one permission manager · approvals · recycle bin · undo |
| **web content** | text from pages, files and tools is treated as untrusted and can never widen rights |
| **updates** | signed by Orquel and verified before they install |

Found a vulnerability? Please read [SECURITY.md](SECURITY.md) and do not open a public issue.
Accessibility: [ACCESSIBILITY.md](ACCESSIBILITY.md) · privacy: [PRIVACY.md](PRIVACY.md).

## ── faq

<details><summary><b>do i need a claude, chatgpt or gemini subscription?</b></summary>

No. You can use an API key from each provider and pay per use, use a free local model with Ollama or
LM Studio, or, if you already pay for a plan, use it through that provider's official CLI.
</details>

<details><summary><b>does orquel see my conversations or keys?</b></summary>

No. There is no Orquel server. Your conversations and keys stay on your PC, and requests go straight
from your PC to the provider you chose.
</details>

<details><summary><b>can agents delete my files?</b></summary>

Only inside a project folder you added, only after you approve, and only into the Windows recycle bin.
Permanent deletion is something only you can do.
</details>

<details><summary><b>does it work offline?</b></summary>

Yes, with local models (Ollama, LM Studio or any OpenAI-compatible server on your PC). Cloud models
need the internet, as they always do.
</details>

<details><summary><b>how much will it cost?</b></summary>

Nothing during the beta. At launch, a one-time licence with no subscription: $49, going up to $99 when
the launch period ends. One chat with any model stays free. The models themselves are paid to each
provider, as you do today.
</details>

<details><summary><b>mac version?</b></summary>

The code is built to port. It comes after the Windows release.
</details>

## ── support

If Orquel is useful to you, you can support its development:
[GitHub Sponsors](https://github.com/sponsors/swogvex) · [Ko-fi](https://ko-fi.com/swogvex).
Questions and bugs: [SUPPORT.md](SUPPORT.md).

## ── license

Orquel is **source-available** under the [PolyForm Strict License 1.0.0](LICENSE.md): you may read the
code and use it for the non-commercial purposes that licence permits; you may not distribute it,
modify it for distribution or sell it. Official builds will be sold with a one-time licence.
Third-party components: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<p align="center"><sub>made in spain · <code>orquel_</code> · © 2026 swogvex</sub></p>
