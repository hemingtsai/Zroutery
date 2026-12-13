import type { AppConfig, WalletHold } from "../../src/api";

/** Runtime-only browser fixtures: neither tokens nor latches are configuration. */
export function createGatewayHandlers(getConfig: () => AppConfig, snapshot: () => unknown, now: number) {
  let generation = 0;
  const token = () => `mock-only-not-a-credential-${generation.toString(16).padStart(4, "0")}`;
  const holds: WalletHold[] = ([
    ["relay-main", null, null],
    ["relay-main", "acct-0", null],
    ["relay-main", "acct-0", "mock-key"],
    ["relay-main", "acct-1", null],
    ["dsk", null, null],
  ] as Array<[string, string | null, string | null]>).map(([provider_id, account_id, key_id]) => ({
    provider_id, account_id, key_id, held_at: now, reason: "balance_exhausted",
  }));

  return {
    tokenHint: () => `mock-only-…${generation.toString(16).padStart(4, "0")}`,
    walletHolds: () => structuredClone(holds),
    handlers: {
      regenerate_token: () => { generation++; return snapshot(); },
      reveal_token: token,
      release_wallet_hold: ({ providerId, accountId = null, keyId = null }: {
        providerId?: string; accountId?: string | null; keyId?: string | null;
      }) => {
        if (!getConfig().providers.some((provider) => provider.id === providerId)) {
          throw new Error(`unknown provider \`${providerId ?? ""}\``);
        }
        const index = holds.findIndex((hold) => hold.provider_id === providerId && hold.account_id === accountId && hold.key_id === keyId);
        if (index >= 0) holds.splice(index, 1);
        return snapshot();
      },
    },
  };
}
