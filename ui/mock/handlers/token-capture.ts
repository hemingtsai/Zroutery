import type { AppConfig, TokenCaptureView } from "../../src/api";
import type { MockHandlers } from "../../mock-runtime";

const mockCaptures = new Map<string, { polls: number; phase: string; message: string | null }>();

/*
 * One canned capture flow per provider/account pair: each status poll moves it
 * one step (opening → waiting → captured → stored). This fixture has no browser,
 * credential or binding preview; completion only repoints the account's key_ref.
 */
function captureView(
  providerId: string | undefined,
  accountId: string | undefined,
  phase?: string,
): TokenCaptureView {
  const key = `${providerId ?? ""}\u0000${accountId ?? ""}`;
  const capture = mockCaptures.get(key);
  const current = phase ?? capture?.phase ?? "idle";
  return {
    provider_id: providerId ?? "",
    account_id: accountId ?? "",
    phase: current,
    message: capture?.message ?? null,
    username: current === "captured" || current === "stored" ? "mock-user" : null,
    browser_held: current === "opening" || current === "waiting" || current === "needs_verification",
  };
}

export function createTokenCaptureHandlers({
  getConfig,
  setConfig,
}: {
  getConfig: () => AppConfig;
  setConfig: (config: AppConfig) => void;
}): Pick<
  MockHandlers,
  | "start_token_capture"
  | "get_token_capture_status"
  | "cancel_token_capture"
  | "complete_token_capture"
> {
  return {
    start_token_capture: (args: { providerId?: string; accountId?: string }) => {
      const key = `${args.providerId ?? ""}\u0000${args.accountId ?? ""}`;
      const existing = mockCaptures.get(key);
      if (existing && ["opening", "waiting", "captured"].includes(existing.phase)) {
        return captureView(args.providerId, args.accountId);
      }
      mockCaptures.set(key, { polls: 0, phase: "opening", message: null });
      return captureView(args.providerId, args.accountId);
    },
    get_token_capture_status: (args: { providerId?: string; accountId?: string }) => {
      const key = `${args.providerId ?? ""}\u0000${args.accountId ?? ""}`;
      const capture = mockCaptures.get(key);
      if (capture) {
        capture.polls += 1;
        if (capture.phase === "opening") capture.phase = "waiting";
        else if (capture.phase === "waiting") capture.phase = "captured";
        else if (capture.phase === "captured") capture.phase = "stored";
      }
      return captureView(args.providerId, args.accountId);
    },
    cancel_token_capture: (args: { providerId?: string; accountId?: string }) => {
      const key = `${args.providerId ?? ""}\u0000${args.accountId ?? ""}`;
      const capture = mockCaptures.get(key);
      if (capture && capture.phase !== "stored") {
        capture.phase = "cancelled";
        capture.message = null;
      }
      return captureView(args.providerId, args.accountId);
    },
    complete_token_capture: (args: { providerId?: string; accountId?: string; confirmIdentityChange?: boolean }) => {
      const key = `${args.providerId ?? ""}\u0000${args.accountId ?? ""}`;
      const capture = mockCaptures.get(key);
      if (!capture || capture.phase !== "stored") throw new Error("capture_not_stored");
      const next = structuredClone(getConfig());
      next.schema_version = Math.max(next.schema_version ?? 1, 2);
      const provider = (next.providers ?? []).find((p: { id?: string }) => p.id === args.providerId);
      const account = provider?.accounts?.find((a: { account_id?: string }) => a.account_id === args.accountId);
      if (!account) throw new Error("unknown_account");
      account.key_ref = `zroutery/capture/${args.accountId}`;
      setConfig(next);
      mockCaptures.delete(key);
      return captureView(args.providerId, args.accountId, "idle");
    },
  };
}
