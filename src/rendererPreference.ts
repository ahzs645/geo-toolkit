/** Renderer identity belongs to the host's catalogue, independent of display labels. */
export type RendererPreference<Id extends string> = 'auto' | 'own' | Id

export function parsePreference<Id extends string>(raw: unknown, engines: readonly Id[]): RendererPreference<Id> {
  if (raw === 'own' || raw === 'auto') return raw
  return typeof raw === 'string' && (engines as readonly string[]).includes(raw) ? (raw as Id) : 'auto'
}

export function rendererOrder<Id extends string>(
  engines: readonly Id[],
  preference: RendererPreference<Id>,
): readonly Id[] {
  if (preference === 'own' || !engines.length) return []
  return preference === 'auto' ? engines : [preference as Id]
}
