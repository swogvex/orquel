# security

How Orquel protects your PC while several models work on it, and where that protection ends.

## What it protects
| What | From | How |
|---|---|---|
| your API keys | being read from disk or logs | sealed by Windows for your user, never in logs or backups |
| your conversations | another user or a copied disk | encrypted database |
| your files | a model going too far | only the folders you add, your approval, a copy to undo, the recycle bin |
| your PC | dangerous commands and downloads | allow list, approvals and quarantine |
| your decisions | orders hidden in a page or file | that text is never trusted and cannot widen a permission |
| updates | a false version | signature checked before installing |

## Orders hidden in a page
A web page or a file can contain text written to trick a model. Orquel treats that text as data. After a model reads it, its next sensitive action asks you, even when a rule would allow it. Read the card before you say yes: it shows the exact action.

## What Orquel connects to
- The providers you connect, with the content you send them.
- Local models on this PC.
- GitHub, to look for updates. You can turn this off.
- GitHub again, only when you install a skill from there.
- The MCP servers you add and the pages you or a model open.
- DuckDuckGo, only for words typed in the browser's address bar.

Nothing else. No telemetry and no crash reports.

## What it does not protect from
- **Programs already running as your Windows user.** They can do what you can do, and that includes opening what Windows sealed for you.
- **What a provider does with your messages.** Their terms apply to what you send them.
- **A yes given too quickly.** An approved command can change any file in its folder, and undo cannot put that back.
- **The beta installer has no code-signing certificate.** [Check your file](/docs/install) before you open it.

## Tell us about a problem
Please do not open a public issue. Write to git.swogvex+security@gmail.com or use [a private report on GitHub](https://github.com/swogvex/orquel/security/advisories/new). We confirm within 3 working days and give a first assessment within 10.
