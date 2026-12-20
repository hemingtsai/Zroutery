/**
 * The English dictionary - the source of truth for the key set.
 *
 * TKey = keyof typeof en is the contract every other dictionary is written
 * against and the type every t() call is checked with, so this file must
 * keep literal keys (as const or namespace): annotating it with a wide
 * Record type would collapse the keys to string and silently un-check every
 * translation. Moved verbatim from i18n.tsx when the dictionaries were
 * split out of the machinery.
 */
import { namespace } from "./namespace";
export const en = {
  ...namespace("plugins", {
    "title": "Plugins",
    "hint": "Packages, authorization and routing readiness are separate. Secrets and traffic stay in Rust.",
    "inspect": "Inspect package…",
    "safe_appearance": "Safe appearance",
    "reload": "Reload plugins",
    "reload_done": "Plugins reloaded — sandbox: {sandbox}, {cleaned} stale profile(s) swept",
    "reload_no_worker": "no sandboxed worker found beside the app",
    "declaration_not_grant": "Declarations do not grant permission. Review exact operations, origins, slots and data scopes before enabling.",
    "install_disabled": "Install / update disabled",
    "none": "No additional packages installed. Material 3 and Fluent are bundled offline.",
    "disabled": "Disabled",
    "enable": "Enable…",
    "disable": "Disable",
    "rollback": "Roll back disabled",
    "remove": "Remove package…",
    "remove_hint": "Revokes all permissions. Keeps instances, credential ownership, client files and appearance preferences; those have separate recovery actions.",
    "grant_title": "Authorize this exact package",
    "grant_enable": "Authorize and enable",
    "ui_unavailable": "Executable plugin UI is unavailable without a verified OS sandbox",
    "belongs_to": "Plugin installation: {id}",
    "provider_add": "Installed provider extension",
    "provider_static": "Endpoints, protocol, transport and credential ownership are fixed by the approved package, not editable options.",
    "provider_create": "Create connection",
    "clear_slot": "Clear this credential slot…",
    "account_unavailable": "Account auth/rotation services require a published scoped Rust adapter.",
  }),
  // ------------------------------------------------------------ shared
  ...namespace("common", {
    "dismiss": "Dismiss",
    "cancel": "Cancel",
    "loading": "Loading…",
    "working": "Working…",
    "collapse": "Collapse",
    "remove": "Remove",
    "delete": "Delete",
    "clear": "Clear",
    "actions": "Actions",
    "more": "More",
    "copy": "Copy",
    "enabled": "Enabled",
    "yes": "yes",
    "no": "no",
    "dash": "—",
    "unknown": "unknown",
  }),
  "count.models": "{n} models",
  "count.providers": "{n} providers",

  // ------------------------------------------------------------------ app
  ...namespace("app", {
    "live_stopped": "Live updates stopped: {err}",
    "exposed":
      "Listening on {host} exposes the gateway and your API keys to your network. Keep authentication on, or bind to 127.0.0.1.",
    "no_auth": "Authentication is off: any local process can spend your API credit.",
    "more_notifications": "Show {n} more notification | Show {n} more notifications",
    "fewer_notifications": "Show fewer notifications",
  }),
  "nav.overview": "Overview",
  ...namespace("task", {
    "providers": "Providers",
    "models": "Models and routing",
    "clients": "Client setup",
    "usage": "Usage and records",
    "catalogue": "Models by provider",
    "rules": "Routing rules",
    "connections": "Connections and credentials",
    "accounts": "Account observations",
    "connect": "Takeover",
  }),
  ...namespace("client_setup", {
    "hint": "Choose a usage tier or a specific model, preview the fields, then verify the client's request",
    "default": "Default model / usage tier",
    "keep": "Keep existing session/default",
    "standby": "Development standby (8788)",
    "pool": "Candidate pool",
    "classes_caption": "Candidates",
    "id": "Id",
    "evidence": "Capability source",
    "source.pool": "Pool members",
    "source.exact": "Exact provider/model",
    "note.reopen": "Reopen the client after sync",
    "note.launch_env": "Launch env has {name}; can override the managed .env",
    "note.nearer": "Nearer settings at {path} can override",
    "note.anthropic_model": "ANTHROPIC_MODEL overrides settings.model",
    "note.opencode_dots": "Dotted ids are not offered",
    "note.unknown_limits": "Some shared limits are unknown",
    "unavailable": "Not configured: {ids}",
    "apply": "Synchronize native menu",
    "previewing": "Preparing the preview…",
    "toast_applied": "Wrote {agent}'s configuration.",
  }),
  "accounting.title": "Ledger",
  ...namespace("binding", {
    "review": "Review account binding",
    "verified": "Verified identity",
    "pending": "Pending verification",
    "remote_user": "Remote user",
    "group": "User group",
    "source": "Verification source",
    "panel": "Panel",
    "previous_identity": "Previous identity",
    "changed": "This token belongs to a different remote identity.",
    "confirm_change": "Confirm replacing this account's remote identity",
    "history_kept":
      "Earlier requests and prices keep their original identity; the account's other credentials are untouched.",
    "publish": "Publish binding",
    "user_hint": "New token's panel user ID (if required)",
    "probe_kind": "Account observation",
    "partial": "Partial data ({ok}/{n} accounts)",
    "probe_none": "No panel observation",
    "probe_newapi": "NewAPI panel",
    "probe_sub2api": "Sub2API panel",
  }),
  "accounts.sub2api_checkin": "Sub2API check-in",
  "accounts.sub2api_token_hint": "Use the dashboard access_token after signing in. Inference API keys cannot check in. Sign in again to replace an expired token.",
  ...namespace("accounting", {
    "blocked": "Accounting storage needs attention. No executed call will be replayed.",
    "inspect": "Inspect usage and records",
    "durable":
      "Every request is written to disk before its result arrives — a restart never loses the ledger or double-charges it.",
    "unavailable": "Durable accounting unavailable",
    "pending": "{n} entries await a local retry.",
    "unreconciled": "{n} requests were cut off by a restart; their final cost is unknown.",
    "state": "Persistence",
    "volatile": "Memory-only Core mode",
    "known_cost": "Known cost, by currency",
    "unknown_cost": "Attempts with unknown cost",
    "unknown_usage": "Attempts with unknown usage",
    "usage_evidence": "Usage evidence",
    "usage_absent": "Not reported",
    "usage_partial": "Known portion; final usage unavailable",
    "usage_measured": "Reported by the upstream",
    "usage_invalid": "Invalid upstream counters; token usage unknown",
    "usage_conflicting": "Conflicting counters; excluded from token totals",
    "identity": "Account / inference key",
    "no_replay": "Unknown cost is not zero. A local disk failure must not replay an upstream call or tool action.",
  }),
  ...namespace("nav", {
    "models": "Models",
    "routing": "Routing",
    "settings": "Settings",
    "unclassified_title": "{n} model without a tier | {n} models without a tier",
  }),
  ...namespace("status", {
    "running": "Running",
    "stopped": "Stopped",
    "succeeded": "Succeeded",
    "failed": "Failed",
    "cooling": "Cooling down",
    "enabled": "Enabled",
    "disabled": "Disabled",
    "no_key": "No credential stored",
    "wallet_held": "Balance empty — requests paused",
  }),
  "appearance.title": "Appearance",
  "theme.system": "Follow system",
  "theme.light": "Light",
  "theme.dark": "Dark",
  // ------------------------------------------------------------------ mode
  ...namespace("mode", {
    "simple": "Simple",
    "geek": "Advanced",
    "toggle_aria": "Interface mode",
    "advanced_active_toast":
      "Advanced configuration is in effect: {n} item. Simple mode hides it, but it keeps running. | Advanced configuration is in effect: {n} items. Simple mode hides them, but they keep running.",
    "settings_hint": "Advanced configuration keeps running, it is only hidden",
  }),
  ...namespace("gw", {
    "address": "Address",
    "copy_address": "Copy address",
    "stop": "Stop gateway",
    "start": "Start gateway",
  }),
  "settings.language": "Language",
  "settings.theme": "Theme",
  "settings.skin": "Skin",
  "skin.industrial": "Default",
  "skin.fallback": "The selected skin is unavailable; using the default skin.",
  "lang.zh": "简体中文",
  "lang.zh_tw": "繁體中文",
  "lang.en": "English",
  "action.hide": "Hide",
  ...namespace("toast", {
    "copied": "Copied.",
    "region": "Notifications",
    "queued_discarded":
      "The save failed, so edits queued behind it were dropped.",
    "balances_refreshed": "Balances refreshed.",
    "balances_refresh_failed":
      "The balance refresh failed; the last readings still stand.",
  }),

  // ---------------------------------------------------------------- confirm
  ...namespace("confirm", {
    "remove_provider": "Remove provider",
    "remove_provider_body":
      "Its {n} model and stored key are removed with it. | Its {n} models and stored key are removed with it.",
    "remove_model": "Remove model",
    "remove_model_body": "Clients calling it by id will get errors.",
    "remove_models": "Delete {n} model? | Delete {n} models?",
    "remove_budget": "Delete budget",
    "reset_stats": "Reset counters",
    "reset_stats_body":
      "Request history, model health and spend estimates are cleared.",
    "regenerate_token": "Regenerate token",
    "regenerate_token_body":
      "Existing clients stop working until you give them the new token.",
  }),
  // ------------------------------------------------------- backend errors
  // Raw backend text is English and technical; the few conditions an operator
  // can actually act on are re-stated here and matched in describeBackendError.
  ...namespace("err", {
    "bind_in_use":
      "Port {addr} is already in use. Stop the other Zroutery process or choose a different port in Settings.",
    "bind_denied":
      "The proxy could not start: the system refused {addr}. Windows sometimes reserves port ranges; pick a different port in Settings.",
    "credentials_rejected":
      "The panel rejected this credential. Use its personal access token (personal settings → access token), not a relay sk- key.",
    "relay_key":
      "This is a relay API key (sk-…); the panel dashboard does not accept it. Use the personal access token from personal settings → access token.",
    "no_panel_token":
      "No panel token is stored for this account. Set its credential to the panel's personal access token.",
    "capture_open":
      "A token capture is already open for this account. Finish the sign-in in that window, or cancel it, before starting another.",
    "no_browser":
      "No Chromium browser was found. Set the browser executable in this account's maintenance settings, or install Chrome or Edge.",
    "capture_rejected":
      "The panel rejected the token it handed back. Sign in to the panel again and complete any verification step before capturing.",
    "capture_closed":
      "The browser was closed before a token was captured. Start the capture again and leave the window open until it finishes.",
    "classifier_candidate":
      "Auto review candidate {model} is not a configured model and is skipped. Remove it in Routing → Auto review or add the model.",
    "no_account_balance":
      "No account of {provider} reported a balance. Store the panel's personal access token as an account credential; relay keys do not work for the dashboard.",
    "mixed_currencies":
      "The accounts report different currencies, so their balances cannot be summed. No total is shown.",
    // The reassurance class: a failure that says what is still in place and what
    // to do about it. These are the messages an operator meets when something
    // goes wrong, and they are the ones whose English would otherwise be the
    // only English on a Chinese page.
    "backup_exists":
      "The configuration cannot be preserved as {backup}, because that file already exists. Move or remove it and try again.",
    "preserve_failed":
      "The configuration cannot be preserved as {backup}: {err}. It was left as it is, so fix or move it and start again.",
    "copy_mismatch":
      "The copy of {path} in {backup} does not match it, so {path} was left as it is.",
    "copy_unreadable":
      "The copy of {path} in {backup} cannot be read back ({err}), so {path} was left as it is.",
    "change_refused":
      "The change to {addr} was refused, and the previous configuration and gateway are still in place ({err}).",
    "address_not_changed":
      "The new address cannot be used: {err}. The configuration was not changed.",
    "address_not_changed_running":
      "The new address cannot be used: {err}. The gateway is still listening on {addr}, and the configuration was not changed.",
    "listen_failed_restored":
      "The gateway could not listen on {addr}: {err}. The previous gateway was restored.",
    "listen_failed_not_restored":
      "The gateway could not listen on {addr}: {err}. The previous gateway could not be restored either: {restore}",
    "no_rollback_snapshot":
      "Could not snapshot {path}: the file is unreadable, so the cutover cannot be undone. Fix its permissions and retry.",
    "no_such_account":
      "There is no account {account} on provider {provider}.",
    "bind_other":
      "The proxy could not start: {addr} could not be bound ({err}). Pick a different port in Settings.",
  }),
  // -------------------------------------------------------------- accounts
  ...namespace("accounts", {
    "title": "Accounts",
    "title_hint": "Once an account has an inference key, chat requests go through it",
    "empty": "No accounts yet; every request uses the provider's own key.",
    "lede":
      "Balance, check-in and panel token for each account. Add or edit accounts in the provider's account section.",
    "add": "Add account",
    "id_label": "Account ID",
    "id_hint": "A stable name within this provider",
    "key_label_add": "Panel access token (optional)",
    "key_hint_add":
      "Empty uses the provider key. For a NewAPI panel paste the personal access token — sk- relay keys do not work.",
    "duplicate": "Account `{id}` already exists on this provider.",
    "key_store_failed": "The account was saved, but storing its key failed.",
    "set_key": "Set credential",
    "key_label": "Panel access token",
    "key_hint": "From the panel: personal settings → access tokens",
    "clear_key": "Clear credential",
    "clear_key_title": "Clear account {id}'s credential",
    "clear_key_body": "This account goes back to the provider's key.",
    "own_key": "Own credential",
    "no_key": "Credential not stored",
    "follows_provider": "Provider's credential",
    "inference_title": "Inference keys",
    "inference_hint":
      "What chat requests are sent with, the panel token above is only for balances and check-in",
    "inference_empty":
      "Once any account on this provider has an inference key, accounts without one are skipped.",
    "inference_stored": "secret stored",
    "inference_missing": "secret missing",
    "inference_priority": "priority {n}",
    "inference_priority_label": "Priority",
    "inference_priority_hint": "Lower is tried first",
    "inference_note": "Note",
    "inference_note_placeholder": "e.g. main account",
    "inference_replace": "Replace secret",
    "inference_key_label": "New secret",
    "inference_key_hint": "",
    "inference_new_id": "Key ID",
    "inference_new_id_hint": "e.g. wallet-1. Letters, digits, `-` and `_`",
    "inference_new_secret": "Inference secret",
    "inference_add": "Add inference key",
    "inference_duplicate": "Inference key `{id}` already exists on this account.",
    "inference_store_failed": "The inference key could not be saved.",
    "inference_remove_title": "Remove inference key {id}",
    "inference_remove_body": "Requests stop using it immediately.",
  }),
  "common.save": "Save",
  ...namespace("accounts", {
    "remove_title": "Remove account {id}",
    "remove_body": "The account and its stored key are removed.",
    "checkin": "Browser check-in",
    "checkin_settings": "Check-in settings",
    "checkin_all": "Check in all accounts",
    "checkin_all_running": "Starting check-ins…",
    "checkin_all_hint":
      "Starts every eligible browser check-in, one account at a time; each opens its own isolated window",
    "checkin_all_none": "No account is ready for a browser check-in right now.",
    "checkin_all_started": "Started {count} check-in(s).",
    "checkin_all_partial":
      "Started {started} check-in(s); {failed} could not start. Each row says why.",
    "login_path": "Panel sign-in path",
    "login_path_hint": "NewAPI signs in at /sign-in, older forks use /login",
    "panel_url": "Panel address",
    "new_api_user": "Panel user ID",
    "new_api_user_hint":
      "Required by some panels (AgentRouter). Filled in automatically by token capture",
    "panel_url_hint": "Only needed when the panel lives on a different host than the relay",
  }),
  ...namespace("token_capture", {
    "start": "Get token in browser",
    "starting": "Opening…",
    "captured": "Token stored",
    "failed": "Token capture failed",
    "cancelled": "The token capture was cancelled.",
    "phase.opening": "Opening the browser…",
    "phase.waiting": "Sign in in the browser window…",
    "phase.needs_verification": "Finish the verification in the browser…",
    "phase.stored": "Verifying and storing…",
  }),
  ...namespace("accounts", {
    "interval": "Interval (seconds)",
    "interval_hint": "Empty disables automatic runs",
    "checkin_path": "Check-in page path",
    "checkin_path_hint": "Panel-relative path, e.g. /checkin",
    "checkin_selector": "Check-in button selector",
    "checkin_selector_hint":
      "CSS selector of the button to click, e.g. button.checkin",
  }),
  "error.title": "The dashboard hit a bug",
  "error.unaffected": "The proxy is unaffected and keeps running in the menu bar.",
  "error.page_failed": "This page failed to render ({err}). The rest of the interface still works.",
  "common.try_again": "Try again",
  "common.reload": "Reload",
  "nav.main_aria": "Main",
  "activity.tries": "{n} tries",
  "providers.open_row": "Open {name}",
  "models.open_row": "Open {id}",
  "cc.import_row": "Import {name}",
  "settings.remove_origin": "Remove {origin}",

  // ------------------------------------------------------------ overview
  "overview.gateway": "gateway",
  "overview.gateway_stopped": "gateway stopped",
  "overview.counts": "{models} models · {providers} providers",
  "action.copy_base_url": "Copy base URL",
  "action.copy_token": "Copy token",
  "overview.configure": "Configure",
  ...namespace("route", {
    "default": "Default",
    "default_hint": "ordinary requests",
    "auto_review": "Auto review",
    "review_hint_on": "permission checks",
  }),
  ...namespace("routing", {
    "tab_group": "Routing subjects",
    "tab_ml": "Learned routing",
    "tab_main": "Model routes",
    "tab_auto": "Auto review",
  }),
  ...namespace("route", {
    "review_hint_off": "follows Default",
    "check": "check",
    "no_tier": "No tier has a model.",
    "no_candidate": "Enabled, no candidate.",
    "off": "Off.",
  }),
  "overview.recent": "Recent",
  "overview.all_activity": "All activity",
  "overview.no_requests": "No requests yet.",
  "kind.main": "Main",
  "kind.review": "Review",
  "overview.no_providers": "No providers.",
  "overview.add_provider": "Add a provider",
  "overview.add_models": "Add models →",

  // -------------------------------------------------------------- models
  ...namespace("models", {
    "pick_provider_name": "Pick a provider and fill in the model name.",
    "duplicate": "That provider already offers “{model}”.",
    "unclassified":
      "{n} model has no tier: {ids}. It remains available by exact ID but does not join *-class routing. | {n} models have no tier: {ids}. They remain available by exact ID but do not join *-class routing.",
    "lede_none": "Models you add to a provider appear here.",
    "exposed": "{n} models · open one to edit, or add from a catalogue.",
    "empty": "No models.",
    "empty_hint": "Add one below, or import from CC Switch on the Providers page",
    "no_tier": "no tier",
    "add_section": "Add a model",
    "add_hint": "Assign a tier after adding, Zroutery does not guess one",
  }),
  "field.provider": "Provider",
  "field.model_name": "Model name",
  ...namespace("models", {
    "add": "Add model",
    "add_provider_first": "Add a provider first.",
    "missing_provider": "missing provider",
    "provider": "Provider",
    "upstream": "Upstream model",
    "endpoint": "Upstream endpoint",
    "protocol": "Upstream protocol",
    "tier": "Tier",
    "tier_for": "Tier for {model}",
    "aliases": "Aliases",
    "performance": "Performance",
    "no_traffic": "No traffic yet.",
    "avg_latency": "Average latency",
    "requests": "Requests",
    "failures": "Failures",
    "last_error": "Last error",
    "cooldown": "Cooldown",
    "cooldown_manual": "manual trip, {n}s left",
    "cooldown_rate": "rate limit, {n}s left",
    "cooldown_circuit": "breaker open, {n}s left",
    "trip_for": "Trip duration",
    "trip": "Trip",
    "trip_minutes": "{n} min",
    "trip_release": "Restore now",
    "trip_hint": "A trip stops every send to this model for the chosen window and records no failure. Restore releases it early",
    "configuration": "Configuration",
    "f_model_name_hint": "Sent upstream, renaming changes the exposed id",
    "f_display": "Display name",
    "f_display_hint": "",
    "f_priority": "Priority",
    "f_priority_hint": "Lower wins inside a tier",
    "f_weight": "Weight",
    "f_weight_hint": "Tie breaking among equal priorities",
    "f_max_tokens": "Max output tokens",
    "f_max_tokens_hint": "Caps what clients may ask for",
    "f_context_window": "Context window",
    "f_context_window_hint": "What the model accepts, when known",
    "f_breaker_threshold": "Failure threshold",
    "f_breaker_threshold_hint": "Consecutive failures that open this model's breaker; empty follows the global {n}",
    "f_breaker_cooldown": "Breaker cooldown",
    "f_breaker_cooldown_hint": "Seconds this model stays tripped - also how long a 429 cools it; empty follows the global {n}s",
    "context_set_1m": "Set 1M",
    "context_unknown": "unknown",
    "f_aliases_hint": "Comma separated short names",
    "search": "Search models",
    "f_all": "All",
    "f_unclassified": "Unclassified only",
    "sort_name": "By name",
    "showing": "{shown} of {total}",
    "no_match": "No model matches “{query}”.",
    "name_taken": "`{id}` already names another model.",
    "exposed_as": "Exposed as {id}",
    "rename_required": "A model name is required.",
    "rename_failed": "The rename could not be saved; no reference was changed.",
    "import_browse": "Browse the provider's catalogue",
    "import_hide": "Hide the catalogue",
    "import_search": "Filter the catalogue",
    "import_tier": "Add selected as",
    "import_add": "Add selected ({n})",
    "import_empty": "No model matches.",
    "import_added": "Added",
    "imported": "{n} models added.",
    "refresh": "Refresh catalogue",
    "retry": "Retry",
    "select_all": "Select all",
    "selected": "{n} selected",
    "hidden": "{n} hidden by the filter",
    "capped": "first {shown} of {total}",
    "tool_use": "Tool use",
    "vision": "Vision",
    "thinking": "Extended thinking",
    "structured": "Structured output",
    "audio": "Audio",
    "video": "Video",
    "files": "Files",
    "effort_levels": "Reasoning effort levels",
    "effort_levels_hint":
      "Variants offered to the client during takeover, one per level, adjust any that look wrong",
    "sync": "Sync metadata",
    "syncing": "Syncing…",
    "synced": "Filled missing metadata for {n} models",
    "sync_none": "Every configured model already has its metadata",
    "sync_failed": "Could not read the catalogue for {names}",
    "price": "Price per million tokens",
    "price_cell": "in {input} · out {output} · {currency}/1M",
    "price_missing": "No price configured",
    "price_side_unset": "not set",
    "price_hint":
      "Leave empty and requests are logged without a cost rather than a guessed one",
  }),
  ...namespace("models", {
    // The batch bar and the drawer's "Used by" section.
    "select_row": "Select {id}",
    "bulk_tier": "Set tier for selected…",
    "bulk_enable": "Enable",
    "bulk_disable": "Disable",
    "bulk_delete": "Delete selected models",
    "bulk_tier_skipped":
      "{n} decision model skipped: it has no tier | {n} decision models skipped: they have no tier",
    "bulk_delete_refs": "Deleting these models also removes:",
    "bulk_delete_plain":
      "Nothing else references these models; only the model entries are deleted.",
    "bulk_ref_auto": "Auto Mode candidate · {model} (priority {priority})",
    "bulk_ref_vision": "Vision fallback · {model}",
    "used_by": "Used by",
    "used_tier": "Tier pool",
    "used_no_tier": "No tier",
    "used_pool": "{tier} · priority {place} of {total} enabled",
    "used_pool_absent": "{tier} · not in the enabled pool",
    "used_elected": "elected #{n}",
    "used_auto": "Auto Mode pool",
    "used_auto_entry": "{model} · priority {priority}",
    "used_auto_none": "Not in the pool",
    "used_vision": "Vision fallback",
  }),
  ...namespace("field", {
    "currency": "Currency",
    "currency_hint": "USD, CNY, …",
    "input": "Input",
    "input_hint": "per 1M prompt tokens",
  }),
  ...namespace("models", {
    "input_price": "Input price",
    "output_price": "Output price",
    "price_unlimited": "unlimited",
    "price_same_as_input": "same as input",
    "price_not_billed": "not billed",
  }),
  "common.close": "Close",
  "drawer.saving": "Saving…",
  "drawer.saved": "Saved · {time}",
  "drawer.save_failed": "Save failed: {err}",
  ...namespace("routing", {
    "priority_for": "Priority for {model}",
    "move_up": "Move {model} up",
    "drag_hint": "Drag to reorder, or use the arrows. The order saves as you drop",
    "strategy_order_note":
      "The {strategy} strategy decides the live order; this list is only the starting priority.",
    "move_down": "Move {model} down",
  }),
  "field.output": "Output",
  "field.output_hint": "per 1M completion tokens",
  ...namespace("models", {
    "cache_read": "Cache read",
    "cache_read_hint": "optional, defaults to input",
    "cache_write": "Cache write",
    "cache_write_hint": "optional",
    "clear_price": "Clear price",
    "remove": "Remove model",
  }),

  // ----------------------------------------------------------- providers
  ...namespace("providers", {
    "lede_none": "One provider per upstream account or endpoint.",
    "import_cc": "Import from CC Switch",
    "reading_cc": "Reading CC Switch…",
    "empty": "No providers.",
    "empty_hint": "Add one below, or import from CC Switch",
    "openai_dialect": "OpenAI compatible",
    "anthropic_dialect": "Anthropic",
    "provider_off": "(off)",
    "add_section": "Add a provider",
    "add_hint": "Endpoint, credential and dialect, models come next on their own page",
  }),
  ...namespace("field", {
    "name": "Name",
    "api_dialect": "API dialect",
    "base_url": "Default upstream URL",
    "base_url_hint": "Used when a protocol has no URL of its own.",
  }),
  ...namespace("providers", {
    "protocol_urls": "Set URLs by protocol",
    "url_inherit": "Inherits default",
    "url_override": "Custom URL",
    "url_active": "Active",
    "url_invalid": "Use an HTTP or HTTPS URL without credentials, a query or a fragment.",
    "url_hint": "Clear a field to inherit the default. Only the active protocol is used.",
    "url_request": "Request URL",
    "add": "Add provider",
    "search": "Search providers",
    "search_close": "Close search",
    "search_placeholder": "Filter by name, ID, URL, or model",
    "search_clear": "Clear search",
    "search_none": "No providers match “{query}”.",
    "add_failed": "The provider could not be saved; the draft is kept for retry.",
    "duplicate": "A provider called “{id}” already exists.",
    "name_optional": "Optional when a base URL is given; otherwise taken from its host.",
    "name_placeholder": "Leave empty to use the host",
    "name_required": "Enter a name or a base URL to derive one from.",
  }),
  ...namespace("cc", {
    "source_hint":
      "Read from {path}, keys go into the OS credential store, never the config file",
    "reload": "Reload",
    "import": "Import",
    "empty": "No Claude Code providers found in CC Switch.",
    "active": "active",
    "already": "already here",
    "imported_notice": "Imported {n} providers; keys went into the credential store.",
  }),
  ...namespace("providers", {
    "endpoint": "Endpoint",
    "dialect": "Dialect",
    "auth": "Authentication",
    "no_key": "no key stored",
    "no_cred": "no credential needed",
    "auth_account_key": "an account inference key",
    "models_count": "{n} on this provider",
    "models_none": "none yet",
    "api_key": "API key",
    "api_key_hint": "Kept in the system credential store, not the config file",
    "save_key": "Save key",
    "models_section": "Models",
    "empty_catalogue": "{name} returned an empty model list.",
    "configuration": "Configuration",
  }),
  "field.timeout": "Timeout (s)",
  "field.timeout_hint": "Whole request, including streaming idle gaps",
  "field.connect_timeout": "Connect timeout (s)",
  ...namespace("providers", {
    "proxy_policy": "Upstream proxy",
    "proxy_policy_hint":
      "Applies to requests to this upstream only",
    "proxy_inherit": "Inherit gateway setting",
    "proxy_direct": "Direct · bypass proxy",
    "proxy_system": "Follow system proxy",
    "f_version": "anthropic-version",
    "f_version_hint":
      "Defaults to 2023-06-01, 2026-10-21 drops temperature, top_p and top_k",
    "f_beta": "anthropic-beta",
    "f_beta_hint":
      "Comma separated beta capabilities, empty sends none",
    "api_surface": "API surface",
    "api_surface_hint":
      "Which OpenAI API this endpoint speaks, some Codex gateways only accept Responses",
    "surface_chat": "Chat Completions",
    "surface_responses": "Responses",
    "advanced_settings": "Advanced",
    "client_profile": "Client identity",
    "client_profile_hint":
      "Who Zroutery presents as upstream. Claude Code and Codex also forward that client's own headers",
    "profile_auto": "Auto · detect from the client",
    "profile_native": "Native · no client identity",
    "profile_claude_code": "Claude Code · with its headers",
    "profile_codex": "Codex · with its headers",
    "profile_opencode_cli": "OpenCode CLI · locked for OpenCode providers",
    "client_profile_locked_hint":
      "Locked: OpenCode's gateway verifies this identity and rejects any other",
    "opencode_zen_dialect": "OpenCode Zen (free)",
    "opencode_console_dialect": "OpenCode Console",
    "decision_dialect": "Decision model",
    "decision": "Decisions",
    "decision_hint":
      "Answers fixed questions with a probability instead of text, serves Auto review only",
    "decision_path": "Decision path",
    "decision_path_hint": "Appended to the Base URL, e.g. /v1/systemone",
    "decision_threshold": "Required confidence",
    "decision_threshold_hint":
      "How sure the model must be before Auto review blocks. Higher blocks more",
    "decision_no_catalogue":
      "A decision endpoint has no model catalogue. Add its model on the Models page.",
  }),
  "models.tier_decision": "Why no tier",
  "models.tier_decision_hint":
    "Decision models serve Auto review only and cannot answer chat, add it to the Auto review pool",
  ...namespace("providers", {
    "free_badge": "free",
    "free_only": "Free models only",
    "free_only_hint":
      "Shows models the catalogue marks as free. A free model can still be rate-limited, region-blocked or retired",
    "catalogue_shown": "Showing {shown} of {total} models",
    "catalogue_total": "{total} models",
    "catalogue_no_free":
      "The catalogue has {total} models and none is marked free. Turn the filter off to see them.",
    "bearer_auth": "Also send Bearer auth",
    "bearer_auth_hint":
      "For relays that read Authorization: Bearer instead of x-api-key",
    "balance": "Balance",
    "balance_hint":
      "Some providers publish remaining credit at their own endpoint. Pick the one this provider uses, Zroutery asks with the provider key",
    "balance_hint_panel":
      "Read from this provider's NewAPI panel with an account's personal access token.",
    "balance_hint_none":
      "This provider publishes no balance and has no panel account to ask. Pick a probe above, or declare an account and store its personal access token.",
    "balance_no_source":
      "This provider has no balance source: it publishes none and declares no panel account.",
  }),
  ...namespace("balance_preset", {
    "none": "Not supported",
    "deep_seek": "DeepSeek",
    "moonshot": "Moonshot",
    "silicon_flow": "SiliconFlow",
    "open_router": "OpenRouter",
    "sub2api": "Sub2API relay",
    "custom": "Custom endpoint",
  }),
  ...namespace("balance_hint", {
    "none": "OpenAI and Anthropic publish no balance of their own.",
    "deep_seek": "Asks /user/balance on the provider's own endpoint.",
    "moonshot": "Asks /users/me/balance on the provider's own endpoint.",
    "silicon_flow": "Asks /user/info on the provider's own endpoint.",
    "open_router": "Asks /credits on the provider's own endpoint.",
    "sub2api":
      "Asks /v1/usage. The answer is a wallet balance, a key quota or a subscription allowance, depending on how the key was issued.",
    "custom": "Your own path, and your own JSON pointers for the remaining, used and total.",
  }),
  "field.probe": "Probe",
  ...namespace("providers", {
    "check_now": "Check now",
    "checking": "Checking…",
    "compatibility": "Compatibility",
    "compatibility_hint":
      "For providers that do not follow the standard protocol exactly. Leave them off unless a request fails",
    "repair.title": "Request repair",
    "repair.hint":
      "Overrides of the Routing page's global repair defaults for this provider. 'Follow the global' inherits the Routing page's switch",
    "repair.inherit": "Follow the global default",
    "repair.on": "On for this provider",
    "repair.off": "Off for this provider",
  }),
  ...namespace("quirk", {
    "max_completion_tokens": "Use max_completion_tokens",
    "drop_temperature": "Drop temperature",
    "drop_top_p": "Drop top_p",
    "drop_stop": "Drop stop sequences",
    "drop_stop_hint": "Never applied to Auto review queries",
    "system_as_developer": "System as developer role",
    "reasoning_effort": "Translate thinking to reasoning_effort",
    "portable_history": "Reuse Responses history across upstreams",
    "portable_history_hint":
      "For relays where another upstream may answer next (AgentRouter, CC Switch). Responses requests only",
  }),
  "providers.remove": "Remove provider",
  "providers.removed_models_notice": "Removed {n} models that belonged to that provider.",
  "providers.balance_failed": "check failed",

  // ------------------------------------------------------- account maintenance
  // Phase names are the vocabulary the backend publishes. Each one is a distinct
  // state rather than a colour, because they call for different things from the
  // person looking at them.
  ...namespace("account", {
    "phase.idle": "not checked in yet",
    "phase.running": "checking in…",
    "phase.waiting_for_user":
      "Needs human verification. Finish it in the open window.",
    "phase.succeeded": "checked in",
    "phase.already_completed": "already checked in today",
    "phase.not_supported": "this provider does not offer check-in",
    "phase.failed": "check-in failed",
    "phase.cancelled": "cancelled",
    "phase.cancelling": "cancelling…",
    /*
     * Six scheduler decisions, six sentences. The reasons an account does not run
     * on a timer are different enough that a shared "nothing happened" would send
     * the reader to change a setting that is not the problem: one of these is the
     * user's own choice, one is a gap in their declaration, and only two mean a
     * schedule is quietly counting down.
     */
    "balance": "balance",
    "balance_amount": "{remaining} {unit} left of {total}",
    "schedule.disabled": "Check-in is switched off for this account",
    "schedule.not_applicable":
      "Check-in is on but cannot run. Set the check-in page and its trigger selector.",
    "schedule.needs_first_observation":
      "No check-in has run yet, so there is no due time. Run one to start the schedule.",
    "schedule.no_policy":
      "No check-in interval is set, so nothing will run automatically even though this account has been checked in before",
    "schedule.not_due": "Scheduled",
    "schedule.due": "Due now",
    "schedule.unknown": "Schedule not known",
    "next_run": "next run",
    "last_checkin": "last check-in",
    "reward": "reward",
    // A figure recovered from the provider's log text is weaker evidence than one
    // it reported in a structured field, and the two are labelled differently so a
    // panel never presents one as the other.
    "reward_weak_source": "read from provider log text",
    "reward_inferred": "inferred from the balance change",
    "effect.credited": "observed: added",
    "effect.debited": "observed: taken",
    "effect.no_change": "observed: nothing moved",
    "effect.unobserved": "not observed either way",
    "source.provider_response": "reported by the provider",
    "source.account_state": "read from the account state",
    "source.account_log": "read from the account log",
    "source.operation_response": "from the operation response",
    "checkin": "Check in",
    "resume": "Continue in the open window",
    "cancel": "Cancel",
    "close_browser": "Close window",
    "not_enabled":
      "Check-in is off for this account. Enable it in the provider's account settings.",
    "need_path":
      "No check-in page is set. Add it in the provider's account settings.",
    "need_selector":
      "No check-in control is set. Add its CSS selector in the provider's account settings, e.g. button.checkin.",
    "start_failed": "Could not start the check-in",
    "started": "The check-in has started. The browser will ask for a human if it needs one.",
    "resumed": "The check-in has resumed.",
    "cancelled": "The check-in was cancelled.",
    "resume_failed": "Could not continue the check-in",
    "cancel_failed": "Could not cancel the check-in",
  }),

  // ------------------------------------------------------- account probing
  //
  // A probe is not a check-in. It asks the provider what state an account is in
  // and reports what came back; it never opens a browser and never grants
  // anything. The wording keeps that apart, because "check in" next to a button
  // that only reads would send the reader looking for a reward that is not there.
  //
  // The probe runs on the button and never on a timer: it costs one request per
  // declared account, and a proxy that probes on its own turns a slow panel into
  // a slow start. Saying so is part of the hint, not a footnote.
  /*
   * One press over `refresh_balance` per provider, which is the only way to do
   * it today. It also probes every account, because `refresh_balances` does both
   * levels in one snapshot — so this is not merely "the same thing, all at once"
   * as the Accounts page's probe, which asks the same accounts but answers with
   * the per-account outcome.
   */
  ...namespace("providers", {
    "refresh_all": "Refresh every balance",
    "wallet_holds": "Empty wallets blocked",
    "wallet_holds_hint":
      "A provider answered that its wallet is empty, so the router stopped sending to it. Refilling does not release the block, press Release after the account is usable again",
    "wallet_empty": "wallet empty",
    "wallet_held_since": "held since {time}",
    "wallet_release": "Release",
    "panel_info": "Panel information",
    "panel_info_hint":
      "Read announcements and USD prices from this provider's NewAPI panel. Uses the selected account's panel address when set",
    "panel_account": "Panel account",
    "panel_account_hint": "Select which account's panel address to read. These public requests use no credentials",
    "panel_group": "Pricing group",
    "panel_group_hint": "Select the public group quote to use for this account or key",
    "price_account_scope": "All keys on this account",
    "price_fallback_hint": "Public quotes are estimates, not verified charges. The selected fallback expires after 24 hours, other accounts and manual overrides are preserved",
    "panel_no_announcements": "The panel has no active announcements.",
    "panel_announcements_failed": "Announcements could not be read: {error}",
    "panel_prices_failed": "Prices could not be read: {error}",
    "panel_price_caption": "Published model prices in USD",
    "panel_cache_read": "Cache read",
    "panel_cache_write": "Cache write",
    "panel_per_request": "Per request",
    "panel_read": "Read panel",
    "panel_read_hint":
      "Read the panel's announcements and published prices. Nothing is changed until you apply the prices",
    "panel_announcement": "Announcement",
    "panel_prices": "{matched} of {total} published prices match this provider's models (group {group}).",
    "panel_apply_prices": "Use as account/key fallback",
    "panel_prices_imported": "Estimated account/key fallback prices saved.",
  }),
  /*
   * The Accounts page: the runtime face of every declared account. The split
   * from the provider drawer is declaration (there) versus observation (here),
   * and the lede says the one thing this page does not do — route by account —
   * because an operator who assumed it would otherwise learn it from a
   * misrouted request.
   */
  ...namespace("accounts", {
    "empty_build": "This build cannot probe or check in accounts.",
    "none":
      "No accounts declared. Add one in a provider's Accounts section on the Providers page.",
    "probe_section": "Account probe",
    "probe_hint":
      "Ask each enabled account's panel for its current state. One request per account, only when you press the button",
    "probe_now": "Probe every account",
    "probing": "Probing…",
    "probe_idle":
      "No probe has run yet.",
    "probe_none": "No enabled account to probe.",
    "probe_outcome": "Outcome",
    "provider_disabled": "provider disabled",
    "own_key_stored": "its own access token is stored",
    "own_key_missing": "configured its own credential, but none is stored",
    "shared_key": "uses the provider's credential",
    /*
     * The credential-type hint. The panel API authenticates with the site's
     * access token — the string on the panel's personal-settings page — and an
     * `sk-` relay key fails there with an answer that reads as "wrong password".
     * Saying which is which is the difference between a fixable declaration and
     * a stale one.
     */
    "auth_hint":
      "The panel rejected this credential. Accounts need the panel's personal access token, not a relay sk- key",
    "last_failure": "last probe failed",
    "checkin_api": "Check in (direct)",
    "checkin_api_hint":
      "Signs in with the stored token, no browser. Fails if the panel asks for a challenge",
    "checking": "Checking in…",
    "checkin_api_failed": "Direct check-in failed",
    "events_section": "Account events",
    "events_hint":
      "Recent account events, newest first, with the source of each figure",
    "events_none": "Nothing observed yet.",
    "events_when": "When",
    "events_what": "What",
    "status.active": "active",
    "status.suspended": "suspended",
    "status.quota_exhausted": "quota exhausted",
    "status.rate_limited": "rate limited",
    "status.authentication_expired": "credential rejected",
    "status.unknown": "unknown",
    "status.unprobed": "not probed",
  }),
  "field.account": "Account",
  /*
   * Four outcomes, four sentences. They are kept apart because each answers a
   * different question, and a single healthy/unhealthy pair would say an account
   * nobody could ask about was an account in trouble.
   */
  ...namespace("account", {
    "sync.refreshed": "Probed",
    "sync.partially_reported": "Reported without",
    "sync.unsupported": "This build cannot ask this provider; not probed.",
    "sync.failed": "Probe failed",
  }),

  // ------------------------------------------------------------ takeover
  /*
   * The takeover page. A takeover writes Zroutery's local gateway address and
   * token into a client's own config file, records what it replaced, and
   * restores it on release. The states are rendered per state because four of
   * them need a decision, and a collapsed held/not-held pair would hide the
   * exact moments a user must make one.
   */
  ...namespace("takeover", {
    "section": "Client takeover",
    "section_hint":
      "Writes the gateway address and token into a client's own config, and restores the original values on release",
    "none": "This build has no known external clients.",
    "load_failed":
      "The takeover record could not be read: {err}; nothing on this page has changed a client's configuration.",
    "agent.claude": "Claude Code",
    "agent.codex": "Codex CLI",
    "agent.opencode": "OpenCode",
    "agent.gemini": "Gemini CLI",
    "state.unsupported": "not supported",
    "state.not_detected": "not detected",
    "state.available": "available",
    "state.ready": "ready",
    "state.active": "active",
    "state.conflict": "conflict",
    "state.degraded": "degraded",
    "state.released": "released",
    "state.error": "error",
    "band.disconnected": "Not connected",
    "band.decide": "Needs your decision",
    "band.connected": "Connected",
    "prereq.group": "Prerequisites",
    "prereq.token": "Gateway token",
    "prereq.model_setup": "An enabled model on an enabled provider",
    "prereq.model_cutover": "A model with a tier",
    "prereq.client": "Client configuration readable",
    "prereq.client_error": "Client configuration unreadable",
    "prereq.client_missing": "Client configuration not found",
    "prereq.client_none": "No client configuration yet",
    "hint.unsupported":
      "Gemini CLI's endpoint is only settable through an environment variable, which no config file records. Not offered",
    "hint.not_detected":
      "No {agent} config found. Install and run it once, then refresh",
    "hint.ready":
      "Takeover saves the current value before updating this field. | Takeover saves the current values before updating these {n} fields.",
    "confirm_inline":
      "Releasing {agent} restores only these fields in its configuration.",
    "hint.active":
      "A request from this client reached the gateway, and its managed fields match what Zroutery wrote",
    "hint.degraded":
      "The config is managed, but verification is incomplete. See the reason below",
    "hint.conflict":
      "{n} managed field changed outside Zroutery. Choose how to handle it on release. | {n} managed fields changed outside Zroutery. Choose how to handle them on release.",
    "hint.released":
      "Released, original values restored. Taking over again records the current values",
    "blocker.no_token":
      "No gateway token yet. Set or regenerate it in Settings → Gateway.",
    "blocker.no_classes":
      "No enabled model has a tier. Assign a tier first so the client can request a model.",
    "reason.unverified":
      "The takeover has not been confirmed by a real request from this client yet.",
    "reason.token_changed":
      "The gateway token changed after this client was taken over; release and take over again to hand it the new token.",
    "table.field": "Field",
    "table.current": "Current value",
    "table.next": "After takeover",
    "table.managed": "Zroutery wrote",
    "generation": "Taken over once | Taken over {n} times",
    "actions": "Actions for {agent}",
    "adopt": "Take over",
    "adopt_again": "Take over again",
    "sync_menu": "Sync model menu",
    "setup_drawer": "Model menu & default tier",
    "refresh": "Refresh",
    "recheck": "Recheck",
    "restart.claude": "Restart Claude Code to pick it up.",
    "restart.codex": "Restart Codex CLI to pick it up.",
    "restart.opencode": "Restart OpenCode to pick it up.",
    "restart.gemini": "Restart Gemini CLI to pick it up.",
    "release": "Release",
    "working": "Working…",
    "strategy.label": "Conflict resolution",
    "strategy.keep_external": "Keep my edits",
    "strategy.overwrite": "Restore Zroutery's values",
    "strategy.skip": "Skip changed fields",
    "confirm_release_title": "Release {agent}?",
    "confirm_release_body":
      "The managed fields in {agent}'s config will be restored to the recorded values; Zroutery stops managing them.",
    "toast_adopted": "{agent} is now taken over.",
    "toast_released": "Released.",
    "report_kept": "kept {n} of your edit(s)",
    "report_overwritten": "restored {n} field(s)",
    "report_skipped": "skipped {n} field(s)",
    "plugin.declared_by": "Declared by {plugin}",
    "plugin.load_failed": "The plugin-declared clients could not be read: {err}",
    "plugin.not_detected": "The client's config file was not found.",
    "plugin.package_gone":
      "Its plugin package is gone; release still restores the recorded fields.",
    "plugin.managed_fields": "{n} managed field | {n} managed fields",
    "plugin.conflicts":
      "{n} managed field changed outside Zroutery; choose how to handle it on release. | {n} managed fields changed outside Zroutery; choose how to handle them on release.",
    "plugin.toast_applied": "{client} is now taken over.",
    "plugin.restart": "Restart the client to pick it up.",
    "plugin.confirm_release_title": "Release {client}?",
    "plugin.confirm_release_body":
      "The managed fields in {client}'s config will be restored to the recorded values; Zroutery stops managing them.",
    "plugin_state.verified": "verified",
    "plugin_state.adopted": "taken over",
    "plugin_state.releasing": "releasing",
    "plugin_state.released": "released",
    "plugin_state.error": "error",
  }),

  // ------------------------------------------------------------- cutover
  /*
   * The cutover page. A cutover replaces a client's whole configuration file
   * with a staged copy, having first snapshotted the original byte for byte.
   * It overlaps the takeover page on purpose and the two are not the same
   * tool: takeover writes managed fields and tracks their previous values,
   * this writes the file and keeps the file — which is the only one of the two
   * that survives the process dying mid-run. That is why this page exists
   * rather than a second set of buttons on the takeover page: the case it
   * answers is a cutover that failed or was interrupted, and whether the
   * user's file came back.
   */
  ...namespace("cutover", {
    "section": "Configuration cutover",
    "state.section": "Migration record",
    "state.detected": "nothing run yet",
    "state.prepared": "interrupted while preparing",
    "state.verified": "interrupted after verifying",
    "state.switched": "interrupted after switching",
    "state.completed": "completed",
    "state.rolled_back": "rolled back",
    "state.failed": "failed",
    "state.hint.detected":
      "No cutover has been run from this record, nothing on this page has changed a client's configuration",
    "state.hint.completed":
      "The client configuration has been switched.",
    "state.hint.rolled_back":
      "Rolled back and the captured files were restored, starting again uses the original file",
    "state.hint.prepared":
      "The new configuration is staged and the client file not yet written, the snapshot is the only copy of the original",
    "state.hint.verified":
      "Staged and verified, the client file not changed, the snapshot is the only copy of the original",
    "state.hint.switched":
      "Switched and the client file was replaced; the snapshot holds the original bytes",
    "state.hint.failed": "The configuration change failed.",
    "band.detected": "Not run yet",
    "band.interrupted": "Interrupted",
    "band.done": "Ended",
    "fact.interrupted": "Restart Zroutery to recover it.",
    "fact.no_snapshot": "No snapshot was captured.",
    "owned": "Started by this run: {list}",
    "snapshot.none": "No rollback snapshot has been captured.",
    "snapshot.files": "{n} file(s) captured in the snapshot.",
    "not_durable":
      "This build's migration record is not durable; an interrupted cutover cannot be recovered after a restart.",
    "persist_error": "The record is not reaching disk: {err}",
    "plans.section": "Cutover plans",
    "blocked.no_config": "No {agent} configuration to cut over.",
    "blocked.no_adapter": "This build has no migration adapter for {agent}.",
    "blocked.two_files": "{agent} uses two configuration files. Use Takeover instead of whole-file cutover.",
    "blocked.gateway": "Zroutery is not ready. Set the gateway token in Settings and assign at least one enabled model to a tier.",
    "blocked.home": "Cannot locate the home directory. Neither HOME nor USERPROFILE is set.",
    "plans.hint":
      "Each plan is built from the client's real configuration, nothing changes until you confirm",
    "none":
      "No external client is known to this build; install and run one, then refresh this page.",
    "load_failed":
      "The migration record could not be read: {err}; nothing on this page has changed a client's configuration.",
    "reload": "Read again",
    "interrupted": "The cutover did not finish.",
    "step.not_reversible": "cannot be undone",
    "step.reversible": "restored by a rollback",
    // The plan's own sentences, in the reader's language. The backend sends the
    // values each one is built from, because a sentence that names a client, a
    // port, a file or an endpoint cannot be translated without them — and a
    // Chinese table with English sentences down the middle of it is a page that
    // reads as half-made.
    "step.stop_external": "check whether {name} is still running",
    "step.start_zroutery": "check that port {port} is free",
    "step.copy_config": "install the staged document over {path}",
    "step.verify_endpoint": "confirm {url} answers as Zroutery",
    // The two column headers of the plan table. The first says what the column
    // holds — whether a rollback puts the step back — and the second names the
    // step. Both used to repeat the section's own title, which is how a table
    // ends up with two headers that say the same thing and neither of them
    // names its column.
    "table.undo": "Undo",
    "table.step": "Step",
    "run": "Run this cutover",
    "running": "Running…",
    "rollback": "Roll back",
    "rolling_back": "Rolling back…",
    "already_run":
      "This record allows one cutover and has already run; to start over, delete it from the config directory.",
    "confirm_run_title": "Replace {agent}'s configuration?",
    "confirm_run_body":
      "{n} step(s); the file is backed up before writing so a failed run can be undone, and a running external process is reported, not stopped.",
    "confirm_rollback_title": "Put the configuration file back?",
    "confirm_rollback_body":
      "{n} file(s) will be overwritten with the bytes captured before the cutover; later edits and the cutover's changes are lost.",
    "result.title": "Last run",
    "result.steps": "{done} of {total} step(s)",
    "result.duration": "{ms} ms",
    "result.errors": "Errors",
    "result.warnings": "Warnings",
    "result.restored": "Restored {n} file(s)",
    "result.restore_failed":
      "{n} file(s) could not be restored and the configuration on disk differs; fix them by hand.",
    "result.rolled_back_nothing":
      "Nothing was restored; the state advanced but the files on disk are unchanged.",
    "result.ok": "The cutover finished and the endpoint answered as Zroutery.",
    "toast_applied": "Cutover finished for {agent}.",
    "toast_failed":
      "The cutover failed with {n} error(s). Check the migration record for rollback options.",
    "toast_rolled_back": "Restored {n} file(s).",
    "toast_nothing_restored": "Nothing was restored.",
    "agent.claude": "Claude Code",
    "agent.codex": "Codex CLI",
    "agent.opencode": "OpenCode",
    "agent.gemini": "Gemini CLI",
  }),

  // ------------------------------------------------------------- routing
  "routing.lede": "How requests are routed, by purpose; works with any Anthropic or OpenAI client.",
  "routing.default_hint": "Every ordinary request, by the tier the client asks for",
  "routing.edit": "Edit",
  ...namespace("tier", {
    "hint.fast": "short tasks, response first",
    "hint.standard": "everyday questions and coding",
    "hint.reasoning": "multi-step analysis and complex coding",
    "hint.frontier": "your pool for demanding tasks",
  }),
  "overview.setup_path": "Connect your workflow",
  "overview.setup_hint": "Manage a provider, assign models, then connect your client",
  "overview.setup_done": "Completed",
  ...namespace("tier", {
    "name.fast": "Fast",
    "name.standard": "Standard",
    "name.reasoning": "Reasoning",
    "name.frontier": "Frontier",
  }),
  ...namespace("routing", {
    "tier_empty": "Empty; requests for {id} fail until a model joins this tier.",
    "fallback_n": "fallback {n}",
    "more_fallbacks": "{n} more fallbacks",
    "request": "request",
    "side_query": "Auto review",
    "review_hint_on": "Permission checks go to their own pool of models.",
    "review_hint_off": "Off; permission checks follow Default routing.",
    "verdict": "verdict",
    "next": "next",
    "review_no_candidate": "Enabled, but no candidate is live; permission checks will fail.",
    "review_off": "Off; turning it on sends permission checks to the pool below.",
    "default_drawer": "Default routing",
  }),
  "field.strategy": "Strategy",
  ...namespace("strategy", {
    "priority": "Priority",
    "weighted_random": "Weighted random",
    "round_robin": "Round robin",
    "lowest_latency": "Lowest latency",
    "balanced": "Balanced (elected)",
  }),
  "field.max_attempts": "Max attempts",
  "field.max_attempts_hint": "Upstream tries per request",
  "field.unknown_ids": "Unknown model ids",
  ...namespace("routing", {
    "unknown_404": "Return 404",
    "unknown_serve": "serve from {id}",
    "failover": "Fail over inside a tier",
    "failover_hint": "Try the next model when one errors",
    "claude_names": "Understand Claude model names",
    "claude_names_hint": "claude-*-sonnet-* maps onto the matching tier",
    "aliases_note":
      "Everything else must be an exact id, or one of the client aliases below.",
    "election": "Election",
    "election_hint":
      "One tiny request per model measures latency and price, then pins the order",
    "rerun": "Re-run now",
    "elect_on_start": "Hold one at startup",
    "no_election": "No election has been held this run.",
    "no_election_tiers": "No enabled model was available to measure.",
    "primary": "primary",
    "route_review": "Route permission checks",
    "route_review_hint":
      "Permission checks go to the pool below instead of the conversation's model, covers Claude Code Auto Mode and Codex Guardian",
    "review_failover": "Fail over inside the pool",
    "review_failover_hint": "Try the next candidate when one errors",
    "server_review": "Claude Code server-side auto review",
    "server_review_hint":
      "While permission routing is on, use this pool when the upstream supplies no safeguard results. The reviewer sees the conversation and tool inputs; its actual usage is billed separately. Native results stay unchanged.",
    "server_review_timeout": "Total review timeout (seconds)",
    "server_review_contract": "Per-tool results before the final stream event; no approval on an unusable verdict",
    "pool": "Pool",
    "pool_hint":
      "Models come from the Models page, provider, key and price settings are reused",
    "no_candidates": "No candidates yet. Pick a model below.",
    "not_configured": "not a configured model",
    "decision_candidate": "Decision model",
    "add_jev": "Add OpenCode Zen's free Jev",
    "add_jev_hint":
      "Adds the keyless Jev decision model to the top of the pool with a threshold of 0.6, the free offer can end, and the text being checked is sent to Zen",
    "jev_added": "Jev was added first in the pool, and Auto review is on.",
    "enable_for": "Enable {model}",
    "add_model": "Add a model…",
    "behaviour": "Behaviour",
    "detection": "Detection",
    "automatic": "automatic",
    "verdict_parsing": "Verdict parsing",
    "verdict_only": "<block>yes|no</block> only",
    "verdict_only_hint":
      "Standalone Claude checks use <block> or <severity>; server review uses per-tool JSON. Codex Guardian uses outcome. Decision models return a probability, mapped with the provider's threshold.",
    "no_verdict": "When no verdict",
    "fails_closed": "fails closed; the client asks the user",
    "fail_closed_note":
      "Errors, timeouts and unsure verdicts all count as blocked, never allowed; prose in a reply is never read as permission.",
  }),

  // ------------------------------------------------------------ activity
  ...namespace("activity", {
    "lede_none": "Nothing yet. Point a client at the gateway to see traffic here.",
    "lede_since": "Totals since {since}.",
    "lede_imported": "This device since {since}; imported history starts {imported}.",
    "lede_imported_only": "No requests on this device yet; imported history starts {imported}.",
    // The headline figures. Two of the five drive the traffic chart's measure;
    // their labels are the chart's own metric words ("Requests", "Tokens",
    // "Cache" — the cache tokens are a series, while the hit rate itself is a
    // ratio and drives nothing).
    "kpi_row": "Usage totals",
    "kpi_success": "Success rate",
    "kpi_cache": "Cache hit",
    "kpi_cache_help":
      "Cache hit rate is the share of all input tokens read from the cache. The input total includes cached tokens.",
    // The spend cell's hover caveat: these requests' cost is wholly or partly
    // unknown, so the shown total is a floor, not the whole story.
    "kpi_unpriced": "{n} unpriced requests",
    // ---------------------------------------------------------- activity charts
    "traffic": "Traffic",
    "traffic_hint": "Completed requests per local day, days without requests count as zero",
    "traffic_hint_imported": "Completed requests per local day, this device plus imported history; days without requests count as zero.",
    "usage_source": "Usage source",
    "source_local": "This device",
    "source_standby": "Development standby",
    "choose_standby_db": "Choose standby database",
    "standby_not_found": "No standby usage database found. Choose its runtime.sqlite3 file.",
    "standby_selected": "Standby database: {path}",
    "source_tag": "{source}",
    "external_read_only": "Standby history is read-only here. Clear, import and export are available only for this device.",
    "standby_load_failed": "Standby usage could not be read: {error}",
    // ------------------------------------------------- imported history (other tools)
    "import_source": "Import from another tool…",
    "imported_history": "Imported history",
    "import_source_title": "Import history from another tool",
    "import_source_hint": "Choose a source, review its history, then add it to your usage. Importing does not change your current budget",
    "import_step_source": "Source",
    "import_step_review": "Review",
    "import_step_done": "Result",
    "import_reading": "Reading history and preparing your preview…",
    "import_publishing": "Saving the confirmed history…",
    "import_snapshot_ready": "This preview is saved. Confirm now or continue here later; source changes will not change this batch.",
    "import_cancelled": "Import cancelled. No history was added.",
    "import_resume": "Continue a saved preview",
    "import_instance": "Source copy name",
    "import_instance_default": "Use the file or folder name",
    "import_from": "From date (optional)",
    "import_until": "Through date (optional)",
    "import_bad_range": "The end date must not be before the start date.",
    "inbound_api": "Client → Zroutery",
    "outbound_api": "Zroutery → upstream",
    "attempt_route": "Execution attempts",
    "attempt_unavailable": "This record has no per-attempt protocol evidence.",
    "planned_model": "Configured request model",
    "declared_model": "Response model field",
    "declared_version": "Response version field",
    "model_missing": "Not reported / unknown",
    "model_auto_only": "{value} · automatic selection, model unknown",
    "model_conflict": "Conflicting declarations: {value}",
    "declaration_hint": "Names come from structured upstream fields. They are provider declarations, not independent verification of the backend",
    "import_source_copy": "Source copy: {name} ({source}). Re-importing updates instead of counting twice.",
    "import_found": "Found on this machine",
    "import_recent": "used before",
    "import_pick_file": "Choose database file…",
    "import_pick_folder": "Choose transcripts folder…",
    "import_preview_requests": "Request rows",
    "import_preview_aggregates": "Day totals",
    "import_preview_suspected": "Suspected duplicates",
    "import_preview_unpriced": "Unpriced",
    "import_preview_days": "Days covered",
    "import_confirm": "Import {n} rows",
    "import_report": "Stored {inserted} new rows, updated {updated}; {unchanged} were already stored.",
    "import_error": "Import failed: {error}",
    "imported_rows": "Imported {n} rows.",
    "import_clear": "Clear imported history",
    "import_clear_body": "Removes every imported fact. Your own usage, spend, wallet and health are unaffected.",
    "import_cleared": "Removed {n} imported rows.",
    "imported_totals": "{requests} of these imported · {unpriced} unpriced · {suspected} suspected",
    "import_manage": "Manage imported history",
    "import_tab_import": "Import",
    "import_tab_manage": "Browse",
    "import_browse_hint": "Filter, page through, export, or clear imported facts. These records are separate from this device's own usage.",
    "import_filter_source": "Source",
    "import_filter_data_source": "Data source",
    "import_filter_data_source_hint": "Any data source",
    "import_filter_instance": "Instance",
    "import_filter_client": "Client",
    "import_filter_provider": "Provider",
    "import_filter_model": "Model",
    "import_filter_granularity": "Granularity",
    "import_filter_duplicate": "Duplicate",
    "import_filter_priced": "Priced",
    "import_filter_currency": "Currency",
    "import_filter_from": "From",
    "import_filter_until": "Until",
    "import_filter_all": "All",
    "import_filter_request": "Request",
    "import_filter_aggregate": "Aggregate",
    "import_filter_duplicate_yes": "Duplicates only",
    "import_filter_duplicate_no": "Primary only",
    "import_filter_priced_yes": "Priced",
    "import_filter_priced_no": "Unpriced",
    "import_browse_apply": "Apply filters",
    "import_browse_loading": "Loading imported facts…",
    "import_browse_empty": "No imported facts match these filters.",
    "import_browse_count": "{total} facts · page {page}/{pages}",
    "import_browse_prev": "Previous",
    "import_browse_next": "Next",
    "import_browse_export": "Export filtered",
    "import_browse_export_done": "Exported {n} imported facts to {path}.",
    "import_browse_clear_scope": "Clear by source / instance / client",
    "import_browse_clear_scope_body": "Estimated removal: {n} imported facts matching all of these conditions: Source = {source}; Instance = {instance}; Client = {client}. All means unrestricted. This covers all dates and pages. Provider, model, currency, data source, date, granularity, duplicate and pricing filters do not limit deletion; records outside the current list may be removed. This cannot be undone. The count may change if history changes before confirmation.",
    "import_browse_clear_scope_done": "Removed {n} imported facts.",
    "import_browse_clear_all": "Clear all imported",
    "import_browse_scope_hint": "To clear by source / instance / client, set at least one of those fields. All selected fields must match; other filters and pagination do not limit deletion.",
    "chart_style": "Chart type",
    "chart_heatmap": "Heatmap",
    "chart_bars": "Bars",
    "chart_line": "Line",
    "chart_metric": "Metric",
    "metric_requests": "Requests",
    "metric_tokens": "Tokens",
    "metric_cache": "Cache",
    "chart_range": "Range",
    "range_7": "7 days",
    "range_30": "30 days",
    "range_90": "90 days",
    "range_365": "1 year",
    "chart_reading": "{metric} · {span} · total {total}",
    "chart_none": "No requests in this window yet.",
    "chart_aria": "{metric} per day over the last {days} days, {total} in total.",
    "chart_keyboard": "Focus the chart and use Left/Right to read each day; Home/End jumps to the first/last day.",
    "heat_less": "Less",
    "heat_more": "More",
    "reset": "Reset counters",
    "review_line":
      "Auto review: {n} checks · {failed} failed · avg {latency} (separate from main traffic).",
    "nothing": "Nothing yet.",
    "filter": "Filter requests",
    "filter_all": "All",
    "filter_failed": "Failed only",
    "no_failures": "No failed requests in this window.",
    /*
     * The pager's status line is shared by both pagers — the Activity log's and
     * the Models list's — so the sentence stays generic. The zh dictionaries
     * never named the rows ("第 {from}–{to} 条 · 共 {total} 条"); the English
     * one drops "Requests" too, where it would have been false on the Models
     * page, whose rows are models.
     */
    "page_status": "{from}–{to} of {total}",
    "prev_page": "Previous",
    "next_page": "Next",
    "tab_group": "Activity subjects",
    "tab_usage": "Requests and usage",
    "tab_log": "Internal log",
    "log_section": "Internal log",
    "log_hint": "The process's own output, followed while this pane is open",
    "show_log": "Show the internal log",
    "stop_follow": "Stop following",
    "ok_failed": "{ok} ok / {failed} failed",
    "cooling": "cooling {n}s",
    "rate_cooling": "rate-limit cooldown {n}s",
    "spend": "Spend",
    "estimated": "Estimated spend",
    "n_failed": "{n} failed",
    "client_unknown": "Unknown client",
    "minor_clients": "Other stray clients ({n})",
    "request": "Request",
    "review": "Review",
    "asked_for": "Asked for",
    "answered_by": "Answered by",
    "kind": "Kind",
    "result": "Result",
    "attempts": "Attempts",
  }),
  "kind.main_kv": "main",
  "kind.check_kv": "permission check",
  ...namespace("activity", {
    "timing": "Timing",
    "total": "Total",
    "first_token": "First token",
    "streamed": "Streamed",
    "usage": "Usage",
    "input_tokens": "Input tokens",
    "output_tokens": "Output tokens",
    "cache_read": "Cache read",
    "cache_write": "Cache write",
    /*
     * The stream row's micro labels: label and value are one string because the
     * row has no table header to carry the meaning — "ttft 412 ms" has to read
     * on its own. "tok/s" needs no key: a unit symbol, like `ms`, not a word.
     */
    "ttft": "ttft {v}",
    "cache_hit_rate": "Cache hit rate",
    "cache_hit_hint":
      "Cache reads are a subset of the cache-inclusive input total, the rate is cache read over input, not over fresh tokens",
    "cost": "Cost",
    "unpriced": "unpriced",
    /*
     * The ledger: one table, two cuts. "Cut" is the section's own word — the
     * same recorded requests summed by client or by model — and the hint
     * carries the three facts a reader needs before they trust the table:
     * clicking a row filters the stream, spend is an estimate, and nothing
     * said or answered is ever stored.
     */
    "ledger": "Ledger",
    "ledger_hint":
      "Every recorded request, cut by client and by model, click a row to show only its requests in the stream below. Spend is estimated from configured prices, prompts and completions are never stored",
    "ledger_cut": "Ledger dimension",
    "ledger_local_only": "This split counts this device's live ledger. Imported history is in the totals and the curve above, and that store carries no client or kind evidence to divide it by.",
    "by_client": "By client",
    "by_model": "By model",
    "health_col": "Health",
    /*
     * The stream's active ledger cut, and its way back. The strip names the
     * one subject the list is now filtered to; "the kept window" because the
     * ledger reaches further back than the request list does.
     */
    "stream_only": "Showing only {subject}",
    "stream_clear": "Show all requests",
    "no_match_window": "No request in the kept window matches this filter.",
    "export_history": "Export history",
    "import_history": "Import history",
    /*
     * The native save path's feedback: the toast and the hint line share the
     * "Exported to {path}" sentence with the path's short form; the full path
     * rides on the title. The failure note covers both an older backend
     * without the save dialog and a dialog that failed to open — either way
     * the copyable archive is the fallback on screen.
     */
    "exported_to": "Exported to {path}",
    "export_file_failed":
      "Could not export to a file; opened the copyable archive instead.",
    "export_hint":
      "A portable JSON archive of the recorded usage, ready to import elsewhere",
    "import_hint":
      "Paste the archive produced by Export history, one invalid row rejects the whole file",
    "import_placeholder": "Paste the JSON archive here",
    "client": "Client",
    "clear_client": "Clear client",
    "clear_client_body":
      "Delete every stored usage record for {name}? Other clients and the live counters stay untouched.",
    "clear_client_named": "Clear usage history for {name}",
    /*
     * The stream's facet selects: provider first, model cascaded inside it.
     * "Filter by …" names the control, not the choice — the selected option
     * itself is the trigger's description, so the labels below are only the
     * opt-out and never read as the current state.
     */
    "facet_provider": "Filter by provider",
    "facet_model": "Filter by model",
    "facet_all_providers": "All providers",
    "facet_all_models": "All models",
  }),

  // ------------------------------------------------------------ settings
  "settings.lede": "Application behaviour, the gateway it serves, and what it is allowed to spend.",
  "settings.gateway": "Gateway",
  "settings.gateway_hint": "Serving {url} · {path}",
  ...namespace("field", {
    "host": "Host",
    "host_hint": "127.0.0.1 keeps it on this machine",
    "port": "Port",
    "body_limit": "Max request body (MiB)",
    "body_limit_hint": "Inline images make prompts big",
    "log_limit": "Kept requests",
    "log_limit_hint": "Size of the in-memory activity log",
  }),
  ...namespace("settings", {
    "require_auth": "Require the local token",
    "require_auth_hint": "Strongly recommended",
    "autostart": "Start the gateway on launch",
    "bypass_proxy": "Bypass the system proxy",
    "bypass_proxy_hint": "Needed if a proxy strips the client fingerprint headers",
    "local_token": "Local token",
    "reveal": "Reveal",
    "reveal_title": "Show the token in this window",
    "copy": "Copy",
    "regenerate": "Regenerate",
    "regenerate_title": "Existing clients will need the new token",
    "token_hint": "Send it as x-api-key or Authorization: Bearer",
    "point_client": "Point a client at the gateway",
    "anthropic_clients": "Anthropic-style clients:",
    "openai_clients": "OpenAI-style clients:",
    "snippet_comment": "# or any exact model id from the Models page",
    "cors": "Browser access (CORS)",
    "cors_hint": "Only needed for clients that run inside a web page",
    "allow_origins": "Allow browser origins",
    "no_origins":
      "No origins listed, so any origin is accepted; add the ones you actually use.",
  }),
  "field.allowed_origin": "Allowed origin",
  "field.allowed_origin_hint": "Scheme, host and port, no path",
  ...namespace("settings", {
    "add_origin": "Add origin",
    "origin_notice": "An origin looks like https://example.com, with no path.",
    "budgets": "Budgets",
    "budgets_hint":
      "With the reject action, the request that crosses the limit completes and the next is rejected",
    "balances": "Balances",
    "balances_hint":
      "Wallet checks cost one request per provider or account. The last successful figure is kept when a check fails",
    "balance_auto": "Check balances automatically",
    "balance_auto_hint": "Runs in the background while the app is open",
    "balance_interval": "Interval (seconds)",
    "balance_interval_hint": "Between 60 and 86400 seconds",
  }),
  ...namespace("budget", {
    "covers": "Covers",
    "window": "Window",
    "limit": "Limit",
    "spent": "Spent",
    "when": "When reached",
    "on": "On",
  }),
  "scope.global": "everything",
  "period.day": "per day",
  "period.month": "per month",
  ...namespace("budget", {
    "reject": "refuse the request",
    "degrade": "serve from {id}",
    "used_up": "used up",
    "readonly": "Budget {scope}: {spent} / {limit} ({used}%)",
    "add": "Add budget",
    "preconditions_hint": "When enabled, covered requests need an effective or explicit fallback rate. Each covered scope must have an enabled limit matching the executed billing currency. If either condition is unmet, requests are rejected even below the limit.",
    "create_hint": "New budgets are enabled immediately when saved and default to rejecting requests when the limit is reached. Check the pricing and currency requirements above before adding one.",
  }),
  /*
   * The weights, under a heading of their own inside the balanced-election
   * section. They were a section on their own once and read as a peer of the
   * strategy that gives them meaning; here they are a part of it.
   */
  ...namespace("settings", {
    "election_weights": "How it weighs them",
    /*
     * One section for tier naming and client aliases, because both decide what id
     * a client is allowed to ask for, and both are read by every page that
     * renders a virtual id.
     */
    "tier_naming_section": "What a client may ask for",
    "naming_style_hint":
      "How tiers are named everywhere in this app, not only in routing",
    "tab_group": "Settings subjects",
    "tab_general": "General",
    "tab_gateway": "Gateway",
    "tab_budgets": "Budgets",
    "about": "About",
    "about_note":
      "Zroutery stores everything it runs on in this file; changes made in the app are written back to it.",
    "version": "Version",
    "config_path": "Configuration file",
    "aliases": "Client model aliases",
    "aliases_hint":
      "Maps an exact model id a client sends onto a tier, wins over the Claude name heuristic",
    "f_model_id": "Model id",
    "f_class": "Tier",
    "add_alias": "Add alias",
    "price_weight": "Price weight",
    "price_weight_hint": "Relative, so 3 and 1 means the same as 0.75 and 0.25",
    "latency_weight": "Latency weight",
    "ref_input": "Reference input tokens",
    "ref_input_hint":
      "Prices are per million tokens, so they need a request size to be compared on",
    "ref_output": "Reference output tokens",
    "naming_style": "Tier naming",
    "naming_internal": "Internal",
    "naming_anthropic": "Anthropic",
    "naming_openai": "OpenAI",
    "window": "Window behaviour",
  }),
  ...namespace("win", {
    "launch_on_login": "Launch at login",
    "launch_on_login_hint": "Start Zroutery automatically when you sign in",
    "silent_start": "Start silently",
    "silent_start_hint": "No main window on launch, the tray is the only presence",
    "keep_in_tray": "Keep in tray on close",
    "keep_in_tray_hint":
      "On: closing the window keeps Zroutery in the tray. Off: closing quits and stops the gateway",
    "window_actions": "Hide or quit",
    "window_actions_hint":
      "Hide keeps the gateway running in the tray, quit stops the gateway and ends the process",
    "hide_to_tray": "Hide to tray",
    "quit": "Quit",
  }),
  ...namespace("vision", {
    "title": "Vision fallback",
    "hint":
      "A model without vision receives a description of the image, or a placeholder when none can be produced, images are never dropped silently",
    "enable": "Describe images for non-vision models",
    "model": "Vision model",
    "model_hint":
      "An existing model that can see, from the Models page, its provider and pricing are reused",
    "model_required": "Pick a model that supports vision on the Models page first.",
    "placeholder": "Placeholder",
    "placeholder_hint": "What replaces an image when no description was possible",
  }),
  // --------------------------------------------------------- request repair
  ...namespace("rectifier", {
    "title": "Request repair",
    "hint":
      "When an upstream rejects a request, send it again to the same provider and model in a form it accepts, repairs do not count against the circuit breaker and never switch providers. These are the global defaults, each provider can override them in its own drawer",
    "enable": "Repair rejected requests",
    "enable_hint": "Master switch: turning it off leaves every request to fail over at once",
    "thinking_signature": "Repair a stale thinking signature",
    "thinking_signature_hint":
      "Anthropic rejects a request whose thinking block carries an old or misplaced signature, those blocks are dropped and the request is sent again",
    "media_fallback": "Replace an image with a description",
    "media_fallback_hint":
      "Providers that refuse images receive a text description instead, the image itself is kept",
    "thinking_budget": "Halve an oversized thinking budget",
    "thinking_budget_hint":
      "A provider that caps the reasoning budget gets the request with the budget halved (at least 1024 tokens) so it fits",
    "codex_auto": "Codex conditional history repair",
    "codex_auto_hint":
      "History is kept and only errors the upstream names explicitly get cleaned, the reply is delivered complete, so visible output may be delayed",
    "codex_metadata": "Strip Codex's private metadata field",
    "codex_metadata_hint":
      "Only removed and the request retried when an upstream rejects the field by name",
    "thinking_fallback": "Allow a model without thinking support",
    "thinking_fallback_hint":
      "A reasoning request may go to a model that does not declare thinking support, with the reasoning controls removed. The attempt is marked degraded",
  }),
  // ------------------------------------------------------------ learned routing
  ...namespace("ml", {
    "title": "Learned routing",
    "hint":
      "When on, the trained model may re-order the provider plan, off keeps routing deterministic",
    "unavailable": "This build cannot learn; routing stays deterministic.",
    "serving": "A promoted model is re-ordering the provider plan.",
    "inert": "A model is promoted but learned routing is off, so it is not consulted.",
    "off": "No model is installed; routing stays deterministic.",
    "exploring": "exploring {pct}%",
    "no_state_dir":
      "No durable state directory is configured, so nothing survives a restart and no model can be promoted.",
    "installed": "Installed",
    "none": "none",
    "gate": "Authorised by",
    "baseline": "beating {name}",
    "paired": "{n} paired requests",
    "holdout_loss": "Holdout loss",
    "ranking": "Ranked / fell back",
    "explored": "Explored / ranked",
    "blind_explored": "Tried with no model",
    "with_no_model": "with no model, to gather evidence",
    "never_tried": "Never tried",
    "blind_spot_warning":
      "With exploration off, newly configured models get no traffic; give them top priority, or turn exploration on (which then blocks learned-model promotion).",
    "blind_spot_count": "{n} unreachable",
    "collected": "Collected",
    "samples": "samples",
    "traces": "traces",
    "criteria": "Gate criteria",
    /*
     * The nine promotion criteria, by the stable identifier the gate reports.
     *
     * `PromotionCriterion::name` is documented as stable "so a decision can be
     * reasoned about by name", which makes it a translation key rather than a
     * display string — so these are looked up by id and an id this build does not
     * know falls back to itself, which is how a criterion added by a newer backend
     * stays visible instead of rendering as a blank row.
     */
    "criterion.baseline_present": "Baseline paired",
    "criterion.paired_evidence": "Paired evidence",
    "criterion.holdout_quality": "Holdout quality",
    "criterion.routing_utility": "Routing utility",
    "criterion.selection_safety": "Selection safety",
    "criterion.success_regression": "Success regressions",
    "criterion.cost_regression": "Cost regression",
    "criterion.latency_regression": "Latency regression",
    "criterion.dataset_identity": "Dataset identity",
    /*
     * The figure a criterion was decided on. ADR-0007 asks for every criterion
     * "with the number it was decided on", so the two structured fields are
     * rendered rather than left inside the gate's English prose.
     *
     * Labelled rather than written as "measured >= threshold": the direction is a
     * property of each criterion (a cost budget is a ceiling, an evidence floor is
     * not) and asserting one direction for all nine would misstate six of them.
     */
    "criterion_value": "{measured} measured / {threshold} required",
    "history": "Promotion history",
    "promoted": "promoted",
    "rolled_back": "rolled back",
    "replay": "Replay over my traffic",
    "replaying": "Replaying…",
    "replay_none": "The replay produced no measurement.",
    "replay_records": "Records replayed",
    "replay_bound":
      "Over the most recent {n} records; more history is available beyond this window.",
    "agreement": "Agreed with production",
    "disagreements": "Disagreements / measured",
    "measured": "measured",
    "regret": "Mean regret",
    "utility_delta": "Mean observed utility delta",
    "alternatives": "Alternatives",
    "harmful": "harmful",
    "helpful": "helpful",
    "gaps": "Unusable records:",
    "rollback_action": "Roll back to the previous model",
    "rolling_back": "Rolling back…",

    "config_title": "Collection settings",
    "config_hint": "Shadow produces the samples, no samples, no learning",
    "config_unavailable": "This build cannot learn, so there is nothing to configure.",
    "shadow_enable": "Shadow evaluation",
    "shadow_enable_hint": "When off, no training samples are collected",
    "shadow_max_decisions": "Max decisions (in memory)",
    "shadow_max_decisions_hint":
      "The oldest decisions are dropped beyond this, 10000 is the default",
    "shadow_max_age": "Max age (seconds)",
    "shadow_max_age_hint": "Retention window, 604800 = 7 days",
    "routing_enable": "Learned routing",
    "routing_enable_hint":
      "When on, the promoted model may re-order the plan, promotion needs a state directory first",
    "state_dir": "State directory",
    "state_dir_hint":
      "Where traces and the active model are stored, empty keeps them in memory only, lost on restart, e.g. ml",
    "exploration": "Exploration probability",
    "exploration_hint": "0 = deterministic, >0 explores alternative candidates but blocks promotion",
    "config_shadow_off_hint": "Shadow is off, no training samples are collected",
    "config_effect": "Collecting",
    "effect_collecting": "yes — samples grow with traffic",
    "effect_idle": "no — shadow is off",
    "config_serve": "Serving",
    "serve_active": "learned model re-orders the plan",
    "serve_deterministic": "deterministic (no re-ordering)",
    "serve_blocked_hint": "Learned routing is on but no durable state directory is configured, so nothing can be promoted or survive a restart",

    // ----------------------------------------------- learned routing: collection
    //
    // The state in which the stack is switched on and learning nothing is silent,
    // healthy everywhere, and only visible in these counters. Nothing in the
    // configuration, the status document or the promotion endpoint declares the
    // prerequisite, so the panel that shows the counters has to say it.
    "learning_blocked":
      "Learned routing is on but Shadow evaluation is off, so no samples are collected ({n} requests dropped); turn Shadow evaluation on.",
    "learning_blocked_short": "Learning is blocked",
    "ingested": "Requests stored",
    "dropped_no_decision": "Discarded for want of a decision",

    // -------------------------------------------- learned routing: promotion round
    //
    // Judging and installing are rendered as two buttons on purpose. A single
    // "promote" would collapse the distinction the backend makes load-bearing,
    // and the consequence of getting it wrong is a different model serving every
    // request that follows.
    "round": "Promotion round",
    "round_hint":
      "Train a candidate from the recorded history and let the gate judge it against the baseline, nothing is installed or scheduled automatically",
    "round_judge": "Judge a candidate",
    "round_judging": "Judging…",
    "round_install": "Install the authorised candidate",
    "round_installing": "Installing…",
    "round_install_hint":
      "Available once the gate authorizes a candidate, changes which model serves later requests",
    "round_none": "No round could be run.",
    "round_records": "Records read",
    "round_candidate": "Candidate",
    "round_choices": "What the candidate would have chosen",
    "round_single_choice":
      "The candidate chose the same option on every request, so it is not a learned ranking.",
    "round_serving_now": "Serving now",
    "round_deterministic": "Routing is deterministic",
    "verdict": "Verdict",
    "verdict_promoted": "promoted",
    "verdict_rejected": "rejected",
    "verdict_blocked": "blocked",
    "round_error": "The round was judged but could not be installed",

    // ------------------------------------------------ learned routing: the log
    //
    // Deletion is an operator's decision and never automatic: the round trains
    // from the whole log, so a retention policy firing on its own would silently
    // change what the next model learns. The dialog states that consequence.
    "log": "Recorded history",
    "log_hint":
      "The evidence rounds train from, retention is manual and nothing changes the next model on its own",
    "log_records": "Records",
    "log_size": "On disk",
    "log_path": "File",
    "log_unreadable": "The log could not be counted, so this is not a count of zero.",
    "log_appended": "Appended",
    "log_refused": "Refused",
    "log_io_errors": "Write errors",
    "log_empty": "No history has been recorded yet.",
    "log_clear": "Delete recorded history",
    "log_clearing": "Deleting…",
    "log_cleared": "Deleted {bytes} of recorded history.",
    "log_clear_nothing": "There was nothing recorded to delete.",
  }),
  "confirm.clear_traces": "Delete recorded history",
  "confirm.clear_traces_body":
    "The {n} recorded requests are deleted permanently. Later rounds train only on records written after this.",
  "bytes.value": "{n} bytes",
} as const;

export type TKey = keyof typeof en;
export type Dict = Record<TKey, string>;
