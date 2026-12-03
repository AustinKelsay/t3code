import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as FencingService from "./FencingService.ts";

const openProjectId = ProjectId.make("proj-open");
const privateProjectId = ProjectId.make("proj-private");

const claudeProvider = ProviderInstanceId.make("claudeAgent");
const codexLocalProvider = ProviderInstanceId.make("codex_local");
const mapleProvider = ProviderInstanceId.make("maple_work");
const finiteProvider = ProviderInstanceId.make("finite");
const customPrivateProvider = ProviderInstanceId.make("my-selfhosted-vllm");

function threadScope(
  threadId: string,
  providerInstanceId: ProviderInstanceId,
): Pick<McpInvocationScope, "thread" | "client"> {
  return {
    thread: {
      threadId: ThreadId.make(threadId),
      providerSessionId: "sess-1",
      providerInstanceId,
    },
    client: undefined,
  };
}

function linkedScope(callerPrivate?: boolean): Pick<McpInvocationScope, "thread" | "client"> {
  return {
    thread: undefined,
    client: {
      sessionId: "peer-1",
      label: "VPS",
      access: "full-access",
      linked: true,
      ...(callerPrivate === undefined ? {} : { callerPrivate }),
    },
  };
}

function oauthScope(): Pick<McpInvocationScope, "thread" | "client"> {
  return {
    thread: undefined,
    client: {
      sessionId: "oauth-1",
      label: "External Cloud Client",
      access: "full-access",
    },
  };
}

describe("FencingService", () => {
  it.effect(
    "auto-fences private providers and blocks cloud callers while allowing private callers",
    () =>
      Effect.gen(function* () {
        const fencing = yield* FencingService.FencingService;
        const mapleThread = {
          id: ThreadId.make("thread-maple"),
          projectId: openProjectId,
          providerInstanceId: mapleProvider,
        };
        const openThread = {
          id: ThreadId.make("thread-open"),
          projectId: openProjectId,
          providerInstanceId: claudeProvider,
        };

        const cloudCaller = threadScope("thread-caller-cloud", claudeProvider);
        const privateCaller = threadScope("thread-caller-private", finiteProvider);

        assert.equal(yield* fencing.isProviderPrivate(mapleProvider), true);
        assert.equal(yield* fencing.isProviderPrivate(finiteProvider), true);
        assert.equal(yield* fencing.isProviderPrivate(claudeProvider), false);

        const mapleResolution = yield* fencing.resolveThreadFence(mapleThread);
        assert.deepEqual(mapleResolution, { fenced: true, reason: "provider" });

        assert.equal(yield* fencing.canAccessThread(cloudCaller, openThread), true);
        assert.equal(yield* fencing.canAccessThread(cloudCaller, mapleThread), false);
        assert.equal(yield* fencing.canAccessThread(privateCaller, mapleThread), true);
        assert.equal(yield* fencing.canAccessThread(privateCaller, openThread), true);

        const denied = yield* fencing
          .assertCanAccessThread(cloudCaller, mapleThread)
          .pipe(Effect.flip);
        assert.equal(denied.code, "capability_denied");
        assert.equal(denied.message, FencingService.FENCED_THREAD_ERROR_MESSAGE);
      }).pipe(
        Effect.provide(
          FencingService.FencingService.layerTest({
            privateProviderInstanceIds: [mapleProvider, finiteProvider],
          }),
        ),
      ),
  );

  it.effect("treats all providers as non-private until explicitly marked private", () =>
    Effect.gen(function* () {
      const fencing = yield* FencingService.FencingService;
      const mapleThread = {
        id: ThreadId.make("thread-maple"),
        projectId: openProjectId,
        providerInstanceId: mapleProvider,
      };
      const codexLocalCaller = threadScope("thread-codex-local", codexLocalProvider);

      // Nothing defaults to private — cloud, custom, and local providers all start non-private.
      assert.equal(yield* fencing.isProviderPrivate(codexLocalProvider), false);
      assert.equal(
        yield* fencing.isProviderPrivate(ProviderInstanceId.make("claudeAgent_2")),
        false,
      );
      assert.equal(yield* fencing.isProviderPrivate(ProviderInstanceId.make("antigravity")), false);
      assert.equal(yield* fencing.isProviderPrivate(ProviderInstanceId.make("opencode")), false);
      assert.equal(yield* fencing.isProviderPrivate(ProviderInstanceId.make("grok")), false);
      assert.equal(yield* fencing.isProviderPrivate(ProviderInstanceId.make("cursor")), false);
      assert.equal(yield* fencing.isProviderPrivate(mapleProvider), false);
      assert.equal(
        yield* fencing.isProviderPrivate(ProviderInstanceId.make("hermes_beebot")),
        false,
      );
      assert.equal(
        yield* fencing.isProviderPrivate(ProviderInstanceId.make("fragment_fiknight")),
        false,
      );
      assert.equal(yield* fencing.isProviderPrivate(ProviderInstanceId.make("applepi")), false);
      assert.equal(yield* fencing.isProviderPrivate(ProviderInstanceId.make("pi")), false);
      assert.deepEqual((yield* fencing.getSnapshot).defaultPrivateProviderInstanceIds, []);

      // Once explicitly opted in, the provider is private and fences its threads.
      yield* fencing.setProviderPrivate(mapleProvider, true);
      assert.equal(yield* fencing.isProviderPrivate(mapleProvider), true);
      assert.equal(yield* fencing.canAccessThread(codexLocalCaller, mapleThread), false);
    }).pipe(
      Effect.provide(
        FencingService.FencingService.layerTest({}, [
          { instanceId: codexLocalProvider, displayName: "Codex Local", driver: "codex" },
          { instanceId: "claudeAgent_2", displayName: "plus", driver: "claudeAgent" },
          { instanceId: "antigravity", displayName: "Antigravity", driver: "antigravity" },
          { instanceId: "opencode", displayName: "OpenCode Go", driver: "opencode" },
          { instanceId: "grok", displayName: "Grok", driver: "grok" },
          { instanceId: "cursor", displayName: "Cursor", driver: "cursor" },
          { instanceId: mapleProvider, displayName: "Maple Work", driver: "acpRegistry" },
          { instanceId: "hermes_beebot", displayName: "Beebot · Beelink", driver: "acpRegistry" },
          {
            instanceId: "fragment_fiknight",
            displayName: "FiKnight · Fragment",
            driver: "acpRegistry",
          },
          { instanceId: "applepi", displayName: "ApplePi", driver: "pi" },
          { instanceId: "pi", displayName: "Pi", driver: "pi" },
        ]),
      ),
    ),
  );

  it.effect(
    "keeps thread fenced after switching to cloud via providerInstanceHistory unless unfenced, while allowing self-access",
    () =>
      Effect.gen(function* () {
        const fencing = yield* FencingService.FencingService;
        const switchedThread = {
          id: ThreadId.make("thread-switched"),
          projectId: openProjectId,
          providerInstanceId: claudeProvider,
          providerInstanceHistory: [mapleProvider, claudeProvider],
        };

        const otherCloudCaller = threadScope("thread-other-cloud", claudeProvider);
        const selfCloudCaller = threadScope("thread-switched", claudeProvider);

        assert.equal(yield* fencing.canAccessThread(otherCloudCaller, switchedThread), false);
        assert.equal(yield* fencing.canAccessThread(selfCloudCaller, switchedThread), true);

        yield* fencing.setThreadFenced(switchedThread.id, false);
        assert.deepEqual(yield* fencing.resolveThreadFence(switchedThread), {
          fenced: false,
          reason: "unfenced",
        });
        assert.equal(yield* fencing.canAccessThread(otherCloudCaller, switchedThread), true);

        yield* fencing.resetThreadFence(switchedThread.id);
        assert.equal(yield* fencing.canAccessThread(otherCloudCaller, switchedThread), false);
      }).pipe(
        Effect.provide(
          FencingService.FencingService.layerTest({
            privateProviderInstanceIds: [mapleProvider],
          }),
        ),
      ),
  );

  it.effect(
    "enforces project-level fencing, manual thread fencing, and custom private providers",
    () =>
      Effect.gen(function* () {
        const fencing = yield* FencingService.FencingService;
        const cloudCaller = threadScope("thread-caller-cloud", claudeProvider);

        yield* fencing.setProjectFenced(privateProjectId, true);
        const threadInPrivateProject = {
          id: ThreadId.make("thread-in-private-project"),
          projectId: privateProjectId,
          providerInstanceId: claudeProvider,
        };
        assert.deepEqual(yield* fencing.resolveThreadFence(threadInPrivateProject), {
          fenced: true,
          reason: "project",
        });
        assert.equal(yield* fencing.canAccessThread(cloudCaller, threadInPrivateProject), false);

        const projectDenied = yield* fencing
          .assertCanAccessProject(cloudCaller, privateProjectId)
          .pipe(Effect.flip);
        assert.equal(projectDenied.code, "capability_denied");

        yield* fencing.setProviderPrivate(customPrivateProvider, true);
        assert.equal(yield* fencing.isProviderPrivate(customPrivateProvider), true);

        yield* fencing.setProviderPrivate(mapleProvider, false);
        assert.equal(yield* fencing.isProviderPrivate(mapleProvider), false);
      }).pipe(Effect.provide(FencingService.FencingService.layerTest())),
  );

  it.effect("gates linked environments and external OAuth clients fail-closed", () =>
    Effect.gen(function* () {
      const fencing = yield* FencingService.FencingService;
      const fencedThread = {
        id: ThreadId.make("thread-secret"),
        projectId: openProjectId,
        providerInstanceId: mapleProvider,
      };

      assert.equal(yield* fencing.canAccessThread(linkedScope(undefined), fencedThread), false);
      assert.equal(yield* fencing.canAccessThread(linkedScope(false), fencedThread), false);
      assert.equal(yield* fencing.canAccessThread(linkedScope(true), fencedThread), true);
      assert.equal(yield* fencing.canAccessThread(oauthScope(), fencedThread), false);
    }).pipe(
      Effect.provide(
        FencingService.FencingService.layerTest({
          privateProviderInstanceIds: [mapleProvider],
        }),
      ),
    ),
  );

  it.effect("rejects mutations without updating memory when persistence fails", () =>
    Effect.gen(function* () {
      const fencing = yield* FencingService.FencingService;
      const err = yield* fencing.setProjectFenced(privateProjectId, true).pipe(Effect.flip);
      assert.equal(err._tag, "FencingPersistenceError");
      assert.equal(yield* fencing.isProjectFenced(privateProjectId), false);
    }).pipe(
      Effect.provide(
        FencingService.FencingService.layerTest({}, [], {
          persist: () =>
            Effect.fail(
              new FencingService.FencingPersistenceError({
                operation: "write",
                filePath: "/tmp/fencing.json",
                cause: new Error("EACCES"),
              }),
            ),
        }),
      ),
    ),
  );

  it.effect("fails closed when an existing fencing.json is corrupt on startup", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempBase = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fencing-corrupt-" });
        const configLayer = ServerConfig.ServerConfig.layerTest(tempBase, tempBase);
        const config = yield* ServerConfig.ServerConfig.pipe(Effect.provide(configLayer));
        yield* fs.makeDirectory(config.stateDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(config.stateDir, FencingService.FENCING_FILE_NAME),
          "{not valid json",
        );

        const fencingLayer = FencingService.layer.pipe(
          Layer.provide(configLayer),
          Layer.provide(NodeServices.layer),
        );

        const openThread = {
          id: ThreadId.make("thread-open"),
          projectId: openProjectId,
          providerInstanceId: claudeProvider,
        };
        const cloudCaller = threadScope("thread-caller-cloud", claudeProvider);

        const allowed = yield* Effect.gen(function* () {
          const fencing = yield* FencingService.FencingService;
          return yield* fencing.canAccessThread(cloudCaller, openThread);
        }).pipe(Effect.provide(fencingLayer));

        assert.equal(allowed, false);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("persists and reloads sidecar fencing.json in stateDir", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempBase = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fencing-test-" });
        const configLayer = ServerConfig.ServerConfig.layerTest(tempBase, tempBase);
        const fencingLayer = FencingService.layer.pipe(
          Layer.provide(configLayer),
          Layer.provide(NodeServices.layer),
        );

        yield* Effect.gen(function* () {
          const fencing = yield* FencingService.FencingService;
          yield* fencing.setProjectFenced(privateProjectId, true);
          yield* fencing.setThreadFenced("thread-manual", true);
          yield* fencing.setProviderPrivate(customPrivateProvider, true);
        }).pipe(Effect.provide(fencingLayer));

        const config = yield* ServerConfig.ServerConfig.pipe(Effect.provide(configLayer));
        const filePath = path.join(config.stateDir, FencingService.FENCING_FILE_NAME);
        assert.equal(yield* fs.exists(filePath), true);

        const reloaded = yield* Effect.gen(function* () {
          const fencing = yield* FencingService.FencingService;
          return yield* fencing.getState;
        }).pipe(Effect.provide(fencingLayer));

        assert.deepEqual(reloaded.fencedProjectIds, [privateProjectId]);
        assert.deepEqual(reloaded.fencedThreadIds, ["thread-manual"]);
        assert.deepEqual(reloaded.privateProviderInstanceIds, [customPrivateProvider]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("marks a bot project without fencing it, and keeps the mark across a reload", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tempBase = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fencing-bot-test-" });
        const fencingLayer = FencingService.layer.pipe(
          Layer.provide(ServerConfig.ServerConfig.layerTest(tempBase, tempBase)),
          Layer.provide(NodeServices.layer),
        );
        const fenced = yield* Effect.gen(function* () {
          const fencing = yield* FencingService.FencingService;
          yield* fencing.setProjectBot("project-bot", true);
          yield* fencing.setProjectBot("project-moved-out", true);
          yield* fencing.setProjectBot("project-moved-out", false);
          return yield* fencing.isProjectFenced("project-bot");
        }).pipe(Effect.provide(fencingLayer));
        assert.equal(fenced, false);

        const reloaded = yield* Effect.gen(function* () {
          const fencing = yield* FencingService.FencingService;
          return yield* fencing.getState;
        }).pipe(Effect.provide(fencingLayer));
        assert.deepEqual(reloaded.botProjectIds, ["project-bot"]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses to mark a bot while fencing.json is corrupt, so it stays fail-closed", () =>
    Effect.gen(function* () {
      const fencing = yield* FencingService.FencingService;
      const result = yield* Effect.exit(fencing.setProjectBot("project-bot", true));
      assert.equal(result._tag, "Failure");
      assert.equal(yield* fencing.isProjectFenced("project-anything"), true);
    }).pipe(Effect.provide(FencingService.FencingService.layerTest({}, [], { corrupt: true }))),
  );

  it.effect("defaults all text generators to non-private until explicitly marked private", () =>
    Effect.gen(function* () {
      const fencing = yield* FencingService.FencingService;
      assert.equal(yield* fencing.isProviderPrivate("local-ollama"), false);
      assert.equal(yield* fencing.isProviderPrivate("finite-lan"), false);
      assert.equal(yield* fencing.isProviderPrivate("openai-gen"), false);
      assert.equal(yield* fencing.isProviderPrivate("openrouter-gen"), false);
      assert.equal(yield* fencing.isProviderPrivate("groq-gen"), false);
      assert.equal(yield* fencing.isProviderPrivate("anthropic-gen"), false);

      // Manual opt-in marks a generator private; toggling back off restores non-private.
      yield* fencing.setProviderPrivate("local-ollama", true);
      yield* fencing.setProviderPrivate("finite-lan", true);
      assert.equal(yield* fencing.isProviderPrivate("local-ollama"), true);
      assert.equal(yield* fencing.isProviderPrivate("finite-lan"), true);

      yield* fencing.setProviderPrivate("local-ollama", false);
      assert.equal(yield* fencing.isProviderPrivate("local-ollama"), false);
    }).pipe(
      Effect.provide(
        FencingService.FencingService.layerTest({}, [
          { instanceId: "local-ollama", baseUrl: "http://localhost:11434/v1" },
          { instanceId: "finite-lan", baseUrl: "https://finite.internal:8080/v1" },
          { instanceId: "openai-gen", baseUrl: "https://api.openai.com/v1" },
          { instanceId: "openrouter-gen", baseUrl: "https://openrouter.ai/api/v1" },
          { instanceId: "groq-gen", baseUrl: "https://api.groq.com/openai/v1" },
          { instanceId: "anthropic-gen", baseUrl: "https://api.anthropic.com" },
        ]),
      ),
    ),
  );

  it.effect("persists privateTextGenerationModelSelection and refuses writes while corrupt", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tempBase = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fencing-textgen-" });
        const fencingLayer = FencingService.layer.pipe(
          Layer.provide(ServerConfig.ServerConfig.layerTest(tempBase, tempBase)),
          Layer.provide(NodeServices.layer),
        );
        const selection = {
          instanceId: ProviderInstanceId.make("local-ollama"),
          model: "qwen3-8b",
        };
        yield* Effect.gen(function* () {
          const fencing = yield* FencingService.FencingService;
          yield* fencing.setPrivateTextGenerationModelSelection(selection);
        }).pipe(Effect.provide(fencingLayer));

        const reloaded = yield* Effect.gen(function* () {
          const fencing = yield* FencingService.FencingService;
          return yield* fencing.getPrivateTextGenerationModelSelection;
        }).pipe(Effect.provide(fencingLayer));
        assert.deepEqual(reloaded, selection);

        const corruptResult = yield* Effect.exit(
          Effect.gen(function* () {
            const fencing = yield* FencingService.FencingService;
            return yield* fencing.setPrivateTextGenerationModelSelection(selection);
          }).pipe(
            Effect.provide(FencingService.FencingService.layerTest({}, [], { corrupt: true })),
          ),
        );
        assert.equal(corruptResult._tag, "Failure");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "blocks all normal privacy mutations while fencing.json is corrupt until explicit recovery backs up and resets it",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tempBase = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fencing-corrupt-" });
          const configLayer = ServerConfig.ServerConfig.layerTest(tempBase, tempBase);
          const config = yield* ServerConfig.ServerConfig.pipe(Effect.provide(configLayer));
          yield* fs.makeDirectory(config.stateDir, { recursive: true });
          const fencingPath = path.join(config.stateDir, FencingService.FENCING_FILE_NAME);
          yield* fs.writeFileString(fencingPath, "{ broken json");

          const fencingLayer = FencingService.layer.pipe(
            Layer.provide(configLayer),
            Layer.provide(NodeServices.layer),
          );

          yield* Effect.gen(function* () {
            const fencing = yield* FencingService.FencingService;
            assert.equal((yield* fencing.getSnapshot).corrupt, true);
            assert.equal(yield* fencing.isProjectFenced(openProjectId), true);

            // Ordinary privacy mutations must refuse to overwrite the corrupt file.
            assert.equal(
              (yield* Effect.exit(fencing.setProjectFenced(openProjectId, false)))._tag,
              "Failure",
            );
            assert.equal(
              (yield* Effect.exit(fencing.setProviderPrivate(mapleProvider, true)))._tag,
              "Failure",
            );
            assert.equal(
              (yield* Effect.exit(fencing.setThreadFenced(ThreadId.make("t-1"), false)))._tag,
              "Failure",
            );
            assert.equal(
              (yield* Effect.exit(fencing.resetThreadFence(ThreadId.make("t-1"))))._tag,
              "Failure",
            );
            assert.equal(yield* fs.readFileString(fencingPath), "{ broken json");

            // Explicit recovery backs up the corrupt file and resets cleanly.
            const recovered = yield* fencing.recoverCorruptState;
            assert.equal(recovered.corrupt, false);
            assert.equal(yield* fencing.isProjectFenced(openProjectId), false);

            const entries = yield* fs.readDirectory(config.stateDir);
            const backup = entries.find((entry) =>
              entry.startsWith(`${FencingService.FENCING_FILE_NAME}.corrupt.`),
            );
            assert.isDefined(backup);
            assert.equal(
              yield* fs.readFileString(path.join(config.stateDir, backup!)),
              "{ broken json",
            );
          }).pipe(Effect.provide(fencingLayer));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "guards fenced->cloud crossings with allowCloudFromFenced and hard-blocks raw history transfers",
    () =>
      Effect.gen(function* () {
        const blocked = yield* Effect.exit(
          FencingService.assertCanCrossToCloudFromFencedIfConfigured({
            sourceFenced: true,
            targetProviderInstanceId: "claudeAgent",
          }),
        );
        assert.equal(blocked._tag, "Failure");
        if (blocked._tag === "Failure") {
          assert.include(String(blocked.cause), "unfenced/SKILL.md");
          assert.include(String(blocked.cause), "allowCloudFromFenced: true");
        }

        // Explicit opt-in succeeds after scrubbing.
        yield* FencingService.assertCanCrossToCloudFromFencedIfConfigured({
          sourceFenced: true,
          targetProviderInstanceId: "claudeAgent",
          allowCloudFromFenced: true,
        });

        // Private target needs no opt-in.
        yield* FencingService.assertCanCrossToCloudFromFencedIfConfigured({
          sourceFenced: true,
          targetProviderInstanceId: "maple_work",
        });

        // Raw history transfer from fenced to cloud is always hard-blocked for agents.
        const rawBlocked = yield* Effect.exit(
          FencingService.assertCanTransferRawHistoryToProviderIfConfigured({
            sourceFenced: true,
            targetProviderInstanceId: "codex",
          }),
        );
        assert.equal(rawBlocked._tag, "Failure");
        if (rawBlocked._tag === "Failure") {
          assert.include(String(rawBlocked.cause), "unfenced/SKILL.md");
        }
      }).pipe(
        Effect.provide(
          FencingService.FencingService.layerTest({ privateProviderInstanceIds: ["maple_work"] }, [
            { instanceId: "claudeAgent", driver: "claudeAgent" },
            { instanceId: "codex", driver: "codex" },
            { instanceId: "maple_work", driver: "acpRegistry" },
          ]),
        ),
      ),
  );

  it("formats friendly provider display names for fenced error messages", () => {
    const settings = {
      providerInstances: {
        "codex_147b4925-6f31-4bc1-8d0f-73d59fd70d00": {
          driver: "codex" as const,
          displayName: "plus",
        },
        antigravity_finite_vip: {
          driver: "antigravity" as const,
          displayName: "Antigravity · austinkelsay11",
        },
        grok_build: {
          driver: "acpRegistry" as const,
          displayName: "Grok Build",
        },
        claudeAgent_plain: {
          driver: "claudeAgent" as const,
        },
      },
    };
    assert.strictEqual(
      FencingService.formatFencedProviderDisplayName(
        settings,
        "codex_147b4925-6f31-4bc1-8d0f-73d59fd70d00",
      ),
      "Codex (plus)",
    );
    assert.strictEqual(
      FencingService.formatFencedProviderDisplayName(settings, "antigravity_finite_vip"),
      "Antigravity · austinkelsay11",
    );
    assert.strictEqual(
      FencingService.formatFencedProviderDisplayName(settings, "grok_build"),
      "Grok Build",
    );
    assert.strictEqual(
      FencingService.formatFencedProviderDisplayName(settings, "claudeAgent_plain"),
      "Claude",
    );
    assert.strictEqual(FencingService.formatFencedProviderDisplayName(undefined, "codex"), "Codex");
    assert.strictEqual(
      FencingService.formatFencedProviderDisplayName(undefined, "custom_raw_id"),
      "custom_raw_id",
    );
  });
});
