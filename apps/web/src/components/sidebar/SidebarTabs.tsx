import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { useFencingSnapshot } from "../../state/fencing";
import type { SidebarThreadSummary } from "../../types";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import type { SidebarTab } from "./sidebarTabs.logic";

const DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
} as const;

/** Marks the closed tab when one of its threads needs you, failed, or finished unread. */
function ClosedTabDot(props: { threads: ReadonlyArray<SidebarThreadSummary> }) {
  const gt = useGT();
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const dot = resolveSidebarFolderDot(
    props.threads.map((thread) => ({
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        localLastVisitedAtById[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
      ),
    })),
  );
  if (dot === null || dot === "working") return null;
  const label = {
    attention: gt("needs you", { $context: "sidebar tab status, read after its name" }),
    failed: gt("failed", { $context: "sidebar tab status, read after its name" }),
    unread: gt("done", { $context: "sidebar tab status, read after its name" }),
  }[dot];
  return (
    <span className={`size-1.5 rounded-full ${DOT_CLASS_NAME[dot]}`}>
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function SidebarTabs(props: {
  tab: SidebarTab;
  onTabChange: (tab: SidebarTab) => void;
  /** Open threads of the tab that is not showing. */
  closedTabThreads: ReadonlyArray<SidebarThreadSummary>;
}) {
  const gt = useGT();
  const dot = <ClosedTabDot threads={props.closedTabThreads} />;
  return (
    <ToggleGroup
      aria-label={gt("Sidebar list")}
      className="mb-1 w-full *:flex-1"
      value={[props.tab]}
      onValueChange={(next) => {
        const value = next[0];
        if (value === "threads" || value === "bots") props.onTabChange(value);
      }}
    >
      <Toggle value="threads">
        <T context="sidebar tab">Threads</T>
        {props.tab === "threads" ? null : dot}
      </Toggle>
      <Toggle value="bots">
        <T context="sidebar tab">Bots</T>
        {props.tab === "bots" ? null : dot}
      </Toggle>
    </ToggleGroup>
  );
}

/** Loads bot marks for a machine even when none of its rows are showing. */
export function SidebarFencingLoader(props: { environmentId: EnvironmentId }) {
  useFencingSnapshot(props.environmentId);
  return null;
}
