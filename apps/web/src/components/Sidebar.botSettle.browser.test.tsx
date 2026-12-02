import appCss from "../index.css?inline";
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { readBotProjectIdsByEnvironment, useBotProjectIdsByEnvironment } from "~/state/fencing";
import {
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

vi.mock("~/state/fencing", { spy: true });

// The hover layout decides which element takes the click, so the app's styles must apply.
const appStyle = document.createElement("style");
appStyle.textContent = appCss;
document.head.append(appStyle);

it("settles a bot's side thread from its Settle button in the Bots tab", async () => {
  await page.viewport(1400, 900);
  const main = threadWithHistory("main", 1);
  const side = threadWithHistory("side", 1);
  using _environment = installFakeEnvironment([main, side], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    sidebarBotsTabEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const bots = { [ENVIRONMENT_ID]: [PROJECT_ID] };
  vi.mocked(useBotProjectIdsByEnvironment).mockReturnValue(bots);
  vi.mocked(readBotProjectIdsByEnvironment).mockReturnValue(bots);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${side.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const row = page.getByTestId("sidebar-row-bot").filter({ hasText: side.title });
  await expect.element(row).toBeInTheDocument();
  await row.hover();
  const settle = row.getByRole("button", { name: "Settle thread" });
  await expect.element(settle).toBeVisible();
  // The row's time hides on hover; it must not take the click meant for Settle. While the actions
  // fade in they paint above the time, so wait for the fade to end.
  const actions = settle.element().parentElement!;
  await expect.poll(() => getComputedStyle(actions).opacity).toBe("1");
  const box = settle.element().getBoundingClientRect();
  const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  expect(hit?.outerHTML.slice(0, 120)).toBe(
    settle.element().contains(hit) ? hit?.outerHTML.slice(0, 120) : "the Settle button",
  );

  await userEvent.click(settle);
  await expect
    .poll(() =>
      dispatchedCommands().flatMap((command) =>
        command.type === "thread.settle" ? [command.threadId] : [],
      ),
    )
    .toEqual([side.id]);
});
