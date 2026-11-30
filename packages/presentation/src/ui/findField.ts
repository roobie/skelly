import { html, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { ref } from 'lit-html/directives/ref.js';
import { blursFindField } from '../presentation/inputBindings.ts';

const clearers = new WeakMap<HTMLInputElement, () => void>();
/** Clears a Find through the panel owner that declared it. */
export const clearFindField = (field: HTMLInputElement): void => clearers.get(field)?.();

export interface FindField {
  readonly query: string;
  readonly change: (query: string) => void;
  readonly clear: () => void;
  readonly label: string;
  readonly className?: string;
}

/** A panel-owned inventory Find; its owner supplies both query changes and clearing. */
export const findField = ({ query, change, clear, label, className }: FindField): TemplateResult => html`
  <input
    class=${className ?? ''}
    type="search"
    data-inventory-find
    data-inventory-find-main
    placeholder=${label}
    aria-label=${label}
    autocomplete="off"
    .value=${live(query)}
    ${ref((field) => {
      if (field?.tagName === 'INPUT') {
        clearers.set(field as HTMLInputElement, clear);
      }
    })}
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
