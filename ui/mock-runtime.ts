import { createDeepLinkHandlers } from "./mock/handlers/deep-link";

export type MockHandlers = Record<
  string,
  (args: any) => unknown | Promise<unknown>
>;

/** Refuse overlapping groups before installing or executing any fixture. */
export function composeMockHandlers(...groups: MockHandlers[]): MockHandlers {
  const handlers: MockHandlers = Object.create(null);
  for (const group of groups) for (const [command, handler] of Object.entries(group)) {
    if (Object.hasOwn(handlers, command)) throw new Error(`mock-bridge: duplicate fixture for ${command}`);
    if (typeof handler !== "function") throw new Error(`mock-bridge: invalid fixture for ${command}`);
    handlers[command] = handler;
  }
  return handlers;
}

/** Install the Tauri IPC globals consumed by the browser mock page. */
export function installMockRuntime(
  handlers: MockHandlers,
  allocateCallbackId: () => number,
): void {
  const callbacks = new Map<number, (payload: any) => void>();
  const deepLinks = createDeepLinkHandlers(allocateCallbackId, callbacks, new URLSearchParams(window.location?.search ?? "").get("mockDeepLink"));
  composeMockHandlers(handlers, deepLinks.handlers);
  Object.assign(handlers, deepLinks.handlers);
  window.addEventListener?.("zroutery://deep-link", (event) => deepLinks.receive((event as CustomEvent<unknown>).detail));

  (window as any).__TAURI_INTERNALS__ = {
    invoke(cmd: string, args?: any): Promise<unknown> {
      const handler = Object.hasOwn(handlers, cmd) ? handlers[cmd] : undefined;
      if (typeof handler !== "function") {
        console.warn("[mock-bridge] no fixture for", cmd);
        return Promise.reject(new Error(`mock-bridge: no fixture for ${cmd}`));
      }
      return Promise.resolve(handler(args ?? {}));
    },
    transformCallback(callback: (payload: any) => void): number {
      const id = allocateCallbackId();
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback(id: number): void {
      callbacks.delete(id);
    },
    convertFileSrc(path: string): string {
      return path;
    },
  };

  (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener() {},
  };

  console.info("[mock-bridge] installed; commands:", Object.keys(handlers).length);
}
