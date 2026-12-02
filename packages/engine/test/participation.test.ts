import { describe, expect, it } from 'vitest';
import { buildRegistry } from '../src/content.ts';
import { Character } from '../src/core/character.ts';
import { ScenarioRun } from '../src/core/scenarioRun.ts';
import { Scheduler } from '../src/core/scheduler.ts';

const registry = () => {
  const result = buildRegistry([
    {
      source: 'fixture.json',
      data: {
        attributes: [{ id: 'fixture_attribute', name: 'Attribute' }],
        skills: [{ id: 'fixture_skill', name: 'Skill' }],
        skillProgression: [{ id: 'fixture_progression', capability: 'progression', practicePerLevel: 10 }],
      },
    },
  ]);
  if (result.issues.length > 0) {
    throw new Error(JSON.stringify(result.issues));
  }
  return result.registry;
};

const scheduler = () => {
  const owner = new Scheduler();
  owner.register({ id: 'fixture_system', rate: 2, tick: () => undefined });
  return owner;
};

const wire = <T>(value: Readonly<T>): T => JSON.parse(JSON.stringify(value));

describe('saved character participation', () => {
  it('round-trips character members and their values', () => {
    const content = registry();
    const owner = new Character(content);
    owner.setAttribute('fixture_attribute', 1.5);
    owner.awardPractice('fixture_skill', 3);
    const saved = wire(owner.snapshotState());
    expect(saved.members).toEqual({ attributes: ['fixture_attribute'], skills: ['fixture_skill'] });
    const restored = Character.restoreState(content, saved);
    expect(restored.snapshotState()).toEqual(saved);
  });

  it.each(['attributes', 'skills', 'practice'] as const)('refuses a missing participating %s value', (field) => {
    const content = registry();
    const saved = wire(new Character(content).snapshotState());
    Reflect.deleteProperty(saved[field], field === 'attributes' ? 'fixture_attribute' : 'fixture_skill');
    expect(() => Character.restoreState(content, saved)).toThrow();
  });

  it.each(['attributes', 'skills'] as const)('refuses duplicate and unknown %s members', (field) => {
    const content = registry();
    const saved = wire(new Character(content).snapshotState());
    saved.members[field].push(saved.members[field][0]!);
    expect(() => Character.restoreState(content, saved)).toThrow();
    saved.members[field] = ['fixture_unknown'];
    expect(() => Character.restoreState(content, saved)).toThrow();
  });

  it('keeps unparticipating running attributes and skills absent rather than defaulting them', () => {
    const content = registry();
    const saved = wire(new Character(content).snapshotState());
    content.attributes.set('fixture_added', { id: 'fixture_added', name: 'Added' });
    content.skills.set('fixture_added', { id: 'fixture_added', name: 'Added' });
    const restored = Character.restoreState(content, saved);
    expect(restored.attributes).not.toHaveProperty('fixture_added');
    expect(restored.skills).not.toHaveProperty('fixture_added');
    expect(restored.practice).not.toHaveProperty('fixture_added');
    expect(restored.snapshotState()).toEqual(saved);
  });
});

describe('saved scheduler participation', () => {
  it('round-trips registrations, phases and tick counts', () => {
    const owner = scheduler();
    owner.advance(1.25);
    const saved = wire(owner.snapshotState());
    expect(saved.registrations).toEqual(['fixture_system']);
    const restored = scheduler();
    restored.restoreState(saved);
    expect(restored.snapshotState()).toEqual(saved);
  });

  it('refuses a missing participating cursor', () => {
    const saved = wire(scheduler().snapshotState());
    saved.systems = [];
    expect(() => scheduler().restoreState(saved)).toThrow();
  });

  it('refuses duplicate and unknown registrations', () => {
    const saved = wire(scheduler().snapshotState());
    saved.registrations = ['fixture_system', 'fixture_system'];
    expect(() => scheduler().restoreState(saved)).toThrow();
    saved.registrations = ['fixture_unknown'];
    expect(() => scheduler().restoreState(saved)).toThrow();
  });
});

describe('saved scenario participation', () => {
  const run = () => new ScenarioRun('fixture_scenario', 10, undefined, { rules: ['fixture_waiting', 'fixture_fired'] });

  it('round-trips unfired anchors and fired history without admitting an extra running rule', () => {
    const owner = run();
    owner.fire('fixture_fired', 11);
    const saved = wire(owner.snapshot());
    expect(saved.ruleAnchorsAtGameTimestamp).toEqual(
      Object.fromEntries(['fixture_waiting', 'fixture_fired'].map((id) => [id, 10])),
    );
    const restored = new ScenarioRun('fixture_scenario', 12, saved, { rules: [...saved.ruleMembers, 'constructor'] });
    expect(restored.snapshot()).toEqual(saved);
    expect(restored.ruleAnchor('constructor')).toBeUndefined();
    expect(restored.fired('fixture_fired')).toBe(true);
  });

  it('refuses a missing participating rule anchor', () => {
    const saved = wire(run().snapshot());
    Reflect.deleteProperty(saved.ruleAnchorsAtGameTimestamp, 'fixture_waiting');
    expect(() => new ScenarioRun('fixture_scenario', 12, saved, { rules: saved.ruleMembers })).toThrow();
  });

  it('refuses duplicate and unknown rule members', () => {
    const saved = wire(run().snapshot());
    saved.ruleMembers.push('fixture_waiting');
    expect(
      () => new ScenarioRun('fixture_scenario', 12, saved, { rules: ['fixture_waiting', 'fixture_fired'] }),
    ).toThrow('Invalid scenario rule membership');
    const valid = wire(run().snapshot());
    expect(() => new ScenarioRun('fixture_scenario', 12, valid, { rules: ['fixture_waiting'] })).toThrow('Unknown');
  });
});
