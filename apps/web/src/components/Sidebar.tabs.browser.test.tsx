import appCss from "../index.css?inline";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
  type LocalApi,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  persistClientSettingsPatch,
} from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { readLocalApi } from "../localApi";
import { useProjects, useQuietThreadShells } from "../state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { readBotProjectIdsByEnvironment, useBotProjectIdsByEnvironment } from "../state/fencing";
import { makeThreadFixture } from "../test-fixtures";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { SidebarProvider } from "./ui/sidebar";

vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../state/fencing", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../localApi", { spy: true });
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

function setUp(options?: { readonly sidebarBotsTabEnabled?: boolean }) {
  localStorage.clear();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    sidebarBotsTabEnabled: options?.sidebarBotsTabEnabled ?? true,
  });
  vi.mocked(useProjects).mockReturnValue(projects);
  vi.mocked(useQuietThreadShells).mockReturnValue(threads);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(mac);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([mac, studio]);
  vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: mac, label: "MacBook Pro" },
    { environmentId: studio, label: "studio" },
  ] as ReturnType<typeof useEnvironmentIdentities>);
  vi.mocked(useBotProjectIdsByEnvironment).mockReturnValue({ mac: ["mybot", "otherbot"] });
  vi.mocked(readBotProjectIdsByEnvironment).mockReturnValue({ mac: ["mybot", "otherbot"] });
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
  return {
    [Symbol.dispose]() {
      __resetClientSettingsPersistenceForTests();
    },
  };
}

describe("sidebar Bots tab", () => {
  it("hides the Bots tab and renders bot threads normally when disabled by default", async () => {
    using _setup = setUp({ sidebarBotsTabEnabled: DEFAULT_CLIENT_SETTINGS.sidebarBotsTabEnabled });
    await using screen = await render(tree());
    await expect.element(row("Fix composer paste bug")).toBeInTheDocument();
    await expect.element(row("mybot")).toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Bots" })).not.toBeInTheDocument();
    expect(document.querySelectorAll('[data-testid="sidebar-row-bot"]')).toHaveLength(0);
  });

  it("falls back to Threads when toggled off while viewing the Bots tab", async () => {
    using _setup = setUp();
    await using screen = await render(tree());
    await userEvent.click(screen.getByRole("button", { name: "Bots" }));
    await expect.element(row("mybot")).toBeInTheDocument();
    await expect.element(row("Fix composer paste bug")).not.toBeInTheDocument();

    await persistClientSettingsPatch({ sidebarBotsTabEnabled: false }, async () => undefined);
    await expect.element(screen.getByRole("button", { name: "Bots" })).not.toBeInTheDocument();
    await expect.element(row("Fix composer paste bug")).toBeInTheDocument();
    await expect.element(row("mybot")).toBeInTheDocument();
    expect(document.querySelectorAll('[data-testid="sidebar-row-bot"]')).toHaveLength(0);
  });

  it("omits bot move items from thread context menus when disabled and shows them when enabled", async () => {
    using _setup = setUp({ sidebarBotsTabEnabled: false });
    const show = vi.fn().mockResolvedValue(null);
    vi.mocked(readLocalApi).mockReturnValue({ contextMenu: { show } } as unknown as LocalApi);
    await using screen = await render(tree());

    const menuItemIds = () =>
      (show.mock.lastCall?.[0] as ReadonlyArray<{ id: string }> | undefined)?.map(
        (item) => item.id,
      ) ?? [];

    await userEvent.click(row("Fix composer paste bug"), { button: "right" });
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    expect(menuItemIds()).not.toContain("move-to-bots");
    expect(menuItemIds()).not.toContain("move-to-threads");

    await userEvent.click(row("mybot"), { button: "right" });
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(2));
    expect(menuItemIds()).not.toContain("move-to-bots");
    expect(menuItemIds()).not.toContain("move-to-threads");

    await persistClientSettingsPatch({ sidebarBotsTabEnabled: true }, async () => undefined);
    await expect.element(screen.getByRole("button", { name: "Bots" })).toBeInTheDocument();

    await userEvent.click(row("Fix composer paste bug"), { button: "right" });
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(3));
    expect(menuItemIds()).toContain("move-to-bots");

    await userEvent.click(screen.getByRole("button", { name: "Bots" }));
    await expect.element(row("mybot")).toBeInTheDocument();
    await userEvent.click(row("mybot"), { button: "right" });
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(4));
    expect(menuItemIds()).toContain("move-to-threads");
  });

  it("shows no tabs until a project is a bot", async () => {
    using _setup = setUp();
    vi.mocked(useBotProjectIdsByEnvironment).mockReturnValue({});
    await using screen = await render(tree());
    await expect.element(row("mybot")).toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Bots" })).not.toBeInTheDocument();
  });

  it("keeps bots out of Threads and lists each bot once in Bots", async () => {
    using _setup = setUp();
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
    using _setup = setUp();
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
    using _setup = setUp();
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
    using _setup = setUp();
    await using screen = await render(tree());
    await userEvent.click(screen.getByRole("button", { name: "Bots" }));
    await userEvent.fill(screen.getByRole("combobox", { name: "Search threads" }), "o");
    await expect.element(screen.getByRole("option", { name: /on its server/ })).toBeInTheDocument();
    await expect.element(screen.getByRole("option", { name: /composer/ })).not.toBeInTheDocument();
  });
});
