# Check the Very Happy Browser connection

The extension works with a desktop companion. To verify an installed copy without a Very Happy account or AI provider, use this local check. It runs the same connection code as the Very Happy daemon. It prints a count without sending data to a relay or an AI provider.

1. Install the extension in a clean Chrome profile. Check that its ID is `kmplibijeangjbbjcmkmicjejfcofmml`. Open two ordinary HTTPS test pages, for example https://example.org and https://example.com.
2. From the repository root with Node 24 and pnpm, run the following commands.

```sh
pnpm install --frozen-lockfile
pnpm -C packages/happy-wire build
pnpm -C packages/happy-cli exec tsx ../browser-extension/check-connection.mts
```

3. Check that Chrome shows the eight characters printed in the terminal. Select just one test tab and click **Allow selected tabs**. The terminal should show **Connected tabs: 1**. Only the approved tab should join the Very Happy tab group.
4. Click the toolbar icon and select **Take over**. The terminal should print **Disconnected**. Both tabs should remain open. The check times out after 90 seconds.

If Chrome opens the wrong profile, set `VH_CHROME_PROFILE` to the installed profile directory name before the last command. For a separate automated test of form input, screenshots, site rules, recording, file transfer and revocation, see [the browser test instructions](README.md). For the complete service, use [the local standalone setup](../../docs/development.md) from this same revision.

[Privacy notice](PRIVACY.md)

## Optional on-demand pairing with Very Happy CLI 0.2.283 or later

In Settings → Browser, turn on on-demand access and choose the online computer. Compare the code in Chrome, pick a test site and confirm. Opening an ordinary chat should leave Chrome alone. Ask a personal chat to open the test site and check that it gets a new tab. Repeat after restarting Chrome. Use ⋯ → Browser to take over, then unpair in the extension to disconnect other paired sessions. Switch off on-demand access in Settings to remove the account selection.
