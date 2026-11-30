/**
 * Total random-choice helpers.
 *
 * `arr[Math.floor(Math.random() * arr.length)]` is typed `T | undefined` under
 * `noUncheckedIndexedAccess`, and is genuinely undefined for an empty array —
 * which used to surface as a blank coaching message rather than an error.
 * These helpers make the empty case explicit at the call site.
 */

/** Pick a uniformly random element, or `undefined` if the array is empty. */
export function pickRandom<T>(items: readonly T[]): T | undefined {
  if (items.length === 0) return undefined;
  return items[Math.floor(Math.random() * items.length)];
}

/**
 * Pick a uniformly random element, falling back to `fallback` when the array is
 * empty. Use where a string must always be produced (user-facing copy).
 */
export function pickRandomOr<T>(items: readonly T[], fallback: T): T {
  return pickRandom(items) ?? fallback;
}

/**
 * Pick a random element that is not at `avoidIndex`, so consecutive calls do not
 * repeat. Falls back to any element when the array has fewer than two entries.
 */
export function pickRandomAvoiding<T>(items: readonly T[], avoidIndex: number): { value: T; index: number } | undefined {
  if (items.length === 0) return undefined;
  if (items.length === 1) {
    const only = items[0] as T;
    return { value: only, index: 0 };
  }
  let index = Math.floor(Math.random() * items.length);
  while (index === avoidIndex) {
    index = Math.floor(Math.random() * items.length);
  }
  return { value: items[index] as T, index };
}
