// Ownership boundary for API data. Everything the server keeps, logs, emits or serves, and
// everything a ClientStore holds, is a detached, deep-frozen copy: no caller, listener or
// renderer can change authoritative state by mutating an object it was handed or that it
// handed in. In strict-mode code (every ES module) such a mutation throws a TypeError.
//
// API data is plain JSON (objects, arrays, strings, finite numbers, booleans, null), so the
// copy is a simple recursive clone with no runtime dependency.

export type DeepReadonly<T> =
  T extends (infer U)[] ? readonly DeepReadonly<U>[]
  : T extends readonly (infer U)[] ? readonly DeepReadonly<U>[]
  : T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
  : T;

function copy(v: unknown, path: string): unknown {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new TypeError(`${path}: not a finite number`);
    return v;
  }
  if (Array.isArray(v)) return Object.freeze(v.map((x, i) => copy(x, `${path}[${i}]`)));
  if (typeof v === 'object') {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) throw new TypeError(`${path}: not a plain object`);
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (x !== undefined) out[k] = copy(x, `${path}.${k}`);
    }
    return Object.freeze(out);
  }
  throw new TypeError(`${path}: ${typeof v} is not API data`);
}

/** A detached, deep-frozen copy of plain API data. The input is never modified or retained. */
export function own<T>(value: T): DeepReadonly<T> {
  return copy(value, '$') as DeepReadonly<T>;
}
