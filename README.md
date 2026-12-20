<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="Runrail" width="84">
</p>

<h1 align="center">Runrail Desktop</h1>

<p align="center">
  <strong>One cockpit for every coding agent.</strong><br>
  Run Claude Code, Codex, GitHub Copilot, Pi, OpenCode, Gemini CLI, Goose, Grok Build, or Runrail's own agent<br>
  with a native IDE, isolated git worktrees, swarm coordination, and every action behind your approval.
</p>

<p align="center">
  <a href="https://github.com/TechDev009/runrail-desktop/actions/workflows/build.yml"><img src="https://github.com/TechDev009/runrail-desktop/actions/workflows/build.yml/badge.svg" alt="Build"></a>
  <a href="https://github.com/TechDev009/runrail-desktop/releases/latest"><img src="https://img.shields.io/github/v/release/TechDev009/runrail-desktop?label=release" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-222225" alt="macOS, Linux, Windows">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-2f6feb.svg" alt="AGPL-3.0"></a>
</p>

<p align="center">
  <a href="https://techdev009.github.io/runrail-desktop/">Website</a> ·
  <a href="#install">Install</a> ·
  <a href="docs/FEATURES.md">Features</a> ·
  <a href="https://github.com/TechDev009/runrail">Runrail Engine</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src=".github/assets/screenshot.png" alt="Redesigned Runrail Desktop showing the unified sidebar, an active thread with a medium-risk approval card, plan progress, context buffers, and side-by-side Review diff pane" width="960">
</p>

<table align="center">
  <tr>
    <td align="center" width="50%">
      <img src=".github/assets/ide-mode.png" alt="Runrail IDE mode with file explorer, syntax-highlighted TypeScript editor, FCG Graph status bar, integrated terminal, and docked agent thread panel" width="100%">
      <sub><strong>IDE mode (⌘E)</strong> — CodeMirror editors, FCG diagnostics, integrated terminals, and your active thread side by side.</sub>
    </td>
    <td align="center" width="50%">
      <img src=".github/assets/swarm-control.png" alt="Runrail Swarm Control coordinating parallel threads with active and waiting states, broadcast bar, and guardrails" width="100%">
      <sub><strong>Swarm Control</strong> — Split work across parallel threads, set guardrails, broadcast instructions, and verify per branch.</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src=".github/assets/office-dark.png" alt="Runrail Office floor showing four projects as rooms with pixel-art agents working, waiting for approval, failing, and done" width="100%">
      <sub><strong>Office floor</strong> — Every project, active agent, subagent, approval, and failure across your machine at a glance.</sub>
    </td>
    <td align="center" width="50%">
      <img src=".github/assets/office-attention.png" alt="Runrail Office Needs attention view collecting approvals waiting across projects" width="100%">
      <sub><strong>Needs attention</strong> — Approvals, questions, and check failures gathered into one focused queue.</sub>
    </td>
  </tr>
</table>

---

## Why Runrail Desktop

Runrail Desktop puts your coding agents, editor, terminals, and diff review in a single local-first window. Every thread runs on a supervised local [Runrail](https://github.com/TechDev009/runrail) engine—using Runrail's own agent loop with any provider you connect, or the coding CLIs you already pay for through their own sign-ins.

| | What you get |
| --- | --- |
| **Agent + IDE in one window** | Flip between Agent mode and the native IDE workspace with `⌘E`: multi-tab CodeMirror editors, split panes, Quick Open (`⌘P`), breadcrumbs, auto-save, live FCG diagnostics, semantic completion, formatting, guarded rename previews, and multi-terminal tabs with **Send to Agent**. |
| **Every tool, one workflow** | Run **Runrail native**, **Claude Code**, **Codex**, **GitHub Copilot**, **Pi**, **OpenCode**, **Gemini CLI**, **Goose**, or **Grok Build** (full access only). Pick the model and reasoning effort per thread and see plan usage beside the composer. |
| **Explicit approvals** | Choose **Plan**, **Ask**, **Auto-edit**, or **Full access** per thread (`Shift-Tab` switches). Approval cards show the exact command, scope, risk badge, and patch preview before anything runs. Set global or project rules, allow for the session, or deny with feedback. |
| **Parallel worktrees & Swarm** | Give any thread its own git worktree, run **Best of N** across competing models or tools, compare diffs and checks side by side, and coordinate active runs from **Swarm Control** with guardrails and broadcasts. |
| **Review & ship** | Stage, unstage, comment inline, run checks, and commit from the Review pane. Browse open GitHub pull requests via your own `gh` login, watch CI checks, fix failures with bounded log excerpts, and post or merge after confirming. |
| **Context Buffers & Verify** | Pin files and diffs or let Runrail auto-attach compact FCG skeletons while tracking your token budget. Run auto-verification gates and rewind to earlier turn checkpoints directly from the status bar. |
| **Bots, Issues & Daemon** | Manage the local Runrail daemon, run persistent project-scoped **Bots** (`SOUL.md` + isolated `bot:<id>` memory), and browse, create, or comment on **GitHub Issues** from the project that owns them. |
| **Works while you're away** | Schedule or PR-trigger **Automations**, browse work by day in **Today**, manage remote SSH hosts in **Machines**, and keep pending work alive from the macOS menu bar after closing the window. |
| **Local & private** | No account and no network telemetry. Optional local usage history is off by default and stays on disk without prompts, transcripts, paths, or credentials. Provider keys live in the OS keychain and never enter the web view. |

See [docs/FEATURES.md](docs/FEATURES.md) for the complete area-by-area breakdown, including Voice/Talk mode, MCP & skill imports, Nifra/Vite/Next.js app starters, Themes (`.rrtheme`), Extensions, and keyboard shortcuts.

---

## Install

Download the installer for your system from the [latest release](https://github.com/TechDev009/runrail-desktop/releases/latest) (verified against `SHA256SUMS.txt` there):

| Platform | Asset | Notes |
| --- | --- | --- |
| **macOS 13+** (Apple silicon) | `Runrail_<version>_aarch64.dmg` | Or Homebrew: `brew install --cask TechDev009/runrail/runrail` |
| **macOS 13+** (Intel) | `Runrail_<version>_x64.dmg` | Or Homebrew: `brew install --cask TechDev009/runrail/runrail` |
| **Linux** (x64 / arm64) | `.deb`, `.rpm`, `.AppImage` | See [docs/LINUX.md](docs/LINUX.md) |
| **Windows 10+** (x64, experimental) | `Runrail_<version>_x64-setup.exe` or `.msi` | Built by CI; see [Windows limitations](#windows-limitations) |

### First-launch notice (unsigned builds)

Release builds are not yet signed by a registered developer certificate:

- **macOS:** Drag Runrail to Applications and open it. When macOS warns that it cannot verify the app, click **Done**, then open **System Settings → Privacy & Security → Open Anyway**—or clear the quarantine attribute in Terminal:

  ```bash
  xattr -dr com.apple.quarantine /Applications/Runrail.app
  ```

- **Windows:** When SmartScreen appears, choose **More info → Run anyway**.
- **Linux:** Packages are unsigned and launch without an OS warning.

Release builds check for updates at launch and every six hours. Updates download only when you click **Install and restart**, and install only if the signature matches the key built into the app.

### Connecting tools & models

- **Existing coding CLIs** (Claude Code, Codex, GitHub Copilot, Pi, OpenCode, Gemini CLI, Goose): install the tool and sign in once; Runrail reuses its existing login.
- **Direct models:** connect a provider in **Settings** using an API key or browser sign-in.

---

## Privacy & Security

Runrail Desktop has **no account** and **no network telemetry**. Optional local usage history is off by default and stores only bounded local counts (never prompts, transcripts, paths, credentials, or account details).

Runrail contacts external services only when you use the corresponding feature:

- **Model providers and coding tools** you connect, using your own sign-ins. Prompts, selected files, and tool output go only to the provider or tool handling that thread.
- **npm**, once, to install the pinned Claude Agent SDK after you allow it (Runrail asks before Claude Code's first message), and when creating a new app from a starter at a fixed version.
- **GitHub**, for update checks, and through your own `gh` login for pull requests, issues, and CI logs.
- **Optional GitHub CI relay**, only when paired. After webhook signature verification, the relay stores only event type, repository, PR number, head commit, optional workflow run details, and timestamp for 24 hours—never raw payloads, logs, review comments, or credentials.
- **Your active model/tool**, when you use **Fix failing checks** or **Watch checks and fix failures**: logs are fetched locally, selected excerpts are added to local thread history, and only those excerpts are sent to that thread's tool.
- **Hugging Face**, only if you download a local Whisper model for dictation.
- **Your phone's push service**, only if you enable phone notifications.

Provider keys and relay pairing tokens are stored in the system keychain (on Linux without a Secret Service keyring, in a user-readable-only plaintext file vault). See [SECURITY.md](SECURITY.md) for the full threat model and trust boundaries.

---

## Nifra in Runrail

[Nifra](https://github.com/nifrajs/nifra) is a TypeScript framework created by the authors of Runrail, and the Runrail engine is built on it. Runrail surfaces Nifra only in these places—each visible and easy to turn off:

| Where | What you see | How to disable |
| --- | --- | --- |
| Create project → New app | Nifra is the first starter (selected by default, labelled Recommended, "By the authors of Runrail"). Vite + React, Next.js, and Empty sit alongside it with their makers. | Pick another starter |
| Threads in a Nifra project | Runrail's own agent receives tools from `nifra mcp` on your `PATH` (docs, examples, and types read without asking; anything else asks first), and Pi receives Nifra instructions and tools. The header displays a **Nifra** badge linking to the switch. | **Settings → General → Nifra in Nifra projects** |
| Settings → MCP servers | A note stating that the Nifra server starts in Nifra projects, with a link to the toggle. | Same switch |

A Nifra project is one that depends on Nifra or has a Nifra config file. Other projects are untouched. Runrail never installs `nifra` and sends no data about it. See the engine's [README](https://github.com/TechDev009/runrail#nifra-in-runrail) for the CLI equivalents.

---

## Experimental

These features pass tests against stand-ins (fake `gh`, mock services, simulated host) but have not yet been validated end-to-end against real external environments. Please [report issues](https://github.com/TechDev009/runrail-desktop/issues):

- Posting pull request reviews and merging on real GitHub.
- Real connector integrations (Jira, Linear, Slack, and others).
- Phone access and access over a tailnet.
- Computer use with real macOS Screen Recording and Accessibility prompts.
- "Run schedules after Quit" from an installed build.
- Compaction in the real app.
- Linux desktop tray, keyring, and Wayland (without a Secret Service keyring, keys fall back to a user-only plaintext file vault).
- Windows desktop builds (compiled by CI, not yet run interactively; see [Windows limitations](#windows-limitations)).
- Unofficial xAI, Kimi, and Meta plan sign-ins (labelled Unofficial; untested against live vendors).

### Windows limitations

Core agent threads, approvals, diffs, the integrated terminal (via Bun ConPTY), and the detached `runraild` daemon (via local Named Pipes) are wired for Windows, but the following gaps remain:

- **Computer use**: No native Windows screen capture or input-injection backend yet.
- **Toast notification clicks**: Windows notifications display and clear via WinRT/PowerShell, but clicking a toast does not yet open the corresponding thread.
- **Installer signing**: Windows `.exe`/`.msi` builds are unsigned (no Authenticode certificate yet), so SmartScreen warns on first launch.
- **Interactive validation**: The Windows integrated terminal (Bun ConPTY), Named Pipe daemon, `taskkill` process-tree teardown, Task Scheduler wake helper, `reg.exe` login entry, `keepawake`, and local Whisper/WASAPI voice input have not yet been validated end-to-end on a live Windows host.

---

## Build from source

Requires [Bun](https://bun.sh) 1.3+, Rust, and a sibling checkout of [Runrail](https://github.com/TechDev009/runrail) (`RUNRAIL_DIR` overrides the path). On macOS, local dictation also needs `cmake` (`brew install cmake`) and Xcode Command Line Tools; Linux dependencies are listed in [docs/LINUX.md](docs/LINUX.md).

```bash
bun install
bun run dev
```

`bun run dev` serves the UI at `http://localhost:1420` against a scripted preview engine (badged **Preview** in the sidebar), so every screen—including Office via `?preview=office`—works without models or credentials. All screenshots in this README were captured from that redesigned preview engine.

For the native desktop app:

```bash
bun run sidecar
bun run tauri dev
```

The sidecar compiles Runrail without the Claude Agent SDK; the engine downloads the version pinned in `bun.lock` once you approve it (on Claude Code's first message, or via **Settings → Agent**). Until then Claude Code runs in print mode without interactive tool approvals. Transparency on the macOS sidebar uses Tauri's `macOSPrivateApi`, which keeps this build outside the Mac App Store.

### Tests & verification

```bash
bun run typecheck
bun test
cargo test --manifest-path src-tauri/Cargo.toml
```

Run end-to-end tests against an isolated debug build (`com.runrail.desktop.e2e`):

```bash
bun run e2e:native
```

Optional flags `--model-runs` (Best of 2 on Claude Code Haiku) and `--setup-run` (plan/execute/review in a scratch repo) use your local Claude Code login.

### Release pipeline

Every push and pull request runs [build.yml](.github/workflows/build.yml): typecheck, tests, and native bundles for macOS (`arm64` / `x64`), Linux (`x64` / `arm64`), and Windows (`x64`), each bundled with its engine built from [TechDev009/runrail](https://github.com/TechDev009/runrail). Version tags assemble draft GitHub releases with the signed update manifest and `SHA256SUMS.txt`. See [docs/RELEASE.md](docs/RELEASE.md) for signing secrets and release steps.

---

## Contributing & License

Issues and pull requests are welcome—see [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Please report security issues privately per [SECURITY.md](SECURITY.md).

Free software licensed under the **GNU Affero General Public License v3.0** (`AGPL-3.0-only`, see [LICENSE](LICENSE)), with an additional permission to combine it with Anthropic's Claude Agent SDK (see [NOTICE](NOTICE)). You may use, modify, and redistribute it for any purpose, including commercial work. If you distribute a modified version, or let others use one over a network, you must offer them its source under the same license.
