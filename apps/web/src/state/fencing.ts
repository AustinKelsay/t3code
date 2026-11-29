import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useEffect } from "react";
import { create } from "zustand";

import { readDesktopPrimaryBearerToken } from "../environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary/target";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readPrimaryEnvironmentId, useEnvironmentHttpBaseUrl } from "./environments";
import { environmentSession } from "./session";

export interface FencingState {
  readonly privateProviderInstanceIds: ReadonlyArray<string>;
  readonly cloudProviderInstanceIds: ReadonlyArray<string>;
  readonly fencedProjectIds: ReadonlyArray<string>;
  readonly fencedThreadIds: ReadonlyArray<string>;
  readonly unfencedThreadIds: ReadonlyArray<string>;
}

export interface FencingSnapshot {
  readonly state: FencingState;
  readonly defaultPrivateProviderInstanceIds: ReadonlyArray<string>;
}

export type ThreadFenceReason = "thread" | "project" | "provider" | "unfenced" | "open";

export interface ThreadFenceResolution {
  readonly fenced: boolean;
  readonly reason: ThreadFenceReason;
}

export interface FencableClientThread {
  readonly id: string;
  readonly projectId: string;
  readonly modelSelection?: { readonly instanceId: string } | undefined;
  readonly runtime?: { readonly providerInstanceId?: string | null | undefined } | null | undefined;
  readonly providerInstanceHistory?: ReadonlyArray<string> | undefined;
}

const EMPTY_FENCING_SNAPSHOT: FencingSnapshot = {
  state: {
    privateProviderInstanceIds: [],
    cloudProviderInstanceIds: [],
    fencedProjectIds: [],
    fencedThreadIds: [],
    unfencedThreadIds: [],
  },
  defaultPrivateProviderInstanceIds: [],
};

const KNOWN_CLOUD_DRIVERS: ReadonlySet<string> = new Set([
  "codex",
  "claudeAgent",
  "antigravity",
  "cursor",
  "grok",
  "opencode",
  "kiro",
  "muse",
  "fx",
]);

const DEFAULT_PRIVATE_PROVIDER_PATTERN =
  /(?:^|[^a-z0-9])(maple|finite|ollama|lmstudio|llamacpp|llama\.cpp|mlx)(?:$|[^a-z0-9])/i;

export function isProviderPrivateInSnapshot(
  snapshot: FencingSnapshot | undefined,
  providerInstanceId: string,
  displayName?: string | null,
  driver?: string | null,
): boolean {
  const state = snapshot?.state;
  if (state?.privateProviderInstanceIds.includes(providerInstanceId)) return true;
  if (state?.cloudProviderInstanceIds.includes(providerInstanceId)) return false;
  if (snapshot?.defaultPrivateProviderInstanceIds.includes(providerInstanceId)) return true;
  if (driver && KNOWN_CLOUD_DRIVERS.has(driver)) return false;
  if (DEFAULT_PRIVATE_PROVIDER_PATTERN.test(providerInstanceId)) return true;
  if (displayName && DEFAULT_PRIVATE_PROVIDER_PATTERN.test(displayName)) return true;
  return false;
}

export function isProjectFencedInSnapshot(
  snapshot: FencingSnapshot | undefined,
  projectId: string,
): boolean {
  return snapshot?.state.fencedProjectIds.includes(projectId) === true;
}

export function resolveThreadFenceInSnapshot(
  snapshot: FencingSnapshot | undefined,
  thread: FencableClientThread,
): ThreadFenceResolution {
  const state = snapshot?.state;
  if (state?.unfencedThreadIds.includes(thread.id)) {
    return { fenced: false, reason: "unfenced" };
  }
  if (state?.fencedThreadIds.includes(thread.id)) {
    return { fenced: true, reason: "thread" };
  }
  if (state?.fencedProjectIds.includes(thread.projectId)) {
    return { fenced: true, reason: "project" };
  }
  const providerIds = new Set<string>();
  if (thread.runtime?.providerInstanceId) providerIds.add(thread.runtime.providerInstanceId);
  if (thread.modelSelection?.instanceId) providerIds.add(thread.modelSelection.instanceId);
  for (const id of thread.providerInstanceHistory ?? []) {
    providerIds.add(id);
  }
  for (const providerId of providerIds) {
    if (isProviderPrivateInSnapshot(snapshot, providerId)) {
      return { fenced: true, reason: "provider" };
    }
  }
  return { fenced: false, reason: "open" };
}

function originOf(urlString: string): string | null {
  try {
    return new URL(urlString).origin;
  } catch {
    return null;
  }
}

function readConnectionForEnvironment(environmentId: EnvironmentId) {
  const prepared = appAtomRegistry.get(
    environmentSession.preparedConnectionValueAtom(environmentId),
  );
  return Option.isSome(prepared) ? prepared.value : null;
}

async function resolveAuthorizationForEnvironment(
  environmentId: EnvironmentId,
  baseUrl: string,
): Promise<{
  readonly bearerToken: string | null;
  readonly credentials: RequestCredentials;
} | null> {
  const prepared = readConnectionForEnvironment(environmentId);
  const auth = prepared?.httpAuthorization ?? null;
  if (auth?._tag === "Bearer") {
    return { bearerToken: auth.token, credentials: "omit" };
  }
  if (auth?._tag === "Dpop") {
    // Raw fetch cannot sign DPoP proofs; never fall back to the primary desktop bearer.
    return null;
  }
  const primaryEnvId = readPrimaryEnvironmentId();
  const isPrimary = primaryEnvId !== null && environmentId === primaryEnvId;
  if (isPrimary) {
    const requestOrigin = originOf(baseUrl);
    const primaryOrigin =
      typeof window !== "undefined" ? originOf(resolvePrimaryEnvironmentHttpUrl("/")) : null;
    if (requestOrigin !== null && primaryOrigin !== null && requestOrigin === primaryOrigin) {
      const primaryToken = await readDesktopPrimaryBearerToken().catch(() => null);
      if (primaryToken) {
        return { bearerToken: primaryToken, credentials: "omit" };
      }
      return { bearerToken: null, credentials: "include" };
    }
  }
  // Same-origin browser fallback only; never send credentials across origins.
  if (
    typeof window !== "undefined" &&
    originOf(baseUrl) !== null &&
    originOf(baseUrl) === window.location.origin
  ) {
    return { bearerToken: null, credentials: "include" };
  }
  return null;
}

async function fencingFetch(
  environmentId: EnvironmentId,
  init: RequestInit,
  explicitBaseUrl?: string | null,
): Promise<FencingSnapshot | null> {
  const prepared = readConnectionForEnvironment(environmentId);
  const primaryEnvId = readPrimaryEnvironmentId();
  const baseUrl =
    explicitBaseUrl ??
    prepared?.httpBaseUrl ??
    (primaryEnvId !== null && environmentId === primaryEnvId && typeof window !== "undefined"
      ? resolvePrimaryEnvironmentHttpUrl("/").replace(/\/+$/, "")
      : null);
  if (!baseUrl) return null;

  const auth = await resolveAuthorizationForEnvironment(environmentId, baseUrl);
  if (!auth) return null;

  const url = `${baseUrl.replace(/\/+$/, "")}/api/fencing`;
  const headers = new Headers(init.headers);
  if (auth.bearerToken) {
    headers.set("Authorization", `Bearer ${auth.bearerToken}`);
  }
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(url, {
    ...init,
    headers,
    credentials: auth.credentials,
  });
  if (!response.ok) return null;
  return (await response.json()) as FencingSnapshot;
}

const FAILED_RETRY_COOLDOWN_MS = 5_000;

interface FencingStoreState {
  readonly snapshotsByEnv: Record<string, FencingSnapshot>;
  readonly loadedEnvs: Record<string, boolean>;
  readonly setSnapshot: (environmentId: EnvironmentId, snapshot: FencingSnapshot) => void;
}

const useFencingStore = create<FencingStoreState>((set) => ({
  snapshotsByEnv: {},
  loadedEnvs: {},
  setSnapshot: (environmentId, snapshot) =>
    set((prev) => ({
      snapshotsByEnv: { ...prev.snapshotsByEnv, [environmentId]: snapshot },
      loadedEnvs: { ...prev.loadedEnvs, [environmentId]: true },
    })),
}));

const inflightLoads = new Set<string>();
const lastFailureAtByEnv = new Map<string, number>();

async function refreshFencingSnapshot(
  environmentId: EnvironmentId,
  explicitBaseUrl?: string | null,
): Promise<FencingSnapshot | null> {
  if (inflightLoads.has(environmentId)) {
    return useFencingStore.getState().snapshotsByEnv[environmentId] ?? null;
  }
  const lastFailure = lastFailureAtByEnv.get(environmentId);
  if (lastFailure !== undefined && Date.now() - lastFailure < FAILED_RETRY_COOLDOWN_MS) {
    return useFencingStore.getState().snapshotsByEnv[environmentId] ?? null;
  }
  inflightLoads.add(environmentId);
  try {
    const snapshot = await fencingFetch(environmentId, { method: "GET" }, explicitBaseUrl);
    if (snapshot) {
      lastFailureAtByEnv.delete(environmentId);
      useFencingStore.getState().setSnapshot(environmentId, snapshot);
    } else {
      lastFailureAtByEnv.set(environmentId, Date.now());
    }
    return snapshot;
  } catch {
    lastFailureAtByEnv.set(environmentId, Date.now());
    return null;
  } finally {
    inflightLoads.delete(environmentId);
  }
}

export function readFencingSnapshot(environmentId: EnvironmentId): FencingSnapshot {
  return useFencingStore.getState().snapshotsByEnv[environmentId] ?? EMPTY_FENCING_SNAPSHOT;
}

export function useFencingSnapshot(environmentId: EnvironmentId | null): FencingSnapshot {
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const snapshot = useFencingStore((state) =>
    environmentId ? state.snapshotsByEnv[environmentId] : undefined,
  );
  const loaded = useFencingStore((state) =>
    environmentId ? state.loadedEnvs[environmentId] === true : false,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads sidecar /api/fencing snapshot and retries on transient failure while mounted
  useEffect(() => {
    if (!environmentId || !httpBaseUrl || loaded) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const attemptLoad = () => {
      void refreshFencingSnapshot(environmentId, httpBaseUrl).then((result) => {
        if (cancelled || result !== null) return;
        retryTimer = setTimeout(attemptLoad, FAILED_RETRY_COOLDOWN_MS);
      });
    };
    attemptLoad();
    return () => {
      cancelled = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
    };
  }, [environmentId, httpBaseUrl, loaded]);

  return snapshot ?? EMPTY_FENCING_SNAPSHOT;
}

type FencingMutation =
  | {
      readonly action: "set_provider_private";
      readonly providerInstanceId: string;
      readonly isPrivate: boolean;
    }
  | { readonly action: "set_project_fenced"; readonly projectId: string; readonly fenced: boolean }
  | { readonly action: "set_thread_fenced"; readonly threadId: string; readonly fenced: boolean };

async function mutateFencing(
  environmentId: EnvironmentId,
  mutation: FencingMutation,
): Promise<FencingSnapshot | null> {
  try {
    const snapshot = await fencingFetch(environmentId, {
      method: "POST",
      body: JSON.stringify(mutation),
    });
    if (snapshot) {
      lastFailureAtByEnv.delete(environmentId);
      useFencingStore.getState().setSnapshot(environmentId, snapshot);
    }
    return snapshot;
  } catch {
    return null;
  }
}

export function setProviderPrivate(
  environmentId: EnvironmentId,
  providerInstanceId: string,
  isPrivate: boolean,
) {
  return mutateFencing(environmentId, {
    action: "set_provider_private",
    providerInstanceId,
    isPrivate,
  });
}

export function setProjectFenced(environmentId: EnvironmentId, projectId: string, fenced: boolean) {
  return mutateFencing(environmentId, {
    action: "set_project_fenced",
    projectId,
    fenced,
  });
}

export function setThreadFenced(environmentId: EnvironmentId, threadId: string, fenced: boolean) {
  return mutateFencing(environmentId, {
    action: "set_thread_fenced",
    threadId,
    fenced,
  });
}
