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

export const debugRow = (row: DebugRow): TemplateResult => html`
  <div class="debug-row" data-debug-row=${row.id} title=${row.description} role="group" aria-label=${row.label} aria-describedby=${`${row.id}-description`}>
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
