import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  ModelSelection,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
} from "../auth/http.ts";
import * as FencingService from "./FencingService.ts";

const FENCING_HTTP_PATH = "/api/fencing";

const FencingMutationSchema = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("set_provider_private"),
    providerInstanceId: Schema.String,
    isPrivate: Schema.Boolean,
  }),
  Schema.Struct({
    action: Schema.Literal("set_project_fenced"),
    projectId: Schema.String,
    fenced: Schema.Boolean,
  }),
  Schema.Struct({
    action: Schema.Literal("set_thread_fenced"),
    threadId: Schema.String,
    fenced: Schema.Boolean,
  }),
  Schema.Struct({
    action: Schema.Literal("set_project_bot"),
    projectId: Schema.String,
    bot: Schema.Boolean,
  }),
  Schema.Struct({
    action: Schema.Literal("reset_thread_fence"),
    threadId: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal("set_private_text_generation_model"),
    modelSelection: Schema.NullOr(ModelSelection),
  }),
  Schema.Struct({
    action: Schema.Literal("recover_corrupt_state"),
  }),
]);

const decodeMutation = Schema.decodeUnknownEffect(FencingMutationSchema);

const authenticateFencingRoute = Effect.fnUntraced(function* (
  scope: typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* serverAuth.authenticateHttpRequest(request).pipe(
    Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
      failEnvironmentAuthInvalid(
        EnvironmentAuth.serverAuthCredentialReason(error),
        EnvironmentAuth.serverAuthDpopFailureReason(error),
      ),
    ),
    Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
      failEnvironmentInternal("internal_error", error),
    ),
  );
  if (!session.scopes.includes(scope)) {
    return yield* failEnvironmentScopeRequired(scope);
  }
});

const getFencingRoute = HttpRouter.add(
  "GET",
  FENCING_HTTP_PATH,
  Effect.gen(function* () {
    yield* authenticateFencingRoute(AuthOrchestrationReadScope);
    const fencing = yield* FencingService.FencingService;
    const snapshot = yield* fencing.getSnapshot;
    return HttpServerResponse.jsonUnsafe(snapshot, {
      headers: { "cache-control": "private, no-store" },
    });
  }).pipe(
    Effect.catchTags({
      EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
      EnvironmentInternalError: HttpServerRespondable.toResponse,
      EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
    }),
  ),
);

const postFencingRoute = HttpRouter.add(
  "POST",
  FENCING_HTTP_PATH,
  Effect.gen(function* () {
    yield* authenticateFencingRoute(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = yield* request.json.pipe(Effect.orElseSucceed(() => null));
    const mutation = yield* decodeMutation(rawBody).pipe(Effect.orElseSucceed(() => null));
    if (mutation === null) {
      return HttpServerResponse.jsonUnsafe(
        { error: "invalid_fencing_mutation", message: "Invalid fencing mutation payload." },
        { status: 400 },
      );
    }
    const fencing = yield* FencingService.FencingService;
    const snapshot = yield* (function () {
      switch (mutation.action) {
        case "set_provider_private":
          return fencing.setProviderPrivate(mutation.providerInstanceId, mutation.isPrivate);
        case "set_project_fenced":
          return fencing.setProjectFenced(mutation.projectId, mutation.fenced);
        case "set_thread_fenced":
          return fencing.setThreadFenced(mutation.threadId, mutation.fenced);
        case "set_project_bot":
          return fencing.setProjectBot(mutation.projectId, mutation.bot);
        case "reset_thread_fence":
          return fencing.resetThreadFence(mutation.threadId);
        case "set_private_text_generation_model":
          return fencing.setPrivateTextGenerationModelSelection(mutation.modelSelection);
        case "recover_corrupt_state":
          return fencing.recoverCorruptState;
      }
    })();
    return HttpServerResponse.jsonUnsafe(snapshot, {
      headers: { "cache-control": "private, no-store" },
    });
  }).pipe(
    Effect.catchTags({
      EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
      EnvironmentInternalError: HttpServerRespondable.toResponse,
      EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
      FencingPersistenceError: (error) =>
        Effect.logWarning(error.message, { filePath: error.filePath, cause: error.cause }).pipe(
          Effect.as(
            HttpServerResponse.jsonUnsafe(
              {
                error:
                  error.operation === "read"
                    ? "fencing_state_corrupt"
                    : "fencing_persistence_failed",
                message:
                  error.operation === "read" && typeof error.cause === "string"
                    ? error.cause
                    : error.message,
              },
              {
                status: error.operation === "read" ? 409 : 500,
                headers: { "cache-control": "private, no-store" },
              },
            ),
          ),
        ),
    }),
  ),
);

export const layer = Layer.mergeAll(getFencingRoute, postFencingRoute);
