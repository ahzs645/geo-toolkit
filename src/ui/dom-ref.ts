/**
 * A ref a component reads but never assigns. Structural, so it accepts both React 18's
 * `RefObject<T>` and React 19's `RefObject<T | null>` (the types `useRef<T>(null)` returns in
 * each) and still passes as a JSX `ref` under either version's types. `RefObject<T | null>` would
 * not: React 18's types reject it as a `ref`.
 */
export type DomRef<T> = { readonly current: T | null }
