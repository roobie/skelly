import type { Vec3 } from './coords.ts';
import { memberKeysMatch } from './savedParticipation.ts';
import {
  DISCOVERY_EVENTS,
  type DiscoveryEvent,
  emptyDiscovery,
  type ScenarioDiscoveryState,
} from './scenarioDiscovery.ts';
import { freezeSnapshot } from './snapshotData.ts';

export interface ScenarioRunState {
  scenario: string;
  startedAtGameTimestamp: number;
  completedAtGameTimestamp: number | null;
  activeRealSeconds: number;
  distanceMetres: number;
  firstFurnitureReadAtGameTimestamp: number | null;
  firstLadderUseAtGameTimestamp: number | null;
  discovery: ScenarioDiscoveryState;
  ruleMembers: string[];
  ruleAnchorsAtGameTimestamp: Record<string, number>;
  eventsFiredAtGameTimestamp: Record<string, number>;
}

type WorldHistory = Pick<
  ScenarioRunState,
  | 'scenario'
  | 'startedAtGameTimestamp'
  | 'completedAtGameTimestamp'
  | 'ruleMembers'
  | 'ruleAnchorsAtGameTimestamp'
  | 'eventsFiredAtGameTimestamp'
>;
type CharacterRun = Omit<ScenarioRunState, keyof WorldHistory>;

const freshCharacterRun = (): CharacterRun => ({
  activeRealSeconds: 0,
  distanceMetres: 0,
  firstFurnitureReadAtGameTimestamp: null,
  firstLadderUseAtGameTimestamp: null,
  discovery: emptyDiscovery(),
});

const discoveryTimestamps = (state: ScenarioDiscoveryState): (number | null)[] => {
  if (!state || DISCOVERY_EVENTS.some((event) => !(event in state))) {
    throw new Error('Invalid scenario discovery');
  }
  return DISCOVERY_EVENTS.map((event) => state[event]);
};

const ruleTimestamps = (state: ScenarioRunState): number[] => {
  const { ruleMembers: members, ruleAnchorsAtGameTimestamp: anchors, eventsFiredAtGameTimestamp: fired } = state;
  if (!fired || typeof fired !== 'object') {
    throw new Error('Invalid scenario events');
  }
  if (
    !(anchors && memberKeysMatch(members, Object.keys(anchors))) ||
    Object.entries(fired).some(([id, timestamp]) => !members.includes(id) || timestamp < anchors[id]!)
  ) {
    throw new Error('Invalid scenario rule membership');
  }
  return [...Object.values(anchors), ...Object.values(fired)];
};

export const assertScenarioRun = (
  state: ScenarioRunState | null,
  { calendar, dead, scenario }: { calendar: number; dead: boolean; scenario?: string },
): void => {
  if (state === null) {
    if (scenario !== undefined) {
      throw new Error('Missing scenario run');
    }
    return;
  }
  if (
    !state ||
    typeof state.scenario !== 'string' ||
    !state.scenario ||
    (scenario !== undefined && scenario !== state.scenario) ||
    !Number.isFinite(state.startedAtGameTimestamp) ||
    state.startedAtGameTimestamp > calendar ||
    !Number.isFinite(state.activeRealSeconds) ||
    state.activeRealSeconds < 0 ||
    !Number.isFinite(state.distanceMetres) ||
    state.distanceMetres < 0
  ) {
    throw new Error('Invalid scenario run');
  }
  for (const timestamp of [
    ...discoveryTimestamps(state.discovery),
    ...ruleTimestamps(state),
    state.completedAtGameTimestamp,
    state.firstFurnitureReadAtGameTimestamp,
    state.firstLadderUseAtGameTimestamp,
  ]) {
    if (
      timestamp !== null &&
      (!Number.isFinite(timestamp) ||
        timestamp < state.startedAtGameTimestamp ||
        timestamp > calendar ||
        (state.completedAtGameTimestamp !== null && timestamp > state.completedAtGameTimestamp))
    ) {
      throw new Error('Invalid scenario run timestamp');
    }
  }
  if (dead && state.completedAtGameTimestamp !== null) {
    throw new Error('Dead attempt cannot be won');
  }
};

export class ScenarioRun {
  private readonly history: WorldHistory;
  private character: CharacterRun;
  constructor(
    scenario: string,
    calendar: number,
    restored?: ScenarioRunState | null,
    { rules = [], dead = false }: { rules?: readonly string[]; dead?: boolean } = {},
  ) {
    if (new Set(rules).size !== rules.length || rules.some((id) => !id)) {
      throw new Error('Invalid scenario rule definitions');
    }
    if (restored !== undefined) {
      assertScenarioRun(restored, { calendar, dead, scenario });
      if (restored?.ruleMembers.some((id) => !rules.includes(id))) {
        throw new Error('Unknown scenario rule member');
      }
    }
    if (restored) {
      const {
        scenario: id,
        startedAtGameTimestamp,
        completedAtGameTimestamp,
        ruleMembers,
        ruleAnchorsAtGameTimestamp,
        eventsFiredAtGameTimestamp,
        ...character
      } = structuredClone(restored);
      this.history = {
        scenario: id,
        startedAtGameTimestamp,
        completedAtGameTimestamp,
        ruleMembers,
        ruleAnchorsAtGameTimestamp,
        eventsFiredAtGameTimestamp,
      };
      this.character = character;
    } else {
      this.history = {
        scenario,
        startedAtGameTimestamp: calendar,
        completedAtGameTimestamp: null,
        ruleMembers: [...rules],
        ruleAnchorsAtGameTimestamp: Object.fromEntries(rules.map((id) => [id, calendar])),
        eventsFiredAtGameTimestamp: {},
      };
      this.character = freshCharacterRun();
    }
  }
  replaceCharacter(): void {
    this.character = freshCharacterRun();
  }
  get won(): boolean {
    return this.history.completedAtGameTimestamp !== null;
  }
  get startedAt(): number {
    return this.history.startedAtGameTimestamp;
  }
  ruleAnchor(rule: string): number | undefined {
    return Object.hasOwn(this.history.ruleAnchorsAtGameTimestamp, rule)
      ? this.history.ruleAnchorsAtGameTimestamp[rule]
      : undefined;
  }
  fired(rule: string): boolean {
    return Object.hasOwn(this.history.eventsFiredAtGameTimestamp, rule);
  }
  fire(rule: string, calendar: number): void {
    if (!this.history.ruleMembers.includes(rule)) {
      throw new Error(`Unadmitted scenario rule ${rule}`);
    }
    this.history.eventsFiredAtGameTimestamp[rule] ??= calendar;
  }
  complete(calendar: number): void {
    this.history.completedAtGameTimestamp ??= calendar;
  }
  // A win ends the world's attempt, so nothing a character does afterwards counts toward it.
  observeFrame(seconds: number, active: boolean): void {
    if (!this.won && active && Number.isFinite(seconds) && seconds > 0) {
      this.character.activeRealSeconds += seconds;
    }
  }
  moved(before: Vec3, after: Vec3, blockSize: number): void {
    if (!this.won) {
      this.character.distanceMetres += Math.hypot(...after.map((value, axis) => value - before[axis]!)) * blockSize;
    }
  }
  read(calendar: number): void {
    if (!this.won) {
      this.character.firstFurnitureReadAtGameTimestamp ??= calendar;
    }
  }
  entered(calendar: number): void {
    if (!this.won) {
      this.character.firstLadderUseAtGameTimestamp ??= calendar;
    }
  }
  discover(event: DiscoveryEvent, calendar: number): void {
    if (!this.won) {
      this.character.discovery[event] ??= calendar;
    }
  }
  snapshot(): Readonly<ScenarioRunState> {
    return freezeSnapshot(structuredClone({ ...this.history, ...this.character }));
  }
}
