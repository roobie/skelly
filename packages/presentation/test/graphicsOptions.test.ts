// @vitest-environment happy-dom
import type { GraphicsKey, GraphicsOptions } from '@skelly/engine/look';
import { describe, expect, it } from 'vitest';
import type { GraphicsControls } from '../src/presentation/graphicsControls.ts';
import { renderGraphicsOptions } from '../src/ui/graphicsOptions.ts';

const text = { graphicsHeading: '', modDefault: '', reloadDetail: '', noMatches: '', on: '', off: '' };

interface Range {
  min: number;
  max: number;
  step?: number;
  /** The value the game holds, which an adaptive scale may leave off the slider's grid. */
  held?: number;
}

const mountSlider = (range: Range): { slider: HTMLInputElement; chosen: number[] } => {
  const chosen: number[] = [];
  const { held = range.max, step = 0.01, ...bounds } = range;
  const option = { label: 'Scale', default: bounds.max, step, ...bounds };
  const tuning = new Proxy({} as GraphicsOptions, { get: () => option });
  const graphics = {
    tuning,
    values: new Proxy({}, { get: () => held }),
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

const point = (slider: HTMLInputElement, clientX: number): void => {
  slider.dispatchEvent(new MouseEvent('pointerdown', { clientX }) as never);
};

const input = (slider: HTMLInputElement, value: string): void => {
  slider.value = value;
  slider.dispatchEvent(new Event('input') as never);
};

describe('scale slider', () => {
  it('maps the pointer across a range whose hundredth part is not a hundredth, ends included', () => {
    const { slider, chosen } = mountSlider({ min: 0.25, max: 1 });
    for (const clientX of [1, 100, 198, 200, 500]) {
      point(slider, clientX);
    }
    expect(chosen).toEqual([0.25, 0.63, 0.99, 1, 1]);
  });

  it('keeps the native step, the pointer and the input on one grid when the bounds are off it', () => {
    const { slider, chosen } = mountSlider({ min: 0.253, max: 0.997 });
    expect([slider.getAttribute('min'), slider.getAttribute('max'), slider.getAttribute('step')]).toEqual([
      '0.26',
      '0.99',
      '0.01',
    ]);
    point(slider, 1);
    point(slider, 200);
    input(slider, '0.993');
    expect(chosen).toEqual([0.26, 0.99, 0.99]);
  });

  it.each([
    { bounds: { min: 0.250_000_001, max: 1 }, ends: ['0.26', '1'] },
    { bounds: { min: 0.25, max: 0.989_999_999 }, ends: ['0.25', '0.98'] },
    { bounds: { min: 0.249_999_999, max: 0.760_000_001 }, ends: ['0.25', '0.76'] },
    { bounds: { min: 0.29, max: 0.76 }, ends: ['0.29', '0.76'] },
  ])('keeps the grid inside the bounds $bounds', ({ bounds, ends }) => {
    const { slider } = mountSlider(bounds);
    expect([slider.getAttribute('min'), slider.getAttribute('max')]).toEqual(ends);
  });

  it('snaps an input to the nearest hundredth', () => {
    const { slider, chosen } = mountSlider({ min: 0.25, max: 1 });
    input(slider, '0.7075');
    expect(chosen).toEqual([0.71]);
  });

  it('offers a range with no hundredth inside as its minimum alone, not adjustable', () => {
    const { slider, chosen } = mountSlider({ min: 0.251, max: 0.259 });
    expect(slider.disabled).toBe(true);
    point(slider, 100);
    input(slider, '0.255');
    expect(chosen).toEqual([0.251, 0.251]);
  });

  it('snaps to the option step and lands exactly on a midpoint of a coarse grid', () => {
    const { slider, chosen } = mountSlider({ min: 0.25, max: 0.75, step: 0.05 });
    expect(slider.getAttribute('step')).toBe('0.05');
    point(slider, 100);
    input(slider, '0.52');
    input(slider, '0.4749');
    expect(chosen).toEqual([0.5, 0.5, 0.45]);
  });

  it('steps a bound off a coarse grid inward', () => {
    const { slider } = mountSlider({ min: 0.27, max: 0.93, step: 0.05 });
    expect([slider.getAttribute('min'), slider.getAttribute('max')]).toEqual(['0.3', '0.9']);
  });

  it('leaves a held value off the grid alone until the player moves the slider', () => {
    const { slider, chosen } = mountSlider({ min: 0.25, max: 1, step: 0.05, held: 0.53 });
    expect(slider.parentElement!.querySelector('output')!.textContent).toBe('0.53');
    expect(chosen).toEqual([]);
  });

  it('disables a fixed option', () => {
    const { slider, chosen } = mountSlider({ min: 0.5, max: 0.5 });
    expect(slider.disabled).toBe(true);
    point(slider, 150);
    expect(chosen).toEqual([0.5]);
  });
});
