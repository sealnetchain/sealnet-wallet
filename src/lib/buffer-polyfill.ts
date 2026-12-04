import { Buffer as BufferPolyfill } from "buffer";

const g = globalThis as typeof globalThis & { Buffer?: typeof BufferPolyfill };

if (typeof g.Buffer === "undefined") {
  g.Buffer = BufferPolyfill;
}

if (typeof window !== "undefined") {
  const w = window as Window & { Buffer?: typeof BufferPolyfill };
  if (typeof w.Buffer === "undefined") {
    w.Buffer = BufferPolyfill;
  }
}
