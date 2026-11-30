import appCss from "../index.css?inline";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { useProjects, useQuietThreadShells } from "../state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { useBotProjectIdsByEnvironment } from "../state/fencing";
import { makeThreadFixture } from "../test-fixtures";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { SidebarProvider } from "./ui/sidebar";

vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../state/fencing", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

const mac = EnvironmentId.make("mac");
const studio = EnvironmentId.make("studio");

function project(environmentId: EnvironmentId, id: string, title: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId,
    title,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

const projects = [
  project(mac, "code", "t3code"),
  project(mac, "mybot", "mybot"),
  project(mac, "otherbot", "otherbot"),
  project(studio, "otherbot-server", "otherbot"),
];
const thread = (environmentId: EnvironmentId, projectId: string, title: string, pinned: boolean) =>
  makeThreadFixture({
    environmentId,
    id: ThreadId.make(`${projectId}-thread`),
    projectId: ProjectId.make(projectId),
    title,
    pinnedAt: pinned ? "2026-01-01T00:00:00.000Z" : null,
  });
const threads = [
  thread(mac, "code", "Fix composer paste bug", false),
  thread(mac, "mybot", "mybot", true),
  thread(mac, "otherbot", "otherbot", true),
  thread(studio, "otherbot-server", "otherbot on its server", true),
];

function openRoute(threadRef: ScopedThreadRef | null) {
  vi.mocked(useThreadRouteTarget).mockReturnValue(
    threadRef === null ? null : { kind: "server", threadRef },
  );
}

const tree = () => (
  <SidebarProvider>
    <style>{appCss}</style>
    <div className="w-72 bg-sidebar">
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </div>
  </SidebarProvider>
);
const codeRef = scopeThreadRef(mac, ThreadId.make("code-thread"));
// Rows are named "title, project".
const row = (title: string) =>
  page.getByRole("button", { name: new RegExp(`^${title}, `) }).first();

function setUp() {
  localStorage.clear();
  vi.mocked(useProjects).mockReturnValue(projects);
  vi.mocked(useQuietThreadShells).mockReturnValue(threads);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(mac);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([mac, studio]);
  vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: mac, label: "MacBook Pro" },
    { environmentId: studio, label: "studio" },
  ] as ReturnType<typeof useEnvironmentIdentities>);
  vi.mocked(useBotProjectIdsByEnvironment).mockReturnValue({ mac: ["mybot", "otherbot"] });
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: null,
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn(),
    routeDraftId: null,
    routeThreadRef: codeRef,
  });
  openRoute(codeRef);
}

describe("sidebar Bots tab", () => {
  it("shows no tabs until a project is a bot", async () => {
    setUp();
    vi.mocked(useBotProjectIdsByEnvironment).mockReturnValue({});
    await using screen = await render(tree());
    await expect.element(row("mybot")).toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Bots" })).not.toBeInTheDocument();
  });

  it("keeps bots out of Threads and lists each bot once in Bots", async () => {
    setUp();
    await using screen = await render(tree());
    await expect.element(row("Fix composer paste bug")).toBeInTheDocument();
    await expect.element(row("mybot")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Bots" }));
    await expect.element(row("mybot")).toBeInTheDocument();
    await expect.element(row("Fix composer paste bug")).not.toBeInTheDocument();
    expect(document.querySelectorAll('[data-testid="sidebar-row-bot"]')).toHaveLength(2);
    await expect.element(row("otherbot on its server")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Show 1 more" }));
    await expect.element(row("otherbot on its server")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show less" }));
    await expect.element(row("otherbot on its server")).not.toBeInTheDocument();
  });

  it("lists the bot that was last active first, above one dragged into place", async () => {
    setUp();
    const bot = (projectId: string, hour: string, activeOrderKey: string | null) => ({
      ...thread(mac, projectId, projectId, false),
      createdAt: "2026-01-01T00:00:00.000Z",
      activeOrderKey,
      latestRun: {
        runId: RunId.make(`${projectId}-run`),
        status: "completed" as const,
        requestedAt: `2026-01-02T${hour}:00:00.000Z`,
        startedAt: `2026-01-02T${hour}:00:00.000Z`,
        completedAt: `2026-01-02T${hour}:30:00.000Z`,
        assistantMessageId: null,
      },
    });
    const botOrder = () =>
      [...document.querySelectorAll('[data-testid="sidebar-row-bot"]')].map(
        (element) => element.textContent?.match(/mybot|otherbot/)?.[0],
      );
    vi.mocked(useQuietThreadShells).mockReturnValue([
      bot("mybot", "01", "n"),
      bot("otherbot", "02", null),
    ]);
    await using screen = await render(tree());
    await userEvent.click(screen.getByRole("button", { name: "Bots" }));
    await expect.poll(botOrder).toEqual(["otherbot", "mybot"]);

    vi.mocked(useQuietThreadShells).mockReturnValue([
      bot("mybot", "03", "n"),
      bot("otherbot", "02", null),
    ]);
    await screen.rerender(tree());
    await expect.poll(botOrder).toEqual(["mybot", "otherbot"]);
  });

  it("follows the open thread into its tab, including a folded bot thread", async () => {
    setUp();
    await using screen = await render(tree());
    openRoute(scopeThreadRef(studio, ThreadId.make("otherbot-server-thread")));
    await screen.rerender(tree());
    await expect.element(row("otherbot on its server")).toBeInTheDocument();
    openRoute(codeRef);
    await screen.rerender(tree());
    await expect.element(row("Fix composer paste bug")).toBeInTheDocument();
    await expect.element(row("mybot")).not.toBeInTheDocument();
  });

  it("searches only the open tab, reaching folded bot threads", async () => {
    setUp();
    await using screen = await render(tree());
    await userEvent.click(screen.getByRole("button", { name: "Bots" }));
    await userEvent.fill(screen.getByRole("combobox", { name: "Search threads" }), "o");
    await expect.element(screen.getByRole("option", { name: /on its server/ })).toBeInTheDocument();
    await expect.element(screen.getByRole("option", { name: /composer/ })).not.toBeInTheDocument();
  });
});
