import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts";

import type { SidebarThreadSummary } from "../../types";

export type SidebarTab = "threads" | "bots";

export interface BotProject {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly isScratch?: true;
}

const botName = (title: string) => title.trim().toLowerCase();

/**
 * The bot each project belongs to, by `environmentId:projectId`. A marked project brings in the
 * project of the same name on every other machine, so a bot and its own server read as one bot.
 */
export function resolveBotByProjectKey(
  projects: ReadonlyArray<BotProject>,
  markedIdsByEnvironment: Readonly<Record<string, ReadonlyArray<string>>>,
): ReadonlyMap<string, string> {
  const isMarked = (project: BotProject) =>
    project.isScratch !== true &&
    markedIdsByEnvironment[project.environmentId]?.includes(project.id) === true;
  const markedEnvironmentsByName = new Map<string, Set<string>>();
  for (const project of projects) {
    if (!isMarked(project)) continue;
    const name = botName(project.title);
    const environments = markedEnvironmentsByName.get(name) ?? new Set();
    markedEnvironmentsByName.set(name, environments.add(project.environmentId));
  }
  const bots = new Map<string, string>();
  if (markedEnvironmentsByName.size === 0) return bots;
  for (const project of projects) {
    if (project.isScratch === true) continue;
    const name = botName(project.title);
    const environments = markedEnvironmentsByName.get(name);
    if (environments === undefined) continue;
    if (isMarked(project) || !environments.has(project.environmentId)) {
      bots.set(`${project.environmentId}:${project.id}`, name);
    }
  }
  return bots;
}

/** A picked tab holds until the route changes; otherwise the list that has the open thread shows. */
export function resolveSidebarTab(input: {
  readonly hasBots: boolean;
  readonly picked: SidebarTab | null;
  /** Null when the route opens no thread or draft. */
  readonly routeTab: SidebarTab | null;
  readonly lastPicked: SidebarTab;
}): SidebarTab {
  if (!input.hasBots) return "threads";
  return input.picked ?? input.routeTab ?? input.lastPicked;
}

type RankedThread = Pick<
  SidebarThreadSummary,
  | "environmentId"
  | "id"
  | "projectId"
  | "settledOverride"
  | "snoozedUntil"
  | "pinnedAt"
  | "updatedAt"
>;

/** Settled and snoozed threads have their own shelves; a woken one stays listed for its Woke mark. */
export function isShelvedBotThread(
  thread: Pick<SidebarThreadSummary, "settledOverride" | "snoozedUntil">,
): boolean {
  return thread.settledOverride === "settled" || thread.snoozedUntil != null;
}

/** Each bot's one listed thread: unshelved first, then pinned, then on this machine, then newest. */
export function resolvePrimaryBotThreadKeys(
  threads: ReadonlyArray<RankedThread>,
  botByProjectKey: ReadonlyMap<string, string>,
  primaryEnvironmentId: EnvironmentId | null,
): ReadonlySet<string> {
  const rank = (thread: RankedThread) =>
    (isShelvedBotThread(thread) ? 0 : 4) +
    (thread.pinnedAt != null ? 2 : 0) +
    (thread.environmentId === primaryEnvironmentId ? 1 : 0);
  const primaryByBot = new Map<string, RankedThread>();
  for (const thread of threads) {
    const bot = botByProjectKey.get(`${thread.environmentId}:${thread.projectId}`);
    if (bot === undefined) continue;
    const current = primaryByBot.get(bot);
    const difference = current === undefined ? 1 : rank(thread) - rank(current);
    if (
      difference > 0 ||
      (difference === 0 && String(thread.updatedAt) > String(current!.updatedAt))
    ) {
      primaryByBot.set(bot, thread);
    }
  }
  return new Set(
    [...primaryByBot.values()].map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    ),
  );
}

/** A scope that holds every project except the bots. */
export function projectScopeWithoutBots(
  botByProjectKey: ReadonlyMap<string, string>,
): Pick<ReadonlySet<string>, "has"> | null {
  return botByProjectKey.size === 0 ? null : { has: (key) => !botByProjectKey.has(key) };
}
