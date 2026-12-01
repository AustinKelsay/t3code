import { msg } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { getClientSettings, useClientSettings } from "../hooks/useSettings";
import { m } from "../i18n/messages";
import { readProjects } from "./entities";
import {
  readBotProjectIdsByEnvironment,
  setProjectBot,
  useBotProjectIdsByEnvironment,
} from "./fencing";
import { resolveBotByProjectKey, type BotProject } from "../components/sidebar/sidebarTabs.logic";

const EMPTY_BOT_BY_PROJECT_KEY: ReadonlyMap<string, string> = new Map();

export function useBotByProjectKey(
  projects: ReadonlyArray<BotProject>,
): ReadonlyMap<string, string> {
  const sidebarBotsTabEnabled = useClientSettings((s) => s.sidebarBotsTabEnabled);
  const botProjectIdsByEnvironment = useBotProjectIdsByEnvironment();
  if (!sidebarBotsTabEnabled) return EMPTY_BOT_BY_PROJECT_KEY;
  return resolveBotByProjectKey(projects, botProjectIdsByEnvironment);
}

/** Null when the Bots tab is off or the project cannot move to Bots, such as the No project folder. */
export function readProjectIsBot(
  projects: ReadonlyArray<BotProject>,
  project: { readonly environmentId: EnvironmentId; readonly projectId: string },
): boolean | null {
  if (!getClientSettings().sidebarBotsTabEnabled) return null;
  const target = projects.find(
    (candidate) =>
      candidate.environmentId === project.environmentId && candidate.id === project.projectId,
  );
  if (target === undefined || target.isScratch === true) return null;
  return resolveBotByProjectKey(projects, readBotProjectIdsByEnvironment()).has(
    `${project.environmentId}:${project.projectId}`,
  );
}

/**
 * Moving out clears every mark that put the project in Bots, which can sit on a copy of the bot
 * on another machine.
 */
export async function moveProjectToBots(
  project: { readonly environmentId: EnvironmentId; readonly projectId: string },
  bot: boolean,
): Promise<void> {
  const marks = readBotProjectIdsByEnvironment();
  const projects = readProjects();
  const botByProjectKey = resolveBotByProjectKey(projects, marks);
  const name = botByProjectKey.get(`${project.environmentId}:${project.projectId}`);
  const targets = bot
    ? [project]
    : projects.flatMap((candidate) =>
        marks[candidate.environmentId]?.includes(candidate.id) === true &&
        botByProjectKey.get(`${candidate.environmentId}:${candidate.id}`) === name
          ? [{ environmentId: candidate.environmentId, projectId: candidate.id }]
          : [],
      );
  const results = await Promise.all(
    targets.map((target) => setProjectBot(target.environmentId, target.projectId, bot)),
  );
  if (results.every(Boolean)) return;
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: bot
        ? m(msg("Failed to move project to Bots"))
        : m(msg("Failed to move project to Threads")),
      description: m(
        msg("Its machine may be offline or running a version of P3 Code without the Bots tab."),
      ),
    }),
  );
}
