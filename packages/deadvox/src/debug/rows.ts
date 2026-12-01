import { html, nothing, type TemplateResult } from 'lit-html';

export interface DebugRow {
  readonly id: string;
  readonly label: string;
  readonly labelControl?: boolean;
  readonly description: string;
  readonly control: TemplateResult;
  readonly value?: string;
  readonly afterValue?: TemplateResult | undefined;
  readonly key?: string;
}

const pointerFocus = (event: Event): void => {
  (event.currentTarget as HTMLElement).setAttribute('data-pointer-focus', '');
};
const keyboardFocus = (event: Event): void => {
  (event.currentTarget as HTMLElement).removeAttribute('data-pointer-focus');
};
const leaveFocus = (event: FocusEvent): void => {
  const row = event.currentTarget as HTMLElement;
  if (!(event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) {
    row.removeAttribute('data-pointer-focus');
  }
};

export const debugRow = (row: DebugRow): TemplateResult => html`
  <div class="debug-row" data-debug-row=${row.id} role="group" aria-label=${row.label} aria-describedby=${`${row.id}-description`}
    @pointerdown=${pointerFocus} @keydown=${keyboardFocus} @focusout=${leaveFocus}>
    ${row.labelControl
      ? html`<label class="debug-row-label" for=${row.id}>${row.label}</label>`
      : html`<span class="debug-row-label">${row.label}</span>`}
    <div class="debug-row-control" aria-label=${row.label} aria-describedby=${`${row.id}-description`}>
      ${row.control}
      ${row.value === undefined ? nothing : html`<output class="debug-row-value" for=${row.id}>${row.value}</output>`}
      ${row.afterValue ?? nothing}
    </div>
    <span class="debug-row-key">${row.key || 'no key'}</span>
    <span class="debug-row-description" id=${`${row.id}-description`}>${row.description}</span>
  </div>
`;
