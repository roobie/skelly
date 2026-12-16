import gauntlet from '../skelly.deadvox.scenario.gauntlet.city/gauntlet.json' with { type: 'json' };
import look from '../skelly.deadvox.scenario.gauntlet.city/gauntlet-look.json' with { type: 'json' };

const fixtureIds = new Map([
  ['gauntlet_lab_dead_researcher', 'dressed_corpses_fixture_researcher'],
  ['gauntlet_dead_special_ops', 'dressed_corpses_fixture_soldier'],
]);

export default {
  furniture: [...gauntlet.furniture, ...look.furniture].flatMap((row) => {
    const id = fixtureIds.get(row.id);
    return id === undefined ? [] : [{ ...row, id }];
  }),
};
