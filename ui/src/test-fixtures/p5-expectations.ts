import legacyToken from "../mockTokenCapture.baseline.json";
export const legacyCommands = legacyToken.installedCommands;
export const addedCommands = [
  "api_checkin",
  "clear_account_key",
  "clear_imported_usage_scoped",
  "deep_link_current",
  "discard_account_key",
  "export_imported_history",
  "export_imported_history_file",
  "fetch_newapi_announcements",
  "plugin_client_apply",
  "plugin_client_list",
  "plugin_client_preview",
  "plugin_client_release",
  "preview_newapi_pricing",
  "publish_account_key",
  "query_imported_history",
  "regenerate_token",
  "release_wallet_hold",
  "reload_plugins",
  "remove_account",
  "remove_account_inference_key",
  "set_account_inference_key",
  "set_account_key",
  "stage_account_key",
  "trip_model_health"
];
export const expectedHolds = [
  {
    "provider_id": "relay-main",
    "account_id": null,
    "key_id": null,
    "held_at": 1792230060,
    "reason": "balance_exhausted"
  },
  {
    "provider_id": "relay-main",
    "account_id": "acct-0",
    "key_id": null,
    "held_at": 1792230060,
    "reason": "balance_exhausted"
  },
  {
    "provider_id": "relay-main",
    "account_id": "acct-0",
    "key_id": "mock-key",
    "held_at": 1792230060,
    "reason": "balance_exhausted"
  },
  {
    "provider_id": "relay-main",
    "account_id": "acct-1",
    "key_id": null,
    "held_at": 1792230060,
    "reason": "balance_exhausted"
  },
  {
    "provider_id": "dsk",
    "account_id": null,
    "key_id": null,
    "held_at": 1792230060,
    "reason": "balance_exhausted"
  }
];
export const expectedCheckins = [
  {
    "provider_id": "relay-main",
    "account_id": "acct-0",
    "phase": "succeeded",
    "browser_held": false,
    "awaiting_user": false,
    "failure": null,
    "reward_amount": 0.5,
    "reward_unit": "USD",
    "reward_source": "provider_response",
    "last_completed_at": 1792219260,
    "schedule": {
      "decision": "not_due",
      "next_due_at": 1792305660,
      "last_settled_at": 1792219260
    }
  },
  {
    "provider_id": "relay-main",
    "account_id": "acct-1",
    "phase": "idle",
    "browser_held": false,
    "awaiting_user": false,
    "failure": null,
    "reward_amount": null,
    "reward_unit": null,
    "reward_source": null,
    "last_completed_at": null,
    "schedule": {
      "decision": "disabled",
      "next_due_at": null,
      "last_settled_at": null
    }
  }
];
export const snapshotProjections = [
  {
    "label": "initial",
    "keys": {
      "relay-main": true,
      "zroutery/account/relay-main/0": false,
      "zroutery/account/relay-main/1": false,
      "dsk": true,
      "codex": false
    }
  },
  {
    "label": "stored-does-not-publish",
    "keys": {
      "relay-main": true,
      "zroutery/account/relay-main/0": false,
      "zroutery/account/relay-main/1": false,
      "dsk": true,
      "codex": false
    }
  },
  {
    "label": "published-current-config",
    "keys": {
      "relay-main": true,
      "zroutery/capture/acct-0": false,
      "zroutery/account/relay-main/1": false,
      "dsk": true,
      "codex": false
    }
  },
  {
    "label": "second-account-published",
    "keys": {
      "relay-main": true,
      "zroutery/capture/acct-0": false,
      "zroutery/capture/acct-1": false,
      "dsk": true,
      "codex": false
    }
  },
  {
    "label": "refusal-does-not-persist",
    "keys": {
      "relay-main": true,
      "zroutery/capture/acct-0": false,
      "zroutery/capture/acct-1": false,
      "dsk": true,
      "codex": false
    }
  }
];
