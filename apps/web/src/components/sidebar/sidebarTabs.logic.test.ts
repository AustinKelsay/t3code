import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import {
  resolveBotByProjectKey,
  resolvePrimaryBotThreadKeys,
  resolveSidebarTab,
} from "./sidebarTabs.logic";

const mac = EnvironmentId.make("mac");
const studio = EnvironmentId.make("studio");

const project = (environmentId: EnvironmentId, id: string, title: string) => ({
  id,
  environmentId,
  title,
});

describe("resolveBotByProjectKey", () => {
  it("joins a marked bot with its same-named project on other machines only", () => {
    const bots = resolveBotByProjectKey(
      [
        project(mac, "marked", "helper"),
        project(mac, "namesake", "Helper"),
        project(studio, "server", "HELPER "),
        project(studio, "code", "t3code"),
      ],
      { mac: ["marked"] },
    );
    expect([...bots]).toEqual([
      ["mac:marked", "helper"],
      ["studio:server", "helper"],
    ]);
  });

  it("never turns the No project folder into a bot", () => {
    const bots = resolveBotByProjectKey(
      [{ ...project(mac, "scratch", "scratch"), isScratch: true }],
      { mac: ["scratch"] },
    );
    expect(bots.size).toBe(0);
  });
});

describe("resolveSidebarTab", () => {
  it.each([
    {
      name: "keeps a picked tab over the open thread's",
      picked: "bots",
      routeTab: "threads",
      tab: "bots",
    },
    { name: "follows a newly opened thread", picked: null, routeTab: "threads", tab: "threads" },
    {
      name: "keeps the last tab on a page with no thread",
      picked: null,
      routeTab: null,
      tab: "bots",
    },
  ] as const)("$name", ({ picked, routeTab, tab }) => {
    expect(resolveSidebarTab({ hasBots: true, picked, routeTab, lastPicked: "bots" })).toBe(tab);
  });

  it("falls back to Threads when the last bot moves out", () => {
    expect(
      resolveSidebarTab({ hasBots: false, picked: "bots", routeTab: "bots", lastPicked: "bots" }),
    ).toBe("threads");
  });
});

describe("resolvePrimaryBotThreadKeys", () => {
  const thread = (
    environmentId: EnvironmentId,
    id: string,
    overrides: { pinned?: boolean; settled?: boolean; snoozed?: boolean } = {},
  ) =>
    makeThreadFixture({
      environmentId,
      id: ThreadId.make(id),
      projectId: ProjectId.make("bot"),
      pinnedAt: overrides.pinned ? "2026-11-29T00:00:00.000Z" : null,
      settledOverride: overrides.settled ? "settled" : null,
      snoozedUntil: overrides.snoozed ? "2026-11-30T00:00:00.000Z" : null,
    });
  const bots = new Map([
    ["mac:bot", "helper"],
    ["studio:bot", "helper"],
  ]);

  it.each([
    {
      name: "this machine's pinned thread over the server's",
      threads: [thread(studio, "server", { pinned: true }), thread(mac, "local", { pinned: true })],
      expected: "mac:local",
    },
    {
      name: "a pinned server thread over a loose local one",
      threads: [thread(mac, "local"), thread(studio, "server", { pinned: true })],
      expected: "studio:server",
    },
    {
      name: "an open thread over a settled pinned one",
      threads: [thread(mac, "done", { pinned: true, settled: true }), thread(studio, "open")],
      expected: "studio:open",
    },
    {
      name: "an open thread over a snoozed pinned one",
      threads: [thread(mac, "asleep", { pinned: true, snoozed: true }), thread(studio, "open")],
      expected: "studio:open",
    },
  ])("picks $name", ({ threads, expected }) => {
    expect([...resolvePrimaryBotThreadKeys(threads, bots, mac)]).toEqual([expected]);
  });
});
