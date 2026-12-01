import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { environmentSession } from "./session";
import {
  isKnownCloudBaseUrl,
  isProviderPrivateInSnapshot,
  readBotProjectIdsByEnvironment,
  setPrivateTextGenerationModelSelection,
  setProjectBot,
  setProjectFenced,
} from "./fencing";

const primaryEnv = EnvironmentId.make("env-primary");
const remoteEnv = EnvironmentId.make("env-remote");

describe("web fencing state", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("treats all providers as private by default except Anthropic, OpenAI, Google, OpenCode, Grok, and Cursor", () => {
    expect(isProviderPrivateInSnapshot(undefined, "codex_local", "Codex Local", "codex")).toBe(
      false,
    );
    expect(isProviderPrivateInSnapshot(undefined, "claudeAgent_2", "plus", "claudeAgent")).toBe(
      false,
    );
    expect(
      isProviderPrivateInSnapshot(undefined, "antigravity", "Antigravity", "antigravity"),
    ).toBe(false);
    expect(isProviderPrivateInSnapshot(undefined, "opencode", "OpenCode Go", "opencode")).toBe(
      false,
    );
    expect(isProviderPrivateInSnapshot(undefined, "grok", "Grok", "grok")).toBe(false);
    expect(isProviderPrivateInSnapshot(undefined, "cursor", "Cursor", "cursor")).toBe(false);

    expect(isProviderPrivateInSnapshot(undefined, "maple_work", "Maple Work", "acpRegistry")).toBe(
      true,
    );
    expect(
      isProviderPrivateInSnapshot(undefined, "hermes_beebot", "Beebot · Beelink", "acpRegistry"),
    ).toBe(true);
    expect(
      isProviderPrivateInSnapshot(undefined, "fragment_fiknight", "FiKnight", "acpRegistry"),
    ).toBe(true);
    expect(isProviderPrivateInSnapshot(undefined, "applepi", "ApplePi", "pi")).toBe(true);
    expect(isProviderPrivateInSnapshot(undefined, "pi", "Pi", "pi")).toBe(true);

    // Text generators default to cloud for known cloud hosts and private for local/custom URLs.
    expect(isKnownCloudBaseUrl("https://api.openai.com/v1")).toBe(true);
    expect(isKnownCloudBaseUrl("https://openrouter.ai/api/v1")).toBe(true);
    expect(isKnownCloudBaseUrl("http://localhost:11434/v1")).toBe(false);
    expect(
      isProviderPrivateInSnapshot(
        undefined,
        "gen-cloud",
        "OpenAI",
        null,
        "https://api.openai.com/v1",
      ),
    ).toBe(false);
    expect(
      isProviderPrivateInSnapshot(
        undefined,
        "gen-local",
        "Ollama",
        null,
        "http://127.0.0.1:11434/v1",
      ),
    ).toBe(true);
  });

  it("uses the remote environment bearer and never sends the primary desktop bearer to a remote origin", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          state: {
            privateProviderInstanceIds: [],
            cloudProviderInstanceIds: [],
            fencedProjectIds: ["proj-remote"],
            fencedThreadIds: [],
            unfencedThreadIds: [],
          },
          defaultPrivateProviderInstanceIds: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const getLocalToken = vi.fn().mockResolvedValue("primary-secret-token");
    vi.stubGlobal("window", {
      location: { origin: "http://127.0.0.1:5733" },
      desktopBridge: { getLocalEnvironmentBearerToken: getLocalToken },
    });

    vi.spyOn(appAtomRegistry, "get").mockImplementation((atom: unknown) => {
      if (atom === primaryEnvironmentIdAtom) return primaryEnv;
      if (atom === environmentSession.preparedConnectionValueAtom(remoteEnv)) {
        return Option.some({
          environmentId: remoteEnv,
          label: "Remote VPS",
          httpBaseUrl: "https://remote.example.test",
          socketUrl: "wss://remote.example.test/ws",
          httpAuthorization: { _tag: "Bearer", token: "remote-env-token" },
          target: { kind: "remote" },
        });
      }
      return Option.none();
    });

    await setProjectFenced(remoteEnv, "proj-remote", true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://remote.example.test/api/fencing");
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer remote-env-token");
    expect(getLocalToken).not.toHaveBeenCalled();
  });

  it("runs overlapping bot moves in order so a late response cannot drop a newer mark", async () => {
    vi.spyOn(appAtomRegistry, "get").mockImplementation((atom: unknown) =>
      atom === environmentSession.preparedConnectionValueAtom(remoteEnv)
        ? Option.some({
            environmentId: remoteEnv,
            httpBaseUrl: "https://remote.example.test",
            httpAuthorization: { _tag: "Bearer", token: "remote-env-token" },
          })
        : null,
    );
    const saved: string[] = [];
    let releaseFirst = () => {};
    const firstHeld = new Promise<void>((resolve) => (releaseFirst = resolve));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        saved.push(JSON.parse(String(init.body)).projectId);
        const response = Response.json({
          state: { botProjectIds: [...saved] },
          defaultPrivateProviderInstanceIds: [],
        });
        if (saved.length === 1) await firstHeld;
        return response;
      }),
    );

    const first = setProjectBot(remoteEnv, "bot-a", true);
    const second = setProjectBot(remoteEnv, "bot-b", true);
    releaseFirst();

    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(readBotProjectIdsByEnvironment()[remoteEnv]).toEqual(["bot-a", "bot-b"]);
  });

  it("refuses to send the primary desktop bearer to a remote DPoP environment", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    const getLocalToken = vi.fn().mockResolvedValue("primary-secret-token");
    vi.stubGlobal("window", {
      location: { origin: "http://127.0.0.1:5733" },
      desktopBridge: { getLocalEnvironmentBearerToken: getLocalToken },
    });

    vi.spyOn(appAtomRegistry, "get").mockImplementation((atom: unknown) => {
      if (atom === primaryEnvironmentIdAtom) return primaryEnv;
      if (atom === environmentSession.preparedConnectionValueAtom(remoteEnv)) {
        return Option.some({
          environmentId: remoteEnv,
          label: "Remote DPoP",
          httpBaseUrl: "https://dpop.example.test",
          socketUrl: "wss://dpop.example.test/ws",
          httpAuthorization: {
            _tag: "Dpop",
            accessToken: "dpop-token",
            expiresAtEpochMs: Date.now() + 60_000,
          },
          target: { kind: "remote" },
        });
      }
      return Option.none();
    });

    const result = await setProjectFenced(remoteEnv, "proj-remote", true);
    expect(result).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getLocalToken).not.toHaveBeenCalled();
  });

  it("sends set_private_text_generation_model mutation to /api/fencing", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          state: {
            privateProviderInstanceIds: [],
            cloudProviderInstanceIds: [],
            fencedProjectIds: [],
            fencedThreadIds: [],
            unfencedThreadIds: [],
            privateTextGenerationModelSelection: {
              instanceId: "local-ollama",
              model: "qwen3-8b",
            },
          },
          defaultPrivateProviderInstanceIds: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(appAtomRegistry, "get").mockImplementation((atom: unknown) =>
      atom === environmentSession.preparedConnectionValueAtom(remoteEnv)
        ? Option.some({
            environmentId: remoteEnv,
            httpBaseUrl: "https://remote.example.test",
            httpAuthorization: { _tag: "Bearer", token: "remote-env-token" },
          })
        : Option.none(),
    );

    const snapshot = await setPrivateTextGenerationModelSelection(remoteEnv, {
      instanceId: ProviderInstanceId.make("local-ollama"),
      model: "qwen3-8b",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body).toEqual({
      action: "set_private_text_generation_model",
      modelSelection: { instanceId: "local-ollama", model: "qwen3-8b" },
    });
    expect(snapshot?.state.privateTextGenerationModelSelection).toEqual({
      instanceId: "local-ollama",
      model: "qwen3-8b",
    });
  });
});
