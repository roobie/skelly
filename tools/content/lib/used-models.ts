import layout from './model-free-layout.json' with { type: 'json' };

function references([key, value]: [string, unknown]): string[] {
  if (key === 'model' && typeof value === 'string') {
    return [value];
  }
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  if (key === 'overTorso' || key === 'models') {
    return Object.values(value).filter((id) => typeof id === 'string');
  }
  return Object.entries(value).flatMap(references);
}

/** Admit only the index rows named by a consumer, preserving release order. */
export function usedModels<T extends { readonly id: string }>(index: readonly T[], consumers: readonly object[]): T[] {
  // Layout places content by id, never by model. If its schemas admit model references, admission must follow.
  const fields = consumers.flatMap((pack) => Object.entries(pack).filter(([key]) => !Object.hasOwn(layout, key)));
  const used = new Set(fields.flatMap(references));
  return index.filter((model) => used.has(model.id));
}
