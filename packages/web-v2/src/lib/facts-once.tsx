// Each fact once per page (ISS-496, REQ-43 BC-5): a sentence a page draws more than once ("Master ·
// resume once: <why>", the stuck banner's effect, the answered card, the question's hold line) is
// drawn once on the page and left out after it. The page wraps its body in `<FactsOnce>`; a component
// that draws a fact asks `useFactOnce(text, rank)` and draws it only on true. The component of the
// lowest rank owns a fact (the page's Now line is 0, a banner 1, a card 2), the first to ask among
// equals, whichever arrives first: a read that lands later still takes the fact over.

import { createContext, type ReactNode, use, useEffect, useId, useState, useSyncExternalStore } from "react";

interface Claim {
  id: string;
  rank: number;
}

class Registry {
  private owners = new Map<string, Claim[]>();
  private listeners = new Set<() => void>();
  version = 0;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getVersion = () => this.version;

  private changed() {
    this.version += 1;
    for (const l of this.listeners) l();
  }

  claim(key: string, id: string, rank: number) {
    const list = this.owners.get(key) ?? [];
    if (!list.some((c) => c.id === id)) list.push({ id, rank });
    this.owners.set(key, list);
    this.changed();
  }

  release(key: string, id: string) {
    const list = (this.owners.get(key) ?? []).filter((c) => c.id !== id);
    if (list.length === 0) this.owners.delete(key);
    else this.owners.set(key, list);
    this.changed();
  }

  /** Whether `id` owns `key`: the lowest rank, the earliest claim among equals; true while nobody has claimed it. */
  owns(key: string, id: string): boolean {
    const list = this.owners.get(key);
    if (!list || list.length === 0) return true;
    const best = list.reduce((a, b) => (b.rank < a.rank ? b : a));
    return best.id === id;
  }
}

const FactsContext = createContext<Registry | null>(null);

/** The fact a line carries: what follows its last ": " when that is a clause of its own, else the whole line, lowercased. */
export function factKey(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim().toLowerCase();
  const tail = flat.slice(flat.lastIndexOf(": ") + 2);
  return tail.split(" ").length >= 4 ? tail : flat;
}

export function FactsOnce({ children }: { children: ReactNode }) {
  const [registry] = useState(() => new Registry());
  return <FactsContext value={registry}>{children}</FactsContext>;
}

const NEVER = () => 0;
const NO_SUBSCRIBE = () => () => undefined;

/** Whether this component may draw `text`. Always true outside a `<FactsOnce>` and for a null text; false for a repeat of a fact another component of lower rank (or the same rank, earlier) owns. */
export function useFactOnce(text: string | null | undefined, rank = 2): boolean {
  const registry = use(FactsContext);
  const id = useId();
  const key = text ? factKey(text) : null;
  useSyncExternalStore(registry?.subscribe ?? NO_SUBSCRIBE, registry?.getVersion ?? NEVER, NEVER);
  useEffect(() => {
    if (!registry || !key) return;
    registry.claim(key, id, rank);
    return () => registry.release(key, id);
  }, [registry, key, id, rank]);
  if (!registry || !key) return true;
  return registry.owns(key, id);
}
