# noop-bot

Installs [Noop Desktop](https://noop.build): open-source desktop bots that
run on your own coding agents.

```sh
npx noop-bot
```

This downloads the latest build for your machine from
`downloads.noop.build`, checks its SHA-256 against the published release
manifest, and opens the installer.

- **macOS**: saves the `.dmg` to `~/Downloads` and opens it. Noop is not
  signed with an Apple Developer ID yet, so the first time you open it choose
  "Open Anyway" in System Settings > Privacy & Security.
- **Windows**: saves the installer to `Downloads` and starts it.
- **Linux**: saves the AppImage to `~/.local/bin/Noop.AppImage` and makes it
  executable.

Run it again to get a newer version. It needs Node.js 20 or later.
