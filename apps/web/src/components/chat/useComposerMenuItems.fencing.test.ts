import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { FencingSnapshot } from "~/state/fencing";
import {
  filterComposerProjectsForFencing,
  filterComposerThreadsForFencing,
} from "./useComposerMenuItems";

const ENV_LOCAL = EnvironmentId.make("env:local");
const ENV_LINKED = EnvironmentId.make("env:linked");
const FENCED_PROJECT_ID = ProjectId.make("project:fenced");
const OPEN_PROJECT_ID = ProjectId.make("project:open");
const CLOUD_INSTANCE = ProviderInstanceId.make("codex_cloud");
const PRIVATE_INSTANCE = ProviderInstanceId.make("local_private");

const localSnapshot: FencingSnapshot = {
  state: {
    privateProviderInstanceIds: [PRIVATE_INSTANCE],
    cloudProviderInstanceIds: [],
    fencedProjectIds: [FENCED_PROJECT_ID],
    fencedThreadIds: ["thread:explicit-fenced"],
    unfencedThreadIds: [],
  },
  defaultPrivateProviderInstanceIds: [],
};

const linkedSnapshot: FencingSnapshot = {
  state: {
    privateProviderInstanceIds: [],
    cloudProviderInstanceIds: [],
    fencedProjectIds: [],
    fencedThreadIds: ["thread:linked-fenced"],
    unfencedThreadIds: [],
  },
  defaultPrivateProviderInstanceIds: [],
};

describe("composer mention fencing filters", () => {
  const projects = [
    { id: FENCED_PROJECT_ID, title: "Fenced Vault" },
    { id: OPEN_PROJECT_ID, title: "Open Repo" },
  ];

  const threads = [
    {
      id: ThreadId.make("thread:open"),
      environmentId: ENV_LOCAL,
      projectId: OPEN_PROJECT_ID,
      modelSelection: { instanceId: CLOUD_INSTANCE },
    },
    {
      id: ThreadId.make("thread:explicit-fenced"),
      environmentId: ENV_LOCAL,
      projectId: OPEN_PROJECT_ID,
      modelSelection: { instanceId: CLOUD_INSTANCE },
    },
    {
      id: ThreadId.make("thread:project-fenced"),
      environmentId: ENV_LOCAL,
      projectId: FENCED_PROJECT_ID,
      modelSelection: { instanceId: CLOUD_INSTANCE },
    },
    {
      id: ThreadId.make("thread:linked-fenced"),
      environmentId: ENV_LINKED,
      projectId: OPEN_PROJECT_ID,
      modelSelection: { instanceId: CLOUD_INSTANCE },
    },
    {
      id: ThreadId.make("thread:linked-open"),
      environmentId: ENV_LINKED,
      projectId: OPEN_PROJECT_ID,
      modelSelection: { instanceId: CLOUD_INSTANCE },
    },
  ];

  it("hides fenced projects and fenced threads when a cloud provider is selected", () => {
    expect(
      filterComposerProjectsForFencing({
        projects,
        snapshot: localSnapshot,
        selectedProviderInstanceId: CLOUD_INSTANCE,
      }).map((project) => project.id),
    ).toEqual([OPEN_PROJECT_ID]);

    expect(
      filterComposerThreadsForFencing({
        shells: threads,
        environmentId: ENV_LOCAL,
        snapshotsByEnv: { [ENV_LOCAL]: localSnapshot, [ENV_LINKED]: linkedSnapshot },
        selectedProviderInstanceId: CLOUD_INSTANCE,
      }).map((thread) => thread.id),
    ).toEqual([ThreadId.make("thread:open"), ThreadId.make("thread:linked-open")]);
  });

  it("allows fenced projects and fenced threads when a private provider is selected", () => {
    expect(
      filterComposerProjectsForFencing({
        projects,
        snapshot: localSnapshot,
        selectedProviderInstanceId: PRIVATE_INSTANCE,
      }).map((project) => project.id),
    ).toEqual([FENCED_PROJECT_ID, OPEN_PROJECT_ID]);

    expect(
      filterComposerThreadsForFencing({
        shells: threads,
        environmentId: ENV_LOCAL,
        snapshotsByEnv: { [ENV_LOCAL]: localSnapshot, [ENV_LINKED]: linkedSnapshot },
        selectedProviderInstanceId: PRIVATE_INSTANCE,
      }).map((thread) => thread.id),
    ).toHaveLength(threads.length);
  });

  it("fails closed when the fencing snapshot is corrupt", () => {
    const corruptSnapshot: FencingSnapshot = { ...localSnapshot, corrupt: true };
    expect(
      filterComposerProjectsForFencing({
        projects,
        snapshot: corruptSnapshot,
        selectedProviderInstanceId: PRIVATE_INSTANCE,
      }),
    ).toEqual([]);
    expect(
      filterComposerThreadsForFencing({
        shells: threads,
        environmentId: ENV_LOCAL,
        snapshotsByEnv: { [ENV_LOCAL]: corruptSnapshot, [ENV_LINKED]: linkedSnapshot },
        selectedProviderInstanceId: PRIVATE_INSTANCE,
      }).map((thread) => thread.id),
    ).toEqual([ThreadId.make("thread:linked-open")]);
  });
});
