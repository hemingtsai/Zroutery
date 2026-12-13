import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invokeCommand } from "./commands";

/** Desktop-shell identity for the independent tray panel webview. */
export const TRAY_PANEL_WINDOW_LABEL = "tray-panel";
export const TRAY_PANEL_ROUTE = "index.html?mode=tray-panel";

/**
 * Tray actions that change the gateway state. The tray has no snapshot to
 * return and the window is very likely hidden when it is used, so the new
 * state is announced and every window re-reads it; without this the page
 * keeps drawing the state it loaded when it first opened. The name mirrors
 * `GATEWAY_STATE_EVENT` in `src-tauri/src/tray.rs`.
 */
export const GATEWAY_STATE_EVENT = "zroutery://gateway-state-changed";

export function onGatewayStateChanged(handler: () => void): Promise<UnlistenFn> {
  return listen(GATEWAY_STATE_EVENT, () => handler());
}

/**
 * Configuration changed in another window. The event is only an invalidation
 * signal: no configuration (and therefore no secret-bearing payload) crosses
 * it. Pages should re-read a snapshot when handling it so this window receives
 * the latest config and `config_revision`; that listener handoff remains page
 * work rather than bridge behavior.
 */
export const CONFIG_STATE_EVENT = "zroutery://config-state-changed";

export function onConfigStateChanged(handler: () => void): Promise<UnlistenFn> {
  return listen<void>(CONFIG_STATE_EVENT, () => handler());
}

/**
 * A `zroutery://` link, handed over from the desktop shell.
 *
 * The name is a pair with `DEEP_LINK_EVENT` in `src-tauri/src/shell.rs`, the
 * same way `GATEWAY_STATE_EVENT` is a pair with the one in `tray.rs`. The
 * payload is the URL as a string, because the shell does not know what the
 * pages are called — that is the window layer's business, and the shell is
 * the one that has to keep working when the window does not exist yet.
 */
export const DEEP_LINK_EVENT = "zroutery://deep-link";

export function onDeepLink(handler: (url: string) => void): Promise<UnlistenFn> {
  return listen(DEEP_LINK_EVENT, (event) => handler(String(event.payload ?? "")));
}

/**
 * The link that started this application, if one did.
 *
 * A link that arrives while the application is already running is delivered as
 * an event, and the listener above catches it. A link that *started* the
 * application is announced before the dashboard has finished loading, so there
 * is no listener yet and the event goes to nobody. The shell keeps it, and
 * this asks for it — which is what makes "open this application with a link"
 * and "the application was already running" land on the same page.
 */
export function deepLinkCurrent(): Promise<string | null> {
  return invokeCommand<string | null>("deep_link_current");
}
