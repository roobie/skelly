// @vitest-environment happy-dom
import type { GraphicsKey, GraphicsOptions } from '@skelly/engine/look';
import { describe, expect, it } from 'vitest';
import type { GraphicsControls } from '../src/presentation/graphicsControls.ts';
import { renderGraphicsOptions } from '../src/ui/graphicsOptions.ts';

const text = { graphicsHeading: '', modDefault: '', reloadDetail: '', noMatches: '', on: '', off: '' };

// A range whose hundredth part (0.0075) is not a hundredth, so only an explicit snap yields hundredths.
const range = { label: 'Scale', default: 1, min: 0.25, max: 1 };

const mountSlider = (): { slider: HTMLInputElement; chosen: number[] } => {
  const chosen: number[] = [];
  const tuning = new Proxy({} as GraphicsOptions, { get: () => range });
  const graphics = {
    tuning,
    values: new Proxy({}, { get: () => 1 }),
    player: {},
    set: (_key: GraphicsKey, value: number) => chosen.push(value),
    clear: () => undefined,
  } as unknown as GraphicsControls;
  const root = document.createElement('div');
  renderGraphicsOptions(root, graphics, text as never);
  const slider = root.querySelector<HTMLInputElement>('#graphics-renderScale')!;
  slider.getBoundingClientRect = () => ({ left: 0, width: 200 }) as DOMRect;
  return { slider, chosen };
};

const isHundredth = (value: number): boolean => value === Math.round(value * 100) / 100;

describe('scale slider', () => {
  it('steps in hundredths whatever the range', () => {
    const { slider } = mountSlider();
    expect(Number(slider.getAttribute('step'))).toBe(0.01);
  });

  it('chooses exact hundredths from a pointer position, clamped to the range', () => {
    const { slider, chosen } = mountSlider();
    for (const clientX of [1, 37, 100, 143, 199, 200, 500]) {
      slider.dispatchEvent(new MouseEvent('pointerdown', { clientX }) as never);
    }
    expect(chosen).toHaveLength(7);
    expect(chosen.every(isHundredth)).toBe(true);
    expect(chosen.every((value) => value >= range.min && value <= range.max)).toBe(true);
  });

  it('chooses exact hundredths from an input event', () => {
    const { slider, chosen } = mountSlider();
    slider.value = '0.7075';
    slider.dispatchEvent(new Event('input') as never);
    expect(chosen).toEqual([0.71]);
  });
});
