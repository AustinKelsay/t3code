import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderInstanceId,
  TextGenerationError,
  type ModelSelection,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as FencingService from "../fencing/FencingService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as SpeechPostProcessing from "./postProcessing.ts";

const textGenerationSelection = {
  instanceId: ProviderInstanceId.make("fakeapi"),
  model: "fake-model",
};
const acpSelection = { instanceId: ProviderInstanceId.make("acp_local"), model: "default" };

it.effect("cleanup pinned to a provider that cannot generate text uses the text model", () =>
  Effect.gen(function* () {
    const used = yield* Ref.make<ModelSelection | null>(null);
    const layer = SpeechPostProcessing.layer.pipe(
      Layer.provide(
        Layer.succeed(TextGeneration.TextGeneration, {
          generateTranscriptionPostProcessing: (input: { modelSelection: ModelSelection }) =>
            Ref.set(used, input.modelSelection).pipe(Effect.as({ transcription: "Hello, world." })),
        } as unknown as TextGeneration.TextGeneration["Service"]),
      ),
      Layer.provide(
        Layer.succeed(ProviderRegistry.ProviderRegistry, {
          getProviders: Effect.succeed([
            {
              instanceId: acpSelection.instanceId,
              driver: "acpRegistry",
              enabled: true,
              installed: true,
              supportsTextGeneration: false,
            },
          ]),
        } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
      ),
      Layer.provide(
        ServerSettings.layerTest({
          providerInstances: {
            [acpSelection.instanceId]: {
              driver: "acpRegistry",
              enabled: true,
              config: { source: "local", commandPath: "acp-agent" },
            },
          },
          textGenerators: {
            [textGenerationSelection.instanceId]: {
              kind: "openaiCompatible",
              baseUrl: "http://127.0.0.1:18999/v1",
              enabled: true,
            },
          },
          textGenerationModelSelection: textGenerationSelection,
          speechPostProcessingModelSelection: acpSelection,
        }),
      ),
      Layer.provide(NodeServices.layer),
    );
    yield* Effect.gen(function* () {
      const postProcessing = yield* SpeechPostProcessing.SpeechPostProcessing;
      yield* postProcessing.process({
        options: {
          speechCustomWords: [],
          speechPostProcessingPrompt: { mode: "default", customInstructions: "" },
        },
        transcript: "um hello world",
        draft: { text: "", selection: { start: 0, end: 0 } },
      } as never);
    }).pipe(Effect.provide(layer));
    const selection = yield* Ref.get(used);
    assert.deepStrictEqual(
      { instanceId: selection?.instanceId, model: selection?.model },
      textGenerationSelection,
    );
  }),
);

it.effect(
  "fenced voice cleanup requires private generation and degrades silently to raw transcript with aliases",
  () =>
    Effect.gen(function* () {
      const sawRequirePrivate = yield* Ref.make(false);
      const fencedProjectId = ProjectId.make("project-fenced-voice");
      const layer = SpeechPostProcessing.layer.pipe(
        Layer.provide(
          Layer.succeed(TextGeneration.TextGeneration, {
            generateTranscriptionPostProcessing: () =>
              Effect.gen(function* () {
                const requirePrivate = yield* FencingService.RequirePrivateTextGeneration;
                yield* Ref.set(sawRequirePrivate, requirePrivate);
                return yield* new TextGenerationError({
                  operation: "generateTranscriptionPostProcessing",
                  detail: TextGeneration.FENCED_TEXT_GENERATION_UNAVAILABLE_DETAIL,
                });
              }),
          } as unknown as TextGeneration.TextGeneration["Service"]),
        ),
        Layer.provide(
          Layer.succeed(ProviderRegistry.ProviderRegistry, {
            getProviders: Effect.succeed([]),
          } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
        ),
        Layer.provide(ServerSettings.layerTest({})),
        Layer.provide(
          FencingService.FencingService.layerTest({
            fencedProjectIds: [fencedProjectId],
          }),
        ),
        Layer.provide(NodeServices.layer),
      );
      const result = yield* Effect.gen(function* () {
        const postProcessing = yield* SpeechPostProcessing.SpeechPostProcessing;
        return yield* postProcessing.process({
          options: {
            speechCustomWords: [{ term: "P3 Code", aliases: ["pee three code"] }],
            speechPostProcessingPrompt: { mode: "default", customInstructions: "" },
          },
          transcript: "open pee three code now",
          draft: { text: "", selection: { start: 0, end: 0 } },
          projectId: fencedProjectId,
        });
      }).pipe(Effect.provide(layer));
      assert.equal(yield* Ref.get(sawRequirePrivate), true);
      assert.equal(result.text, "open P3 Code now");
    }),
);

it.effect(
  "contextless voice cleanup fails closed to private generation when fencing is configured",
  () =>
    Effect.gen(function* () {
      const sawRequirePrivate = yield* Ref.make(false);
      const layer = SpeechPostProcessing.layer.pipe(
        Layer.provide(
          Layer.succeed(TextGeneration.TextGeneration, {
            generateTranscriptionPostProcessing: () =>
              Effect.gen(function* () {
                const requirePrivate = yield* FencingService.RequirePrivateTextGeneration;
                yield* Ref.set(sawRequirePrivate, requirePrivate);
                return yield* new TextGenerationError({
                  operation: "generateTranscriptionPostProcessing",
                  detail: TextGeneration.FENCED_TEXT_GENERATION_UNAVAILABLE_DETAIL,
                });
              }),
          } as unknown as TextGeneration.TextGeneration["Service"]),
        ),
        Layer.provide(
          Layer.succeed(ProviderRegistry.ProviderRegistry, {
            getProviders: Effect.succeed([]),
          } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
        ),
        Layer.provide(ServerSettings.layerTest({})),
        Layer.provide(FencingService.FencingService.layerTest({})),
        Layer.provide(NodeServices.layer),
      );
      const result = yield* Effect.gen(function* () {
        const postProcessing = yield* SpeechPostProcessing.SpeechPostProcessing;
        return yield* postProcessing.process({
          options: {
            speechCustomWords: [],
            speechPostProcessingPrompt: { mode: "default", customInstructions: "" },
          },
          transcript: "hello world",
          draft: { text: "", selection: { start: 0, end: 0 } },
        });
      }).pipe(Effect.provide(layer));
      assert.equal(yield* Ref.get(sawRequirePrivate), true);
      assert.equal(result.text, "hello world");
    }),
);
