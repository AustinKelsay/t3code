import { assert, describe, it } from "@effect/vitest";

import {
  P3CODE_UPSTREAM_UPDATE_REFUSAL,
  upstreamUpdateGuardrailRefusal,
} from "./managedUpdates.ts";

describe("upstreamUpdateGuardrailRefusal", () => {
  it("refuses upstream updates by default when no managed mirror is configured", () => {
    assert.strictEqual(
      upstreamUpdateGuardrailRefusal({
        document: undefined,
        allowUpstreamUpdates: false,
      }),
      P3CODE_UPSTREAM_UPDATE_REFUSAL,
    );
  });

  it("allows updates when P3CODE_ALLOW_UPSTREAM_UPDATES=1 is explicitly set", () => {
    assert.strictEqual(
      upstreamUpdateGuardrailRefusal({
        document: undefined,
        allowUpstreamUpdates: true,
      }),
      undefined,
    );
  });

  it("allows updates when a managed update mirror is configured", () => {
    assert.strictEqual(
      upstreamUpdateGuardrailRefusal({
        document: {
          schemaVersion: 1,
          organization: "plebdev",
          limits: {
            updates: {
              mode: "auto",
              feedUrl: "https://updates.example.com/p3code",
            },
          },
        },
        allowUpstreamUpdates: false,
      }),
      undefined,
    );
  });
});
