import { shedGenerator } from '../../../../tools/content/lib/test-house.ts';
import oneDocument from '../skelly.deadvox.scenario.test-house.lamp-cube-one/starts.content.ts';

const [one] = oneDocument.starts;

const positions = [
  [3, 42, -42],
  [5, 42, -34],
  [13, 42, -42],
  [13, 42, -34],
] as const;

export default {
  starts: [
    {
      ...one,
      id: 'lampcubemany',
      site: 'testHouseLampCubeMany',
      // The ceiling strips are on the house grid, so the shed generator runs to fill their light slots.
      switches: [{ ...shedGenerator, enabled: true }],
      kit: [
        ...one.kit,
        {
          id: 'offlamp',
          item: 'oil_lamp',
          lit: true,
          destination: { kind: 'hand', role: 'off' },
        },
        ...positions.map(
          (pos, i) => ({ id: `drop${i}`, item: 'oil_lamp', lit: true, destination: { kind: 'pile', pos } }) as const,
        ),
      ],
    },
  ],
} as const;
