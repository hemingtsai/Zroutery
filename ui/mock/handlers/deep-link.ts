const DEEP_LINK_EVENT = "zroutery://deep-link";

/** A mock shell's last link and event subscriptions, not a second router. */
export function createDeepLinkHandlers(
  allocateCallbackId: () => number,
  callbacks: Map<number, (payload: unknown) => void>,
  initial: string | null,
) {
  let current: string | null = null;
  const listeners = new Map<number, { event: string; handler: number }>();
  const receive = (payload: unknown) => {
    if (typeof payload !== "string") return;
    try { if (new URL(payload).protocol !== "zroutery:") return; }
    catch { return; }
    current = payload;
    for (const [id, listener] of listeners) {
      if (listener.event === DEEP_LINK_EVENT) callbacks.get(listener.handler)?.({ event: DEEP_LINK_EVENT, id, payload });
    }
  };
  receive(initial);
  return {
    receive,
    handlers: {
      deep_link_current: () => current,
      "plugin:event|listen": ({ event, handler }: { event: string; handler: number }) => {
        const id = allocateCallbackId();
        listeners.set(id, { event, handler });
        return id;
      },
      "plugin:event|unlisten": ({ event, eventId }: { event: string; eventId: number }) => {
        const listener = listeners.get(eventId);
        if (listener && listener.event === event) {
          callbacks.delete(listener.handler);
          listeners.delete(eventId);
        }
        return null;
      },
    },
  };
}
