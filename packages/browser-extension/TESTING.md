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
