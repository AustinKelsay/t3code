import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe } from "vitest";

import * as ServerConfig from "../config.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as FencingService from "./FencingService.ts";

const envId = EnvironmentId.make("env-test");
const openProjectId = ProjectId.make("proj-open");
const privateProjectId = ProjectId.make("proj-private");

const claudeProvider = ProviderInstanceId.make("claudeAgent");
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
      }).pipe(Effect.provide(FencingService.FencingService.layerTest())),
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

        // Still fenced from other cloud agents
        assert.equal(yield* fencing.canAccessThread(otherCloudCaller, switchedThread), false);
        // Self-access still works
        assert.equal(yield* fencing.canAccessThread(selfCloudCaller, switchedThread), true);

        // Explicit manual unfence opens it to other cloud agents
        yield* fencing.setThreadFenced(switchedThread.id, false);
        assert.deepEqual(yield* fencing.resolveThreadFence(switchedThread), {
          fenced: false,
          reason: "unfenced",
        });
        assert.equal(yield* fencing.canAccessThread(otherCloudCaller, switchedThread), true);

        // Reset restores inherited provider fence
        yield* fencing.resetThreadFence(switchedThread.id);
        assert.equal(yield* fencing.canAccessThread(otherCloudCaller, switchedThread), false);
      }).pipe(Effect.provide(FencingService.FencingService.layerTest())),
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

        // Custom provider marked private
        yield* fencing.setProviderPrivate(customPrivateProvider, true);
        assert.equal(yield* fencing.isProviderPrivate(customPrivateProvider), true);

        // Default-private provider explicitly marked non-private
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
    }).pipe(Effect.provide(FencingService.FencingService.layerTest())),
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

        // Fresh service instance reloads persisted state from fencing.json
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
});

void envId;
