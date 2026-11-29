import {
  OrchestratorMcpFailure,
  type ModelSelection,
  type ProjectId,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";

export const FENCING_FILE_NAME = "fencing.json";

export const FencingStateSchema = Schema.Struct({
  privateProviderInstanceIds: Schema.optional(Schema.Array(Schema.String)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  cloudProviderInstanceIds: Schema.optional(Schema.Array(Schema.String)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  fencedProjectIds: Schema.optional(Schema.Array(Schema.String)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  fencedThreadIds: Schema.optional(Schema.Array(Schema.String)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  unfencedThreadIds: Schema.optional(Schema.Array(Schema.String)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});

export type FencingState = typeof FencingStateSchema.Type;

const EMPTY_FENCING_STATE: FencingState = {
  privateProviderInstanceIds: [],
  cloudProviderInstanceIds: [],
  fencedProjectIds: [],
  fencedThreadIds: [],
  unfencedThreadIds: [],
};

export interface ProviderPrivacyHint {
  readonly instanceId: string;
  readonly displayName?: string | undefined;
  readonly driver?: string | undefined;
}

export interface FencableThread {
  readonly id: ThreadId | string;
  readonly projectId: ProjectId | string;
  readonly providerInstanceId?: ProviderInstanceId | string | undefined;
  readonly modelSelection?: Pick<ModelSelection, "instanceId"> | undefined;
  readonly providerInstanceHistory?: ReadonlyArray<ProviderInstanceId | string> | undefined;
}

export type ThreadFenceReason = "thread" | "project" | "provider" | "unfenced" | "open";

export interface ThreadFenceResolution {
  readonly fenced: boolean;
  readonly reason: ThreadFenceReason;
}

export interface FencingSnapshot {
  readonly state: FencingState;
  readonly defaultPrivateProviderInstanceIds: ReadonlyArray<string>;
}

const DEFAULT_PRIVATE_PROVIDER_PATTERN =
  /(?:^|[^a-z0-9])(maple|finite|ollama|lmstudio|llamacpp|llama\.cpp|mlx|local)(?:$|[^a-z0-9])/i;

function isDefaultPrivateProvider(hint: ProviderPrivacyHint): boolean {
  if (DEFAULT_PRIVATE_PROVIDER_PATTERN.test(hint.instanceId)) return true;
  if (hint.displayName && DEFAULT_PRIVATE_PROVIDER_PATTERN.test(hint.displayName)) return true;
  if (hint.driver && DEFAULT_PRIVATE_PROVIDER_PATTERN.test(hint.driver)) return true;
  return false;
}

function isProviderPrivateInState(
  state: FencingState,
  providerInstanceId: string,
  hint?: ProviderPrivacyHint,
): boolean {
  if (state.privateProviderInstanceIds.includes(providerInstanceId)) return true;
  if (state.cloudProviderInstanceIds.includes(providerInstanceId)) return false;
  return isDefaultPrivateProvider(hint ?? { instanceId: providerInstanceId });
}

function resolveThreadFenceInState(
  state: FencingState,
  thread: FencableThread,
  providerHints?: ReadonlyMap<string, ProviderPrivacyHint>,
): ThreadFenceResolution {
  if (state.unfencedThreadIds.includes(thread.id)) {
    return { fenced: false, reason: "unfenced" };
  }
  if (state.fencedThreadIds.includes(thread.id)) {
    return { fenced: true, reason: "thread" };
  }
  if (state.fencedProjectIds.includes(thread.projectId)) {
    return { fenced: true, reason: "project" };
  }
  const providerIds = new Set<string>();
  if (thread.providerInstanceId) providerIds.add(thread.providerInstanceId);
  if (thread.modelSelection?.instanceId) providerIds.add(thread.modelSelection.instanceId);
  for (const historicalId of thread.providerInstanceHistory ?? []) {
    providerIds.add(historicalId);
  }
  for (const providerId of providerIds) {
    if (isProviderPrivateInState(state, providerId, providerHints?.get(providerId))) {
      return { fenced: true, reason: "provider" };
    }
  }
  return { fenced: false, reason: "open" };
}

function isCallerPrivateInState(
  state: FencingState,
  scope: Pick<McpInvocationScope, "thread" | "client">,
  providerHints?: ReadonlyMap<string, ProviderPrivacyHint>,
): boolean {
  if (scope.thread !== undefined) {
    return isProviderPrivateInState(
      state,
      scope.thread.providerInstanceId,
      providerHints?.get(scope.thread.providerInstanceId),
    );
  }
  if (scope.client !== undefined) {
    return scope.client.linked === true && scope.client.callerPrivate === true;
  }
  // In-process local callers with neither a thread nor an external client credential.
  return true;
}

function addUnique(items: ReadonlyArray<string>, value: string): ReadonlyArray<string> {
  return items.includes(value) ? items : [...items, value];
}

function removeValue(items: ReadonlyArray<string>, value: string): ReadonlyArray<string> {
  return items.filter((item) => item !== value);
}

function applySetProviderPrivate(
  state: FencingState,
  providerInstanceId: string,
  isPrivate: boolean,
): FencingState {
  return {
    ...state,
    privateProviderInstanceIds: isPrivate
      ? addUnique(state.privateProviderInstanceIds, providerInstanceId)
      : removeValue(state.privateProviderInstanceIds, providerInstanceId),
    cloudProviderInstanceIds: isPrivate
      ? removeValue(state.cloudProviderInstanceIds, providerInstanceId)
      : addUnique(state.cloudProviderInstanceIds, providerInstanceId),
  };
}

function applySetProjectFenced(
  state: FencingState,
  projectId: string,
  fenced: boolean,
): FencingState {
  return {
    ...state,
    fencedProjectIds: fenced
      ? addUnique(state.fencedProjectIds, projectId)
      : removeValue(state.fencedProjectIds, projectId),
  };
}

function applySetThreadFenced(
  state: FencingState,
  threadId: string,
  fenced: boolean,
): FencingState {
  return {
    ...state,
    fencedThreadIds: fenced
      ? addUnique(state.fencedThreadIds, threadId)
      : removeValue(state.fencedThreadIds, threadId),
    unfencedThreadIds: fenced
      ? removeValue(state.unfencedThreadIds, threadId)
      : addUnique(state.unfencedThreadIds, threadId),
  };
}

function applyResetThreadFence(state: FencingState, threadId: string): FencingState {
  return {
    ...state,
    fencedThreadIds: removeValue(state.fencedThreadIds, threadId),
    unfencedThreadIds: removeValue(state.unfencedThreadIds, threadId),
  };
}

export const FENCED_THREAD_ERROR_MESSAGE =
  "This thread is fenced and cannot be accessed by non-private providers.";

const FENCED_PROJECT_ERROR_MESSAGE =
  "This project is fenced and cannot be accessed by non-private providers.";

const decodeFencingJson = Schema.decodeUnknownEffect(Schema.fromJsonString(FencingStateSchema));

export class FencingService extends Context.Service<
  FencingService,
  {
    readonly getState: Effect.Effect<FencingState>;
    readonly getSnapshot: Effect.Effect<FencingSnapshot>;
    readonly setProviderPrivate: (
      providerInstanceId: string,
      isPrivate: boolean,
    ) => Effect.Effect<FencingSnapshot>;
    readonly setProjectFenced: (
      projectId: string,
      fenced: boolean,
    ) => Effect.Effect<FencingSnapshot>;
    readonly setThreadFenced: (threadId: string, fenced: boolean) => Effect.Effect<FencingSnapshot>;
    readonly resetThreadFence: (threadId: string) => Effect.Effect<FencingSnapshot>;
    readonly isProviderPrivate: (providerInstanceId: string) => Effect.Effect<boolean>;
    readonly isCallerPrivate: (
      scope: Pick<McpInvocationScope, "thread" | "client">,
    ) => Effect.Effect<boolean>;
    readonly isProjectFenced: (projectId: string) => Effect.Effect<boolean>;
    readonly resolveThreadFence: (thread: FencableThread) => Effect.Effect<ThreadFenceResolution>;
    readonly canAccessThread: (
      scope: Pick<McpInvocationScope, "thread" | "client">,
      thread: FencableThread,
    ) => Effect.Effect<boolean>;
    readonly assertCanAccessThread: (
      scope: Pick<McpInvocationScope, "thread" | "client">,
      thread: FencableThread,
    ) => Effect.Effect<void, OrchestratorMcpFailure>;
    readonly assertCanAccessProject: (
      scope: Pick<McpInvocationScope, "thread" | "client">,
      projectId: string,
    ) => Effect.Effect<void, OrchestratorMcpFailure>;
  }
>()("t3/fencing/FencingService") {
  static readonly layerTest = (
    initialState: Partial<FencingState> = {},
    providerHints: ReadonlyArray<ProviderPrivacyHint> = [],
  ) =>
    Layer.effect(
      FencingService,
      makeInMemory({ ...EMPTY_FENCING_STATE, ...initialState }, providerHints),
    );
}

const loadProviderHintsFromRegistry = Effect.gen(function* () {
  const registry = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
  );
  if (registry === undefined) {
    return new Map<string, ProviderPrivacyHint>();
  }
  const providers = yield* registry.getProviders.pipe(Effect.orElseSucceed(() => []));
  return new Map<string, ProviderPrivacyHint>(
    providers.map((provider) => [
      provider.instanceId,
      {
        instanceId: provider.instanceId,
        displayName: provider.label,
        driver: provider.driver,
      },
    ]),
  );
});

function buildService(input: {
  readonly stateRef: Ref.Ref<FencingState>;
  readonly writeLock: Semaphore.Semaphore;
  readonly persist: (state: FencingState) => Effect.Effect<void>;
  readonly getProviderHints: Effect.Effect<ReadonlyMap<string, ProviderPrivacyHint>>;
}): FencingService["Service"] {
  const snapshotFor = (state: FencingState): Effect.Effect<FencingSnapshot> =>
    input.getProviderHints.pipe(
      Effect.map((hints) => ({
        state,
        defaultPrivateProviderInstanceIds: [...hints.values()]
          .filter(isDefaultPrivateProvider)
          .map((hint) => hint.instanceId),
      })),
    );

  const mutate = (fn: (state: FencingState) => FencingState) =>
    input.writeLock.withPermits(1)(
      Effect.gen(function* () {
        const next = yield* Ref.updateAndGet(input.stateRef, fn);
        yield* input.persist(next);
        return yield* snapshotFor(next);
      }),
    );

  const canAccessThread = Effect.fn("FencingService.canAccessThread")(function* (
    scope: Pick<McpInvocationScope, "thread" | "client">,
    thread: FencableThread,
  ) {
    // A thread can always act on itself, even if the user switched a fenced thread to a cloud model.
    if (scope.thread !== undefined && scope.thread.threadId === thread.id) {
      return true;
    }
    const [state, hints] = yield* Effect.all([Ref.get(input.stateRef), input.getProviderHints]);
    if (isCallerPrivateInState(state, scope, hints)) {
      return true;
    }
    return !resolveThreadFenceInState(state, thread, hints).fenced;
  });

  return FencingService.of({
    getState: Ref.get(input.stateRef),
    getSnapshot: Ref.get(input.stateRef).pipe(Effect.flatMap(snapshotFor)),
    setProviderPrivate: (providerInstanceId, isPrivate) =>
      mutate((state) => applySetProviderPrivate(state, providerInstanceId, isPrivate)),
    setProjectFenced: (projectId, fenced) =>
      mutate((state) => applySetProjectFenced(state, projectId, fenced)),
    setThreadFenced: (threadId, fenced) =>
      mutate((state) => applySetThreadFenced(state, threadId, fenced)),
    resetThreadFence: (threadId) => mutate((state) => applyResetThreadFence(state, threadId)),
    isProviderPrivate: (providerInstanceId) =>
      Effect.all([Ref.get(input.stateRef), input.getProviderHints]).pipe(
        Effect.map(([state, hints]) =>
          isProviderPrivateInState(state, providerInstanceId, hints.get(providerInstanceId)),
        ),
      ),
    isCallerPrivate: (scope) =>
      Effect.all([Ref.get(input.stateRef), input.getProviderHints]).pipe(
        Effect.map(([state, hints]) => isCallerPrivateInState(state, scope, hints)),
      ),
    isProjectFenced: (projectId) =>
      Ref.get(input.stateRef).pipe(
        Effect.map((state) => state.fencedProjectIds.includes(projectId)),
      ),
    resolveThreadFence: (thread) =>
      Effect.all([Ref.get(input.stateRef), input.getProviderHints]).pipe(
        Effect.map(([state, hints]) => resolveThreadFenceInState(state, thread, hints)),
      ),
    canAccessThread,
    assertCanAccessThread: (scope, thread) =>
      canAccessThread(scope, thread).pipe(
        Effect.flatMap((allowed) =>
          allowed
            ? Effect.void
            : Effect.fail(
                new OrchestratorMcpFailure({
                  code: "capability_denied",
                  message: FENCED_THREAD_ERROR_MESSAGE,
                }),
              ),
        ),
      ),
    assertCanAccessProject: (scope, projectId) =>
      Effect.all([Ref.get(input.stateRef), input.getProviderHints]).pipe(
        Effect.flatMap(([state, hints]) =>
          isCallerPrivateInState(state, scope, hints) || !state.fencedProjectIds.includes(projectId)
            ? Effect.void
            : Effect.fail(
                new OrchestratorMcpFailure({
                  code: "capability_denied",
                  message: FENCED_PROJECT_ERROR_MESSAGE,
                }),
              ),
        ),
      ),
  });
}

const makeInMemory = Effect.fn("FencingService.makeInMemory")(function* (
  initialState: FencingState,
  providerHints: ReadonlyArray<ProviderPrivacyHint>,
) {
  const stateRef = yield* Ref.make(initialState);
  const writeLock = yield* Semaphore.make(1);
  const hintMap = new Map(providerHints.map((hint) => [hint.instanceId, hint]));
  return buildService({
    stateRef,
    writeLock,
    persist: () => Effect.void,
    getProviderHints: hintMap.size > 0 ? Effect.succeed(hintMap) : loadProviderHintsFromRegistry,
  });
});

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(config.stateDir, FENCING_FILE_NAME);

  const initial = yield* fs.readFileString(filePath).pipe(
    Effect.flatMap(decodeFencingJson),
    Effect.catch((error) =>
      Effect.logDebug("Using empty fencing state", { filePath, error }).pipe(
        Effect.as(EMPTY_FENCING_STATE),
      ),
    ),
  );
  const stateRef = yield* Ref.make<FencingState>(initial);
  const writeLock = yield* Semaphore.make(1);

  const persist = (state: FencingState) =>
    writeFileStringAtomically({
      filePath,
      // @effect-diagnostics-next-line globalJsonInEffect:off - plain schema-validated JSON sidecar.
      contents: `${JSON.stringify(state, null, 2)}\n`,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.catch((error) =>
        Effect.logWarning("Failed to persist fencing state", { filePath, error }),
      ),
    );

  const registry = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
  );
  const getProviderHints: Effect.Effect<ReadonlyMap<string, ProviderPrivacyHint>> =
    registry === undefined
      ? Effect.succeed(new Map())
      : registry.getProviders.pipe(
          Effect.map(
            (providers) =>
              new Map<string, ProviderPrivacyHint>(
                providers.map((provider) => [
                  provider.instanceId,
                  {
                    instanceId: provider.instanceId,
                    displayName: provider.label,
                    driver: provider.driver,
                  },
                ]),
              ),
          ),
          Effect.orElseSucceed(() => new Map<string, ProviderPrivacyHint>()),
        );

  return buildService({
    stateRef,
    writeLock,
    persist,
    getProviderHints,
  });
});

export const layer = Layer.effect(FencingService, make);

export const assertCanAccessThreadIfConfigured = (
  scope: Pick<McpInvocationScope, "thread" | "client">,
  thread: FencableThread,
) =>
  Effect.serviceOption(FencingService).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (fencing) => fencing.assertCanAccessThread(scope, thread),
      }),
    ),
  );

export const assertCanAccessProjectIfConfigured = (
  scope: Pick<McpInvocationScope, "thread" | "client">,
  projectId: string,
) =>
  Effect.serviceOption(FencingService).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (fencing) => fencing.assertCanAccessProject(scope, projectId),
      }),
    ),
  );

export const canAccessThreadIfConfigured = (
  scope: Pick<McpInvocationScope, "thread" | "client">,
  thread: FencableThread,
) =>
  Effect.serviceOption(FencingService).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(true),
        onSome: (fencing) => fencing.canAccessThread(scope, thread),
      }),
    ),
  );

export const isCallerPrivateIfConfigured = (scope: Pick<McpInvocationScope, "thread" | "client">) =>
  Effect.serviceOption(FencingService).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(true),
        onSome: (fencing) => fencing.isCallerPrivate(scope),
      }),
    ),
  );

export const isProjectFencedIfConfigured = (projectId: string) =>
  Effect.serviceOption(FencingService).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(false),
        onSome: (fencing) => fencing.isProjectFenced(projectId),
      }),
    ),
  );

export const resolveThreadFenceIfConfigured = (thread: FencableThread) =>
  Effect.serviceOption(FencingService).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed<ThreadFenceResolution>({ fenced: false, reason: "open" }),
        onSome: (fencing) => fencing.resolveThreadFence(thread),
      }),
    ),
  );

export const isProviderPrivateIfConfigured = (providerInstanceId: string) =>
  Effect.serviceOption(FencingService).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(true),
        onSome: (fencing) => fencing.isProviderPrivate(providerInstanceId),
      }),
    ),
  );
