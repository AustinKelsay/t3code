# P3 Code Roadmap: Mobile Trade-offs & Stage 2 Outline

This document captures where P3 Code stands after **Stage 1**, the trade-offs of keeping the stock T3 Code mobile app versus maintaining a mobile fork, and a minimal outline of what **Stage 2** could cover in the future.

## Stage 1 Status (Shipped)

Stage 1 puts the privacy boundary on the **server**, so privacy enforcement does not depend on any single client:

- **Server-side hard wall:** Fenced projects and threads refuse non-private providers across thread creation, turns, model switches, subagent delegation (`delegate_task` / `create_threads`), scheduled tasks, and remote peers.
- **Fail-closed defaults:** Explicit Private opt-in for every provider and text generator; cloud voice transcription fails closed whenever fencing context is missing; `fencing.json` corruption halts ordinary writes until explicitly recovered; telemetry and relay tracing default off; fenced threads are omitted from `AgentAwarenessRelay` (push/Live Activities) and blocked from upstream feedback.
- **Desktop & web controls:** Fence badges, sidebar/settings fence toggles, Private provider and Private text generator configuration, per-environment failure toasts with retry, and an "Unfence and switch?" confirmation dialog before moving a fenced thread to a cloud provider.
- **Fleet sync tooling:** [`scripts/sync-fenced-fork.sh`](../../scripts/sync-fenced-fork.sh) supports rebasing, guardrail testing, building, and deploying personal servers and Hermes bot servers (`--deploy --bots`).

Because enforcement lives on the server, **Stage 1 already protects fenced data even when accessed from the stock T3 Code mobile app.**

---

## Stock Mobile App vs. Forking Mobile

### What works safely today with the stock T3 Code mobile app

- Reading and continuing fenced threads on their configured private provider.
- Hard server-side rejection if you accidentally switch a fenced thread to a cloud provider on mobile and hit send (the server blocks the turn before anything leaves the host).
- Fenced thread activity is never sent through `AgentAwarenessRelay` to mobile push notifications or Live Activities.
- Contextless cloud voice transcription requests from mobile fail closed on the server.

### What is missing without a mobile fork

| Area                       | Gap without a mobile fork                                                                               | Practical impact                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Visibility**             | No lock/fence badges in mobile project or thread lists                                                  | You cannot tell at a glance which threads are fenced until you see the model or hit a block error                          |
| **Controls**               | No mobile UI to fence/unfence threads or projects, or toggle Private providers / Private text generator | Fencing changes must be made from P3 Code Desktop or the web UI                                                            |
| **Model-switch UX**        | No "Unfence and switch?" confirmation dialog                                                            | Switching to a cloud model succeeds locally in the composer, then fails with the server's hard-block banner when you send  |
| **Voice dictation**        | Stock mobile does not attach thread/project fencing context to `/api/speech/transcribe`                 | Server fails closed on contextless cloud transcription, so cloud STT from stock mobile is blocked even on unfenced threads |
| **Bots tab**               | No optional Bots sidebar tab                                                                            | Bot projects appear mixed into the standard thread list on mobile                                                          |
| **Corrupt-state recovery** | No mobile banner/button to inspect or recover a corrupt `fencing.json`                                  | Recovery must be triggered from desktop/web or the server API                                                              |

### Trade-offs of forking the mobile app

- **Pros of forking mobile:** Full visual parity (fence badges, fence/unfence actions, "Unfence and switch?" prompt, Bots tab) and context-aware mobile voice transcription so unfenced threads can still use cloud STT cleanly.
- **Cons of forking mobile:**
  - **Rebase & maintenance surface:** Upstream React Native / Expo / native iOS code moves quickly; carrying mobile patches across upstream syncs multiplies merge-conflict work.
  - **Build, signing & distribution overhead:** Requires Apple Developer signing, TestFlight or sideloading pipelines, and manual app updates instead of zero-effort App Store updates.
- **Pragmatic middle ground (current recommendation):** Keep using the **stock T3 Code mobile app** for daily reading and private-provider turns, and use **P3 Code's web UI over Tailscale** on mobile Safari/PWA whenever you need to fence/unfence a thread or adjust provider privacy settings.
- **When to reconsider:** Only fork mobile if daily mobile usage regularly needs native fence toggling, the mobile Bots tab, or context-aware cloud voice dictation that the web UI cannot comfortably cover.

---

## Stage 2 — Minimal Future Outline

Nothing below is required for Stage 1 to be safe; these are the main candidates if/when P3 Code moves into Stage 2:

1. **External tool & integration egress controls on fenced threads**
   - Audit and optionally gate non-local side channels inside fenced sessions: remote MCP servers, web search/fetch tools, external issue trackers (GitHub/Linear/Jira), and git-host PR/comment lookups.
   - Allow marking individual MCP servers as Private vs. External (mirroring provider privacy opt-in).
2. **Local notification & metadata hygiene**
   - Redact or suppress fenced thread titles and message previews in OS desktop notifications and any cross-device status surfaces.
   - Audit diagnostic/export bundles so fenced thread content is never swept into bug reports.
3. **Web/Desktop UX & fleet polish**
   - Add an in-app recovery banner for HTTP `409` corrupt `fencing.json` states (calling `recover_corrupt_state` directly from the UI).
   - Optional fleet provider/fencing parity check command to verify private-provider alignment across linked environments.
4. **Optional mobile fork (only if triggered above)**
   - Keep the mobile diff strictly minimal: fence badges, fence/unfence menu actions, "Unfence and switch?" dialog, fencing context on speech requests, and optional Bots tab.
