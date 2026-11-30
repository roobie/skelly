import type { StartDef } from '../core/schema/starts.ts';
import type { StartupContent } from './bundledContent.ts';

/**
 * The start a run begins from: the start mod's row, else the default the last admitted pack names, so a scenario
 * loaded through `mods` comes before the product entry pack. Why: `packages/deadvox/docs/url-mods.md`, "Start mod".
 */
export const runStartId = (content: StartupContent): string | undefined =>
  content.startModStart ?? content.defaultStart;

/**
 * A practice run begins from a start row whose site carries practice, so the game knows it from the loaded content,
 * not from the link that loaded it.
 */
export const isPracticeStart = (registry: StartupContent['registry'], startId: string): boolean => {
  const start = registry.starts.get(startId);
  return start !== undefined && registry.layouts.get(start.site)?.practice !== undefined;
};

export type StartRefusal =
  | { kind: 'missing-entry-default' }
  | { kind: 'unknown-start'; id: string }
  | { kind: 'debug-only-start'; id: string }
  | { kind: 'site-default'; site: string };

export type StartSelection = StartDef | StartRefusal;

export const startRefusal = (selection: StartSelection): selection is StartRefusal => 'kind' in selection;

/** Selects a link's start without turning an expected refusal into an exception. */
export const selectStart = (content: StartupContent, id: string | undefined, debug = false): StartSelection => {
  if (id === undefined) {
    return { kind: 'missing-entry-default' };
  }
  const start = content.registry.starts.get(id);
  if (!start) {
    return { kind: 'unknown-start', id };
  }
  return start.debugOnly && !debug ? { kind: 'debug-only-start', id } : start;
};

export const requireStart = (content: StartupContent, id: string | undefined, debug = false): StartDef => {
  const selected = selectStart(content, id, debug);
  if (startRefusal(selected)) {
    throw new Error(`No admitted playable start "${id ?? '(entry default missing)'}"`);
  }
  return selected;
};

export const selectStartForSite = (content: StartupContent, site: string, debug = false): StartSelection => {
  const starts = [...content.registry.starts.values()].filter(
    (start) => start.defaultForSite && start.site === site && (!start.debugOnly || debug),
  );
  return starts.length === 1 ? starts[0]! : { kind: 'site-default', site };
};

export const startForSite = (content: StartupContent, site: string, debug = false): StartDef => {
  const selected = selectStartForSite(content, site, debug);
  if (startRefusal(selected)) {
    throw new Error(`Site "${site}" requires one authored default start`);
  }
  return selected;
};
