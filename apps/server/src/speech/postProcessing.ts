import {
  DEFAULT_SPEECH_POST_PROCESSING_PROMPT,
  TextGenerationError,
  type EnvironmentSpeechPostProcessingRequest,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { resolveSpeechPostProcessingModelSelection } from "@t3tools/shared/serverSettings";

import {
  FencingService,
  isFencingConfigured,
  isFencingCorruptIfConfigured,
  isProjectFencedIfConfigured,
  RequirePrivateTextGeneration,
  resolveThreadFenceIfConfigured,
} from "../fencing/FencingService.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { buildTranscriptionPostProcessingPrompt } from "../textGeneration/TranscriptionPostProcessing.ts";
import { applySpeechAliases } from "./customWords.ts";
import { SpeechOperationError } from "./SpeechService.ts";

const isTextGenerationError = Schema.is(TextGenerationError);

export const isSpeechContextFenced = Effect.fn("speech.isSpeechContextFenced")(function* (input: {
  readonly fenced?: boolean | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly threadId?: ThreadId | undefined;
}) {
  if (input.fenced === true) return true;
  if (!(yield* isFencingConfigured)) return false;
  if (yield* isFencingCorruptIfConfigured) return true;
  if (input.fenced === undefined && input.projectId === undefined && input.threadId === undefined) {
    // Fail closed when fencing is configured and the caller omitted all fencing context
    // (for example, an unedited mobile client that cannot identify whether a thread is fenced).
    return true;
  }
  if (input.projectId !== undefined && (yield* isProjectFencedIfConfigured(input.projectId))) {
    return true;
  }
  if (input.threadId !== undefined) {
    const store = Option.getOrUndefined(
      yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2),
    );
    if (store === undefined) return true;
    const shell = yield* store
      .getThreadShell(input.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null) return true;
    return (yield* resolveThreadFenceIfConfigured(shell)).fenced;
  }
  return false;
});

export class SpeechPostProcessing extends Context.Service<
  SpeechPostProcessing,
  {
    readonly process: (
      input: EnvironmentSpeechPostProcessingRequest,
    ) => Effect.Effect<{ readonly text: string }, SpeechOperationError>;
  }
>()("t3/speech/postProcessing/SpeechPostProcessing") {}

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const makeFencing = Option.getOrUndefined(yield* Effect.serviceOption(FencingService));
  const withMakeFencing = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.serviceOption(FencingService).pipe(
      Effect.flatMap((callTimeFencing) =>
        Option.isSome(callTimeFencing) || makeFencing === undefined
          ? effect
          : effect.pipe(Effect.provideService(FencingService, makeFencing)),
      ),
    );
  return SpeechPostProcessing.of({
    process: Effect.fn("SpeechPostProcessing.process")(
      function* (input) {
        if (input.transcript.trim().length === 0) return { text: input.transcript };
        const settings = yield* settingsService.getSettings;
        const providers = yield* providerRegistry.getProviders;
        const { mode, customInstructions } = input.options.speechPostProcessingPrompt;
        const instructions =
          (mode === "custom" ? customInstructions.trim() : "") ||
          DEFAULT_SPEECH_POST_PROCESSING_PROMPT;
        // Providers run in a working directory; cleanup must not read a checkout.
        const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-voice-cleanup-" });
        const fenced = yield* withMakeFencing(isSpeechContextFenced(input));
        const generateCleanup = textGeneration.generateTranscriptionPostProcessing({
          cwd,
          prompt: buildTranscriptionPostProcessingPrompt(
            instructions,
            input.transcript,
            input.draft,
            input.options.speechCorrectionWord,
          ),
          modelSelection: resolveSpeechPostProcessingModelSelection(settings, providers),
        });
        const generated = yield* fenced
          ? generateCleanup.pipe(
              Effect.provideService(RequirePrivateTextGeneration, true),
              Effect.catchIf(
                (error) =>
                  isTextGenerationError(error) &&
                  error.detail === TextGeneration.FENCED_TEXT_GENERATION_UNAVAILABLE_DETAIL,
                () => Effect.succeed(null),
              ),
            )
          : generateCleanup;
        if (generated === null) {
          return { text: applySpeechAliases(input.transcript, input.options.speechCustomWords) };
        }
        const text = generated.transcription.trim();
        return {
          text:
            text.length > 0
              ? applySpeechAliases(text, input.options.speechCustomWords)
              : input.transcript,
        };
      },
      Effect.scoped,
      Effect.mapError((cause) => new SpeechOperationError({ operation: "post-processing", cause })),
    ),
  });
});

export const layer = Layer.effect(SpeechPostProcessing, make);
