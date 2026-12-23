# when something fails

Start with the message on screen: Orquel says what happened and what you can do. These are the most common cases.

## Models
- **"Too many requests":** the provider is limiting you. The queue waits and tries again. With a free model, try another one.
- **The key works but there is no answer:** Anthropic and OpenAI need credit on the API account.
- **Your plan does not appear:** run its sign-in command again in a new terminal and restart Orquel. The commands are in [connect providers](/docs/providers).
- **The model cannot see a link or your folder:** check that **● browser** is on and that the chat has a project. Some models can only chat.

## The app
- **"The last session did not close properly":** your data was already checked. Choose **continue**.
- **The database is damaged:** choose **restore backup**. The damaged file is kept.
- **Data locked:** Orquel cannot read its key, because `secrets.json` is missing or you use another Windows user. Nothing is changed.
- **The window is off the screen:** close the app and delete `window-state.json` in `%APPDATA%\orquel`.
- **It does not start after its files were changed:** install it again. Your data stays.

## Windows
- **No notifications:** check **settings › notifications**, and that Windows is not in Do not disturb.
- **Windows Hello does not appear:** set up a PIN, your face or your fingerprint in the sign-in options of Windows.
- **An update was refused:** it was not signed by Orquel, so nothing was installed. Please report it.

## Still stuck
[Report a problem on GitHub](https://github.com/swogvex/orquel/issues) with your version, from **settings › about**. For a security problem, write in private as explained in [security](/security).
