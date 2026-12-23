# your data and backups

Everything lives in one folder on your PC: `%APPDATA%\orquel`. Paste that into File Explorer to open it.

## What is in the folder
| File or folder | What it holds |
|---|---|
| `orquel.db` | encrypted database: conversations, tasks, spend, log, skills and memory |
| `secrets.json` | your API keys and the database key, sealed for your Windows user |
| `settings.json` | your settings |
| `backups` | one folder per backup |
| `skills` | the files of your skills |
| `snapshots` | file copies used by undo |
| `browser-profiles` | cookies of each browser profile |
| `quarantine` | downloads you have not saved yet |

Do not delete `secrets.json`. Without it, neither your data nor your backups can be opened.

## Backups
Orquel makes one backup a day and keeps the last seven. Make one yourself in **settings › storage**. Before it restores a backup, it shows what is inside and saves what you have now.

API keys are never in a backup.

## Moving to another PC
The files are sealed for your Windows user, so copying the folder to another PC does not work. Export the conversations you want to keep, and connect your providers again on the new PC.

## Remove everything
Uninstalling keeps your data in case you come back. To remove it too, delete `%APPDATA%\orquel`. That cannot be undone.
