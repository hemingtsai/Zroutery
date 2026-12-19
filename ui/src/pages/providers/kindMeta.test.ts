import { describe, expect, it } from "vitest";
import type { ProviderKind } from "../../api";
import { isLocalHost, needsKey } from "./kindMeta";

describe("isLocalHost", () => {
  it.each([
    "http://localhost:11434/v1",
    "https://LOCALHOST/v1",
    "http://localhost./v1",
    "http://models.localhost:8080/v1",
    "http://127.0.0.1:11434/v1",
    "http://127.0.0.2/v1",
    "http://127.1:11434/v1",
    "http://[::1]:11434/v1",
    "http://[0:0:0:0:0:0:0:1]:11434/v1",
    "http://[::ffff:127.0.0.1]:11434/v1",
  ])("recognizes loopback form %s", (url) => {
    expect(isLocalHost(url)).toBe(true);
  });

  it.each([
    "https://api.openai.com/v1",
    "https://relay.example/v1",
    "https://localhost.example/v1",
    "https://notlocalhost/v1",
    "http://192.168.1.10:11434/v1",
    "http://0.0.0.0:11434/v1",
    "http://[::]:11434/v1",
    "http://[::2]:11434/v1",
    "ftp://localhost/v1",
    "not a url",
  ])("keeps non-local host %s unchanged", (url) => {
    expect(isLocalHost(url)).toBe(false);
  });
});

describe("needsKey", () => {
  it("does not require a key for a loopback provider", () => {
    for (const kind of ["openai_compatible", "anthropic", "decision"] as ProviderKind[]) {
      expect(needsKey(kind, "http://127.0.0.1:11434/v1")).toBe(false);
    }
  });

  it("still requires a key for a remote provider", () => {
    for (const kind of ["openai_compatible", "anthropic", "decision"] as ProviderKind[]) {
      expect(needsKey(kind, "https://relay.example/v1")).toBe(true);
    }
  });

  it("keeps the free Zen tier keyless away from loopback", () => {
    expect(needsKey("opencode_zen_free", "https://opencode.ai/inference/openai/v1")).toBe(false);
  });
});
