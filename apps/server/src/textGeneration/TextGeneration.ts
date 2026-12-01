import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { ModelSelection, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import {
  isProviderAvailable,
  isProviderTextGenerationCapable,
  resolveProjectProviderInstanceEnabled,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { fallbackTextGenerationModelSelection } from "@t3tools/shared/serverSettings";
import * as ServerSettings from "../serverSettings.ts";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import { TextGenerationError } from "@t3tools/contracts";

import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as ThreadTitleLinks from "./ThreadTitleLinks.ts";
import * as TextGenerators from "./TextGenerators.ts";
import {
  FencingService,
  getPrivateTextGenerationModelSelectionIfConfigured,
  isProjectFencedIfConfigured,
  isProviderPrivateIfConfigured,
  RequirePrivateTextGeneration,
} from "../fencing/FencingService.ts";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";

export const FENCED_TEXT_GENERATION_UNAVAILABLE_DETAIL =
  "Fenced text generation requires a private provider.";

export type {
  BranchNameGenerationInput,
  BranchNameGenerationResult,
  CommitMessageGenerationInput,
  CommitMessageGenerationResult,
  PrContentGenerationInput,
  PrContentGenerationResult,
  ReviewGuideGenerationInput,
  ReviewGuideGenerationResult,
  ThreadTitleGenerationInput,
  ThreadTitleGenerationResult,
  TranscriptionPostProcessingInput,
  TranscriptionPostProcessingResult,
} from "@t3tools/provider-core/server/textGeneration";

export class TextGeneration extends Context.Service<TextGeneration, ProviderTextGeneration>()(
  "t3/textGeneration/TextGeneration",
) {}

type TextGenerationOp =
  | "generateCommitMessage"
  | "generatePrContent"
  | "generateBranchName"
  | "generateThreadTitle"
  | "generateReviewGuide"
  | "generateTranscriptionPostProcessing";

const resolveInstance = (
  registry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
  operation: TextGenerationOp,
  instanceId: ProviderInstanceId,
): Effect.Effect<ProviderInstance["textGeneration"], TextGenerationError> =>
  registry.getInstance(instanceId).pipe(
    Effect.flatMap((instance) =>
      instance
        ? Effect.succeed(instance.textGeneration)
        : Effect.fail(
            new TextGenerationError({
              operation,
              detail: `No provider instance registered for id '${instanceId}'.`,
            }),
          ),
    ),
  );

// Review guides investigate the checkout read-only; the other drivers reject that request.
const INVESTIGATING_DRIVERS = new Set(["codex", "claudeAgent"]);

/** @public */
export const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const sourceControl = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const installationGate = yield* ProviderInstallationGate.ProviderInstallationGate;
  const textGenerators = yield* TextGenerators.TextGenerators;
  const makeFencing = Option.getOrUndefined(yield* Effect.serviceOption(FencingService));
  const withMakeFencing = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.serviceOption(FencingService).pipe(
      Effect.flatMap((callTimeFencing) =>
        Option.isSome(callTimeFencing) || makeFencing === undefined
          ? effect
          : effect.pipe(Effect.provideService(FencingService, makeFencing)),
      ),
    );
  const generate = Effect.fn("TextGeneration.generate")(function* <A>(
    operation: TextGenerationOp,
    initialSelection: ModelSelection,
    projectId: ProjectId | null | undefined,
    invoke: (
      service: ProviderTextGeneration,
      modelSelection: ModelSelection,
    ) => Effect.Effect<A, TextGenerationError>,
  ) {
    return yield* withMakeFencing(
      Effect.gen(function* () {
        const requirePrivateByContext = yield* RequirePrivateTextGeneration;
        const requirePrivateByProject =
          projectId !== null && projectId !== undefined
            ? yield* isProjectFencedIfConfigured(projectId)
            : false;
        const requirePrivate = requirePrivateByContext || requirePrivateByProject;

        let selection = initialSelection;
        if (requirePrivate) {
          const privateOverride = yield* getPrivateTextGenerationModelSelectionIfConfigured;
          if (
            privateOverride !== null &&
            (yield* isProviderPrivateIfConfigured(privateOverride.instanceId))
          ) {
            const overrideRunner = yield* textGenerators.runner(privateOverride.instanceId);
            const overrideCannotRun =
              overrideRunner !== undefined && operation === "generateReviewGuide";
            if (!overrideCannotRun) {
              selection = privateOverride;
            }
          }
        }

        const readSettings = serverSettings.getSettings.pipe(
          Effect.mapError(
            (cause) =>
              new TextGenerationError({
                operation,
                detail: "Could not read fallback model settings.",
                cause,
              }),
          ),
        );

        const isSelectionPrivate =
          !requirePrivate || (yield* isProviderPrivateIfConfigured(selection.instanceId));
        const textGenerator = yield* textGenerators.runner(selection.instanceId);
        // A review guide reaches a text generator only through a fallback; it needs an agent instead.
        const textGeneratorId = selection.instanceId;
        const textGeneratorCannotRun =
          textGenerator !== undefined && operation === "generateReviewGuide";
        if (textGenerator !== undefined && !textGeneratorCannotRun && isSelectionPrivate) {
          if (!requirePrivate) {
            return yield* invoke(
              TextGenerationOperations.fromRunner("TextGenerator", textGenerator),
              selection,
            );
          }
          const settings = yield* readSettings;
          if (settings.textGenerators[selection.instanceId]?.enabled === true) {
            return yield* invoke(
              TextGenerationOperations.fromRunner("TextGenerator", textGenerator),
              selection,
            );
          }
        }
        const snapshots = yield* registry.listInstances.pipe(
          Effect.flatMap((instances) =>
            Effect.forEach(instances, (instance) => instance.snapshot.getSnapshot),
          ),
        );
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        const selected = snapshots.find((provider) => provider.instanceId === selection.instanceId);
        const selectedDisabled = selected?.enabled === false;
        // Only a failed probe counts: a pending one is also not installed yet.
        const unusable =
          !isSelectionPrivate ||
          (textGenerator !== undefined && requirePrivate) ||
          textGeneratorCannotRun ||
          selectedDisabled ||
          (selected?.enabled === true &&
            (!isProviderTextGenerationCapable(selected) ||
              selected.models.find((model) => model.slug === selection.model)
                ?.supportsTextGeneration === false ||
              (selected.status === "error" &&
                (!selected.installed || selected.auth.status === "unauthenticated"))));
        if (unusable || exhaustedUsageWindow(selected, now, selection.model)) {
          const settings = yield* readSettings;
          const rejected = selection;

          // On fenced calls, prefer an enabled private standalone text generator before coding agents.
          if (requirePrivate && operation !== "generateReviewGuide") {
            for (const [candidateId, config] of Object.entries(settings.textGenerators)) {
              if (!config.enabled || candidateId === rejected.instanceId) continue;
              if (!(yield* isProviderPrivateIfConfigured(candidateId))) continue;
              const candidateRunner = yield* textGenerators.runner(
                candidateId as ProviderInstanceId,
              );
              if (candidateRunner === undefined) continue;
              const listed = yield* textGenerators
                .listModels({ id: candidateId as ProviderInstanceId })
                .pipe(Effect.orElseSucceed(() => null));
              const preferredModel =
                listed?.models.find((candidate) => /haiku|mini|flash|nano/i.test(candidate.id)) ??
                listed?.models[0];
              if (preferredModel !== undefined) {
                return yield* invoke(
                  TextGenerationOperations.fromRunner("TextGenerator", candidateRunner),
                  {
                    instanceId: candidateId as ProviderInstanceId,
                    model: preferredModel.id,
                  },
                );
              }
            }
          }

          const privateAllowedIds = requirePrivate
            ? new Set(
                yield* Effect.filter(Object.keys(settings.providerInstances), (instanceId) =>
                  isProviderPrivateIfConfigured(instanceId),
                ),
              )
            : null;
          const fallbackWhere = (sameInstance: boolean) =>
            fallbackTextGenerationModelSelection(
              settings.providerInstances,
              (instanceId, driver, model) => {
                if (privateAllowedIds !== null && !privateAllowedIds.has(instanceId)) {
                  return false;
                }
                const provider = snapshots.find((candidate) => candidate.instanceId === instanceId);
                return (
                  (sameInstance ? model !== rejected.model : instanceId !== rejected.instanceId) &&
                  provider?.enabled === true &&
                  resolveProjectProviderInstanceEnabled(settings, projectId ?? null, instanceId) &&
                  provider.installed &&
                  provider.auth.status !== "unauthenticated" &&
                  provider.status !== "error" &&
                  isProviderAvailable(provider) &&
                  isProviderTextGenerationCapable(provider) &&
                  provider.models.find((candidate) => candidate.slug === model)
                    ?.supportsTextGeneration !== false &&
                  (operation !== "generateReviewGuide" || INVESTIGATING_DRIVERS.has(driver)) &&
                  !exhaustedUsageWindow(provider, now, model)
                );
              },
              { defaultModelSelection: settings.defaultModelSelection },
            );
          // Another instance first; the rejected instance's other models only when none qualifies.
          selection = fallbackWhere(false) ?? fallbackWhere(true) ?? selection;
        }
        if (requirePrivate && !(yield* isProviderPrivateIfConfigured(selection.instanceId))) {
          return yield* new TextGenerationError({
            operation,
            detail: FENCED_TEXT_GENERATION_UNAVAILABLE_DETAIL,
          });
        }
        if (
          requirePrivate &&
          textGenerator !== undefined &&
          selection.instanceId === textGeneratorId
        ) {
          return yield* new TextGenerationError({
            operation,
            detail: FENCED_TEXT_GENERATION_UNAVAILABLE_DETAIL,
          });
        }
        if (textGeneratorCannotRun && selection.instanceId === textGeneratorId) {
          return yield* new TextGenerationError({
            operation,
            detail:
              "Review guides need a coding agent that can read the checkout. None is ready. Pick Codex or Claude as the review guide model in Settings → Source control & issues.",
          });
        }
        if (selectedDisabled && selection.instanceId === selected.instanceId) {
          return yield* new TextGenerationError({
            operation,
            detail:
              "No text generation provider is available. Enable a provider that can generate text in Settings → Providers.",
          });
        }
        return yield* installationGate.execute(
          selection.instanceId,
          resolveInstance(registry, operation, selection.instanceId).pipe(
            Effect.flatMap((service) => invoke(service, selection)),
          ),
        );
      }),
    );
  });
  return TextGeneration.of({
    generateCommitMessage: Effect.fn("TextGeneration.generateCommitMessage")(function (input) {
      return generate(
        "generateCommitMessage",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generateCommitMessage({ ...input, modelSelection }),
      );
    }),
    generatePrContent: Effect.fn("TextGeneration.generatePrContent")(function (input) {
      return generate(
        "generatePrContent",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generatePrContent({ ...input, modelSelection }),
      );
    }),
    generateBranchName: Effect.fn("TextGeneration.generateBranchName")(function (input) {
      return generate(
        "generateBranchName",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generateBranchName({ ...input, modelSelection }),
      );
    }),
    generateReviewGuide: Effect.fn("TextGeneration.generateReviewGuide")(function (input) {
      return generate(
        "generateReviewGuide",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generateReviewGuide({ ...input, modelSelection }),
      );
    }),
    generateTranscriptionPostProcessing: Effect.fn(
      "TextGeneration.generateTranscriptionPostProcessing",
    )(function (input) {
      return generate(
        "generateTranscriptionPostProcessing",
        input.modelSelection,
        null,
        (service, modelSelection) =>
          service.generateTranscriptionPostProcessing({ ...input, modelSelection }),
      );
    }),
    generateThreadTitle: Effect.fn("TextGeneration.generateThreadTitle")(function (input) {
      return generate(
        "generateThreadTitle",
        input.modelSelection,
        input.projectId,
        (textGeneration, modelSelection) =>
          Effect.gen(function* () {
            const linkedContext =
              input.linkedContext ??
              (yield* ThreadTitleLinks.resolveThreadTitleLinks(input).pipe(
                Effect.provideService(
                  SourceControlProviderRegistry.SourceControlProviderRegistry,
                  sourceControl,
                ),
              ));
            return yield* textGeneration.generateThreadTitle({
              ...input,
              linkedContext,
              modelSelection,
            });
          }),
      );
    }),
  });
});

export const layer = Layer.effect(TextGeneration, make).pipe(
  Layer.provideMerge(TextGenerators.layer),
);
