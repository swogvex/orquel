# Install orquel

<sub>[español](INSTALL.es.md)</sub>

Orquel runs on Windows. It installs for your user only and updates itself when you say so.

## What you need
- Windows 10 or 11, 64-bit (x64).
- About 500 MB of free disk space. No admin rights.
- One of these: an API key from a provider, a provider's official CLI you are signed in to, or
  [Ollama](https://ollama.com) for free models on your own PC.

## Install
1. Download `orquel-setup-<version>.exe` from the
   [releases page](https://github.com/swogvex/orquel/releases). Nowhere else is official.
2. Open it. It installs for your Windows user only and starts orquel.

**Windows will probably warn you.** The beta has no code-signing certificate yet, so Windows does not
know who made it and shows "Windows protected your PC". The warning is right to make you check. To be
sure your file is the published one, compare it with `SHA256SUMS.txt` on the same release:

```powershell
Get-FileHash .\orquel-setup-<version>.exe -Algorithm SHA256
```

If the two codes match, choose **More info → Run anyway**. If they do not, delete the file. On a PC
managed by a company, this step may be blocked.

There is also a `.zip` with the same app. It does not update itself: use the installer unless you
cannot.

## First steps
1. Connect a provider: paste an API key, choose a plan you are signed in to, or start Ollama and orquel
   finds it.
2. Open a tab with <kbd>Ctrl</kbd> <kbd>T</kbd> and pick a model with <kbd>Ctrl</kbd> <kbd>K</kbd>.
3. Add a project folder if you want models to work with files. They can only touch what is inside, and
   ask you first.

## Updates
Orquel looks for new versions on GitHub when it starts and every 6 hours, and installs one only when you
say so. It accepts only versions signed by Orquel and backs up your data before installing. To check by
hand or switch it off: settings › updates.

## Your data
Everything is in `%APPDATA%\orquel`, encrypted for your Windows user. The files cannot be opened from
another user or another PC, so to keep a copy elsewhere export your conversations from the app.

## Uninstall
Windows settings › apps › installed apps › orquel › uninstall. Your data stays, in case you come back.
To remove it as well, delete the folder `%APPDATA%\orquel`. That cannot be undone.

## If something fails
- **It does not start after changing its files:** the app checks itself. Install it again; your data stays.
- **"an update was refused":** the download was not signed by Orquel, and nothing was installed. Please
  [report it](SECURITY.md).
- **Anything else:** [SUPPORT.md](SUPPORT.md).
