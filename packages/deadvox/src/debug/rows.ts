import { html, nothing, type TemplateResult } from 'lit-html';
import { ifDefined } from 'lit-html/directives/if-defined.js';

export interface DebugRow {
  readonly id: string;
  readonly label: string;
  readonly labelControl?: boolean;
  readonly description: string;
  readonly control: TemplateResult;
  readonly value?: string;
  readonly afterValue?: TemplateResult | undefined;
  readonly key?: string | TemplateResult;
  readonly announceValue?: boolean;
}

const pointerFocus = (event: Event): void => {
  (event.currentTarget as HTMLElement).setAttribute('data-pointer-focus', '');
};
const keyboardFocus = (event: Event): void => {
  (event.currentTarget as HTMLElement).removeAttribute('data-pointer-focus');
};
const leaveFocus = {
  capture: true,
  handleEvent(event: FocusEvent): void {
    const row = event.currentTarget as HTMLElement;
    if (!(event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) {
      row.removeAttribute('data-pointer-focus');
    }
  },
};

export const debugRow = (row: DebugRow): TemplateResult => html`
  <div class="debug-row" data-debug-row=${row.id} role="group" aria-label=${row.label} aria-describedby=${`${row.id}-description`}
    @pointerdown=${pointerFocus} @keydown=${keyboardFocus} @blur=${leaveFocus}>
    ${
      row.labelControl
        ? html`<label class="debug-row-label" for=${row.id}>${row.label}</label>`
        : html`<span class="debug-row-label">${row.label}</span>`
    }
    <div class=${row.afterValue ? 'debug-row-control debug-row-stepper' : 'debug-row-control'}>
      ${row.control}
      ${row.value ? html`<span class="debug-row-value" aria-live=${ifDefined(row.announceValue ? 'polite' : undefined)}>${row.value}</span>` : nothing}
      ${row.afterValue ?? nothing}
    </div>
    <span class="debug-row-key">${row.key || 'no key'}</span>
    <span class="debug-row-description" id=${`${row.id}-description`}>${row.description}</span>
  </div>
`;
