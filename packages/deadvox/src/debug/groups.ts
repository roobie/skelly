export type GroupId =
  | 'player'
  | 'mannequin'
  | 'spawn-ai'
  | 'drive'
  | 'time'
  | 'rendering'
  | 'look'
  | 'weathering'
  | 'post'
  | 'lighting'
  | 'atmosphere'
  | 'diagnostics'
  | 'live-readouts'
  | 'capture';

interface GroupDef {
  readonly id: GroupId;
  readonly title: string;
  readonly parent?: GroupId;
  readonly defaultClosed?: boolean;
  readonly headerReadout?: 'fps';
  readonly requiresRendering?: boolean;
}

/** @internal Exported for grouping contract tests. */
export const DEBUG_GROUPS: readonly GroupDef[] = [
  { id: 'player', title: 'Player' },
  { id: 'spawn-ai', title: 'Spawn and AI' },
  { id: 'drive', title: 'Drive spike' },
  { id: 'time', title: 'Time' },
  { id: 'rendering', title: 'Rendering' },
  { id: 'look', title: 'Look', parent: 'rendering', requiresRendering: true },
  { id: 'post', title: 'Post', parent: 'rendering', requiresRendering: true },
  { id: 'lighting', title: 'Lighting', parent: 'rendering', requiresRendering: true },
  { id: 'atmosphere', title: 'Atmosphere', parent: 'rendering', requiresRendering: true },
  { id: 'weathering', title: 'Weathering', parent: 'rendering' },
  { id: 'diagnostics', title: 'Diagnostics', headerReadout: 'fps' },
  { id: 'live-readouts', title: 'Live readouts', parent: 'diagnostics', defaultClosed: true },
  { id: 'capture', title: 'Capture and share' },
  { id: 'mannequin', title: 'Mannequin' },
];

export interface GroupedAction {
  readonly key: string;
  readonly label: string;
  readonly group: GroupId;
}

export interface ActionGroup<T> {
  readonly def: GroupDef;
  readonly actions: T[];
  readonly children: ActionGroup<T>[];
}

/** Returns only populated branches; extra controls participate in the same visibility rule as actions. */
export const actionsByGroup = <T extends { readonly group: GroupId }>(
  actions: readonly T[],
  extras: ReadonlySet<GroupId> = new Set(),
  rendering = true,
): ActionGroup<T>[] => {
  const childrenOf = (parent?: GroupId): ActionGroup<T>[] =>
    DEBUG_GROUPS.filter((def) => def.parent === parent && (rendering || !def.requiresRendering)).flatMap((def) => {
      const owned = actions.filter((action) => action.group === def.id);
      const children = childrenOf(def.id);
      return owned.length > 0 || children.length > 0 || extras.has(def.id) ? [{ def, actions: owned, children }] : [];
    });
  return childrenOf();
};

const STORAGE_KEY = 'skelly.debug-groups-closed';
export type GroupStorage = Pick<Storage, 'getItem' | 'setItem'>;
const KNOWN_IDS = new Set<string>(DEBUG_GROUPS.map((def) => def.id));
const defaults = (): Set<GroupId> => new Set(DEBUG_GROUPS.filter((def) => def.defaultClosed).map((def) => def.id));

export const readClosedGroups = (storage?: GroupStorage): Set<GroupId> => {
  try {
    const text = (storage ?? globalThis.localStorage)?.getItem(STORAGE_KEY);
    if (text === null || text === undefined) {
      return defaults();
    }
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) {
      return defaults();
    }
    return new Set(parsed.filter((id): id is GroupId => typeof id === 'string' && KNOWN_IDS.has(id)));
  } catch {
    return defaults();
  }
};

export const writeClosedGroups = (closed: ReadonlySet<GroupId>, storage?: GroupStorage): void => {
  try {
    const ids = DEBUG_GROUPS.map((def) => def.id).filter((id) => closed.has(id));
    (storage ?? globalThis.localStorage)?.setItem(STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Storage can be unavailable in private or sandboxed contexts.
  }
};
