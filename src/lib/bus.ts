import type { CapturedRequest } from "../db.js";

type Listener = (request: CapturedRequest) => void;

/**
 * In-process pub/sub connecting the ingest path to live SSE subscribers.
 * Single-node by design — the same boundary as the SQLite storage; a
 * multi-node deployment would swap this for a shared broker.
 */
export class InboxBus {
  private readonly listeners = new Map<string, Set<Listener>>();

  subscribe(inboxId: string, listener: Listener): () => void {
    let set = this.listeners.get(inboxId);
    if (!set) {
      set = new Set();
      this.listeners.set(inboxId, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(inboxId);
    };
  }

  publish(request: CapturedRequest): void {
    const set = this.listeners.get(request.inboxId);
    if (!set) return;
    for (const listener of set) listener(request);
  }

  subscriberCount(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }
}
