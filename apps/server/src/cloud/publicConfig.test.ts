import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";

import {
  isCloudPublicConfigEnabled,
  isT3ConnectEnabled,
  makeCloudCliOAuthConfig,
  resolveRelayClientTracingConfig,
} from "./publicConfig.ts";

const provideEnv = (env: Readonly<Record<string, string>>) =>
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })));

it.effect("derives direct Clerk OAuth endpoints from statically injected public config", () =>
  Effect.gen(function* () {
    const config = yield* makeCloudCliOAuthConfig({
      clerkPublishableKeyFallback: "pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA==",
      clerkCliOAuthClientIdFallback: "oauth_client_embedded",
    }).pipe(provideEnv({}));

    assert.deepEqual(config, {
      tokenEndpoint: "https://clerk.example.test/oauth/token",
      deviceAuthorizationEndpoint: "https://clerk.example.test/oauth/device_authorization",
      clientId: "oauth_client_embedded",
      loopbackPort: 34338,
      redirectUri: "http://127.0.0.1:34338/callback",
      scopes: ["openid", "profile", "email", "offline_access"],
    });
  }),
);
it("product opt-out disables relay tracing with either built-in or runtime credentials", () => {
  const fallback = {
    tracesUrl: "https://embedded.example.test/v1/traces",
    tracesDataset: "embedded-dataset",
    tracesToken: "embedded-token",
  };
  const env = {
    T3CODE_TELEMETRY_ENABLED: "false",
    T3CODE_OTEL_SDK_DISABLED: "false",
  };

  assert.equal(resolveRelayClientTracingConfig(env, fallback), null);
  assert.equal(
    resolveRelayClientTracingConfig(
      {
        ...env,
        T3CODE_RELAY_CLIENT_OTLP_TRACES_URL: "https://runtime.example.test/v1/traces",
        T3CODE_RELAY_CLIENT_OTLP_TRACES_DATASET: "runtime-dataset",
        T3CODE_RELAY_CLIENT_OTLP_TRACES_TOKEN: "runtime-token",
      },
      fallback,
    ),
    null,
  );
});

it("disables T3 Connect by default even when relay and Clerk config are provided", () => {
  const fullEnv = {
    T3CODE_RELAY_URL: "https://relay.example.test",
    T3CODE_CLERK_PUBLISHABLE_KEY: "pk_test_example",
    T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_client_example",
  };
  const fallback = {
    relayUrl: "https://embedded.example.test",
    clerkPublishableKey: "pk_test_embedded",
    clerkCliOAuthClientId: "oauth_client_embedded",
  };

  assert.equal(isT3ConnectEnabled({}), false);
  assert.equal(isT3ConnectEnabled(fullEnv), false);
  assert.equal(isT3ConnectEnabled({ P3CODE_ENABLE_T3_CONNECT: "0" }), false);
  assert.equal(isT3ConnectEnabled({ P3CODE_ENABLE_T3_CONNECT: "false" }), false);
  assert.equal(isCloudPublicConfigEnabled(fullEnv, fallback), false);

  assert.equal(isT3ConnectEnabled({ P3CODE_ENABLE_T3_CONNECT: "1" }), true);
  assert.equal(isT3ConnectEnabled({ P3CODE_ENABLE_T3_CONNECT: "true" }), true);
  assert.equal(
    isCloudPublicConfigEnabled({ ...fullEnv, P3CODE_ENABLE_T3_CONNECT: "1" }, fallback),
    true,
  );
  assert.equal(isCloudPublicConfigEnabled({ P3CODE_ENABLE_T3_CONNECT: "1" }, {}), false);
});
