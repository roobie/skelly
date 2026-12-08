import type { Registry } from './content.ts';
import { hordeMemberIssues } from './eventRules.ts';
import { pickWeighted, Rng } from './random.ts';
import type { EventRuleDef, WavesDef } from './schema/scenarios.ts';
import { gameSeconds } from './time.ts';

type Issue = [path: string, message: string];

/** The threat at a time since the run started: linear between knots, held beyond the first and last. */
const threatAt = (threat: WavesDef['threat'], at: number): number => {
  const first = threat[0]!;
  if (at <= first.atGameHours) {
    return first.threat;
  }
  for (let index = 1; index < threat.length; index += 1) {
    const before = threat[index - 1]!;
    const after = threat[index]!;
    if (at <= after.atGameHours) {
      const along = (at - before.atGameHours) / (after.atGameHours - before.atGameHours);
      return before.threat + (after.threat - before.threat) * along;
    }
  }
  return threat.at(-1)!.threat;
};

/** The most threat at any time in `[from, to]`; a piecewise-linear curve peaks at an end or a knot. */
const mostThreatBetween = (threat: WavesDef['threat'], from: number, to: number): number =>
  Math.max(
    threatAt(threat, from),
    threatAt(threat, to),
    ...threat.filter(({ atGameHours }) => atGameHours > from && atGameHours < to).map((knot) => knot.threat),
  );

const slotCount = (waves: WavesDef): number => Math.ceil(waves.horizonGameHours / waves.slotGameHours);

/** The latest any wave can be due: the last slot's start plus the latest arrival any beat allows in it. */
const latestDue = (waves: WavesDef): number =>
  (slotCount(waves) - 1) * waves.slotGameHours +
  Math.max(...waves.beats.flatMap(({ within, heldWithin }) => [within.toGameHours, heldWithin?.toGameHours ?? 0]));

/** Whether a beat holds the wave of the slot starting at `slotStart` to its phases. */
const holds = (beat: WavesDef['beats'][number], slotStart: number): boolean =>
  beat.phases !== undefined && (beat.phasesUntilGameHours === undefined || slotStart < beat.phasesUntilGameHours);

export const wavesIssues = (
  registry: Pick<Registry, 'actors'>,
  { waves, hordeCountBudget }: { waves?: WavesDef | undefined; hordeCountBudget?: number | undefined },
  anchors: ReadonlySet<string>,
): Issue[] => {
  if (!waves) {
    return [];
  }
  const issues: Issue[] = [];
  if (hordeCountBudget === undefined) {
    issues.push(['.waves', 'needs an authored horde count budget']);
  }
  waves.edges.forEach((edge, index) => {
    if (!anchors.has(edge)) {
      issues.push([`.waves.edges[${index}]`, `no anchor "${edge}"`]);
    }
  });
  const beats = new Set<string>();
  waves.beats.forEach((beat, index) => {
    if (beats.has(beat.id)) {
      issues.push([`.waves.beats[${index}].id`, `duplicate beat "${beat.id}"`]);
    }
    beats.add(beat.id);
    if (beat.phasesUntilGameHours !== undefined && beat.phases === undefined) {
      issues.push([`.waves.beats[${index}].phasesUntilGameHours`, 'needs phases to limit']);
    }
    if (beat.heldWithin !== undefined && beat.phases === undefined) {
      issues.push([`.waves.beats[${index}].heldWithin`, 'needs phases to hold to']);
    }
    for (const field of ['within', 'heldWithin'] as const) {
      if ((beat[field]?.toGameHours ?? 0) > waves.slotGameHours) {
        issues.push([`.waves.beats[${index}].${field}.toGameHours`, 'needs its arrival inside the slot']);
      }
    }
  });
  issues.push(...hordeMemberIssues(registry, waves.roster, { path: '.waves.roster', row: 'roster row' }));
  const last = latestDue(waves);
  const mostShare = Math.max(...waves.beats.map(({ share }) => share[1]));
  waves.roster.forEach((row, index) => {
    if (hordeCountBudget !== undefined && row.most !== undefined && row.most > hordeCountBudget) {
      issues.push([`.waves.roster[${index}].most`, `exceeds horde count budget ${hordeCountBudget}`]);
    }
    if (row.unlockGameHours > last) {
      issues.push([`.waves.roster[${index}].unlockGameHours`, 'unlocks after the last wave can arrive']);
    } else if (row.cost > mostThreatBetween(waves.threat, row.unlockGameHours, last) * mostShare) {
      issues.push([`.waves.roster[${index}].cost`, 'no wave can afford it once it unlocks']);
    }
  });
  return issues;
};

interface WaveComposition {
  seed: number;
  scenarioId: string;
  waves: WavesDef;
  /** Resolved anchor cells by id; every edge must be among them. */
  anchors: Readonly<Record<string, readonly [number, number, number]>>;
  hordeCountBudget: number;
}

/** The slots each beat claims: its gap chain, minus the slots an earlier beat already holds. */
const claimedSlots = ({
  seed,
  scenarioId,
  waves,
}: WaveComposition): { beat: WavesDef['beats'][number]; slot: number }[] => {
  const slots = slotCount(waves);
  const claims = new Map<number, WavesDef['beats'][number]>();
  for (const beat of waves.beats) {
    const rng = Rng.stream(seed, `site:${scenarioId}:waves:beat:${beat.id}`);
    for (let slot = beat.firstSlot; slot < slots; slot += pickWeighted(beat.gaps, rng)!.slots) {
      if (!claims.has(slot)) {
        claims.set(slot, beat);
      }
    }
  }
  return [...claims].sort(([left], [right]) => left - right).map(([slot, beat]) => ({ beat, slot }));
};

/** Spends a wave's threat on roster rows drawn uniformly among those it can still take. */
const spend = (
  { waves, hordeCountBudget }: WaveComposition,
  { budget, due, rng }: { budget: number; due: number; rng: Rng },
): EventRuleDef['effects'][number]['members'] => {
  const counts = waves.roster.map(() => 0);
  let remaining = budget;
  let total = 0;
  while (total < hordeCountBudget) {
    const open = waves.roster.flatMap((row, index) =>
      row.unlockGameHours <= due && row.cost <= remaining && (row.most === undefined || counts[index]! < row.most)
        ? [index]
        : [],
    );
    if (open.length === 0) {
      break;
    }
    const drawn = open[rng.int(0, open.length - 1)]!;
    counts[drawn]! += 1;
    remaining -= waves.roster[drawn]!.cost;
    total += 1;
  }
  return waves.roster.flatMap((row, index) =>
    counts[index]! > 0 ? [{ actor: row.actor, count: counts[index]! }] : [],
  );
};

/**
 * Expands a wave director into ordinary event rules, the same for the same seed and content. Each beat's gap chain,
 * each wave's arrival time and edge, and each wave's size draw from their own streams, so retuning costs or the
 * threat curve moves no arrival on a seed. A slot that can afford nothing gets no rule. See
 * `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Wave director".
 */
export const composeWaves = (composition: WaveComposition): EventRuleDef[] => {
  const { seed, scenarioId, waves, anchors } = composition;
  return claimedSlots(composition).flatMap(({ beat, slot }) => {
    const time = Rng.stream(seed, `site:${scenarioId}:waves:time:${beat.id}:${slot}`);
    const slotStart = slot * waves.slotGameHours;
    const held = holds(beat, slotStart);
    const arrival = held ? (beat.heldWithin ?? beat.within) : beat.within;
    const due = slotStart + time.range(arrival.fromGameHours, arrival.toGameHours);
    const edge = waves.edges[time.int(0, waves.edges.length - 1)]!;
    const size = Rng.stream(seed, `site:${scenarioId}:waves:size:${beat.id}:${slot}`);
    const budget = threatAt(waves.threat, due) * size.range(beat.share[0], beat.share[1]);
    const members = spend(composition, { budget, due, rng: size });
    const cell = anchors[edge];
    if (!cell) {
      throw new Error(`Wave director names no anchor "${edge}"`);
    }
    return members.length === 0
      ? []
      : [
          {
            id: `wave:${beat.id}:${slot}`,
            trigger: { kind: 'elapsed' as const, afterGameHours: gameSeconds(due) },
            conditions: held ? [{ kind: 'dayPhase' as const, phases: [...beat.phases!] }] : [],
            effects: [{ kind: 'releaseHorde' as const, members, at: [...cell] as [number, number, number] }],
          },
        ];
  });
};
