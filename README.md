# Forge

> **Forge continues as [Pebble Agents](https://github.com/pebble-agents/pebble-agents).** This repository keeps the original Forge code, up to version 1.0.13. New work, issues and contributions happen there.

[![CI](https://github.com/gagan-baghel/forge/actions/workflows/ci.yml/badge.svg)](https://github.com/gagan-baghel/forge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Forge is a free, open-source macOS app for running teams of AI agents.** Use them for writing, coding and research. Your packs, chats and keys stay on your machine, and prompts go only to the AI provider you connect, which may charge for usage.

[Download](https://github.com/gagan-baghel/forge/releases/latest) · [Website](https://docs-eta-sooty.vercel.app/) · [Ready-made packs](https://docs-eta-sooty.vercel.app/packs/) · [Contribute](#contributing)

<p align="center"><img src="docs/images/office.gif" width="600" alt="The Forge office: pixel-art animal agents at their desks and walking around rooms named after their packs"></p>

Chat with a whole pack to coordinate agents, or open an agent for a direct conversation. Start with **Content Studio**, **Dev Crew**, **Data Lab** or **Study Room**, then customize their skills and knowledge. Connect Telegram or Discord to reach a pack from your phone while Forge is running.

| Explore ready-made teams | Chat with a whole pack |
| --- | --- |
| ![The Explore page, with cards for packs such as Dev Crew and Data Lab](docs/images/explore.png) | ![A group chat with the four agents of the Dev Crew pack](docs/images/pack-chat.png) |

Forge organizes everything around one concept: the **GAP — Global Agent Pack**.
A GAP is a self-contained, shareable bundle of one or more agents together with
the skills, knowledge, connectors and configuration they need to run. You build
GAPs, install them from the Marketplace, run them, and publish them — each GAP
round-trips to a single `.gap` file.

## Why Forge

- **Local-first.** Your GAPs, chats and keys live on your machine. No account,
  no Forge-hosted backend. Prompts and relevant context go to Claude —
  via your API key, or via your local Claude Code subscription. Credentials stay
  on the device and are stripped out of exported backups.
- **In-built bridge.** The Claude Code runtime is compiled into the app's Rust
  shell — it detects the local CLI automatically and installs it for you from
  Settings if it's missing. Your runtime provider’s usage limits apply.
- **GAP-native.** Agents are never loose — they live inside a GAP you can
  export, version and share.
- **Real desktop app.** Built on Tauri 2 (Rust + a web UI), so it's small, fast
  and native, with a true terminal PTY built in.
- **Self-contained.** One installer, no account, no telemetry. Updates come
  straight from this repo's GitHub Releases — no server of our own.

## Contributing

Forge is built with React, TypeScript and Rust. For most UI work you don't need
Rust: `pnpm install`, then `pnpm dev` opens it in your browser.

- **[Beginner](https://github.com/gagan-baghel/forge/labels/good%20first%20issue):** docs, pixel art and small features
- **[Intermediate](https://github.com/gagan-baghel/forge/labels/intermediate):** new packs, accessibility, translations and notifications
- **[Advanced](https://github.com/gagan-baghel/forge/labels/advanced):** Linux and Windows support, Slack, on-device voice input

[CONTRIBUTING.md](CONTRIBUTING.md) has the setup and pull request steps.
[AGENTS.md](AGENTS.md) has the same essentials for AI coding agents.

## Install

**For anyone who just wants to use Forge.** No Node, no Rust, no terminal.

1. Open [Releases](https://github.com/gagan-baghel/forge/releases) and download
   `Forge_x.y.z_universal.dmg`.
2. Open the DMG, drag **Forge** into Applications.
3. Launch it.

Every tagged version is built by CI and attached to a release automatically
(`.github/workflows/release.yml`), so there is nothing to build by hand.

### Updates

Forge checks for a new release on launch and every six hours. When one is
out, an **Update** button appears at the bottom of the sidebar (and in
Settings); one click downloads it, checks its signature, installs and
restarts. Updates are signed: an installed Forge refuses any build not signed
with the project's key.

Copies older than 1.0 have no updater — install 1.0 from Releases once by
hand, and every later version arrives in-app.

### Website

The project site is the static page in `docs/`: what Forge is, and a
download button pointing at the latest release. Pack discovery pages are generated
from the app catalog with Node 24: `node scripts/build-discovery.mjs`. Run this
after catalog changes and commit the generated `docs/packs/`, sitemap and robots file. `vercel.json` tells Vercel
to publish just that folder. Forge itself is a desktop app; it is never
deployed to the web (`pnpm dev` runs it in a browser for development only).

## Release a new version

```bash
pnpm release          # 1.0.0 → 1.0.1  (or: pnpm release minor / major)
```

That bumps the version, tags it and pushes. CI builds the universal app,
signs the update, and publishes it with a `latest.json` feed; installed copies
pick it up within six hours, or immediately from **Settings → Check for
updates**.

One-time setup: the signing key lives at `~/.tauri/forge-updater.key` (keep
it secret and backed up — without it you can't ship updates to existing
installs). CI needs it as a repository secret:

```bash
gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.tauri/forge-updater.key
```

### The first-launch warning

Until Forge is signed with an Apple Developer ID, macOS will refuse the first
launch: *"Forge is damaged and can't be opened"* or *"cannot be opened because
Apple cannot check it for malicious software."* The app is fine — macOS says
this about every app from a developer who has not paid Apple's $99/year fee.

To open it anyway on macOS 13–15: launch Forge once and let it be blocked, then
go to **System Settings → Privacy & Security**, scroll to the bottom, and click
**Open Anyway** next to the message about Forge. Confirm. This is needed once,
not on every launch.

That step is the one thing standing between this and a genuinely
non-technical install, and it cannot be removed from the app's side — it needs
an Apple Developer Program membership. Once there is one, add the six `APPLE_*`
secrets to the repository and the existing release workflow signs and notarises
every build with no code change; the warning then disappears entirely.

## Stack

- **Shell:** Tauri 2 (Rust)
- **UI:** React 19 + TypeScript + Vite + Tailwind
- **State:** Zustand (persisted locally)
- **AI:** Claude API (BYOK), the local Claude Code CLI, or Codex CLI with ChatGPT sign-in; MCP
  servers per pack on the CLI runtime

## Develop

Needs Node 22.19+ (`.nvmrc` pins 24) and pnpm 10.

```bash
nvm use
pnpm install

# Web build (fastest iteration, runs in a browser at http://localhost:1620)
pnpm dev

# Native desktop app (requires the Rust toolchain)
pnpm desktop
```

Explore assistants first, then choose a connection when you start a chat. You
can also manage your connection under **Settings → Connection**.

## Layout

```
src/
  types/        domain model
  lib/          product logic, one folder per module (engine, tools, security, …)
  stores/       Zustand stores, persisted locally
  hooks/        React around lib and stores
  components/   shared UI
  views/        screens
src-tauri/      Rust shell: CLI runs, tool bridge, phone bots, desktop control,
                shell, local models, SQLite record
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for the modules, their boundaries and how a
turn runs.

## Features

One home for each idea: a **pack** holds **agents**; an agent owns its
model, prompt, skills (built-in abilities and connected services), and
**knowledge** (documents + memory). Phone access for every agent lives on the
**Remote** page. Nothing overrides an agent from somewhere else, and nothing
is edited in two places.

- **Workbench** — what's live, what ran, what it cost, and what's left to set up
- **Office** — your team, live, in pixel art. Every pack has a room and they
  share a kitchen. Agents rest, stroll and get coffee when they are free, run
  to their desk when they get work, meet at the table when
  they help each other, raise a hand when they need your OK and nap when
  paused. Click one to walk over, see its steps and talk. It shows only what is
  really happening
- **Agents** — every pack, each with a dropdown of its agents. Every agent
  is an animal character of its own, the same everywhere. Click a pack
  to talk to the whole pack (see *Pack chat* below); click an agent to talk
  to that agent alone. An agent's own page has chat (streaming, tool-use
  loop, live progress), setup (prompt, model, runtime), skills and connected
  services (GitHub, Slack, Notion), knowledge and activity. Each agent is **Active** or **Paused**: a
  paused agent skips its schedules and declines phone messages
- **Packs** — one page per pack: its agents, knowledge, schedules and
  activity, plus settings (details, MCP servers, environment), sharing (`.gap` file or share code) and a raw-JSON escape
  hatch. New packs come from the step-by-step builder or the **Architect**
  (describe a goal, Claude designs the pack); ready-made ones from the
  **Marketplace**: *Market Research Desk* (stock research — news and
  filings, valuation math, a bear case; research, not advice), *Content
  Studio* (lead, researcher, writer, editor, SEO), *Dev Crew* (tech lead,
  engineer, reviewer, tester), *Data Lab* and *Product Studio*. Each is a
  team with a lead who answers first, agents with the skills, model and
  reply length their job needs, and shared working standards in the pack's
  knowledge
- **Knowledge** — *Documents* agents read before answering (PDF, text,
  Markdown, CSV, JSON — read on this machine, matched with local semantic
  search) and *Memory*, the short facts kept across conversations. Each
  lives in one of two places: **the pack** (shared by every agent in it,
  managed on the pack page's Knowledge section) or **one agent** (private to
  it, on the agent's Knowledge tab, which also shows what the pack shares).
  The Knowledge pages list both, by pack. An agent's own items and its
  pack's are searched together, so sharing costs no extra tokens. Add either
  by hand; agents with the Memory skill also save facts themselves — to the
  pack during a pack chat, to the agent in a direct chat — optionally
  waiting for your OK
- **Skills** — web search and full-page reading, JavaScript and a Python
  sandbox, file browsing and reading, HTTP, memory, and **Computer**: an
  opt-in skill giving `run_shell`, `write_file`, `send_file` and desktop
  control (`screenshot`, `click`, `type_text`, `press_key`, `scroll`). At the
  Mac, every machine action asks first, showing the exact command, path or
  keystrokes; denial is the default. From your phone, only the ones that
  matter do (see below). File access is scoped to `$HOME` with credential
  folders (`.ssh`, `.aws`, `.gnupg`, gcloud) blocked outright
- **Claude Code runtime** — in-built bridge to the local CLI: auto-detect or
  in-app install, $0 API cost, pack MCP servers + env mounted per turn
- **Remote** — message a pack or an agent from your phone over Telegram or
  Discord and have it work on this Mac (see below)
- **Schedules** — cron routines per agent, on their pack's Schedules tab; minutes missed while the window
  was throttled are caught up
- **Activity** — on each pack's page: every run with token and cost accounting, plus spend and
  reliability over time. A message to a pack is one entry
  that opens onto each agent it ran; an agent's own Activity tab shows
  only what it did on its own (direct chats, phone, schedules)
- **Terminal** — a real shell (desktop only)
- **Settings** — runtime, API key, default model, theme, price overrides,
  backup and reset

### Connect with ChatGPT

In the desktop app, open **Settings → Connection → Codex CLI (ChatGPT)**.
Forge uses the Codex CLI already installed on your machine. If you need to sign
in, run `codex login` and choose ChatGPT. Replies count toward your Codex
allowance. Forge does not fall back to an API key for this connection. Codex
uses the assistant’s enabled Forge tools. Enable **Files** for recursive filename
search, listing and reading, **Computer** for commands and desktop control, and
**Web search** for live searches. Computer includes file tools when the assistant
has no separate Files setting. A disabled Files setting stays off. Codex runs in
a temporary directory and uses Forge for local actions. A single search can scan
up to 300 folders and return up to 50 matches. Hidden entries, symlinks and
common build folders are skipped. In the same chat, repeated searches can check
a previously successful folder first. Forge remembers up to 64 folder hints in
memory until it quits and checks the filesystem again each time. An identical
refused prompt stays blocked for the rest of the turn. A one-time approval
never carries over to the next action. Pack MCP servers still require Claude Code.

In **Explore**, choose **Personal Assistant** to start chatting with Clover.
Memory notes wait for review under **Customize → Knowledge**. Ask Clover for a
recurring routine and approve the time and instructions in Forge. No routine
runs on installation. Approved routines run while Forge is open, and their
results are available under the pack's **Activity**.

### Pack chat

Talking to a pack instead of one agent. Built to cost nothing extra on an
ordinary message:

- **Who answers.** A message starting `@Name` goes to that agent. Otherwise
  whoever answered last keeps the thread, and a new chat starts with the
  pack's first active agent. No hidden routing call; the composer shows who
  will reply before you send.
- **Ask the team.** Group messages normally use one assistant. Before sending,
  check **Ask the team** to let it request help, up to three distinct handoffs
  for that message. It sends each teammate a focused brief. Independent requests
  can run together, duplicate requests share a result, and the active assistant
  combines the work into one reply. Each handoff appears in Activity.
- **One shared thread.** Every reply carries its author. An agent sees its
  teammates' earlier replies tagged with their names; on the Claude Code
  runtime, where each agent keeps its own session, it is handed what was said
  since it last spoke (capped at ~6,000 characters).
- **Same safety.** If a teammate read outside content (a page, a file,
  command output), its answer comes back fenced as untrusted and the asking
  agent's next approval is the louder one; a brief written after reading
  outside content carries that flag to the teammate.
- **One-agent packs** open straight into that agent's chat. Paused agents
  are left off the roster and never answer unless you `@` them.

A pack can have its own phone bot too (see below); schedules stay per agent.

Packs you import from someone else arrive with channels, tokens and paired
phones stripped and every MCP server switched off until you've reviewed it.

## Restricted GitHub assistants

In **Create assistant**, choose **Restricted GitHub assistant**, then set
**Permissions**. Start with one repository, an allowed base branch and a
fine-grained GitHub token. Give the token **Contents: Read** and, if this
assistant may request draft PRs, **Pull requests: Read and write**.

This mode uses the Claude API. The assistant can compare existing branches
and request a draft pull request from an existing branch in the same
repository. Forge shows the repository, branches, title and description
before each write. Paired chat approvals are one-time. The assistant has no
shell, browser, merge, push, or teammate tools. Its GitHub grant stays on this
device and is excluded from pack exports and backups.

## Remote control from your phone

Connect a pack or an agent to a Telegram or Discord bot (**Remote →
Connect**), pair your phone, and message it from anywhere —
"find the invoice PDF from last week and send it to me", "run the test suite
and tell me what failed", "open Figma and screenshot the dashboard".

- **Packs or agents.** A pack's bot reaches the whole team: messages go to
  the pack chat, so the right agent answers, `@Name` picks one, and
  teammates help, exactly as at the desk. An agent's bot reaches just that
  agent. The Remote page lists them in two sections, *Packs* and *Agents*;
  each bot is one row (live or not, paired phones, remote control) that
  opens on a tap. With remote control on a pack's bot, only its agents that
  have the Computer skill can act on this Mac. A routine on an agent without
  its own bot reports to its pack's phone.
- **Pairing.** A bot only answers people you pair. Press **Pair a phone** and
  send the one-time `/pair 123456` code to the bot. Codes expire after 10
  minutes, work once, and burn after 5 wrong guesses; everyone else gets a
  refusal and shows up in the Remote activity log.
- **Remote control** (per bot, off by default). With it on, the agent may run
  commands, edit files, look at the screen, click and type. **You are only
  asked about decisions that matter.** Everyday steps, like looking through your
  files or saving a new document or sending you a file, just happen and are listed under Activity.
  Using the screen is asked once per task. Deleting, changing existing files,
  sending anything to someone else and running programs always wait for you, in one plain
  sentence with *Allow*, *Allow 15 min* and *Don't allow*. On Discord, answer
  with the number in the message: `yes 42` or `no 42` (`details 42` shows the
  exact action, `/pending` lists what is waiting). Only the paired account that
  started the task can answer in Discord. The request expires after ten minutes.
  Risky actions proposed after the agent read outside content (a web page, a
  file, command output) ask again even inside the 15 minutes. `/lock` ends the
  window early.
- **Plain messages.** Replies on your phone never contain code, commands or raw
  errors. Ask for the code itself and you get it.
- **Voice notes.** Pick a voice model in **Models → Local → Voice** to turn them
  into text on this Mac, or add a Groq key under Cloud. You confirm the words
  before anything happens.
- **Reply preferences.** Open the Discord connection in Phone access and
  change **Reply without a mention** whenever you like. Turn on **Send Mac
  approvals to this chat** to receive requests for desktop tasks too. Before
  leaving, use **Test approval delivery** and answer from Discord. Keep Forge
  running and use a private channel because the request contains action details.
- **Commands.** `/pending`, `/status`, `/stop`, `/new`, `/screenshot`, `/lock`, `/unpair`.
- **Files both ways.** Send a file or photo to the bot and it lands in
  `~/Downloads/Forge`; ask for one and the agent sends it back.
- **Same conversation everywhere.** A phone thread is a normal conversation in
  the agent's (or the pack's) chat list, streaming live on the desktop.
- **Schedules report to you.** A routine on an agent with a paired phone
  delivers its result there, and any approval it needs goes there too.
- **Stays reachable.** Bots that were live come back when Forge starts, the
  Mac is kept awake while remote control is live (toggle on the Remote page),
  and closing the window keeps Forge running — ⌘Q quits.
- **macOS permissions.** Seeing the screen needs *Screen Recording*; clicking
  and typing need *Accessibility*. The Remote page has buttons that open both.

Both Claude runtimes get the same gate. On the Claude API runtime Forge runs the
tools itself. On the Claude Code runtime Forge serves a loopback MCP endpoint
per run (`src-tauri/src/bridge.rs`, bearer-secret protected) that exposes the
agent's Forge tools — memory, connectors, desktop control, `send_file` — and
answers the CLI's `--permission-prompt-tool`, so every Bash/Write/Edit the CLI
wants goes through the in-app dialog or your phone. Unattended runs with no
phone to ask still have the CLI's machine tools withheld.

Bot tokens, webhooks, paired phones and connector tokens never leave the
device: they are stripped from exported `.gap` files, share codes and backups
(restoring a backup keeps this device's own).

## Test

```bash
pnpm typecheck   # tsc --noEmit
pnpm harness     # isolated turn and Discord scenarios, no account required
pnpm test        # vitest
cd src-tauri && cargo test                        # Rust unit tests
cd src-tauri && cargo test -- --ignored --nocapture  # live Claude Code smoke tests (uses your subscription)
```

Note: never emit JavaScript into `src/`. Vite resolves `.js` before `.ts`, so a
stray artifact silently shadows its own source and the build ships stale code.
`.gitignore` blocks `src/**/*.js` for that reason.

## Build the installer

```bash
CI=true pnpm desktop:build                                  # .app + .dmg for this architecture
CI=true pnpm tauri build --target universal-apple-darwin    # Intel + Apple Silicon in one bundle
```

`CI=true` is not optional on macOS unless you have granted your terminal
Automation access to Finder. The DMG bundler otherwise runs AppleScript to
position icons in the mounted volume, and a terminal without that permission
fails the whole build with `Not authorised to send Apple events to Finder
(-1743)` — after the `.app` has already been built, which makes it look like a
compile failure when it is a privacy prompt that never appeared. `CI=true`
passes `--skip-jenkins` to the bundler, which skips the cosmetic step; the
resulting DMG is functionally identical, just without custom icon positions.

Bundles land in `src-tauri/target/release/bundle/`. Forge is a self-contained
application: no license check and no telemetry. Local builds don't need the
update-signing key; only the CI release build signs update archives.

Three things use the network at runtime, because they are inherent to what
the app does rather than to how it ships:

- **Talking to Claude**, via the API or the local Claude Code CLI.
- **Update checks** against this repo's GitHub Releases.
- **Semantic knowledge search**, which downloads its embedding model
  (~33 MB, `Xenova/bge-small-en-v1.5`) once on first use and caches it. Until
  then — and on a machine that stays offline — retrieval falls back to the
  built-in keyword search automatically. Nothing errors.

### Signing without an Apple Developer account

Every build is ad-hoc signed (`bundle.macOS.signingIdentity: "-"` in
`tauri.conf.json`): Apple's free signature, which seals the whole app. A
**copy built on your own Mac opens with no warning at all**, because it was
never downloaded. A **downloaded** copy shows *“Forge” Not Opened* once;
System Settings → Privacy & Security → **Open Anyway** clears it for good, and
updates installed from inside Forge don't ask again. Removing that one prompt
for downloads needs Apple's paid Developer Program (notarization).

To install a build from your own checkout:

```bash
pnpm tauri build --bundles app
ditto src-tauri/target/release/bundle/macos/Forge.app /Applications/Forge.app
```

### Giving the installer to someone else

The bundle is not code-signed, so macOS Gatekeeper blocks it on a machine that
did not build it. The recipient opens it once with **right-click → Open →
Open**, or you clear the quarantine flag before sending:

```bash
xattr -cr /path/to/Forge.app
```

To remove that step entirely, sign with a Developer ID before distributing —
Tauri picks the identity up from the environment, no project config needed:

```bash
APPLE_SIGNING_IDENTITY="Developer ID Application: You (TEAMID)" pnpm desktop:build
```

## License

[MIT](LICENSE)
