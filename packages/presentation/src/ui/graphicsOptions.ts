import type { ScreenText } from '@skelly/engine/content';
import { GRAPHICS_KEYS, type GraphicsKey, type GraphicsOptions } from '@skelly/engine/look';
import { hundredthsText } from '@skelly/engine/text';
import { html, nothing, render, type TemplateResult } from 'lit-html';
import type { GraphicsControls } from '../presentation/graphicsControls.ts';
import { comboBox } from './comboBox.ts';
import { factDetail } from './factDetail.ts';

type OptionsText = ScreenText['options'];

const valueText = (value: number | boolean, text: OptionsText): string => {
  if (typeof value === 'number') {
    return hundredthsText(value);
  }
  return value ? text.on : text.off;
};

/** The game's combo box, not a native select: the locked-pointer menu can only operate drawn controls. */
const choiceControl = (
  key: GraphicsKey,
  option: Extract<GraphicsOptions[GraphicsKey], { choices: unknown }>,
  state: { value: number; change: (value: number) => void; text: OptionsText },
): TemplateResult =>
  html`${comboBox({
    id: `graphics-${key}`,
    label: option.label,
    options: option.choices.map((choice) => ({ value: String(choice.value), label: choice.label })),
    value: String(state.value),
    emptyLabel: state.text.noMatches,
    choose: (value) => state.change(Number(value)),
  })}`;

// Absorbs the float residue of a bound such as 0.29 * 100 before it is rounded up or down to the grid.
const GRID_TOLERANCE = 1e-6;

interface ScaleGrid {
  lowest: number;
  highest: number;
  /** Whole steps in 1; the schema guarantees the option's step divides 1 evenly. */
  stepsPerUnit: number;
}

/**
 * The option's steps inside its range: the one grid the native step, the keyboard and the pointer all use.
 * A range holding no step offers its minimum alone, which is then not adjustable.
 */
const scaleGrid = (option: GraphicsOptions['bloomScale']): ScaleGrid => {
  const stepsPerUnit = Math.round(1 / option.step);
  let lowest = Math.ceil(option.min * stepsPerUnit - GRID_TOLERANCE);
  let highest = Math.floor(option.max * stepsPerUnit + GRID_TOLERANCE);
  // The tolerance may admit a step a hair outside the bounds, which the graphics setter rejects.
  if (lowest / stepsPerUnit < option.min) {
    lowest += 1;
  }
  if (highest / stepsPerUnit > option.max) {
    highest -= 1;
  }
  return lowest > highest
    ? { lowest: option.min, highest: option.min, stepsPerUnit }
    : { lowest: lowest / stepsPerUnit, highest: highest / stepsPerUnit, stepsPerUnit };
};

// Dividing the integer step count, not multiplying by the step, yields the double nearest the value.
const snapToGrid = (grid: ScaleGrid, raw: number): number =>
  Math.max(grid.lowest, Math.min(grid.highest, Math.round(raw * grid.stepsPerUnit) / grid.stepsPerUnit));

const scaleControl = (
  key: GraphicsKey,
  option: GraphicsOptions['bloomScale'],
  state: { value: number; change: (value: number | boolean) => void },
): TemplateResult => {
  const grid = scaleGrid(option);
  const setFromPointer = (event: MouseEvent | PointerEvent): void => {
    if (event.clientX === 0) {
      return;
    }
    const bounds = (event.currentTarget as HTMLInputElement).getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    state.change(snapToGrid(grid, grid.lowest + ratio * (grid.highest - grid.lowest)));
  };
  return html`<input
    id="graphics-${key}"
    type="range"
    min=${grid.lowest}
    max=${grid.highest}
    step=${option.step}
    .value=${String(state.value)}
    ?disabled=${grid.lowest === grid.highest}
    @input=${(event: Event) => state.change(snapToGrid(grid, Number((event.currentTarget as HTMLInputElement).value)))}
    @pointerdown=${setFromPointer}
    @click=${setFromPointer}
  />`;
};

const control = (
  key: GraphicsKey,
  option: GraphicsOptions[GraphicsKey],
  state: { value: number | boolean; change: (value: number | boolean) => void; text: OptionsText },
): TemplateResult => {
  if ('choices' in option) {
    return choiceControl(key, option, { ...state, value: Number(state.value) });
  }
  if ('options' in option) {
    return html`<input
      id="graphics-${key}"
      type="checkbox"
      .checked=${Boolean(state.value)}
      ?disabled=${option.options.length === 1}
      @change=${(event: Event) => state.change((event.currentTarget as HTMLInputElement).checked)}
    />`;
  }
  return scaleControl(key, option, { ...state, value: Number(state.value) });
};

export const renderGraphicsOptions = (root: HTMLElement, graphics: GraphicsControls, text: OptionsText): void => {
  const draw = (): void => {
    const { values, player } = graphics;
    const row = (key: GraphicsKey): TemplateResult => {
      const option = graphics.tuning[key];
      const change = (value: number | boolean): void => {
        graphics.set(key, value);
        draw();
      };
      return html`
        <div class="graphics-options__row" data-graphics-key=${key}>
          <label for="graphics-${key}">${'choices' in option ? factDetail(option.label, text.reloadDetail) : option.label}</label>
          ${control(key, option, { value: values[key], change, text })}
          ${'choices' in option ? nothing : html`<output>${valueText(values[key], text)}</output>`}
          <button
            type="button"
            ?disabled=${player[key] === undefined}
            @click=${() => {
              graphics.clear(key);
              draw();
            }}
          >${text.modDefault}</button>
        </div>
      `;
    };
    // The two a player is likely to want lead; the rest trade look for speed one effect at a time.
    const common: readonly GraphicsKey[] = ['msaaSamples', 'renderScale'];
    render(
      html`<section class="graphics-options">
        ${common.map(row)}
        <details class="menu-group">
          <summary>${text.advancedHeading}</summary>
          ${GRAPHICS_KEYS.filter((key) => !common.includes(key)).map(row)}
        </details>
      </section>`,
      root,
    );
  };
  draw();
};
