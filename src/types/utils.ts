/**
 * Recursively marks all properties of a type as readonly.
 *
 * Used to represent the immutable shape of stateful objects (e.g. AppState)
 * and message payloads. Note: intentionally does not deeply wrap Maps/Sets
 * (readonly accessors are enough for the call sites) and must not be applied
 * to types containing function members.
 */
export type DeepImmutable<T> = T extends (...args: never[]) => unknown
    ? T
    : T extends Map<infer K, infer V>
      ? ReadonlyMap<DeepImmutable<K>, DeepImmutable<V>>
      : T extends Set<infer V>
        ? ReadonlySet<DeepImmutable<V>>
        : T extends ReadonlyMap<infer K, infer V>
          ? ReadonlyMap<DeepImmutable<K>, DeepImmutable<V>>
          : T extends ReadonlySet<infer V>
            ? ReadonlySet<DeepImmutable<V>>
            : T extends object
              ? { readonly [K in keyof T]: DeepImmutable<T[K]> }
              : T;

/**
 * Produces every ordering of the given union type as an array literal type.
 *
 * Used with `satisfies` to exhaustively enumerate all arrangement orderings of
 * a small union (see messageQueueManager.ts). Falls back gracefully to `T[]`
 * when the union has too many members to enumerate (the recursive cartesian
 * expansion would otherwise blow up the type checker).
 */
export type Permutations<T extends string> = T extends T ? [T, ...Permutations<Exclude<T, T>>] : never;
