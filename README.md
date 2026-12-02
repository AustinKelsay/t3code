<p align="center">
  <img src="./docs/p3code/p3-icon-192.png" width="80" height="80" alt="P3 Code icon" />
</p>

<h1 align="center">P3 Code</h1>

<p align="center">
  <strong>Plebdev's Practically Private Code</strong> — a privacy-first fork of <a href="https://github.com/pingdotgg/t3code">T3 Code</a> with a hard wall between private and cloud agents.
</p>

<p align="center">
  <a href="#what-p3-code-adds">Features</a> ·
  <a href="#build--sync">Build &amp; Sync</a> ·
  <a href="./docs/p3code/ROADMAP.md">Roadmap</a> ·
  <a href="#license--trademarks">License &amp; Trademarks</a>
</p>

> [!NOTE]
> **Unofficial Fork:** **P3 Code** is an independent fork of the MIT-licensed [T3 Code](https://github.com/pingdotgg/t3code) codebase and is **not** affiliated with, endorsed by, or maintained by T3 Tools, Inc. See [LICENSE](./LICENSE) and [TRADEMARK.md](./TRADEMARK.md).

<p align="center">
  <img src="./docs/p3code/fencing-workspace.png" width="100%" alt="P3 Code workspace showing amber lock badges on fenced threads, the right-click Unfence thread menu, and a local private model session" />
  <sub><em>Fenced threads show an amber lock badge and stay on private providers. Right-click any thread (or use the Command Palette) to fence or unfence it.</em></sub>
</p>

---

## What P3 Code Adds

### 1. Thread & Project Fencing

- **Fence a thread:** Right-click any thread in the sidebar (or open the Command Palette) → **Fence thread** / **Unfence thread**.
- **Fence a project:** In folder view (**Settings → Labs → Boring sidebar**), right-click a project folder → **Fence project**. Every thread inside inherits the fence.
- **Fail-closed persistence:** Fence state lives in a sidecar `fencing.json`. If the file is unreadable or corrupt, normal writes stop until it is explicitly backed up and reset.

<p align="center">
  <img src="./docs/p3code/project-fencing.png" width="100%" alt="Sidebar folder view showing a fenced personal-vault project with an amber lock badge, inherited thread locks, and the project folder context menu with Unfence project and Move project to Bots" />
  <sub><em>Folder view: fenced projects show an amber lock on the folder header, and right-clicking exposes <strong>Fence / Unfence project</strong> and <strong>Move project to Bots</strong>.</em></sub>
</p>

---

### 2. Private-Provider Hard Wall

- **Explicit unfence before switching:** Picking a cloud model on a fenced thread prompts you to unfence it first — **Cancel** keeps it locked on private providers.
- **Enforced server-side everywhere:**
  - **Turns & model switches:** Unedited clients (such as stock mobile) are hard-blocked server-side until the thread or project is unfenced.
  - **Subagents & new threads:** `delegate_task` and `create_threads` block cloud targets from fenced threads unless explicitly scrubbed and overridden with `allowCloudFromFenced` — and run authorized cloud delegates in an isolated empty workspace.
  - **Relay, MCP & schedules:** Fenced threads are never published to push/Live Activity relays, and fences are enforced across MCP toolkits, scheduled tasks, and linked remote environments.

<p align="center">
  <img src="./docs/p3code/fence-guard-dialog.png" width="100%" alt="Confirmation modal asking whether to unfence a fenced thread before switching to Codex" />
  <sub><em>Switching a fenced thread to a cloud provider requires explicitly unfencing it first.</em></sub>
</p>

---

### 3. Explicit Private Opt-In

- **Where:** **Settings → Providers**
- **How it works:** Nothing is assumed private automatically. Enable **Private provider (fenced)** on trusted local or self-hosted providers, and toggle **Private** / **Cloud** directly on each text generator.

<p align="center">
  <img src="./docs/p3code/settings-providers-privacy.png" width="100%" alt="Settings Providers page showing the Private provider (fenced) switch and Private vs Cloud toggle buttons on text generators" />
  <sub><em>Opt each provider and text generator into <strong>Private</strong> mode explicitly.</em></sub>
</p>

---

### 4. Private Background AI & Voice

- **Where:** **Settings → Threads → Private text generation model** (searchable; supports All-environments scope)
- **What it powers:** Auto-titles, branch names, commit messages, PR descriptions, and voice cleanup on fenced threads and projects.
- **Safe voice fallback:** Cloud transcription is blocked on fenced threads and contextless requests. If no private text model is configured, voice cleanup falls back to the raw transcript plus your word aliases instead of calling a cloud model.

<p align="center">
  <img src="./docs/p3code/settings-private-text-gen.png" width="100%" alt="Settings Threads page showing the Private text generation model picker set to Automatic (private)" />
  <sub><em><strong>Automatic (private)</strong> picks an enabled private text generator or private provider for background helpers.</em></sub>
</p>

---

### 5. Private-First Remote Access (T3 Connect Off by Default)

Upstream nudges users into **T3 Connect**, routing traffic and pairing through third-party cloud relays (`*.t3.codes`) and Clerk OAuth. P3 Code closes that hole by default:

- **Hard kill-switch:** T3 Connect is disabled across server, CLI, desktop, and web — including refusing relay link APIs (`403`) and blocking leftover saved tunnels in `~/.t3/userdata/secrets` from auto-reconnecting on startup.
- **Your own tunnel first:** `t3 up` defaults to **Local network & Tailnet** (`--lan`), and onboarding points to **Tailscale HTTPS** (`t3 pair --tailscale`), **LAN QR pairing**, or **SSH**.
- **Explicit opt-in:** Set `P3CODE_ENABLE_T3_CONNECT=1` (plus `VITE_P3CODE_ENABLE_T3_CONNECT=1` when building web) if you intentionally want T3 Connect.

<p align="center">
  <img src="./docs/p3code/settings-private-remote-access.png" width="100%" alt="Settings Sharing and access showing T3 Connect third-party cloud relay disabled by default in P3 Code" />
  <sub><em><strong>Settings → Sharing &amp; access</strong> keeps remote access on Tailscale HTTPS, LAN, or SSH and clearly marks T3 Connect <strong>Disabled in P3 Code</strong>.</em></sub>
</p>

---

### 6. Optional Bots Sidebar Tab

- **Turn it on:** **Settings → General → Sidebar → Bots tab** (off by default, per device).
- **Move projects:** Right-click any thread or project folder → **Move project to Bots** / **Move project to Threads**.
- **Independent of fencing:** Keeps bot projects in a separate **Bots** tab ordered by recent activity; turning the tab off shows them back in **Threads** without losing their assignments.

<p align="center">
  <img src="./docs/p3code/settings-bots-tab.png" width="100%" alt="Settings General Sidebar section showing the opt-in Bots tab toggle" />
  <sub><em>Enable the <strong>Bots tab</strong> per device in <strong>Settings → General → Sidebar</strong>.</em></sub>
</p>

<p align="center">
  <img src="./docs/p3code/bots-tab.png" width="100%" alt="P3 Code sidebar showing the Threads and Bots tab switcher with bot projects ordered by recent activity and a fenced bot showing an amber lock" />
  <sub><em>The <strong>Bots</strong> tab orders bot projects by recent activity while preserving per-project and per-thread fences.</em></sub>
</p>

---

### 7. Privacy-First Defaults & Fork-Safe Updates

- **Telemetry off by default:** Product analytics and cloud relay OpenTelemetry tracing default to **off**.
- **No upstream feedback from fenced threads:** Feedback submission is blocked on fenced threads.
- **Upstream auto-updates disabled:** Desktop, CLI, and server auto-updaters are turned off so official T3 Code releases never overwrite P3 Code.

---

## Build & Sync

Requires Node `26.13.1` and `pnpm@12.14.0` (see [`package.json`](./package.json)).

```bash
# Local dev
pnpm install
pnpm dev

# Rebase onto upstream/main, run fork guardrail tests, and build the desktop bundle
./scripts/sync-fenced-fork.sh

# Build macOS arm64 DMG and install to /Applications/P3 Code.app
./scripts/sync-fenced-fork.sh --dmg --install-local

# Build macOS + Linux artifacts and deploy across Tailscale hosts (+ Hermes bot servers)
./scripts/sync-fenced-fork.sh --deploy --bots --push
```

---

## License & Trademarks

- **Fork roadmap:** [docs/p3code/ROADMAP.md](./docs/p3code/ROADMAP.md)
- **Upstream docs & repo:** [docs/README.md](./docs/README.md) · [github.com/pingdotgg/t3code](https://github.com/pingdotgg/t3code)
- **License:** Source code is MIT-licensed ([LICENSE](./LICENSE)).
- **Trademarks:** The MIT license does not grant rights to T3 Tools, Inc.'s trademarks, logos, or branding. See [TRADEMARK.md](./TRADEMARK.md).
