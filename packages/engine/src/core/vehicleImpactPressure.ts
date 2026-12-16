import { compareCodeUnits } from './codeUnitOrder.ts';
import type { Vec3 } from './coords.ts';
import { IMPACT_BOUNDS, NOISE_IMPULSE } from './vehicleImpactBounds.ts';

/** The source of a contact with another participant: never an outside source of compression. */
export const PARTICIPANT_SOURCE = 'participant';

/** Compression below this, in newton seconds a step, is taken as none: voxel steps under a sliding body do not press it. */
const COMPRESSION_FLOOR = NOISE_IMPULSE;

/**
 * One contact's push on a participant over a step: its unit normal pointing at the participant, its impulse and the
 * outside source that applied it, a build, the terrain or an engine obstruction.
 */
export interface ContactPush {
  readonly normal: Readonly<Vec3>;
  readonly impulse: number;
  readonly source: string;
}

/** What one outside source did to a participant over a step: the sum of its horizontal normal impulses, in newton seconds. */
export interface Reaction {
  readonly source: string;
  readonly x: number;
  readonly z: number;
}

const length = (reaction: { readonly x: number; readonly z: number }): number =>
  Math.sqrt(reaction.x * reaction.x + reaction.z * reaction.z);

/**
 * The reactions on a participant, one per outside source in source order. Summing per source keeps one build's bumper,
 * touching at several points, from squeezing against itself; friction is not a reaction, and nor is another participant.
 */
export const reactionsOf = (pushes: readonly ContactPush[]): Reaction[] => {
  const sums = new Map<string, { x: number; z: number }>();
  for (const { normal, impulse, source } of pushes) {
    if (source === PARTICIPANT_SOURCE) {
      continue;
    }
    const sum = sums.get(source) ?? { x: 0, z: 0 };
    sum.x += normal[0] * impulse;
    sum.z += normal[2] * impulse;
    sums.set(source, sum);
  }
  return [...sums].sort(([a], [b]) => compareCodeUnits(a, b)).map(([source, { x, z }]) => ({ source, x, z }));
};

/**
 * What a holding joint pushed on the participant, by its momentum balance: the horizontal momentum it gained over the
 * step, less what every contact gave it. It is the anchor's own source.
 */
export const anchorReaction = (source: string, momentum: Readonly<Vec3>, pushes: readonly ContactPush[]): Reaction => {
  let [x, , z] = momentum;
  for (const { normal, impulse } of pushes) {
    x -= normal[0] * impulse;
    z -= normal[2] * impulse;
  }
  return { source, x, z };
};

/**
 * How much two reactions press against each other: the smaller push, scaled by how directly they face. Reactions that do
 * not point apart give none, so perpendicular and acute pushes never press a person.
 */
const opposition = (a: Reaction, b: Reaction): number => {
  const toward = a.x * b.x + a.z * b.z;
  const lengths = length(a) * length(b);
  return toward < 0 && lengths > 0 ? Math.min(length(a), length(b)) * (-toward / lengths) : 0;
};

/** The compression of a set of reactions: the largest opposition over pairs of sources, taken as none under the floor. */
export const compressionOf = (reactions: readonly Reaction[]): number => {
  let largest = 0;
  for (const [index, a] of reactions.entries()) {
    for (const b of reactions.slice(index + 1)) {
      largest = Math.max(largest, opposition(a, b));
    }
  }
  return largest > COMPRESSION_FLOOR ? largest : 0;
};

/** One participant as the refusal rule reads it. */
export interface GroupMember {
  readonly id: string;
  /** Its outside sources' reactions, the anchor's included. */
  readonly reactions: readonly Reaction[];
  /** Whether a build pushed it this step. */
  readonly pushedByBuild: boolean;
}

/**
 * The participants whose step is refused. People touch when their gap is within the release distance, whether or not
 * any impulse passes between them, and touching people form a group. A group of two or more that a build pushes is
 * refused when any member read over its own sources is compressed, or the group read over all its members' sources,
 * each source summed across the group, is. Both readings are needed: summing across people can cancel a real squeeze,
 * and a member's own reading misses one passed through another person. Slice 1 compresses one person only.
 */
export const refusedMembers = (
  members: readonly GroupMember[],
  touching: readonly (readonly [string, string])[],
): string[] => {
  const parent = new Map(members.map(({ id }) => [id, id]));
  const rootOf = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) {
      root = parent.get(root)!;
    }
    return root;
  };
  for (const [a, b] of touching) {
    if (parent.has(a) && parent.has(b)) {
      parent.set(rootOf(a), rootOf(b));
    }
  }
  const groups = new Map<string, GroupMember[]>();
  for (const member of members) {
    groups.set(rootOf(member.id), [...(groups.get(rootOf(member.id)) ?? []), member]);
  }
  const refused: string[] = [];
  for (const group of groups.values()) {
    if (group.length < 2 || !group.some(({ pushedByBuild }) => pushedByBuild)) {
      continue;
    }
    const summed = reactionsOf(
      group.flatMap(({ reactions }) =>
        reactions.map(({ source, x, z }): ContactPush => ({ normal: [x, 0, z], impulse: 1, source })),
      ),
    );
    if (group.some(({ reactions }) => compressionOf(reactions) > 0) || compressionOf(summed) > 0) {
      refused.push(...group.map(({ id }) => id));
    }
  }
  return refused.sort(compareCodeUnits);
};

/** What the content says of a participant's compression and the trap that may hold it. */
export interface PressureTuning {
  /** Compression, in newtons, above which the participant is crushed. */
  readonly toleranceNewtons: number;
  /** The exchange speed, in metres a second, at which a strike releases a restraint. */
  readonly exchangeThreshold: number;
}

/** Compression over a span of steps, ready to apply as pressure. */
export interface AppliedPressure {
  readonly fromStep: number;
  readonly toStep: number;
  /** Simulation seconds the participant was compressed. */
  readonly simSeconds: number;
  readonly peakNewtons: number;
  /** Whether the peak passed the tolerance. */
  readonly crushed: boolean;
}

/** A step's compression in newton seconds, read with the anchor's reaction and without it. */
export interface Compression {
  readonly withAnchor: number;
  readonly withoutAnchor: number;
}

/** A step of compression that waits for its period's decision: which share of it applies is that decision's. */
interface PressureRow extends Compression {
  readonly step: number;
  readonly period: number;
}

/** The rows waiting for their periods; it closes to new rows a fixed number of steps after its first. */
interface PendingRecord {
  readonly firstStep: number;
  readonly rows: readonly PressureRow[];
}

/** A decision period still open: the strike windows in it and what they committed. */
interface OpenPeriod {
  readonly id: number;
  readonly openedStep: number;
  readonly windows: readonly number[];
  readonly commits: readonly { readonly episode: number; readonly exchangeSpeed: number }[];
}

/** An anchored participant's periods, decisions and waiting records: plain data for a save. */
export interface PressureState {
  readonly nextPeriod: number;
  readonly period: OpenPeriod | null;
  /** Decisions a waiting record still names, by period identity. */
  readonly decided: readonly { readonly id: number; readonly released: boolean }[];
  readonly records: readonly PendingRecord[];
}

export interface PressureStep {
  readonly step: number;
  readonly compression: Compression;
  /** Whether a restraint holds the participant now. */
  readonly anchored: boolean;
  /** The episodes with a strike window still open on the participant after this step, across every build. */
  readonly openWindows: readonly number[];
  /** The windows that committed on this step. */
  readonly commits: readonly { readonly episode: number; readonly exchangeSpeed: number }[];
}

export interface PressureOutcome {
  /** The restraint's owner is asked to release on this step. */
  readonly release: boolean;
  /** Pressure resolved on this step, in the order resolved; none while compression waits or nothing compressed. */
  readonly applied: readonly AppliedPressure[];
  /** The compression read on this step, in newtons, for the record's classification; 0 while it waits. */
  readonly newtons: number;
}

/** What a step did with the participant's period: the one its compression belongs to, and whether it released the anchor. */
interface PeriodStep {
  readonly rowPeriod: number | undefined;
  readonly release: boolean;
}

const unique = (values: readonly number[]): number[] => [...new Set(values)].sort((a, b) => a - b);

/**
 * One participant's compression and the decisions of the trap that holds it. Without a restraint, compression applies
 * at once. A restrained participant's release is decided in periods, each with a saved identity: a period opens when a
 * strike window opens on it or the anchor's reaction appears in its compression, only while none is open. With no
 * window open it is decided at once, a hold. Otherwise it is decided when the last window open in it commits, or at its
 * deadline, whichever comes first, and any committed window at the exchange threshold releases. At the deadline of a
 * period that held, windows still open pass to a successor period; after a release none opens, so a release is asked
 * once. Compression waits as rows tagged with their periods, in records that close a fixed number of steps after their
 * first row, and a record applies once, when every period it names is decided, each row by its own period's decision.
 */
export class ParticipantPressure {
  private readonly tuning: PressureTuning;
  private readonly stepSimSeconds: number;
  private nextPeriod: number;
  private period: OpenPeriod | undefined;
  private decided: { id: number; released: boolean }[];
  private records: PendingRecord[];

  constructor(tuning: PressureTuning, stepSimSeconds: number, state?: PressureState) {
    this.tuning = tuning;
    this.stepSimSeconds = stepSimSeconds;
    this.nextPeriod = state?.nextPeriod ?? 0;
    this.period = state?.period ?? undefined;
    this.decided = state ? state.decided.map((entry) => ({ ...entry })) : [];
    this.records = state ? state.records.map((record) => ({ ...record, rows: [...record.rows] })) : [];
  }

  state(): PressureState {
    return {
      nextPeriod: this.nextPeriod,
      period: this.period ?? null,
      decided: this.decided.map((entry) => ({ ...entry })),
      records: this.records.map((record) => ({ ...record, rows: [...record.rows] })),
    };
  }

  /** Whether compression is waiting or a period is open, so a step cannot yet be applied outright. */
  get waiting(): boolean {
    return this.period !== undefined || this.records.length > 0;
  }

  step(input: PressureStep): PressureOutcome {
    const { step, compression, anchored } = input;
    const compressed = compression.withAnchor > 0 || compression.withoutAnchor > 0;
    const { rowPeriod, release } = anchored ? this.decide(input) : this.settle();
    if (compressed && rowPeriod !== undefined) {
      this.addRow({ step, period: rowPeriod, ...compression });
    }
    const applied = this.resolveRecords();
    let newtons = 0;
    if (compressed && rowPeriod === undefined) {
      const outright = this.apply([{ step, period: -1, ...compression }], () => !anchored);
      newtons = outright?.peakNewtons ?? 0;
      applied.push(...(outright ? [outright] : []));
    }
    return { release, applied, newtons };
  }

  /** An anchored step: opens the participant's period when one is called for, and decides it when it is due. */
  private decide({ step, compression, openWindows, commits }: PressureStep): PeriodStep {
    const involved = unique([...openWindows, ...commits.map(({ episode }) => episode)]);
    const anchorShows = compression.withAnchor > compression.withoutAnchor + COMPRESSION_FLOOR;
    if (!this.period && (involved.length > 0 || anchorShows)) {
      this.openPeriod(step, involved);
    } else if (this.period) {
      this.period = { ...this.period, windows: unique([...this.period.windows, ...involved]) };
    }
    if (!this.period) {
      return { rowPeriod: undefined, release: false };
    }
    const rowPeriod = this.period.id;
    this.period = { ...this.period, commits: [...this.period.commits, ...commits] };
    return { rowPeriod, release: this.decidePeriod(step, openWindows) };
  }

  /** The anchor is gone: an open period is decided as released, with no request of its owner. */
  private settle(): PeriodStep {
    if (this.period) {
      this.decided.push({ id: this.period.id, released: true });
      this.period = undefined;
    }
    return { rowPeriod: undefined, release: false };
  }

  private openPeriod(step: number, windows: readonly number[]): void {
    const id = this.nextPeriod;
    this.nextPeriod += 1;
    if (windows.length === 0) {
      // Nothing asked for a release, so the period is decided at once as a hold and nothing waits on it.
      return;
    }
    this.period = { id, openedStep: step, windows, commits: [] };
  }

  /** Decides the open period if its windows have all committed or its deadline came; true when it released the anchor. */
  private decidePeriod(step: number, openWindows: readonly number[]): boolean {
    const period = this.period!;
    const stillOpen = period.windows.filter((episode) => openWindows.includes(episode));
    const deadline = step - period.openedStep + 1 >= IMPACT_BOUNDS.anchorPeriodSteps;
    if (stillOpen.length > 0 && !deadline) {
      return false;
    }
    const released = period.commits.some(({ exchangeSpeed }) => exchangeSpeed >= this.tuning.exchangeThreshold);
    this.decided.push({ id: period.id, released });
    this.period = undefined;
    if (!released && stillOpen.length > 0) {
      const id = this.nextPeriod;
      this.nextPeriod += 1;
      this.period = { id, openedStep: step, windows: stillOpen, commits: [] };
    }
    return released;
  }

  private addRow(row: PressureRow): void {
    const last = this.records.at(-1);
    if (last && row.step - last.firstStep < IMPACT_BOUNDS.pressureRecordSteps) {
      this.records[this.records.length - 1] = { ...last, rows: [...last.rows, row] };
    } else {
      this.records.push({ firstStep: row.step, rows: [row] });
    }
  }

  /** Applies every record whose periods are all decided, once, and forgets the decisions nothing names any more. */
  private resolveRecords(): AppliedPressure[] {
    const applied: AppliedPressure[] = [];
    const known = new Map(this.decided.map(({ id, released }) => [id, released]));
    const waiting: PendingRecord[] = [];
    for (const record of this.records) {
      if (record.rows.every(({ period }) => known.has(period))) {
        const outcome = this.apply(record.rows, (row) => known.get(row.period) === true);
        if (outcome) {
          applied.push(outcome);
        }
      } else {
        waiting.push(record);
      }
    }
    this.records = waiting;
    const named = new Set(waiting.flatMap(({ rows }) => rows.map(({ period }) => period)));
    this.decided = this.decided.filter(({ id }) => named.has(id));
    return applied;
  }

  /** Compression over `rows`, each row without the anchor's reaction when `released` says so. */
  private apply(rows: readonly PressureRow[], released: (row: PressureRow) => boolean): AppliedPressure | undefined {
    let simSeconds = 0;
    let peak = 0;
    for (const row of rows) {
      const newtons = (released(row) ? row.withoutAnchor : row.withAnchor) / this.stepSimSeconds;
      if (newtons > NOISE_IMPULSE) {
        simSeconds += this.stepSimSeconds;
        peak = Math.max(peak, newtons);
      }
    }
    if (simSeconds === 0) {
      return undefined;
    }
    return {
      fromStep: rows[0]!.step,
      toStep: rows.at(-1)!.step,
      simSeconds,
      peakNewtons: peak,
      crushed: peak > this.tuning.toleranceNewtons,
    };
  }
}
