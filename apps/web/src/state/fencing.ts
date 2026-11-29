import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useEffect } from "react";
import { create } from "zustand";

import { readDesktopPrimaryBearerToken } from "../environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary/target";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironmentHttpBaseUrl } from "./environments";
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

const DEFAULT_PRIVATE_PROVIDER_PATTERN =
  /(?:^|[^a-z0-9])(maple|finite|ollama|lmstudio|llamacpp|llama\.cpp|mlx|local)(?:$|[^a-z0-9])/i;

export function isProviderPrivateInSnapshot(
  snapshot: FencingSnapshot | undefined,
  providerInstanceId: string,
  displayName?: string | null,
): boolean {
  const state = snapshot?.state;
  if (state?.privateProviderInstanceIds.includes(providerInstanceId)) return true;
  if (state?.cloudProviderInstanceIds.includes(providerInstanceId)) return false;
  if (snapshot?.defaultPrivateProviderInstanceIds.includes(providerInstanceId)) return true;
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

function readHttpBaseUrlForEnvironment(environmentId: EnvironmentId): string | null {
  const prepared = appAtomRegistry.get(
    environmentSession.preparedConnectionValueAtom(environmentId),
  );
  if (Option.isSome(prepared)) {
    return prepared.value.httpBaseUrl;
  }
  if (typeof window !== "undefined") {
    return resolvePrimaryEnvironmentHttpUrl("/").replace(/\/+$/, "");
  }
  return null;
}

async function fencingFetch(
  environmentId: EnvironmentId,
  init: RequestInit,
  explicitBaseUrl?: string | null,
): Promise<FencingSnapshot | null> {
  const baseUrl = explicitBaseUrl ?? readHttpBaseUrlForEnvironment(environmentId);
  if (!baseUrl) return null;
  const url = `${baseUrl.replace(/\/+$/, "")}/api/fencing`;
  const headers = new Headers(init.headers);
  const bearerToken = await readDesktopPrimaryBearerToken().catch(() => null);
  if (bearerToken) {
    headers.set("Authorization", `Bearer ${bearerToken}`);
  }
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(url, {
    ...init,
    headers,
    credentials: bearerToken ? "omit" : "include",
  });
  if (!response.ok) return null;
  return (await response.json()) as FencingSnapshot;
}

interface FencingStoreState {
  readonly snapshotsByEnv: Record<string, FencingSnapshot>;
  readonly loadedEnvs: Record<string, boolean>;
  readonly setSnapshot: (environmentId: EnvironmentId, snapshot: FencingSnapshot) => void;
  readonly markLoaded: (environmentId: EnvironmentId) => void;
}

const useFencingStore = create<FencingStoreState>((set) => ({
  snapshotsByEnv: {},
  loadedEnvs: {},
  setSnapshot: (environmentId, snapshot) =>
    set((prev) => ({
      snapshotsByEnv: { ...prev.snapshotsByEnv, [environmentId]: snapshot },
      loadedEnvs: { ...prev.loadedEnvs, [environmentId]: true },
    })),
  markLoaded: (environmentId) =>
    set((prev) => ({
      loadedEnvs: { ...prev.loadedEnvs, [environmentId]: true },
    })),
}));

const inflightLoads = new Set<string>();

async function refreshFencingSnapshot(
  environmentId: EnvironmentId,
  explicitBaseUrl?: string | null,
): Promise<FencingSnapshot | null> {
  if (inflightLoads.has(environmentId)) {
    return useFencingStore.getState().snapshotsByEnv[environmentId] ?? null;
  }
  inflightLoads.add(environmentId);
  try {
    const snapshot = await fencingFetch(environmentId, { method: "GET" }, explicitBaseUrl);
    if (snapshot) {
      useFencingStore.getState().setSnapshot(environmentId, snapshot);
    } else {
      useFencingStore.getState().markLoaded(environmentId);
    }
    return snapshot;
  } catch {
    useFencingStore.getState().markLoaded(environmentId);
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads sidecar /api/fencing snapshot once per connected environment HTTP base URL
  useEffect(() => {
    if (!environmentId || !httpBaseUrl || loaded) return;
    void refreshFencingSnapshot(environmentId, httpBaseUrl);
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
  | { readonly action: "set_thread_fenced"; readonly threadId: string; readonly fenced: boolean }
  | { readonly action: "reset_thread_fence"; readonly threadId: string };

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
