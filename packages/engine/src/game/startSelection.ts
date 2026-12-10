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
  | { kind: 'debug-only-start'; id: string };

export type StartSelection = StartDef | StartRefusal;

export const startRefusal = <Selection>(selection: Selection): selection is Extract<Selection, StartRefusal> =>
  typeof selection === 'object' && selection !== null && 'kind' in selection;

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

/** The site's one default start, or none when content authors none for it; several are a content error. */
export const siteDefaultStart = (content: StartupContent, site: string, debug = false): StartDef | undefined => {
  const starts = [...content.registry.starts.values()].filter(
    (start) => start.defaultForSite && start.site === site && (!start.debugOnly || debug),
  );
  if (starts.length > 1) {
    throw new Error(`Site "${site}" requires one authored default start`);
  }
  return starts[0];
};

export const startForSite = (content: StartupContent, site: string, debug = false): StartDef => {
  const start = siteDefaultStart(content, site, debug);
  if (!start) {
    throw new Error(`Site "${site}" requires one authored default start`);
  }
  return start;
};
