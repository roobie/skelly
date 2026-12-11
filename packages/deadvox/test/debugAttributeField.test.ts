// @vitest-environment happy-dom
import { render } from 'lit-html';
import { expect, it } from 'vitest';
import { type AttributeRow, attributeInput } from '../src/debug/index.ts';

it('keeps an uncommitted attribute entry and its focus through an unrelated redraw, then shows the owner value after a refused commit', () => {
  const host = document.createElement('div');
  document.body.append(host);
  const owner = 100;
  const committed: string[] = [];
  // The owner refuses every entry, as it does a value off the scale.
  const refuse = (_id: string, entered: string): number => {
    committed.push(entered);
    return owner;
  };
  const row: AttributeRow = { id: 'fixture_attribute', name: 'Fixture attribute', value: owner };
  const draw = () => render(attributeInput(row, refuse), host);
  draw();
  const field = host.querySelector('input');
  if (!field) {
    throw new Error('The attribute row drew no field');
  }
  field.focus();
  field.value = '1000';
  field.dispatchEvent(new Event('input'));
  draw();
  expect(host.querySelector('input')).toBe(field);
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe('1000');
  expect(committed).toEqual([]);

  field.value = '0';
  field.dispatchEvent(new Event('change'));
  expect(committed).toEqual(['0']);
  expect(field.value).toBe(String(owner));
  host.remove();
});
