import assert from 'node:assert/strict';
import test from 'node:test';
import { addedEntries, tooYoungEntries } from './check.mjs';

test('only entries the head adds or bumps are checked', () => {
  const kept = { name: 'kept', version: '1.0.0' };
  const bumped = { name: 'bumped', version: '1.1.0' };
  const base = new Map([
    ['kept@1.0.0', kept],
    ['bumped@1.0.0', { name: 'bumped', version: '1.0.0' }],
  ]);
  const head = new Map([
    ['kept@1.0.0', kept],
    ['bumped@1.1.0', bumped],
  ]);

  assert.deepEqual(addedEntries(base, head), [bumped]);
});

test('an entry passes only when released strictly more than one week before it was added', () => {
  /**
   * @param {string} name
   * @param {string | undefined} released
   */
  const dated = (name, released) => ({
    name,
    version: '1.0.0',
    released: released === undefined ? undefined : new Date(released),
  });
  const entries = [
    dated('old', '2026-06-07T23:59:59.999Z'),
    dated('edge', '2026-06-08T00:00:00.000Z'),
    dated('young', '2026-06-10T00:00:00.000Z'),
    dated('unknown', undefined),
  ];

  assert.deepEqual(
    tooYoungEntries(entries, new Date('2026-06-15T00:00:00Z')).map(({ name }) => name),
    ['edge', 'young', 'unknown'],
  );
});
