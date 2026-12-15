import type { ActorSystem } from './actorSystem.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { DayPhase } from './dayPhase.ts';
import type { ScenarioRun } from './scenarioRun.ts';
import type { EventRuleDef } from './schema.ts';

export interface EventRuleAdvance {
  rules: readonly EventRuleDef[];
  run: ScenarioRun;
  calendar: number;
  dayPhase: DayPhase;
  /** Where the player stands; a released horde heads here. */
  player: Readonly<Vec3>;
  registry: Pick<Registry, 'actors'>;
  actors: Pick<ActorSystem, 'releaseHordes'>;
  outfitMixAt?: ((position: Vec3) => string | undefined) | undefined;
}

/**
 * Fires each due rule once, in authored order. Only the calendar and the run's saved firing record decide
 * firing, never column loading or rendering (`packages/deadvox/docs/decisions/0008-deterministic-world.md`, "Decision").
 */
export const advanceEventRules = ({
  rules,
  run,
  calendar,
  dayPhase,
  player,
  registry,
  actors,
  outfitMixAt,
}: EventRuleAdvance) => {
  if (run.won) {
    return;
  }
  for (const rule of rules) {
    const anchor = run.ruleAnchor(rule.id);
    if (
      anchor === undefined ||
      run.fired(rule.id) ||
      calendar - anchor < rule.trigger.afterGameHours ||
      !rule.conditions.every((condition) => condition.phases.includes(dayPhase))
    ) {
      continue;
    }
    run.fire(rule.id, calendar);
    rule.effects.forEach((effect, index) => {
      const kinds = effect.members.map(({ actor, count }) => {
        const type = registry.actors.get(actor);
        if (!type) {
          throw new Error(`Event rule ${rule.id} names no actor type "${actor}"`);
        }
        return { type, count };
      });
      const center = [...effect.at] as Vec3;
      actors.releaseHordes(`event:${rule.id}:${index}`, kinds, {
        center,
        target: [...player],
        outfitMix: outfitMixAt?.(center),
      });
    });
  }
};

/**
 * Each kind a release or a roster names must be an actor type with an agent, named once: a horde moves its members by
 * their agents, and each member kind becomes its own horde, so a repeated kind would split one kind into two groups.
 * `row` names what repeats in the messages.
 */
export const hordeMemberIssues = (
  registry: Pick<Registry, 'actors'>,
  members: readonly { actor: string }[],
  { path, row }: { path: string; row: string },
): [path: string, message: string][] => {
  const issues: [path: string, message: string][] = [];
  const kinds = new Set<string>();
  members.forEach(({ actor }, index) => {
    const type = registry.actors.get(actor);
    if (!type) {
      issues.push([`${path}[${index}].actor`, `no actor type "${actor}"`]);
    } else if (!type.agent) {
      issues.push([`${path}[${index}].actor`, `actor type "${actor}" cannot join a horde`]);
    }
    if (kinds.has(actor)) {
      issues.push([`${path}[${index}].actor`, `duplicate ${row} "${actor}"`]);
    }
    kinds.add(actor);
  });
  return issues;
};
