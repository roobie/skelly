// The debug panel's groups, their open/closed state, and the catalogue of keys and URL parameters.
//
// Binding labels resolve through the registry so collapsing a group cannot preserve a stale shortcut.

export type GroupId =
  | 'tools'
  | 'mannequin'
  | 'drive'
  | 'survival'
  | 'attributes'
  | 'shamblers'
  | 'time'
  | 'look'
  | 'weathering'
  | 'post'
  | 'lighting'
  | 'atmosphere'
  | 'diagnostics'
  | 'share';

export interface GroupDef {
  readonly id: GroupId;
  readonly title: string;
  /** Shown in the header in place of the keys, for a group with no key actions. */
  readonly hint?: string;
  /** The panel leaves the group out while it has no action, for tools that exist only on request. */
  readonly hideWhenEmpty?: boolean;
}

/**
 * The panel's groups, in order.
 * @internal Exported for tests.
 */
export const DEBUG_GROUPS: readonly GroupDef[] = [
  { id: 'tools', title: 'Tools' },
  { id: 'mannequin', title: 'Mannequin', hideWhenEmpty: true },
  { id: 'drive', title: 'Drive spike' },
  { id: 'survival', title: 'Survival' },
  { id: 'attributes', title: 'Attributes', hint: 'innate values · saved' },
  { id: 'shamblers', title: 'Zombies' },
  { id: 'time', title: 'Time' },
  { id: 'look', title: 'Look' },
  { id: 'weathering', title: 'Weathering' },
  { id: 'post', title: 'Post-processing' },
  { id: 'lighting', title: 'Lighting' },
  { id: 'atmosphere', title: 'Atmosphere' },
  { id: 'diagnostics', title: 'Diagnostics' },
  { id: 'share', title: 'Share', hint: 'address bar · JSON' },
];

/** The part of an action the grouping needs. */
export interface GroupedAction {
  readonly key: string;
  readonly label: string;
  readonly group: GroupId;
}

/** The actions of each group, in the table's order; every group is listed, a group with no action with an empty list. */
export const actionsByGroup = <T extends { readonly group: GroupId }>(
  actions: readonly T[],
): { def: GroupDef; actions: T[] }[] =>
  DEBUG_GROUPS.map((def) => ({ def, actions: actions.filter((action) => action.group === def.id) }));

/** What a group header shows: its keys, or its hint when it has none. */
export const keysAtAGlance = (def: GroupDef, actions: readonly { readonly key: string }[]): string => {
  const keys = actions.map((action) => action.key).filter(Boolean);
  return keys.length > 0 ? keys.join(' · ') : (def.hint ?? '');
};

const STORAGE_KEY = 'skelly.debug-groups-closed';

export type GroupStorage = Pick<Storage, 'getItem' | 'setItem'>;

const KNOWN_IDS = new Set<string>(DEBUG_GROUPS.map((def) => def.id));

/** The groups the operator collapsed in this browser; none (all open) when nothing is stored or storage fails. */
export const readClosedGroups = (storage?: GroupStorage): Set<GroupId> => {
  try {
    const text = (storage ?? globalThis.localStorage)?.getItem(STORAGE_KEY);
    const parsed: unknown = text ? JSON.parse(text) : [];
    if (!Array.isArray(parsed)) {
      return new Set();
    }
    return new Set(parsed.filter((id): id is GroupId => typeof id === 'string' && KNOWN_IDS.has(id)));
  } catch {
    return new Set();
  }
};

/** Remembers the collapsed groups, in the order of the panel; a storage failure is ignored (the state then lasts the session). */
export const writeClosedGroups = (closed: ReadonlySet<GroupId>, storage?: GroupStorage): void => {
  try {
    const ids = DEBUG_GROUPS.map((def) => def.id).filter((id) => closed.has(id));
    (storage ?? globalThis.localStorage)?.setItem(STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Storage can be unavailable in private or sandboxed contexts.
  }
};
