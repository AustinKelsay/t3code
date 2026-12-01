import {
  ModelSelection,
  OrchestratorMcpFailure,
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
import * as ServerSettings from "../serverSettings.ts";

export const FENCING_FILE_NAME = "fencing.json";

export class RequirePrivateTextGeneration extends Context.Reference<boolean>(
  "t3/fencing/RequirePrivateTextGeneration",
  { defaultValue: () => false },
) {}

export class FencingPersistenceError extends Schema.TaggedError<FencingPersistenceError>()(
  "FencingPersistenceError",
  {
    operation: Schema.Literals(["read", "write"]),
    filePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} fencing state at ${this.filePath}.`;
  }
}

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
  // Sidebar placement only: a bot project is fenced by the lists above, never by this one.
  botProjectIds: Schema.optional(Schema.Array(Schema.String)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  // Dedicated private model override for background text generation on fenced threads/projects.
  privateTextGenerationModelSelection: Schema.optional(Schema.NullOr(ModelSelection)).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
});

export type FencingState = typeof FencingStateSchema.Type;

const EMPTY_FENCING_STATE: FencingState = {
  privateProviderInstanceIds: [],
  cloudProviderInstanceIds: [],
  fencedProjectIds: [],
  fencedThreadIds: [],
  unfencedThreadIds: [],
  botProjectIds: [],
  privateTextGenerationModelSelection: null,
};

export interface ProviderPrivacyHint {
  readonly instanceId: string;
  readonly displayName?: string | undefined;
  readonly driver?: string | undefined;
  readonly baseUrl?: string | undefined;
}

export interface FencableThread {
  readonly id: ThreadId | string;
  readonly projectId: ProjectId | string;
  readonly providerInstanceId?: ProviderInstanceId | string | undefined;
  readonly modelSelection?: Pick<ModelSelection, "instanceId"> | undefined;
  readonly providerInstanceHistory?: ReadonlyArray<ProviderInstanceId | string> | undefined;
}

export type ThreadFenceReason = "thread" | "project" | "provider" | "unfenced" | "open" | "corrupt";

export interface ThreadFenceResolution {
  readonly fenced: boolean;
  readonly reason: ThreadFenceReason;
}

export interface FencingSnapshot {
  readonly state: FencingState;
  readonly defaultPrivateProviderInstanceIds: ReadonlyArray<string>;
}

/** Hosted cloud providers excluded from default fencing (Anthropic, OpenAI, Google, OpenCode, Grok, Cursor). */
const KNOWN_CLOUD_DRIVERS: ReadonlySet<string> = new Set([
  "codex",
  "claudeAgent",
  "antigravity",
  "opencode",
  "grok",
  "cursor",
]);

/** Fallback instance-ID match for those cloud providers when driver metadata is unavailable. */
const KNOWN_CLOUD_INSTANCE_PATTERN =
  /^(?:codex|claudeagent|antigravity|opencode|grok|cursor)(?:$|[_\-.:])/i;

/** Known cloud API host suffixes for standalone text generators (default non-private). */
const KNOWN_CLOUD_TEXT_GENERATOR_HOST_SUFFIXES: ReadonlyArray<string> = [
  "openai.com",
  "anthropic.com",
  "openrouter.ai",
  "groq.com",
  "googleapis.com",
  "x.ai",
  "mistral.ai",
  "together.xyz",
  "fireworks.ai",
  "deepseek.com",
  "perplexity.ai",
  "cohere.com",
  "cohere.ai",
  "cerebras.ai",
  "sambanova.ai",
  "moonshot.cn",
  "moonshot.ai",
  "minimax.chat",
  "minimaxi.com",
  "z.ai",
  "bigmodel.cn",
  "aliyuncs.com",
  "openai.azure.com",
  "inference.ai.azure.com",
  "models.github.ai",
  "githubcopilot.com",
  "amazonaws.com",
  "baseten.co",
  "replicate.com",
  "novita.ai",
  "hyperbolic.xyz",
  "deepinfra.com",
  "siliconflow.cn",
  "chutes.ai",
];

function isKnownCloudBaseUrl(baseUrl: string): boolean {
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase();
    return KNOWN_CLOUD_TEXT_GENERATOR_HOST_SUFFIXES.some(
      (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`),
    );
  } catch {
    return false;
  }
}

/** Every provider except the explicit cloud providers/hosts defaults to private (fenced). */
function isDefaultPrivateProvider(hint: ProviderPrivacyHint): boolean {
  if (hint.driver && KNOWN_CLOUD_DRIVERS.has(hint.driver)) {
    return false;
  }
  if (hint.baseUrl) {
    return !isKnownCloudBaseUrl(hint.baseUrl);
  }
  if (KNOWN_CLOUD_INSTANCE_PATTERN.test(hint.instanceId)) {
    return false;
  }
  return true;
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
  corrupt = false,
): ThreadFenceResolution {
  if (corrupt) {
    return { fenced: true, reason: "corrupt" };
  }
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
  corrupt = false,
): boolean {
  if (corrupt) {
    return false;
  }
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

function applySetProjectBot(state: FencingState, projectId: string, bot: boolean): FencingState {
  return {
    ...state,
    botProjectIds: bot
      ? addUnique(state.botProjectIds, projectId)
      : removeValue(state.botProjectIds, projectId),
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

function applySetPrivateTextGenerationModelSelection(
  state: FencingState,
  selection: ModelSelection | null,
): FencingState {
  return {
    ...state,
    privateTextGenerationModelSelection: selection,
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
    ) => Effect.Effect<FencingSnapshot, FencingPersistenceError>;
    readonly setProjectFenced: (
      projectId: string,
      fenced: boolean,
    ) => Effect.Effect<FencingSnapshot, FencingPersistenceError>;
    readonly setThreadFenced: (
      threadId: string,
      fenced: boolean,
    ) => Effect.Effect<FencingSnapshot, FencingPersistenceError>;
    readonly setProjectBot: (
      projectId: string,
      bot: boolean,
    ) => Effect.Effect<FencingSnapshot, FencingPersistenceError>;
    readonly resetThreadFence: (
      threadId: string,
    ) => Effect.Effect<FencingSnapshot, FencingPersistenceError>;
    readonly setPrivateTextGenerationModelSelection: (
      selection: ModelSelection | null,
    ) => Effect.Effect<FencingSnapshot, FencingPersistenceError>;
    readonly getPrivateTextGenerationModelSelection: Effect.Effect<ModelSelection | null>;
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
    options?: {
      readonly persist?: (state: FencingState) => Effect.Effect<void, FencingPersistenceError>;
      readonly corrupt?: boolean;
    },
  ) =>
    Layer.effect(
      FencingService,
      makeInMemory({ ...EMPTY_FENCING_STATE, ...initialState }, providerHints, options),
    );
}

const buildProviderHintsFromServices = Effect.fn("FencingService.buildProviderHintsFromServices")(
  function* (
    registry: ProviderRegistry.ProviderRegistry["Service"] | undefined,
    settingsService: ServerSettings.ServerSettingsService["Service"] | undefined,
  ): Effect.fn.Return<ReadonlyMap<string, ProviderPrivacyHint>> {
    const hints = new Map<string, ProviderPrivacyHint>();
    if (registry !== undefined) {
      const providers = yield* registry.getProviders.pipe(Effect.orElseSucceed(() => []));
      for (const provider of providers) {
        hints.set(provider.instanceId, {
          instanceId: provider.instanceId,
          displayName: provider.displayName,
          driver: provider.driver,
        });
      }
    }
    if (settingsService !== undefined) {
      const settings = yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (settings !== null) {
        for (const [id, config] of Object.entries(settings.textGenerators)) {
          hints.set(id, {
            instanceId: id,
            displayName: config.label,
            baseUrl: config.baseUrl,
          });
        }
      }
    }
    return hints;
  },
);

const loadProviderHintsFromRegistry = Effect.gen(function* () {
  const registry = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
  );
  const settingsService = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  return yield* buildProviderHintsFromServices(registry, settingsService);
});

function buildService(input: {
  readonly stateRef: Ref.Ref<FencingState>;
  readonly corruptRef: Ref.Ref<boolean>;
  readonly writeLock: Semaphore.Semaphore;
  readonly persist: (state: FencingState) => Effect.Effect<void, FencingPersistenceError>;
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
        const current = yield* Ref.get(input.stateRef);
        const next = fn(current);
        // Persist BEFORE committing to memory so a failed save never claims to be active.
        yield* input.persist(next);
        yield* Ref.set(input.stateRef, next);
        yield* Ref.set(input.corruptRef, false);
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
    const [state, corrupt, hints] = yield* Effect.all([
      Ref.get(input.stateRef),
      Ref.get(input.corruptRef),
      input.getProviderHints,
    ]);
    if (corrupt) {
      return false;
    }
    if (isCallerPrivateInState(state, scope, hints, corrupt)) {
      return true;
    }
    return !resolveThreadFenceInState(state, thread, hints, corrupt).fenced;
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
    // A write replaces an unreadable file and lifts its fail-closed state; only a privacy change may.
    setProjectBot: (projectId, bot) =>
      Ref.get(input.corruptRef).pipe(
        Effect.flatMap((corrupt) =>
          corrupt
            ? Effect.fail(
                new FencingPersistenceError({
                  operation: "read",
                  filePath: FENCING_FILE_NAME,
                  cause: "The fencing file could not be read.",
                }),
              )
            : mutate((state) => applySetProjectBot(state, projectId, bot)),
        ),
      ),
    resetThreadFence: (threadId) => mutate((state) => applyResetThreadFence(state, threadId)),
    setPrivateTextGenerationModelSelection: (selection) =>
      Ref.get(input.corruptRef).pipe(
        Effect.flatMap((corrupt) =>
          corrupt
            ? Effect.fail(
                new FencingPersistenceError({
                  operation: "read",
                  filePath: FENCING_FILE_NAME,
                  cause: "The fencing file could not be read.",
                }),
              )
            : mutate((state) => applySetPrivateTextGenerationModelSelection(state, selection)),
        ),
      ),
    getPrivateTextGenerationModelSelection: Effect.all([
      Ref.get(input.stateRef),
      Ref.get(input.corruptRef),
    ]).pipe(
      Effect.map(([state, corrupt]) =>
        corrupt ? null : (state.privateTextGenerationModelSelection ?? null),
      ),
    ),
    isProviderPrivate: (providerInstanceId) =>
      Effect.all([Ref.get(input.stateRef), Ref.get(input.corruptRef), input.getProviderHints]).pipe(
        Effect.map(([state, corrupt, hints]) =>
          corrupt
            ? false
            : isProviderPrivateInState(state, providerInstanceId, hints.get(providerInstanceId)),
        ),
      ),
    isCallerPrivate: (scope) =>
      Effect.all([Ref.get(input.stateRef), Ref.get(input.corruptRef), input.getProviderHints]).pipe(
        Effect.map(([state, corrupt, hints]) =>
          isCallerPrivateInState(state, scope, hints, corrupt),
        ),
      ),
    isProjectFenced: (projectId) =>
      Effect.all([Ref.get(input.stateRef), Ref.get(input.corruptRef)]).pipe(
        Effect.map(([state, corrupt]) => corrupt || state.fencedProjectIds.includes(projectId)),
      ),
    resolveThreadFence: (thread) =>
      Effect.all([Ref.get(input.stateRef), Ref.get(input.corruptRef), input.getProviderHints]).pipe(
        Effect.map(([state, corrupt, hints]) =>
          resolveThreadFenceInState(state, thread, hints, corrupt),
        ),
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
      Effect.all([Ref.get(input.stateRef), Ref.get(input.corruptRef), input.getProviderHints]).pipe(
        Effect.flatMap(([state, corrupt, hints]) =>
          !corrupt &&
          (isCallerPrivateInState(state, scope, hints, corrupt) ||
            !state.fencedProjectIds.includes(projectId))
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
  options?: {
    readonly persist?: (state: FencingState) => Effect.Effect<void, FencingPersistenceError>;
    readonly corrupt?: boolean;
  },
) {
  const stateRef = yield* Ref.make(initialState);
  const corruptRef = yield* Ref.make(options?.corrupt === true);
  const writeLock = yield* Semaphore.make(1);
  const hintMap = new Map(providerHints.map((hint) => [hint.instanceId, hint]));
  return buildService({
    stateRef,
    corruptRef,
    writeLock,
    persist: options?.persist ?? (() => Effect.void),
    getProviderHints: hintMap.size > 0 ? Effect.succeed(hintMap) : loadProviderHintsFromRegistry,
  });
});

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(config.stateDir, FENCING_FILE_NAME);

  const loaded = yield* fs.readFileString(filePath).pipe(
    Effect.flatMap(decodeFencingJson),
    Effect.map((state) => ({ state, corrupt: false as const })),
    Effect.catch((error) => {
      if (
        typeof error === "object" &&
        error !== null &&
        "_tag" in error &&
        error._tag === "PlatformError" &&
        "reason" in error &&
        typeof error.reason === "object" &&
        error.reason !== null &&
        "_tag" in error.reason &&
        error.reason._tag === "NotFound"
      ) {
        return Effect.succeed({ state: EMPTY_FENCING_STATE, corrupt: false as const });
      }
      // Fail closed when an existing fencing sidecar cannot be read or decoded.
      return Effect.logError(
        "Failed to load fencing.json; failing closed for all non-private callers until repaired.",
        { filePath, error },
      ).pipe(Effect.as({ state: EMPTY_FENCING_STATE, corrupt: true as const }));
    }),
  );

  const stateRef = yield* Ref.make<FencingState>(loaded.state);
  const corruptRef = yield* Ref.make<boolean>(loaded.corrupt);
  const writeLock = yield* Semaphore.make(1);

  const persist = (state: FencingState): Effect.Effect<void, FencingPersistenceError> =>
    writeFileStringAtomically({
      filePath,
      // @effect-diagnostics-next-line globalJsonInEffect:off - plain schema-validated JSON sidecar.
      contents: `${JSON.stringify(state, null, 2)}\n`,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new FencingPersistenceError({
            operation: "write",
            filePath,
            cause,
          }),
      ),
    );

  const registry = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
  );
  const settingsService = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  const getProviderHints = buildProviderHintsFromServices(registry, settingsService);

  return buildService({
    stateRef,
    corruptRef,
    writeLock,
    persist,
    getProviderHints,
  });
});

export const layer = Layer.effect(FencingService, make);

export const isFencingConfigured = Effect.serviceOption(FencingService).pipe(
  Effect.map(Option.isSome),
);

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

export const getPrivateTextGenerationModelSelectionIfConfigured = Effect.serviceOption(
  FencingService,
).pipe(
  Effect.flatMap(
    Option.match({
      onNone: () => Effect.succeed<ModelSelection | null>(null),
      onSome: (fencing) => fencing.getPrivateTextGenerationModelSelection,
    }),
  ),
);

const fencedCloudCrossingMessage = (providerInstanceId: string) =>
  `This thread is fenced and '${providerInstanceId}' is a non-private (cloud) provider. Pick a private provider, or follow the 'unfenced' skill (~/.agents/skills/unfenced/SKILL.md) to scrub sensitive data from your brief and retry with allowCloudFromFenced: true.`;

const fencedRawHistoryCloudMessage = (providerInstanceId: string) =>
  `This thread is fenced and '${providerInstanceId}' is a non-private (cloud) provider. Agents cannot switch a fenced thread to a cloud model or merge raw fenced history into a cloud thread. Ask the user to make this change in the UI, or follow the 'unfenced' skill (~/.agents/skills/unfenced/SKILL.md) and send a scrubbed brief via delegate_task.`;

export const assertCanCrossToCloudFromFencedIfConfigured = Effect.fn(
  "FencingService.assertCanCrossToCloudFromFencedIfConfigured",
)(function* (input: {
  readonly sourceFenced: boolean;
  readonly targetProviderInstanceId: string;
  readonly allowCloudFromFenced?: boolean | undefined;
}) {
  if (!input.sourceFenced || input.allowCloudFromFenced === true) return;
  if (!(yield* isFencingConfigured)) return;
  const targetPrivate = yield* isProviderPrivateIfConfigured(input.targetProviderInstanceId);
  if (targetPrivate) return;
  return yield* new OrchestratorMcpFailure({
    code: "capability_denied",
    message: fencedCloudCrossingMessage(input.targetProviderInstanceId),
  });
});

export const assertCanTransferRawHistoryToProviderIfConfigured = Effect.fn(
  "FencingService.assertCanTransferRawHistoryToProviderIfConfigured",
)(function* (input: { readonly sourceFenced: boolean; readonly targetProviderInstanceId: string }) {
  if (!input.sourceFenced) return;
  if (!(yield* isFencingConfigured)) return;
  const targetPrivate = yield* isProviderPrivateIfConfigured(input.targetProviderInstanceId);
  if (targetPrivate) return;
  return yield* new OrchestratorMcpFailure({
    code: "capability_denied",
    message: fencedRawHistoryCloudMessage(input.targetProviderInstanceId),
  });
});
