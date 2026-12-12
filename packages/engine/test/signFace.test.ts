import { describe, expect, it } from 'vitest';
import { signFace } from '../src/core/signFace.ts';

const board = { position: [0, 0, 0.875] as [number, number, number], size: [4, 1, 0.125] as [number, number, number] };
const readable = { title: 'any title', text: 'any text' };

describe('sign face', () => {
  it('letters a wall-mounted readable with its readable title across its board', () => {
    const face = signFace({ mount: 'wall', readable, shape: [board] });
    expect(face).toEqual({ text: readable.title, x: 0, y: 0, z: 0.875, width: 4, height: 1 });
  });

  it('letters nothing that is not a wall-mounted readable', () => {
    expect(signFace({ mount: 'wall', shape: [board] })).toBeUndefined();
    expect(signFace({ readable, shape: [board] })).toBeUndefined();
    expect(signFace({ mount: 'ceiling', readable, shape: [board] })).toBeUndefined();
  });
});
