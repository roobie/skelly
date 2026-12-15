// `consumed` decides which released files and credits a pack ships, so a wrong filter or order changes what an asset
// pin bump admits. The fixtures are this test's own release, not real content.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { consumed, figures, motions } from '../tools/content/lib/built-pack.ts';

const NAMES_HALF = /half/;
const ann = { author: 'Ann', licence: 'CC0-1.0' };
const zoe = { author: 'Zoë', licence: 'CC0-1.0' };
const annBy = { author: 'Ann', licence: 'CC-BY-4.0' };

const release = {
  packs: {
    'fixture.a': {
      files: [
        'models/rifle.glb',
        'models/rifle.model.json',
        'models/spare.glb',
        'models/unused.glb',
        'sounds/shot/1.ogg',
        'sounds/shot/2.ogg',
        'sounds/unused.ogg',
      ],
    },
    'fixture.b': { files: ['models/other.glb'] },
  },
  models: [
    {
      id: 'rifle',
      pack: 'fixture.a',
      path: 'models/rifle.glb',
      credits: zoe,
      body: 'actors/rifle.body.json',
      clips: 'actors/rifle.clips.json',
    },
    { id: 'spare', pack: 'fixture.a', path: 'models/spare.glb', credits: ann },
    { id: 'unused', pack: 'fixture.a', path: 'models/unused.glb', credits: ann },
    {
      id: 'other',
      pack: 'fixture.b',
      path: 'models/other.glb',
      credits: ann,
      body: 'actors/other.body.json',
      clips: 'actors/other.clips.json',
    },
  ],
  sounds: [
    { pack: 'fixture.a', credits: annBy, variants: [{ path: 'sounds/shot/2.ogg' }, { path: 'sounds/shot/1.ogg' }] },
    { pack: 'fixture.a', credits: annBy, variants: [{ path: 'sounds/unused.ogg' }] },
  ],
  motions: [
    { id: 'swing', pack: 'fixture.a', rig: 'motions/rig.json', path: 'motions/swing.json' },
    { id: 'swing', pack: 'fixture.b', rig: 'motions/rig.json', path: 'motions/other-swing.json' },
    { id: 'stab', pack: 'fixture.a', rig: 'motions/rig.json', path: 'motions/stab.json' },
  ],
};
const consumers = [
  { models: [{ id: 'rifle', mesh: 'models/rifle.glb' }] },
  { sounds: { shot: { takes: ['sounds/shot/2.ogg', 'sounds/shot/1.ogg'] } } },
  { nested: [{ deep: 'models/spare.glb' }] },
];

test('consumed keeps only the pack files its consumers name or carry a model sidecar for, in declared order', () => {
  const { files } = consumed('fixture.a', consumers, release);
  assert.deepEqual(files, [
    'models/rifle.glb',
    'models/rifle.model.json',
    'models/spare.glb',
    'sounds/shot/1.ogg',
    'sounds/shot/2.ogg',
  ]);
});

test('consumed declares nothing for a pack without a release entry or without consumers', () => {
  assert.deepEqual(consumed('fixture.missing', consumers, release), { files: [], sources: [] });
  assert.deepEqual(consumed('fixture.a', [], release), { files: [], sources: [] });
});

test('consumed makes one source per distinct credit, in credit order, listing only that credit consumed files sorted', () => {
  const { sources } = consumed('fixture.a', consumers, release);
  assert.deepEqual(
    sources.map((source) => [source.author, source.licence, source.files]),
    [
      ['Ann', 'CC-BY-4.0', ['sounds/shot/1.ogg', 'sounds/shot/2.ogg']],
      ['Ann', 'CC0-1.0', ['models/spare.glb']],
      ['Zoë', 'CC0-1.0', ['models/rifle.glb']],
    ],
  );
});

test('consumed gives the same output however its consumers and the release rows are ordered', () => {
  const shuffled = {
    ...release,
    models: [...release.models].reverse(),
    sounds: [...release.sounds].reverse(),
  };
  assert.deepEqual(
    consumed('fixture.a', [...consumers].reverse(), shuffled).sources,
    consumed('fixture.a', consumers, release).sources,
  );
});

test('figures lists only the pack models that have a body, by key and declared files', () => {
  assert.deepEqual(figures('fixture.a', release), [
    { id: 'rifle', body: 'actors/rifle.body.json', clips: 'actors/rifle.clips.json', mesh: 'models/rifle.glb' },
  ]);
  assert.deepEqual(figures('fixture.none', release), []);
});

test('figures throws naming a model that declares a body without clips or clips without a body', () => {
  /** @param {{ body?: string, clips?: string }} fields */
  const partial = (fields) => ({
    models: [{ id: 'half', pack: 'fixture.a', path: 'models/half.glb', credits: ann, ...fields }],
  });
  assert.throws(() => figures('fixture.a', partial({ body: 'actors/half.body.json' })), NAMES_HALF);
  assert.throws(() => figures('fixture.a', partial({ clips: 'actors/half.clips.json' })), NAMES_HALF);
  assert.deepEqual(figures('fixture.a', partial({})), []);
});

test('motions lists only the named entry of the named pack, by key and declared files', () => {
  assert.deepEqual(motions('fixture.a', 'swing', release), [
    { id: 'swing', rig: 'motions/rig.json', clips: 'motions/swing.json' },
  ]);
  assert.deepEqual(motions('fixture.a', 'absent', release), []);
});
