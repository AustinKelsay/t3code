import {
  managedNightlyDeniedMessage,
  managedUpdatesMessage,
  type ManagedPolicyDocument,
} from "@t3tools/contracts";
import type { CliReleaseChannel } from "@t3tools/shared/cliRelease";

/**
 * The update mirror the policy sends updates to, or `undefined` for the public releases. It wins
 * over the environment, which a user can set.
 */
export function managedUpdateMirror(document: ManagedPolicyDocument | undefined) {
  const feedUrl = document?.limits?.updates?.feedUrl;
  return feedUrl === undefined || document === undefined
    ? undefined
    : { organization: document.organization, feedUrl };
}

export const P3CODE_ALLOW_UPSTREAM_UPDATES_ENV = "P3CODE_ALLOW_UPSTREAM_UPDATES";

export const P3CODE_UPSTREAM_UPDATE_REFUSAL =
  "Upstream auto-updates are disabled in P3 Code so your fenced fork is not overwritten. Update via scripts/sync-fenced-fork.sh (or set P3CODE_ALLOW_UPSTREAM_UPDATES=1 to override).";

/**
 * Prevents P3 Code from accidentally self-updating to upstream T3 Code releases unless an
 * explicit managed mirror is configured or `P3CODE_ALLOW_UPSTREAM_UPDATES=1` is set.
 */
export function upstreamUpdateGuardrailRefusal(input: {
  readonly document: ManagedPolicyDocument | undefined;
  readonly allowUpstreamUpdates: boolean;
}): string | undefined {
  if (managedUpdateMirror(input.document) !== undefined) return undefined;
  if (input.allowUpstreamUpdates) return undefined;
  return P3CODE_UPSTREAM_UPDATE_REFUSAL;
}

/**
 * Why the managed policy refuses an update a user or maintainer asked for, or `undefined` when it
 * allows it. The server never updates on its own, so `auto` allows every explicit request.
 * Pass `targetChannel` when the caller picks the release; the desktop app gates its own channel.
 */
export function managedUpdateRefusal(
  document: ManagedPolicyDocument | undefined,
  targetChannel?: CliReleaseChannel,
): string | undefined {
  const updates = document?.limits?.updates;
  if (document === undefined || updates === undefined) return undefined;
  if (updates.mode === "off") return managedUpdatesMessage(document.organization);
  if (updates.allowNightly === false && targetChannel !== undefined && targetChannel !== "stable") {
    return managedNightlyDeniedMessage(document.organization);
  }
  return undefined;
}
