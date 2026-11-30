import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { ref } from 'lit-html/directives/ref.js';
import { blursFindField } from '../presentation/inputBindings.ts';

export interface FindActions {
  focus: () => void;
  clear: () => void;
}

export interface FindField {
  readonly query: string;
  readonly change: (query: string) => void;
  readonly label: string;
  readonly placeholder?: string;
  readonly list?: boolean;
  readonly field?: (field: HTMLInputElement | undefined) => void;
  readonly className?: string;
}

/** A panel-owned inventory Find; its owner supplies query changes and field focus. */
export const findField = ({
  query,
  change,
  label,
  placeholder,
  list,
  field: setField,
  className,
}: FindField): TemplateResult => html`
  <input
    class=${className ?? ''}
    type="search"
    data-inventory-find
    ?data-inventory-find-list=${list}
    placeholder=${placeholder ?? ''}
    aria-label=${label}
    autocomplete="off"
    .value=${live(query)}
    ${ref((field) => setField?.(field?.tagName === 'INPUT' ? (field as HTMLInputElement) : undefined))}
    @input=${(event: Event) => change((event.target as HTMLInputElement).value)}
    @keydown=${(event: Event) => {
      if (blursFindField(event)) {
        (event.target as HTMLInputElement).blur();
        event.preventDefault();
        event.stopPropagation();
      }
    }}
  />
`;
