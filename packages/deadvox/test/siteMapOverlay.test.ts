import { expect, it } from 'vitest';
import type { SiteMapModel } from '../src/siteMapModel.ts';
import { drawRoaming } from '../src/siteMapOverlay.ts';

it("keeps a roaming group's label inside the map when the map ends before the canvas", () => {
  const labelWidth = 60;
  const drawnAt: number[] = [];
  const ctx = {
    canvas: { clientWidth: 1000 },
    beginPath: () => undefined,
    arc: () => undefined,
    fill: () => undefined,
    stroke: () => undefined,
    fillRect: () => undefined,
    measureText: () => ({ width: labelWidth }),
    fillText: (_text: string, x: number) => drawnAt.push(x),
  } as unknown as CanvasRenderingContext2D;
  const bounds = { minX: 0, maxX: 200, minZ: 0, maxZ: 200 };
  const hordes = [20, 190].map((x) => ({ id: `group-${x}`, position: [x, 0, 100], members: 5 }));

  drawRoaming(
    ctx,
    { bounds, layout: { hordes } as unknown as SiteMapModel['layout'] },
    {
      scale: 1,
      point: (x, z) => [x, z],
    },
  );

  expect(drawnAt).toHaveLength(hordes.length);
  expect(drawnAt.filter((x) => x < bounds.minX || x + labelWidth > bounds.maxX)).toEqual([]);
});
