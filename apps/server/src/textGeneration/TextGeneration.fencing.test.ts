import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as FencingService from "../fencing/FencingService.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as TextGeneration from "./TextGeneration.ts";
import * as TextGenerators from "./TextGenerators.ts";

const CLOUD_PROVIDER_ID = ProviderInstanceId.make("codex");
const PRIVATE_PROVIDER_ID = ProviderInstanceId.make("maple_work");
const CLOUD_GENERATOR_ID = ProviderInstanceId.make("openai_gen");
const PRIVATE_GENERATOR_ID = ProviderInstanceId.make("local_ollama");
const FENCED_PROJECT_ID = ProjectId.make("project-fenced");
const OPEN_PROJECT_ID = ProjectId.make("project-open");

function makeSnapshot(input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ServerProvider["driver"];
  readonly modelSlug: string;
}): ServerProvider {
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    provider: input.driver,
    label: input.instanceId,
    displayName: input.instanceId,
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-01T00:00:00.000Z",
    supportsTextGeneration: true,
    models: [
      {
        slug: input.modelSlug,
        name: input.modelSlug,
        isCustom: false,
        supportsTextGeneration: true,
      },
    ],
    slashCommands: [],
    skills: [],
  } as unknown as ServerProvider;
}

function makeTestLayer(options: {
  readonly called: Ref.Ref<Array<string>>;
  readonly snapshots: ReadonlyArray<ServerProvider>;
  readonly textGenerators?: Record<
    string,
    {
      readonly baseUrl: string;
      readonly enabled: boolean;
      readonly models?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
    }
  >;
  readonly fencingState?: Partial<FencingService.FencingState>;
  readonly providerHints?: ReadonlyArray<FencingService.ProviderPrivacyHint>;
}) {
  const providerInstances: Record<
    string,
    { readonly driver: ServerProvider["driver"]; readonly enabled: boolean }
  > = {};
  for (const snapshot of options.snapshots) {
    providerInstances[snapshot.instanceId] = { driver: snapshot.driver, enabled: snapshot.enabled };
  }

  const textGeneratorSettings: Record<
    string,
    { readonly kind: "openaiCompatible"; readonly baseUrl: string; readonly enabled: boolean }
  > = {};
  for (const [id, cfg] of Object.entries(options.textGenerators ?? {})) {
    textGeneratorSettings[id] = {
      kind: "openaiCompatible",
      baseUrl: cfg.baseUrl,
      enabled: cfg.enabled,
    };
  }

  const instances = options.snapshots.map((snapshot) => ({
    instanceId: snapshot.instanceId,
    snapshot: { getSnapshot: Effect.succeed(snapshot) },
    textGeneration: {
      generateBranchName: () =>
        Ref.update(options.called, (items) => [...items, `provider:${snapshot.instanceId}`]).pipe(
          Effect.as({ branch: `feat/${snapshot.instanceId}` }),
        ),
      generateCommitMessage: () =>
        Ref.update(options.called, (items) => [...items, `provider:${snapshot.instanceId}`]).pipe(
          Effect.as({ subject: `commit from ${snapshot.instanceId}`, body: "" }),
        ),
      generatePrContent: () =>
        Ref.update(options.called, (items) => [...items, `provider:${snapshot.instanceId}`]).pipe(
          Effect.as({ title: `pr from ${snapshot.instanceId}`, body: "" }),
        ),
      generateThreadTitle: () =>
        Ref.update(options.called, (items) => [...items, `provider:${snapshot.instanceId}`]).pipe(
          Effect.as({ title: `title from ${snapshot.instanceId}` }),
        ),
      generateReviewGuide: () =>
        Ref.update(options.called, (items) => [...items, `provider:${snapshot.instanceId}`]).pipe(
          Effect.as({ summary: `guide from ${snapshot.instanceId}`, sections: [] }),
        ),
      generateTranscriptionPostProcessing: () =>
        Ref.update(options.called, (items) => [...items, `provider:${snapshot.instanceId}`]).pipe(
          Effect.as({ transcription: `clean from ${snapshot.instanceId}` }),
        ),
    },
  }));

  const textGeneratorsLayer = Layer.succeed(TextGenerators.TextGenerators, {
    runner: (id) => {
      const cfg = options.textGenerators?.[id];
      if (!cfg) return Effect.succeed(undefined);
      return Effect.succeed((request) =>
        Ref.update(options.called, (items) => [
          ...items,
          `textgen:${id}:${request.modelSelection.model}`,
        ]).pipe(
          Effect.as({
            branch: `feat/${id}`,
            subject: `commit from ${id}`,
            body: "",
            title: `title from ${id}`,
            transcription: `clean from ${id}`,
          } as never),
        ),
      );
    },
    listModels: ({ id }) => {
      const cfg = options.textGenerators?.[id];
      return Effect.succeed({ models: cfg?.models ?? [] });
    },
  });

  const registryLayer = Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
    listInstances: Effect.succeed(instances),
    getInstance: (id) => Effect.succeed(instances.find((item) => item.instanceId === id)),
  } as unknown as ProviderInstanceRegistry.ProviderInstanceRegistry["Service"]);

  const gateLayer = Layer.succeed(ProviderInstallationGate.ProviderInstallationGate, {
    execute: (_id, effect) => effect,
  } as unknown as ProviderInstallationGate.ProviderInstallationGate["Service"]);

  const sourceControlLayer = Layer.succeed(
    SourceControlProviderRegistry.SourceControlProviderRegistry,
    {} as unknown as SourceControlProviderRegistry.SourceControlProviderRegistry["Service"],
  );

  const hints: Array<FencingService.ProviderPrivacyHint> = [
    ...options.snapshots.map((snapshot) => ({
      instanceId: snapshot.instanceId,
      driver: snapshot.driver,
    })),
    ...Object.entries(options.textGenerators ?? {}).map(([id, cfg]) => ({
      instanceId: id,
      baseUrl: cfg.baseUrl,
    })),
    ...(options.providerHints ?? []),
  ];

  const fencingLayer = FencingService.FencingService.layerTest(
    {
      fencedProjectIds: [FENCED_PROJECT_ID],
      ...options.fencingState,
    },
    hints,
  );

  return Layer.effect(TextGeneration.TextGeneration, TextGeneration.make).pipe(
    Layer.provide(textGeneratorsLayer),
    Layer.provide(registryLayer),
    Layer.provide(gateLayer),
    Layer.provide(sourceControlLayer),
    Layer.provide(
      ServerSettings.layerTest({
        providerInstances: providerInstances as never,
        textGenerators: textGeneratorSettings as never,
      }),
    ),
    Layer.provide(fencingLayer),
  );
}

describe("TextGeneration central fencing", () => {
  it.effect(
    "blocks cloud standalone text generators on fenced projects and falls back to an enabled private text generator",
    () =>
      Effect.gen(function* () {
        const called = yield* Ref.make<Array<string>>([]);
        const layer = makeTestLayer({
          called,
          snapshots: [
            makeSnapshot({
              instanceId: CLOUD_PROVIDER_ID,
              driver: "codex",
              modelSlug: "gpt-5.3-codex",
            }),
          ],
          textGenerators: {
            [CLOUD_GENERATOR_ID]: {
              baseUrl: "https://api.openai.com/v1",
              enabled: true,
              models: [{ id: "gpt-4o-mini", name: "gpt-4o-mini" }],
            },
            [PRIVATE_GENERATOR_ID]: {
              baseUrl: "http://127.0.0.1:11434/v1",
              enabled: true,
              models: [{ id: "qwen3-flash", name: "qwen3-flash" }],
            },
          },
          fencingState: {
            privateProviderInstanceIds: [PRIVATE_GENERATOR_ID],
          },
        });

        const result = yield* Effect.gen(function* () {
          const tg = yield* TextGeneration.TextGeneration;
          return yield* tg.generateBranchName({
            cwd: "/tmp",
            message: "private tax calculation",
            modelSelection: { instanceId: CLOUD_GENERATOR_ID, model: "gpt-4o-mini" },
            projectId: FENCED_PROJECT_ID,
          });
        }).pipe(Effect.provide(layer));

        assert.equal(result.branch, `feat/${PRIVATE_GENERATOR_ID}`);
        assert.deepEqual(yield* Ref.get(called), [`textgen:${PRIVATE_GENERATOR_ID}:qwen3-flash`]);
      }),
  );

  it.effect("prefers the dedicated privateTextGenerationModelSelection on fenced calls", () =>
    Effect.gen(function* () {
      const called = yield* Ref.make<Array<string>>([]);
      const layer = makeTestLayer({
        called,
        snapshots: [
          makeSnapshot({
            instanceId: CLOUD_PROVIDER_ID,
            driver: "codex",
            modelSlug: "gpt-5.3-codex",
          }),
          makeSnapshot({
            instanceId: PRIVATE_PROVIDER_ID,
            driver: "pi",
            modelSlug: "finite-fast",
          }),
        ],
        textGenerators: {
          [PRIVATE_GENERATOR_ID]: {
            baseUrl: "http://localhost:11434/v1",
            enabled: true,
            models: [{ id: "pinned-local", name: "pinned-local" }],
          },
        },
        fencingState: {
          privateProviderInstanceIds: [PRIVATE_PROVIDER_ID, PRIVATE_GENERATOR_ID],
          privateTextGenerationModelSelection: {
            instanceId: PRIVATE_GENERATOR_ID,
            model: "pinned-local",
          },
        },
      });

      yield* Effect.gen(function* () {
        const tg = yield* TextGeneration.TextGeneration;
        yield* tg.generateCommitMessage({
          cwd: "/tmp",
          branch: "feat/private",
          stagedSummary: "1 file changed",
          stagedPatch: "+secret",
          modelSelection: { instanceId: CLOUD_PROVIDER_ID, model: "gpt-5.3-codex" },
          projectId: FENCED_PROJECT_ID,
        });
      }).pipe(Effect.provide(layer));

      assert.deepEqual(yield* Ref.get(called), [`textgen:${PRIVATE_GENERATOR_ID}:pinned-local`]);
    }),
  );

  it.effect(
    "fails closed on fenced projects when only cloud providers exist (including review guides)",
    () =>
      Effect.gen(function* () {
        const called = yield* Ref.make<Array<string>>([]);
        const layer = makeTestLayer({
          called,
          snapshots: [
            makeSnapshot({
              instanceId: CLOUD_PROVIDER_ID,
              driver: "codex",
              modelSlug: "gpt-5.3-codex",
            }),
          ],
          textGenerators: {
            [CLOUD_GENERATOR_ID]: {
              baseUrl: "https://openrouter.ai/api/v1",
              enabled: true,
              models: [{ id: "openai/gpt-4o-mini", name: "gpt-4o-mini" }],
            },
          },
        });

        const branchExit = yield* Effect.exit(
          Effect.gen(function* () {
            const tg = yield* TextGeneration.TextGeneration;
            return yield* tg.generateBranchName({
              cwd: "/tmp",
              message: "private branch",
              modelSelection: { instanceId: CLOUD_PROVIDER_ID, model: "gpt-5.3-codex" },
              projectId: FENCED_PROJECT_ID,
            });
          }).pipe(Effect.provide(layer)),
        );
        assert.equal(branchExit._tag, "Failure");
        if (branchExit._tag === "Failure") {
          assert.include(
            String(branchExit.cause),
            TextGeneration.FENCED_TEXT_GENERATION_UNAVAILABLE_DETAIL,
          );
        }

        const reviewExit = yield* Effect.exit(
          Effect.gen(function* () {
            const tg = yield* TextGeneration.TextGeneration;
            return yield* tg.generateReviewGuide({
              cwd: "/tmp",
              pullRequest: {} as never,
              modelSelection: { instanceId: CLOUD_PROVIDER_ID, model: "gpt-5.3-codex" },
              projectId: FENCED_PROJECT_ID,
            });
          }).pipe(Effect.provide(layer)),
        );
        assert.equal(reviewExit._tag, "Failure");
        assert.deepEqual(yield* Ref.get(called), []);

        // Unfenced projects continue to use the cloud text generator normally.
        const openResult = yield* Effect.gen(function* () {
          const tg = yield* TextGeneration.TextGeneration;
          return yield* tg.generateBranchName({
            cwd: "/tmp",
            message: "public feature",
            modelSelection: { instanceId: CLOUD_GENERATOR_ID, model: "openai/gpt-4o-mini" },
            projectId: OPEN_PROJECT_ID,
          });
        }).pipe(Effect.provide(layer));
        assert.equal(openResult.branch, `feat/${CLOUD_GENERATOR_ID}`);
        assert.deepEqual(yield* Ref.get(called), [
          `textgen:${CLOUD_GENERATOR_ID}:openai/gpt-4o-mini`,
        ]);
      }),
  );
});
