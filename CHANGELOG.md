# Changelog

All notable changes are documented here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [SemVer](https://semver.org/). Each release also has Spanish notes on the website.

## [Unreleased]

## [0.1.0-beta.1] - 2026-12-23
### Added
- Updates from inside the app (settings › updates): Orquel looks for new versions on GitHub when it starts
  and every 6 hours (you can switch that off), shows what is new, and installs when you say so, now or
  when you close it. It takes only versions signed by Orquel, backs up your data first, and sends no id.
- Ready for launch, not active in the beta: 14 days with everything, then a free mode. One chat with any
  model stays free, with no message limit, and so do your history, export and backups; several models at
  once, tasks, and models that act on your PC need a licence. The trial's start stays on your PC.
- Install guide (INSTALL.md, INSTALL.es.md), and the licence of every component inside the app.
- Windows installer: installs for your user only, no admin rights, and uninstalling keeps your data. The
  installed app refuses to start if its files were changed and cannot be used to run other code.
- Integrated browser ([w]): tabs, a personal profile agents never use and one per project for agents,
  basic tracker blocking with a real count, downloads that wait in quarantine and are saved to your
  downloads folder marked as from the internet, and no way past an invalid certificate.
- Paste a link and ask: a chat's model can use the browser (on in new chats, one switch per chat). It
  opens and reads pages in a tab of its own and clicks or types when you allow it. Sending a form or downloading always asks,
  it never types into password or card fields, never reaches this computer or its network, and you
  can take the tab over at any moment. While it drives a tab, nothing the page tries on its own is
  sent, downloaded or opened in a new window without your yes.
- Use your own plan instead of API credit: Orquel runs the official app you installed and signed in to
  (Claude Code, GitHub Copilot, Codex for ChatGPT, Antigravity for Gemini, Kimi Code),
  with their own tools switched off. They work with files, commands, web pages and MCP servers through
  Orquel's tools, like every other model (Kimi Code only chats for now). The start screen offers every
  plan signed in on this PC.
- Tasks run in the background on their own model, one queue per provider (a limit on one never holds
  up another), with retries, a pause-all switch (Ctrl Shift P) and nothing re-run on its own after a
  crash: each stopped task can be resumed, started over or discarded.
- Plan with a coordinator: a model of your choice splits a request into steps for your models, you
  edit and approve the plan, steps wait for the ones they need and get their results, two steps never
  hold the same file at once, and the coordinator combines everything into one answer.
- Save a plan as a recipe and start a new plan from it; each task shows its attempts; a failed task
  offers to try another model (never automatically).
- Conversations are saved (encrypted) as you chat and come back after a restart, with your tabs,
  panels, drafts and reading position.
- Conversation list: pinned and recent, search in titles and every message (Ctrl Shift F), provider
  filter, rename, pin, archive, trash (emptied after 30 days), restore and delete for good.
- Tabs (Ctrl T, Ctrl W, Ctrl Tab), up to four panels side by side or 2 × 2 with movable dividers, a
  model per tab, focus mode (Ctrl .), and saved layouts to start from.
- Open a conversation in a window of its own and bring it back as a tab.
- Edit one of your past messages to send a new version; ‹ n/m › switches between versions.
- Answers are drawn as their author meant: headings, lists, tables and code, with links that open in
  Orquel's browser and a button to copy the answer or a piece of code. A model that can only chat says so.
- Export a conversation as Markdown, a self-contained HTML page or JSON (every version).
- Import your ChatGPT or Claude history from their export files; importing again adds only what is new.
- Compare the same message across two to four models, also blind, and keep the answer you prefer.
- Usage and spend › personal arena: which model's answers you keep when comparing.
- Task and approval notices inside the app while you use it (bottom right; "task done" leaves after
  5 s, the rest stay until dismissed), and a button on Windows notifications that opens the right
  place. Neither ever approves or runs anything. The notice for a rejected key counts the tasks that
  failed on it or are waiting. Request and token limits are read from every OpenAI-compatible
  provider that sends them.
- Connect AI providers with your own API key: Anthropic (Claude), OpenAI (GPT) and local models with
  Ollama (found automatically, no key). The key is tested before saving and kept encrypted on this PC.
- Settings › providers: accounts per provider, preferred account, rename, test connection, disconnect,
  and each model's real capabilities (from the provider's API or its dated documentation; "?" when not
  verified) and the rate limits the API reports.
- Model palette (Ctrl K) with capabilities, context size and the effort levels each model accepts.
- Chat in one panel with live streaming, stop (button or Esc) and retry, and clear messages for every
  provider error (invalid or restricted key, no credit with a link to add it, rate limit with wait time,
  offline, Ollama not running…). Type "/" for commands: model, effort, new, retry, stop, connect,
  providers, settings.
- Change an expired or rotated key without disconnecting; accounts whose key was refused are marked.
- Model lists show each provider's current models first, the rest behind "show all"; local models show
  their size, and reasoning can be switched off or on for local models that support it.
- Live status dots per provider in the status bar: ready, waiting, writing or failed (with the reason).
- The whole flow works from the keyboard: arrow keys in every list, Ctrl K, Ctrl , and "/" commands.
- A running answer keeps going while you visit another section.
- New providers: Google Gemini (free tier marked), xAI Grok, DeepSeek, Mistral, Perplexity, Alibaba Qwen
  (choose your key's region), Moonshot Kimi, OpenRouter (Claude, GPT, Gemini and more with one key; free
  models marked), LM Studio, and any OpenAI-compatible server by address (key optional).
- When a free model is busy, the error offers another model and explains that free models are shared.
- Safer provider calls: redirects are never followed, very large answers and model lists are capped,
  https custom endpoints cannot point at the local network, and the window recovers if it crashes.
- The chat has a quiet living background (the website's ASCII field) with a plain lane behind messages.
- Project specification, design system and brand.
- Desktop app shell: own title bar and window buttons, section rail, status bar and empty states.
- Settings › appearance: night/day/system theme, density, text size, reduced motion, provider colours
  and language (English/Spanish), applied at once and remembered.
- The window remembers its size, position and last section, and comes back on screen if a monitor is
  gone.
- Windows high contrast and keyboard-only use; every control has a screen-reader label.
### Fixed
- With thousands of conversations, the list opens about 20 times faster and searching takes half the time.
- A conversation moved back from the archive or restored shows in the list even if you change view at once.
- A notice no longer stays on top of the buttons of the approval it announces.
- The app no longer downloads a spellchecker dictionary from Google at its first start.
- Every list opens with the same arrow and in the app's own style, chat headers fit with several panels
  open, and settings, tasks and compare line up at every window size.
### Security
- After a model has read a file, a page or a command's output, the listed commands that run the
  project's own code (tests, builds, linters) ask first. Those that only read (git status, searches) do not.
- Git never starts a program named in a project's own settings when Orquel makes a chat's copy or runs
  a listed git command, nor fetches missing objects.
- Adding an MCP server that runs a program asks in a Windows dialog showing the exact command.
- A web page opens a new tab only after you click or press a key; `orquel://` links cannot carry app
  switches; the size limit of an import counts nested zips together.
