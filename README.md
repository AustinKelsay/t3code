<p align="center">
  <img src="./docs/p3code/p3-icon-192.png" width="80" height="80" alt="P3 Code icon" />
</p>

<h1 align="center">P3 Code</h1>

<p align="center">
  <strong>Plebdev's Practically Private Code</strong> — a privacy-first, fenced coding-agent workspace forked from the open-source T3 Code codebase.
</p>

<p align="center">
  <a href="#what-p3-code-adds">Features</a> ·
  <a href="#development-building--syncing">Build &amp; Sync</a> ·
  <a href="./docs/README.md">Docs</a> ·
  <a href="#documentation-license--trademarks">License &amp; Trademarks</a>
</p>

> [!NOTE]
> **Unofficial Fork Notice:** **P3 Code** is an independent, unofficial fork based on the open-source [T3 Code](https://github.com/pingdotgg/t3code) codebase. It is **not** affiliated with, endorsed by, or maintained by T3 Tools, Inc. See [LICENSE](./LICENSE) and [TRADEMARK.md](./TRADEMARK.md) for details.

<p align="center">
  <img src="./docs/p3code/fencing-workspace.png" width="100%" alt="P3 Code desktop workspace showing fenced threads with lock badges, context menu fencing controls, and a local private model session" />
</p>

P3 Code builds on the MIT-licensed [T3 Code](https://github.com/pingdotgg/t3code) multi-agent control plane with a hard privacy wall around sensitive threads and projects, private background AI defaults, an optional Bots sidebar tab, and fork-safe build and sync tooling.

## What P3 Code Adds

### 1. Thread & Project Fencing (Private-Provider Hard Wall)

Keep sensitive conversations strictly on private/local providers so context never leaks to cloud models or external agents.

- **Thread- and project-level fences:** Fence individual threads or entire projects from the sidebar or settings, backed by fail-closed persistence in a sidecar `fencing.json` file that refuses ordinary writes when corrupt until explicitly recovered (backing up the unreadable file first).
- **Explicit private-provider opt-in:** No provider or text generator is assumed private automatically — mark each trusted local or self-hosted provider and text generator as **Private** in **Settings → Providers**.
- **End-to-end hard wall:** Enforced server-side across thread creation, turns, and model switching (switching a fenced thread to a cloud model in the web UI prompts to unfence it first; stock mobile and other clients are hard-blocked until unfenced), subagent delegation (`delegate_task` and `create_threads` block cloud targets from fenced threads unless explicitly scrubbed and overridden with `allowCloudFromFenced`, and run authorized cloud delegates inside an isolated empty workspace), relay push/Live Activity awareness (fenced threads are never published), MCP boundaries, scheduled tasks, and remote peers.

<p align="center">
  <img src="./docs/p3code/fence-guard-dialog.png" width="100%" alt="Fence guard confirmation dialog warning before switching a fenced thread to a non-private cloud provider" />
</p>

<p align="center">
  <img src="./docs/p3code/settings-providers-privacy.png" width="100%" alt="Settings Providers page showing the Private provider (fenced) toggle and Private versus Cloud badges on text generators" />
</p>

### 2. Fenced Background AI (Text Generation & Voice Cleanup)

Background helpers respect the same privacy boundary as interactive turns.

- **Dedicated private text generation model:** Configure **Private text generation model** under **Settings → Threads** (searchable across settings, with All-environments scope) to power auto-titles, branch names, commit messages, PR descriptions, and voice cleanup on fenced threads and projects.
- **Safe voice handling:** Cloud voice transcription is blocked on fenced threads and whenever fencing context is omitted (such as from an unedited mobile client). When no private text generation model is available, voice post-processing falls back cleanly to the raw transcript plus custom word aliases rather than calling a cloud model.

<p align="center">
  <img src="./docs/p3code/settings-private-text-gen.png" width="100%" alt="Settings Threads page showing the dedicated Private text generation model setting set to Automatic (private)" />
</p>

### 3. Privacy-First Defaults

- **Telemetry off by default:** Product telemetry/analytics and cloud relay OpenTelemetry tracing default to **off**.
- **No upstream feedback from fenced threads:** Feedback submission is **blocked on fenced threads** so private context cannot be sent upstream.

### 4. Optional Bots Sidebar Tab

- **Off by default:** Enable per device under **Settings → General → Sidebar → Bots tab**.
- **Dedicated activity view:** Move bot projects into a separate **Bots** tab ordered by recent activity. This organization is independent of fencing — turning the tab off keeps all bot projects visible in your main **Threads** list without losing their assignments.

<p align="center">
  <img src="./docs/p3code/bots-tab.png" width="100%" alt="P3 Code sidebar showing the optional Bots tab with bot projects ordered by recent activity" />
</p>

### 5. Fork-Safe Updates & Sync Tooling

- **Upstream auto-updates disabled:** Desktop, CLI, and server upstream auto-updates are disabled so official T3 Code releases never overwrite P3 Code.
- **Rebase, test, build & deploy script:** [`./scripts/sync-fenced-fork.sh`](./scripts/sync-fenced-fork.sh) rebases onto `upstream/main`, runs fork guardrail tests, builds macOS/Linux artifacts (and macOS arm64 DMG), installs locally, and optionally deploys across a Tailscale fleet.

## Development, Building & Syncing

Prerequisites: Node `26.13.1` and `pnpm@12.14.0` (see [`package.json`](./package.json)).

### Local development

```bash
pnpm install
pnpm dev
```

### Sync, build, and deploy fork artifacts

```bash
# Rebase onto upstream/main, run fork guardrail tests, and build the desktop bundle
./scripts/sync-fenced-fork.sh

# Also build a macOS arm64 DMG
./scripts/sync-fenced-fork.sh --dmg

# Install the latest built DMG into /Applications/P3 Code.app
./scripts/sync-fenced-fork.sh --install-local

# Skip git rebase; build macOS + Linux artifacts and deploy across Tailscale hosts
./scripts/sync-fenced-fork.sh --no-sync --deploy

# Push the rebased branch to origin (--force-with-lease)
./scripts/sync-fenced-fork.sh --push
```

## Documentation, License & Trademarks

- **Documentation:** See the [upstream documentation index](./docs/README.md) for architecture, provider setup, worktrees, MCP, and remote access guides.
- **Upstream repository:** [github.com/pingdotgg/t3code](https://github.com/pingdotgg/t3code)
- **License:** Source code is licensed under the [MIT License](./LICENSE).
- **Trademarks:** The MIT license applies only to the source code and does not grant rights to T3 Tools, Inc.'s trademarks, logos, or branding. P3 Code is an unofficial, independent fork not affiliated with, endorsed by, or maintained by T3 Tools, Inc. See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.
