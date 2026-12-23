# Privacy

<sub>[español](PRIVACY.es.md)</sub>

**Short version: Orquel has no server, no account and no telemetry. Your data stays on your PC.**

## The desktop app
- Conversations, files, skills, logs and settings are stored locally in `%APPDATA%\orquel`.
- API keys are encrypted with Windows' data protection (DPAPI) for your Windows user, never stored in
  plain text, logs or backups.
- The app connects only to: the AI providers you configure (with the content you send them, under their
  terms); local runtimes (Ollama/LM Studio); GitHub Releases to check for updates (can be
  disabled; no account, usage or device id is sent); MCP servers you add; websites
  opened in the integrated browser (text typed in its address bar that is not an address is searched on
  DuckDuckGo; known trackers on those pages are blocked with a list that ships with the app).
- From the launch version on, the start of the free trial (two dates, nothing else) is kept in the app's
  database and in the Windows registry (`HKCU\Software\orquel`). It is never sent anywhere. It stays
  after uninstalling so the trial does not start again; you can delete that key yourself.
- A licence key is checked on your PC, without contacting anyone.
- No analytics, no crash upload. An error report is text you choose to copy and send.

## The website
- No account, no forms, no cookies, no analytics and nothing loaded from other companies.
- If you change the theme, your choice is kept in your own browser. It is not sent anywhere.
- The company that hosts the site (Vercel) receives your IP address to send you the page and to stop
  abuse, as every website host does. Downloads come from GitHub, under its own privacy terms.
- If you write to us, we use your address only to answer you.
- Controller: Moraca Mbebita Mope, Calle Guadalajarra 10, Bajo B, 28982 Madrid, Spain,
  git.swogvex@gmail.com. Your GDPR rights: access, rectification, erasure,
  objection, portability — write to the contact address. You may complain to the AEPD (aepd.es).
