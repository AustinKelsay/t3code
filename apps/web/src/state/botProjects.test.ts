import { DEFAULT_CLIENT_SETTINGS, EnvironmentId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} from "../hooks/useSettings";
import { readBotProjectIdsByEnvironment } from "./fencing";
import { readProjectIsBot } from "./botProjects";

vi.mock("./fencing", { spy: true });

const mac = EnvironmentId.make("mac");
const studio = EnvironmentId.make("studio");

const projects = [
  { id: "code", environmentId: mac, title: "t3code" },
  { id: "mybot", environmentId: mac, title: "mybot" },
  { id: "mybot-server", environmentId: studio, title: "mybot" },
  { id: "scratch", environmentId: mac, title: "No project", isScratch: true as const },
];

describe("readProjectIsBot", () => {
  afterEach(() => {
    __resetClientSettingsPersistenceForTests();
    vi.restoreAllMocks();
  });

  it("returns null for every project while the sidebar Bots tab setting is off", () => {
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarBotsTabEnabled: false });
    vi.mocked(readBotProjectIdsByEnvironment).mockReturnValue({ mac: ["mybot"] });

    expect(readProjectIsBot(projects, { environmentId: mac, projectId: "code" })).toBeNull();
    expect(readProjectIsBot(projects, { environmentId: mac, projectId: "mybot" })).toBeNull();
    expect(
      readProjectIsBot(projects, { environmentId: studio, projectId: "mybot-server" }),
    ).toBeNull();
    expect(readProjectIsBot(projects, { environmentId: mac, projectId: "scratch" })).toBeNull();
  });

  it("reports bot status when the sidebar Bots tab setting is enabled", () => {
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarBotsTabEnabled: true });
    vi.mocked(readBotProjectIdsByEnvironment).mockReturnValue({ mac: ["mybot"] });

    expect(readProjectIsBot(projects, { environmentId: mac, projectId: "code" })).toBe(false);
    expect(readProjectIsBot(projects, { environmentId: mac, projectId: "mybot" })).toBe(true);
    expect(readProjectIsBot(projects, { environmentId: studio, projectId: "mybot-server" })).toBe(
      true,
    );
    expect(readProjectIsBot(projects, { environmentId: mac, projectId: "scratch" })).toBeNull();
    expect(readProjectIsBot(projects, { environmentId: mac, projectId: "missing" })).toBeNull();
  });
});
