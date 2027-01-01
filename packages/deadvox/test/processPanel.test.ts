// @vitest-environment happy-dom

import { factDetailButton } from '@skelly/presentation/internal/ui/factDetail.ts';
import { render } from 'lit-html';
import { describe, expect, it, vi } from 'vitest';

describe('a button that states its consequence', () => {
  it('carries the fact on itself, for pointer, keyboard and description, and presses once', () => {
    const press = vi.fn();
    const root = document.createElement('div');
    document.body.append(root);
    render(factDetailButton('Label', 'Fact', 'fact-1', press), root);
    const button = root.querySelector('button')!;
    // The reveal rules act on a hovered or focused `.fact-detail` and its own child copy.
    expect(button.matches('.fact-detail')).toBe(true);
    const copy = button.querySelector(':scope > .fact-detail-copy')!;
    expect(button.getAttribute('aria-describedby')).toBe(copy.id);
    expect(copy.textContent).toBe('Fact');
    expect(button.getAttribute('aria-label')).toBe('Label');
    button.focus();
    expect(document.activeElement).toBe(button);
    button.click();
    expect(press).toHaveBeenCalledOnce();
    root.remove();
  });
});
