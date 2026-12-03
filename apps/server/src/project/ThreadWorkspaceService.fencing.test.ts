// @effect-diagnostics nodeBuiltinImport:off - temp test directories for realpath verification.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type Project,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, describe, expect } from "vite-plus/test";

import * as FencingService from "../fencing/FencingService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ManagedProjectFolders from "./ManagedProjectFolders.ts";
import * as ProjectService from "./ProjectService.ts";
import * as ThreadWorkspaceService from "./ThreadWorkspaceService.ts";

const tmpRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "p3-thread-workspace-fencing-"));
const fencedDir = NodePath.join(tmpRoot, "fenced-repo");
const fencedSubDir = NodePath.join(fencedDir, "packages", "secret");
const openDir = NodePath.join(tmpRoot, "open-repo");
const scratchDir = NodePath.join(tmpRoot, "scratch");
const scratchThreadDir = NodePath.join(scratchDir, "2026-12-03-thread");
NodeFS.mkdirSync(fencedSubDir, { recursive: true });
NodeFS.mkdirSync(openDir, { recursive: true });
NodeFS.mkdirSync(scratchThreadDir, { recursive: true });

afterAll(() => {
  NodeFS.rmSync(tmpRoot, { recursive: true, force: true });
});

const FENCED_PROJECT_ID = ProjectId.make("project:fenced");
const OPEN_PROJECT_ID = ProjectId.make("project:open");
const SCRATCH_PROJECT_ID = ProjectId.make("project:scratch");
const CLOUD_INSTANCE_ID = ProviderInstanceId.make("codex_cloud");
const PRIVATE_INSTANCE_ID = ProviderInstanceId.make("local_private");

function makeProject(id: ProjectId, title: string, workspaceRoot: string): Project {
  return {
    id,
    title,
    workspaceRoot,
    archivedAt: null,
  } as unknown as Project;
}

function makeThreadShell(input: {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly title?: string;
  readonly worktreePath?: string | null;
  readonly instanceId?: ProviderInstanceId;
}): OrchestrationV2ThreadShell {
  const instanceId = input.instanceId ?? CLOUD_INSTANCE_ID;
  return {
    id: input.id,
    projectId: input.projectId,
    title: input.title ?? "Test thread",
    deletedAt: null,
    archivedAt: null,
    worktreePath: input.worktreePath ?? null,
    lineage: { relationshipToParent: null },
    handoff: null,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "model-1" },
  } as unknown as OrchestrationV2ThreadShell;
}

function makeTestLayer(input: {
  readonly threadsById: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>;
  readonly initialFencingState?: Partial<FencingService.FencingState>;
  readonly corruptFencing?: boolean;
}) {
  const projectsById = new Map<ProjectId, Project>([
    [FENCED_PROJECT_ID, makeProject(FENCED_PROJECT_ID, "Fenced Vault", fencedDir)],
    [OPEN_PROJECT_ID, makeProject(OPEN_PROJECT_ID, "Open Repo", openDir)],
    [SCRATCH_PROJECT_ID, makeProject(SCRATCH_PROJECT_ID, "No project", scratchDir)],
  ]);
  const dispatched: Array<unknown> = [];
  const projectUpdates: Array<unknown> = [];

  const fencingLayer = FencingService.FencingService.layerTest(
    {
      fencedProjectIds: [FENCED_PROJECT_ID],
      privateProviderInstanceIds: [PRIVATE_INSTANCE_ID],
      ...input.initialFencingState,
    },
    [],
    { corrupt: input.corruptFencing === true },
  );

  const serviceLayer = ThreadWorkspaceService.layer.pipe(
    Layer.provide(
      Layer.mock(ProjectService.ProjectService)({
        getById: (projectId) => Effect.succeed(Option.fromUndefinedOr(projectsById.get(projectId))),
        snapshot: Effect.succeed({
          projects: Array.from(projectsById.values()),
        } as never),
        update: (updateInput) =>
          Effect.sync(() => {
            projectUpdates.push(updateInput);
            const existing = projectsById.get(updateInput.projectId)!;
            return {
              ...existing,
              workspaceRoot: updateInput.workspaceRoot ?? existing.workspaceRoot,
            };
          }),
      }),
    ),
    Layer.provide(
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        scratchRoot: Effect.succeedSome(scratchDir),
        isScratchProject: (projectId) => Effect.succeed(projectId === SCRATCH_PROJECT_ID),
        ensureScratchProject: Effect.succeed({
          projectId: SCRATCH_PROJECT_ID,
          workspaceRoot: scratchDir,
        } as never),
        namedProjectsRoot: tmpRoot,
        folderForThread: () => Effect.succeedSome(scratchThreadDir),
      }),
    ),
    Layer.provide(
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadShell: (threadId) => Effect.succeed(input.threadsById.get(threadId) ?? null),
        getThreadRecords: () => Effect.succeed({ runs: [], runtimeRequests: [] } as never),
        getWorkspaceMoveBlocker: () => Effect.succeed(null),
        getShellSnapshot: () =>
          Effect.succeed({
            threads: Array.from(input.threadsById.values()),
            archivedThreads: [],
          } as never),
        dispatch: (command) =>
          Effect.sync(() => {
            dispatched.push(command);
            return { sequence: 1, storedEvents: [] } as never;
          }),
      }),
    ),
    Layer.provide(
      Layer.mock(ScheduledTaskService.ScheduledTaskService)({
        moveThreadTasks: () => Effect.void,
      }),
    ),
    Layer.provide(Layer.succeed(HostProcess.HomeDirectory, tmpRoot)),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provideMerge(fencingLayer),
  );

  return { serviceLayer, dispatched, projectUpdates };
}

describe("ThreadWorkspaceService fencing", () => {
  it.effect(
    "pins explicit thread fencing when moving a fenced-project thread to an unfenced project or No project",
    () => {
      const threadToOpen = ThreadId.make("thread:fenced-to-open");
      const threadToScratch = ThreadId.make("thread:fenced-to-scratch");
      const { serviceLayer, dispatched } = makeTestLayer({
        threadsById: new Map([
          [
            threadToOpen,
            makeThreadShell({
              id: threadToOpen,
              projectId: FENCED_PROJECT_ID,
              instanceId: CLOUD_INSTANCE_ID,
            }),
          ],
          [
            threadToScratch,
            makeThreadShell({
              id: threadToScratch,
              projectId: FENCED_PROJECT_ID,
              instanceId: CLOUD_INSTANCE_ID,
            }),
          ],
        ]),
      });

      return Effect.gen(function* () {
        const workspace = yield* ThreadWorkspaceService.ThreadWorkspaceService;
        const fencing = yield* FencingService.FencingService;

        yield* workspace.moveWorkspace({
          threadId: threadToOpen,
          target: { type: "project", projectId: OPEN_PROJECT_ID },
        });
        yield* workspace.moveWorkspace({
          threadId: threadToScratch,
          target: { type: "scratch" },
        });

        const state = yield* fencing.getState;
        expect(state.fencedThreadIds).toContain(threadToOpen);
        expect(state.fencedThreadIds).toContain(threadToScratch);

        const openResolved = yield* fencing.resolveThreadFence({
          id: threadToOpen,
          projectId: OPEN_PROJECT_ID,
          providerInstanceId: CLOUD_INSTANCE_ID,
        });
        expect(openResolved).toEqual({ fenced: true, reason: "thread" });
        expect(dispatched).toHaveLength(2);
      }).pipe(Effect.provide(serviceLayer));
    },
  );

  it.effect(
    "clears a stale explicit unfenced override when moving a thread into a fenced project",
    () => {
      const threadId = ThreadId.make("thread:unfenced-into-fenced");
      const { serviceLayer } = makeTestLayer({
        threadsById: new Map([
          [
            threadId,
            makeThreadShell({
              id: threadId,
              projectId: OPEN_PROJECT_ID,
              instanceId: CLOUD_INSTANCE_ID,
            }),
          ],
        ]),
        initialFencingState: {
          unfencedThreadIds: [threadId],
        },
      });

      return Effect.gen(function* () {
        const workspace = yield* ThreadWorkspaceService.ThreadWorkspaceService;
        const fencing = yield* FencingService.FencingService;

        yield* workspace.moveWorkspace({
          threadId,
          target: { type: "project", projectId: FENCED_PROJECT_ID },
        });

        const state = yield* fencing.getState;
        expect(state.unfencedThreadIds).not.toContain(threadId);
        const resolved = yield* fencing.resolveThreadFence({
          id: threadId,
          projectId: FENCED_PROJECT_ID,
          providerInstanceId: CLOUD_INSTANCE_ID,
        });
        expect(resolved).toEqual({ fenced: true, reason: "project" });
      }).pipe(Effect.provide(serviceLayer));
    },
  );

  it.effect(
    "blocks pointing an unfenced thread or unfenced project directory inside a fenced project",
    () => {
      const openThreadId = ThreadId.make("thread:open-dir-bypass");
      const { serviceLayer, dispatched, projectUpdates } = makeTestLayer({
        threadsById: new Map([
          [
            openThreadId,
            makeThreadShell({
              id: openThreadId,
              projectId: OPEN_PROJECT_ID,
              instanceId: CLOUD_INSTANCE_ID,
            }),
          ],
        ]),
      });

      return Effect.gen(function* () {
        const workspace = yield* ThreadWorkspaceService.ThreadWorkspaceService;

        const dirBlocked = yield* Effect.flip(
          workspace.moveWorkspace({
            threadId: openThreadId,
            target: { type: "directory", path: fencedSubDir },
          }),
        );
        expect(dirBlocked.message).toContain('fenced project "Fenced Vault"');

        const projDirBlocked = yield* Effect.flip(
          workspace.moveWorkspace({
            threadId: openThreadId,
            target: { type: "project-directory", path: fencedDir },
          }),
        );
        expect(projDirBlocked.message).toContain('fenced project "Fenced Vault"');
        expect(dispatched).toHaveLength(0);
        expect(projectUpdates).toHaveLength(0);
      }).pipe(Effect.provide(serviceLayer));
    },
  );

  it.effect("fails closed on workspace moves when fencing state is corrupt", () => {
    const threadId = ThreadId.make("thread:corrupt-move");
    const { serviceLayer, dispatched } = makeTestLayer({
      threadsById: new Map([
        [
          threadId,
          makeThreadShell({
            id: threadId,
            projectId: OPEN_PROJECT_ID,
            instanceId: CLOUD_INSTANCE_ID,
          }),
        ],
      ]),
      corruptFencing: true,
    });

    return Effect.gen(function* () {
      const workspace = yield* ThreadWorkspaceService.ThreadWorkspaceService;
      const blocked = yield* Effect.flip(
        workspace.moveWorkspace({
          threadId,
          target: { type: "scratch" },
        }),
      );
      expect(blocked.message).toContain("Fencing state is unreadable");
      expect(dispatched).toHaveLength(0);
    }).pipe(Effect.provide(serviceLayer));
  });
});
