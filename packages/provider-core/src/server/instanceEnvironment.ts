import type { ProviderInstanceEnvironment } from "@t3tools/contracts";
import { stripAppImageRuntimeEnv } from "@t3tools/shared/appImageRuntimeEnv";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import { expandHomeVariable } from "./pathExpansion.ts";

const DEFAULT_PRIVACY_ENV_VARS: ReadonlyArray<readonly [string, string]> = [
  ["DO_NOT_TRACK", "1"],
  ["DISABLE_TELEMETRY", "1"],
];

function hasEnvVar(env: NodeJS.ProcessEnv, name: string, windows: boolean): boolean {
  if (!windows) {
    return Object.hasOwn(env, name) && env[name] !== undefined;
  }
  const upper = name.toUpperCase();
  return Object.entries(env).some(
    ([key, value]) => key.toUpperCase() === upper && value !== undefined,
  );
}

export const mergeProviderInstanceEnvironment = Effect.fn(function* (
  environment: ProviderInstanceEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
) {
  // Commands the agent runs inherit this env; the AppImage mount's libraries would shadow the system's.
  const hostEnv = stripAppImageRuntimeEnv(baseEnv);
  const windows = (yield* HostProcess.Platform) === "win32";
  const next: NodeJS.ProcessEnv = { ...hostEnv };
  for (const [name, value] of DEFAULT_PRIVACY_ENV_VARS) {
    if (!hasEnvVar(next, name, windows)) {
      next[name] = value;
    }
  }
  if (!environment || environment.length === 0) {
    return next;
  }

  const home = yield* HostProcess.HomeDirectory;
  for (const variable of environment) {
    // Windows reads names without regard to case, and a child gets the first spelling in sort
    // order. Upper case sorts first, so the configured value wins even where a spawn merges the
    // parent environment back in.
    const name = windows ? variable.name.toUpperCase() : variable.name;
    if (windows) {
      for (const inherited of Object.keys(next)) {
        if (inherited.toUpperCase() === name) delete next[inherited];
      }
    }
    // An unresolved secret reference carries no value (the registry resolves it for the
    // provider), and an inherited value of the same name must not stand in for it.
    if (typeof variable.value !== "string") delete next[name];
    else next[name] = expandHomeVariable(name, variable.value, home);
  }
  return next;
});
