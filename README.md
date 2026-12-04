<p align="center">
  <img src="assets/readme/banner.svg" alt="orquel_ — every model, one desk" width="100%">
</p>

<p align="center">
  <b>Claude, GPT, Gemini, DeepSeek and your local models working side by side on your PC.</b><br>
  You delegate. They run in parallel. Nothing touches your files without your yes.
</p>

<p align="center">
  <img alt="status" src="https://img.shields.io/badge/status-private%20beta-5eead4?style=flat-square&labelColor=131416">
  <img alt="platform" src="https://img.shields.io/badge/windows-10%20%7C%2011-e8e6e1?style=flat-square&labelColor=131416">
  <img alt="license" src="https://img.shields.io/badge/license-PolyForm%20Strict%201.0.0-8d8f94?style=flat-square&labelColor=131416">
  <img alt="ci" src="https://img.shields.io/github/actions/workflow/status/swogvex/orquel/ci.yml?event=pull_request&style=flat-square&labelColor=131416&label=ci">
  <img alt="telemetry" src="https://img.shields.io/badge/telemetry-none-5eead4?style=flat-square&labelColor=131416">
  <img alt="languages" src="https://img.shields.io/badge/ui-english%20%7C%20espa%C3%B1ol-e8e6e1?style=flat-square&labelColor=131416">
</p>

<p align="center">
  <a href="https://orquel.dev">website</a> ·
  <a href="https://orquel.dev/docs/install">install guide</a> ·
  <a href="CHANGELOG.md">changelog</a> ·
  <a href="SECURITY.md">security</a> ·
  <a href="README.es.md">español</a>
</p>

---

## ── contents

- [what it is](#-what-it-is) · [demo](#-demo) · [features](#-features) · [how it works](#-how-it-works)
- [install](#-install) · [shortcuts](#-shortcuts) · [roadmap](#-roadmap) · [tech stack](#-tech-stack)
- [security & privacy](#-security--privacy) · [faq](#-faq) · [support](#-support) · [license](#-license)

## ── what it is

Orquel is a desktop workspace for people who already use several AI models. Each model gets its own
panel and its own queue; a coordinator can split one request across them; a single permission manager
decides what any of them may do on your machine. Everything — conversations, skills, logs, spend —
stays on your disk. You bring your own API keys; Orquel adds no markup and has no server.

## ── demo

<p align="center">
  <!-- replace with a real recording before the public release -->
  <img src="assets/readme/demo.gif" alt="Orquel running a task with Claude while GPT-5 waits to review it" width="90%">
</p>

> `[!]` The demo GIF is recorded from a real build at release time. Until then the image above is missing on purpose.

## ── features

| | feature | what you get |
|:-:|---|---|
| `▶` | **parallel panels** | up to 4 panels per window, tabs, detachable windows, session restore |
| `⇉` | **coordinator** | one request → a plan of subtasks you approve → several models in parallel |
| `▤` | **per-provider queues** | a rate limit at one provider never blocks the others |
| `◇` | **one permission manager** | ask on sensitive actions, approvals inbox, untrusted web content can't widen rights |
| `↺` | **undo agent changes** | automatic snapshot before any agent write; deletes go to the recycle bin |
| `≡` | **activity log** | who did what, when, on which file, under which rule |
| `✓` | **honest capabilities** | each model shows what it really supports; unknown stays unknown |
| `⌕` | **compare** | the same prompt to several models side by side, with a blind mode |
| `◫` | **integrated browser** | isolated profiles; watch the agent read and act; forms and downloads ask first |
| `✦` | **skills** | SKILL.md format, scoped from global to one conversation, clear precedence |
| `⚙` | **mcp tools** | one MCP client shared by every tool-capable model |
| `$` | **spend & caps** | local spend per key, monthly caps, pace, provider-reported limits |

<details>
<summary><b>providers in 1.0</b></summary>

| provider | how | notes |
|---|---|---|
| Anthropic | API key | streaming, tools, extended thinking where supported |
| OpenAI | API key | reasoning effort where supported |
| Google Gemini | AI Studio API key | |
| DeepSeek · Perplexity · Mistral · xAI · OpenRouter · Groq | API key | OpenAI-compatible adapter |
| Ollama · LM Studio · llama.cpp server | local | works offline, no GPU needed for cloud models |
| Claude Code | your Claude plan | runs the official CLI you installed and signed in to; chat only, its tools off |

Orquel uses official APIs, or the provider's own official CLI that you installed and signed in to, so your plan does the work instead of API credit. It never signs in for you and never reads or extracts sessions, tokens or cookies.
</details>

## ── how it works

<p align="center"><img src="assets/readme/how-it-works.svg" alt="Models on the left send requests through orquel, which checks permissions before reaching your files, browser, terminal, you and the activity log" width="100%"></p>

```mermaid
sequenceDiagram
  autonumber
  actor You
  participant O as orquel_
  participant C as Claude
  participant G as GPT-5
  You->>O: refactor auth, then review it
  O->>You: plan · #1 claude refactors · #2 gpt-5 reviews
  You-->>O: approve plan
  O->>C: task #1
  C-->>O: wants to create refresh.test.ts
  O->>You: [!] allow?
  You-->>O: allow
  C-->>O: done · 19/19 tests
  O->>G: task #2 (depends on #1)
  G-->>O: review · 1 low-risk issue
  O->>You: summary, diffs, spend 0,59 €
```

## ── install

```powershell
# beta: download the installer from Releases (per-user, no admin)
#   https://github.com/swogvex/orquel/releases
# after the public launch:
winget install orquel.orquel
```

1. Run `orquel-setup-<version>.exe`. During the beta the installer is not code-signed yet, so Windows
   SmartScreen may ask — choose **More info → Run anyway**. Signed builds arrive at launch.
2. Paste one API key (Anthropic, OpenAI, Gemini…). It goes to the Windows Credential Manager.
3. Optionally add a project folder. Agents can only touch files inside it.

Updates install from inside the app: **update and restart**. No reinstall.

## ── shortcuts

| keys | action |
|---|---|
| <kbd>Ctrl</kbd> <kbd>N</kbd> | new conversation |
| <kbd>Ctrl</kbd> <kbd>K</kbd> | pick a model |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>P</kbd> | pause every agent |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>A</kbd> | approvals |
| <kbd>Ctrl</kbd> <kbd>Tab</kbd> | next panel |
| <kbd>Ctrl</kbd> <kbd>,</kbd> | settings |

## ── roadmap

```mermaid
timeline
  title orquel_ roadmap
  foundation : repo & ci : app shell : storage & secrets
  models : provider layer : workspace & compare
  agents : task engine : permissions & undo : browser
  extend : skills, mcp, memory : accounts, spend, licence
  ship : private beta : website & waitlist : public launch
```

- [x] specification and design
- [ ] private beta (Windows)
- [ ] public launch
- [ ] standalone agent skills — design QA and security review packs for Claude Code, Cursor and others
- [ ] 1.x — desktop control, scheduled tasks, global launcher
- [ ] later — sync between PCs, macOS

## ── tech stack

<p>
  <img alt="Electron" src="https://img.shields.io/badge/electron-131416?style=flat-square&logo=electron&logoColor=e8e6e1">
  <img alt="TypeScript" src="https://img.shields.io/badge/typescript-131416?style=flat-square&logo=typescript&logoColor=e8e6e1">
  <img alt="React" src="https://img.shields.io/badge/react-131416?style=flat-square&logo=react&logoColor=e8e6e1">
  <img alt="SQLite" src="https://img.shields.io/badge/sqlite-131416?style=flat-square&logo=sqlite&logoColor=e8e6e1">
  <img alt="Next.js" src="https://img.shields.io/badge/next.js-131416?style=flat-square&logo=nextdotjs&logoColor=e8e6e1">
  <img alt="pnpm" src="https://img.shields.io/badge/pnpm-131416?style=flat-square&logo=pnpm&logoColor=e8e6e1">
  <img alt="Vitest" src="https://img.shields.io/badge/vitest-131416?style=flat-square&logo=vitest&logoColor=e8e6e1">
  <img alt="Playwright" src="https://img.shields.io/badge/playwright-131416?style=flat-square&logo=playwright&logoColor=e8e6e1">
</p>

```text
orquel/
├─ apps/desktop    electron app (main · preload · renderer · core host)
├─ apps/web        website (next.js)
├─ packages/core   providers · queues · tasks · permissions · skills · mcp · storage
├─ packages/tokens design tokens shared by app and web
├─ packages/i18n   en (source) · es
└─ packages/ipc-contract  validated bridge between ui and core
```

<details>
<summary><b>build from source</b></summary>

Source is visible for transparency and security review. Building for your own evaluation is fine;
using, redistributing or selling builds is not permitted without a licence (see [license](#-license)).

```powershell
pnpm install
pnpm dev        # run the app
pnpm check      # lint · types · tests · audit · legacy scan (same as CI)
pnpm build      # compile the app (Windows installer arrives with the beta)
```
</details>

## ── security & privacy

| | |
|---|---|
| keys | Windows Credential Manager · never in plain text, logs or backups |
| data | on your disk · no Orquel account · no telemetry |
| network | only the providers you configure, local runtimes, update checks, licence activation |
| agents | one permission manager · approvals · recycle bin · undo |
| updates | signed and verified before install |

Found a vulnerability? Please read [SECURITY.md](SECURITY.md) — do not open a public issue.
Accessibility commitments: [ACCESSIBILITY.md](ACCESSIBILITY.md) · privacy: [PRIVACY.md](PRIVACY.md).

## ── faq

<details><summary><b>do i need a claude, chatgpt or gemini subscription?</b></summary>
No. Orquel uses API keys and you pay each provider per use. It does not use consumer subscription plans.
</details>
<details><summary><b>does orquel see my conversations or keys?</b></summary>
No. There is no Orquel server. Everything stays on your PC.
</details>
<details><summary><b>can agents delete my files?</b></summary>
Only into the recycle bin and only after you approve. Permanent deletion is never automatic.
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
code and use it for permitted non-commercial purposes as that licence defines; you may not distribute,
modify for distribution or sell it. Official binaries are sold with a one-time licence.
Third-party components: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<p align="center"><sub>made in spain · <code>orquel_</code> · © 2026 swogvex</sub></p>
