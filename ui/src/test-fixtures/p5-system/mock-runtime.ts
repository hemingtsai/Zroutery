import { createDeepLinkHandlers } from "./handlers/deep-link";

export type MockHandlers = Record<
  string,
  (args: any) => unknown | Promise<unknown>
>;

/** Install the Tauri IPC globals consumed by the browser mock page. */
export function installMockRuntime(
  handlers: MockHandlers,
  allocateCallbackId: () => number,
): void {
  const callbacks = new Map<number, (payload: any) => void>();
  const deepLinks = createDeepLinkHandlers(allocateCallbackId, callbacks, new URLSearchParams(window.location?.search ?? "").get("mockDeepLink"));
  Object.assign(handlers, deepLinks.handlers);
  window.addEventListener?.("zroutery://deep-link", (event) => deepLinks.receive((event as CustomEvent<unknown>).detail));

  (window as any).__TAURI_INTERNALS__ = {
    invoke(cmd: string, args?: any): Promise<unknown> {
      const handler = handlers[cmd];
      if (!handler) {
        console.warn("[mock-bridge] no fixture for", cmd, args);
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
