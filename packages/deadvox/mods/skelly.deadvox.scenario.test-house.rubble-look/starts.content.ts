import repairDocument from '../skelly.deadvox.scenario.test-house.cell-repair-look/starts.content.ts';

const [repair] = repairDocument.starts;

export default {
  starts: [
    {
      ...repair,
      id: 'rubblelook',
      site: 'testHouseRubbleLook',
      blockDamage: [{ ...repair.blockDamage[0], cell: [-21, 45, 28] }],
    },
  ],
};
