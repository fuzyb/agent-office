// Snapshots are read-only. The preview and the tests deep-freeze every snapshot they hand to the
// panels, so any write to one throws instead of silently changing shared state.
export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
  }
  return value;
}
