import * as matchers from "@testing-library/jest-dom/matchers";
import { beforeEach, expect } from "vitest";

expect.extend(matchers);

beforeEach(() => {
  if (typeof navigator === "undefined") return;
  const held = new Set<string>();
  const releases = new Map<string, Promise<void>>();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      async request<T>(name: string, options: LockOptions, run: LockGrantedCallback<T>) {
        while (held.has(name)) {
          if (options.ifAvailable) return run(null);
          await releases.get(name);
          if (options.signal?.aborted) throw new DOMException("Cancelled", "AbortError");
        }
        held.add(name);
        let release!: () => void;
        releases.set(name, new Promise<void>((resolve) => { release = resolve; }));
        try { return await run({ name, mode: "exclusive" }); }
        finally { held.delete(name); releases.delete(name); release(); }
      },
    },
  });
});
