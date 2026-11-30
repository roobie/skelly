import { PlacementGhost } from '@skelly/presentation/internal/render/placementGhost.ts';
import { Group, type Mesh } from 'three';
import { expect, it } from 'vitest';

it('tints failing cells independently and keeps a whole-placement refusal wholly failing', () => {
  const ghost = new PlacementGhost(() => new Group(), {
    validTint: '#00ff00',
    refusedTint: '#ff0000',
    opacity: 0.5,
  });
  const boxes = [
    { center: [0, 0, 0] as [number, number, number], size: [1, 1, 1] as [number, number, number], valid: true },
    { center: [1, 0, 0] as [number, number, number], size: [1, 1, 1] as [number, number, number], valid: false },
  ];
  try {
    ghost.update({ boxes, valid: false });
    const [good, failed] = ghost.group.children as Mesh[];
    expect(good).toBeDefined();
    expect(failed).toBeDefined();
    expect(good!.material).not.toBe(failed!.material);
    const failedMaterial = failed!.material;
    ghost.update({ boxes: boxes.map(({ center, size }) => ({ center, size })), valid: false });
    expect(ghost.group.children.length).toBeGreaterThan(0);
    expect(ghost.group.children.every((object) => (object as Mesh).material === failedMaterial)).toBe(true);
  } finally {
    ghost.dispose();
  }
});
