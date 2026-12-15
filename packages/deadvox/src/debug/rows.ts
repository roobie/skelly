import { html, nothing, render, type TemplateResult } from 'lit-html';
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

export const updateDebugDetail = (root: HTMLElement): void => {
  const panel = root.querySelector('.debug-panel');
  const detail = panel?.querySelector<HTMLElement>('.debug-detail-text');
  if (!(panel && detail)) {
    return;
  }
  const cursor = root.ownerDocument.getElementById('game-cursor');
  // The hand sprite has a margin; its transform is the pointer hotspot.
  const point = cursor && !cursor.hidden ? new DOMMatrixReadOnly(cursor.style.transform) : undefined;
  const hovered = point
    ? root.ownerDocument.elementFromPoint(point.m41, point.m42)?.closest('.debug-row')
    : panel.querySelector('.debug-row:hover');
  const focused = root.ownerDocument.activeElement?.closest('.debug-row');
  const candidate = hovered && panel.contains(hovered) ? hovered : focused;
  const row = candidate && panel.contains(candidate) ? candidate : null;
  const text = row?.querySelector('.debug-row-description')?.textContent ?? '';
  if (detail.textContent !== text) {
    render(text, detail);
  }
};

export const debugRow = (row: DebugRow): TemplateResult => html`
  <div class="debug-row" data-debug-row=${row.id} role="group" aria-label=${row.label} aria-describedby=${`${row.id}-description`}>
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
    <span class="debug-row-description" id=${`${row.id}-description`} hidden>${row.description}</span>
  </div>
`;
