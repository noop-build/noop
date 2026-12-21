<h1 align="center">
  <img src="packages/desktop/resources/noop-logo.png" alt="Noop" width="64" valign="middle" /> Noop
</h1>

<p align="center">
  <a href="https://noop.build/download"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdownloads.noop.build%2Fnoop%2Fdesktop%2Flatest.json&amp;query=%24.version&amp;prefix=v&amp;label=release&amp;color=08C" alt="Latest release" /></a>
  <a href="https://github.com/noop-build/Noop"><img src="https://img.shields.io/github/stars/noop-build/Noop?style=flat&amp;label=%E2%98%85&amp;color=08C" alt="GitHub stars" /></a>
  <img src="https://img.shields.io/badge/license-MIT-08C?style=flat" alt="License: MIT" />
</p>

<p align="center">
  <a href="https://noop.build/download"><img src="https://img.shields.io/badge/macOS-.dmg-000000?style=flat&amp;logo=apple&amp;logoColor=white" alt="Download for macOS" /></a>
  <a href="https://noop.build/download"><img src="https://img.shields.io/badge/Windows-.exe-0078D4?style=flat" alt="Download for Windows" /></a>
  <a href="https://noop.build/download"><img src="https://img.shields.io/badge/Linux-AppImage-FCC624?style=flat&amp;logo=linux&amp;logoColor=black" alt="Download for Linux" /></a>
  <a href="https://github.com/noop-build/homebrew-tap"><img src="https://img.shields.io/badge/Homebrew-noop--build%2Ftap-FBB040?style=flat&amp;logo=homebrew&amp;logoColor=white" alt="Homebrew tap" /></a>
  <a href="https://www.npmjs.com/package/noop-bot"><img src="https://img.shields.io/badge/npm-noop--bot-CB3837?style=flat&amp;logo=npm&amp;logoColor=white" alt="npm package" /></a>
  <a href="https://github.com/noop-build/homebrew-tap"><img src="https://img.shields.io/badge/Scoop-noop-5C9DD5?style=flat" alt="Scoop bucket" /></a>
  <a href="https://github.com/microsoft/winget-pkgs/pull/506238"><img src="https://img.shields.io/badge/winget-NoopBuild.Noop-0078D4?style=flat" alt="winget package" /></a>
</p>

<p align="center">
  <strong>Turn your coding agents into a bot swarm, with fewer tokens per task.</strong>
</p>

<h3 align="center">
  <a href="https://noop.build/download"><ins>Download</ins></a> ·
  <a href="docs/benchmarks.md"><ins>Benchmarks</ins></a> ·
  <a href="#build-from-source"><ins>Build from source</ins></a>
</h3>

<p align="center">
  <img src="docs/assets/desktop-bots.png" alt="Noop Desktop: bots and groups in the sidebar, and the list of bots to talk to" width="860" />
</p>

Noop is an open-source desktop app where you talk to bots instead of opening
project folders. Each bot has its own skills and memory, and it can bring in
other bots when a task needs them.

Noop does not ship an agent or resell tokens. It drives the agent CLIs
already installed on your machine (Claude Code, Codex, Cursor, OpenCode,
GitHub Copilot and others) with your own subscriptions or API keys. It also
compresses what those agents read, so a task costs fewer tokens. The
[measurements](#token-savings) are below.

## Token savings

We run the same tasks on the same agent with and without Noop's token saving.
Results so far:

| Measured on | Tokens per task |
| --- | --- |
| Reading test output (Koota, 9 paired runs) | **62.8% fewer** |
| DeepSWE ofetch task (3 paired runs, all passing) | **42.3% fewer** |
| ShellBench, Noop on Cursor vs Cursor alone (15 attempts each) | **31.2% fewer**, 42.3% faster |

These are small samples on selected tasks, and not every run improved: in the
same ShellBench study, Noop on Codex cost about 10% more.
[docs/benchmarks.md](docs/benchmarks.md) has the full tables, the method and
the results that got worse. We are still benchmarking and update that page as
results come in.

Noop saves tokens in three ways:

- Long shell and test output is compressed before it reaches the model. The
  full output is saved to a file the agent can open if it needs it.
- A bot remembers what it learned about you and your repositories, so a new
  chat does not have to rediscover it.
- A bot's charter and tools are sent to the agent in a compact form.

You also choose the agent and model for each bot, so routine work can go to
a cheap model.

## Features

<p align="center">
  <img src="docs/assets/desktop-team.png" alt="A bot leading a team: a worker bot reports back and the leader gives the final answer" width="860" />
</p>

- **Bots.** A bot has a charter (who it is and how it works), labels (what it
  is good at) and its own memory. You can run as many chats with one bot as
  you want.
- **Teams.** A bot can recruit other bots for a task, including a temporary
  bot on a different agent. The bot you talk to leads the team and gives you
  the final answer. Each team appears under Groups, with a channel you can
  post in.
- **Schedules.** Ask your bot to run a task once or daily, for example
  “When my Claude Code five-hour window resets, remind me here.” Noop sends
  the task to the same chat when it is due. Keep Noop running and your
  computer awake. Select **Pause** or **Resume** in Schedules, or ask the
  bot in the same chat. Pausing keeps the message and its timing.
- **Vault.** In **Settings → Open Vault**, save logins, passkey sign-in pages, payment cards,
  contacts and env secrets on this device. Local agents can search item
  names, hints, websites and the last four digits of a card. Keep private
  information out of names and hints. Only verified main agents can use items.
  Noop identifies the active chat and its bot across all local harnesses.
  Codex, Claude Code, Cursor, Pi and OpenCode use verified shell calls.
  Other harnesses use a Noop Vault tool bound to the current turn.
  A shell without proof of the main agent can only search the catalog.
  If a required item is missing, the agent can pause on a **Save to Vault**
  card. Enter the details locally and choose **Save and continue** to resume
  the same task. **Dismiss** cancels the request. Optional suggestions let
  the agent keep working. Optional suggestions and Settings saves grant no access.
  Choose **Allow once** for the current request or **Always allow** for future
  requests by the same bot, including in new chats and after switching harnesses.
  Noop asks again before extending a previous single-harness grant to the whole bot.
  Without a bot, access stays in the current chat. Revoke an agent in the
  item's Vault entry. **Payment cards always require approval for each fill.**

  For a missing login, open the sign-in page in Noop Browser and review the
  site on the card. **Save and continue** signs in on that tab without asking
  again. Saved access covers only that account on its exact HTTPS origin.
  Changing the site, username or password clears access. With either approval,
  Noop submits a recognized sign-in form in the active Noop Browser tab. The
  form must use HTTPS POST to the same origin. The initiating chat can
  continue in the same tab on that site using the Vault browser action.
  Revoking access stops automation in that tab. It does not sign you out of
  the site. You handle additional verification and unsupported forms.

  To add **TOTP**, enter a Base32 setup key or `otpauth://totp/` link on the
  login card or in Settings. Choose password and TOTP access independently
  on the card. If a recognized sign-in form or the next verification page
  needs TOTP and the login has no setup key, Noop shows a card for just
  that key. Saving it resumes the same sign-in. You can revoke TOTP access
  independently.
  Replacing the setup key clears TOTP permissions. Neither the key nor the
  code is part of the agent's Vault response.

  For an existing **system passkey**, add the site's direct HTTPS sign-in
  URL under **Passkeys**. With your approval, Noop opens a separate temporary
  Google Chrome window. Choose the passkey on the site and verify with your
  provider. The agent waits for WebAuthn to finish, then checks the result
  and continues in that window on the same origin. Close it to end access.
  This requires Chrome and a compatible passkey provider. Noop stores the
  sign-in URL and never imports the private key. Cross-origin redirects and
  popup-based sign-ins require manual handling.

  For cards, Noop fills the details and leaves the tab under your control.
  You submit the payment. For a missing contact, the card shows the requested
  fields. **Save and continue** shares only those fields with the agent.
  **Always allow** covers the same fields. Editing a field clears access to it.

  To use an API key, set a trusted HTTPS origin and choose Bearer or X-API-Key.
  When a task needs a missing key, review the first request on the card.
  **Allow once** sends only the displayed request. **Always allow** also
  remembers permission for this bot, key and origin. **Save and continue**
  saves the key locally and sends the request without a second prompt.
  In Settings, leave the origin blank to disable API calls. Saved permission covers GET
  and JSON POST calls to all paths on that origin with that key. Changing
  the key, origin or authentication clears access. You can copy env values
  from Settings after confirmation.
  Desktop sends the key directly to the service, without adding it to the
  agent's environment or prompt.
  Noop blocks redirects and withholds responses that echo the key. The agent
  sees the HTTP status and successful JSON results up to 256 KiB. Only allow
  services you trust with the key and the data they return.
- **Repository work.** A team member running inside the repository makes the
  code changes. By default it works in its own git worktree on a new branch,
  so your checkout stays untouched. Noop never merges or deletes that branch.
- **Several accounts per agent.** Noop shows usage and reset times for every
  account you add. When Codex hits a usage limit, the conversation moves to
  another account with capacity and keeps its history.
- **Local by default.** The app, its server and its worker run on your
  machine, and conversations stay on loopback. You do not need any hosted
  Noop service.
- **Phone companion.** An iOS app that connects to your desktop is in
  progress.

## Supported agents

<p align="center">
  <img src="docs/assets/bot-avatars.gif" alt="Animated bot avatars for Grok, Codex and OpenCode" width="540" />
</p>

Noop works with Claude Code, Codex, Cursor, OpenCode and GitHub Copilot, and
with other agent CLIs through a generic driver. Each bot picks its agent,
account and model. Only the latest release of each CLI is supported.

## Install

| Platform | Command or download |
| --- | --- |
| macOS, Windows, Linux | Installers at [noop.build/download](https://noop.build/download) |
| Any, with Node.js 20+ | `npx noop-bot` |
| macOS, Homebrew | `brew tap noop-build/tap && brew trust noop-build/tap && brew install --cask noop-build/tap/noop` |
| Windows, Scoop | `scoop bucket add noop https://github.com/noop-build/homebrew-tap` then `scoop install noop/noop` |
| Windows, winget | `winget install NoopBuild.Noop` (submitted, [in review](https://github.com/microsoft/winget-pkgs/pull/506238)) |

`npx noop-bot` downloads the build for your machine, checks its SHA-256
and opens the installer. On Linux it saves the AppImage to
`~/.local/bin/Noop.AppImage`.

macOS builds are not signed with an Apple Developer ID yet. The first time
you open Noop, choose "Open Anyway" in System Settings > Privacy & Security.

Windows and Linux builds update themselves. On macOS, Noop tells you when a
new version is out and opens the download page.

## Command line

The `noop` CLI talks to the same local server as the app. Run `pnpm noop
--help` to list the commands.

`pnpm noop usage claude` shows your Claude Code subscription, the 5-hour and
weekly usage percentages with their reset times, and the Claude tokens this
Noop profile recorded over the last 24 hours, grouped by bot and including
cache reads. `pnpm --silent noop usage claude --json` prints the same data as
JSON with UTC timestamps. Checking usage does not start an agent turn.

## Build from source

Use Node.js 24 and pnpm 10.33.0.

```sh
git clone --recurse-submodules https://github.com/noop-build/Noop.git
cd Noop
pnpm install
pnpm build
pnpm dev
```

To build an unsigned installer, copy `packages/desktop/.env.example` to
`packages/desktop/.env.production`, set a valid HTTPS `AUTH_SERVICE_URL`,
leave `NOOP_DESKTOP_LOGIN_ENABLED=false`, and run `pnpm package:preview`.

## License

MIT. See [LICENSE](LICENSE). Code adapted from Codex keeps its original
terms; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
