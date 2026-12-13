// `consumed` decides which released files and credits a pack ships, so a wrong filter or order changes what an asset
// pin bump admits. The fixtures are this test's own release, not real content.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { consumed, figures, motions } from '../tools/content/lib/built-pack.ts';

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

test('consumed keeps only the pack files its consumers name or carry a model sidecar for', () => {
  const { files } = consumed('fixture.a', consumers, release);
  assert.deepEqual(
    [...files].sort(),
    [
      'models/rifle.glb',
      'models/rifle.model.json',
      'models/spare.glb',
      'sounds/shot/1.ogg',
      'sounds/shot/2.ogg',
    ].sort(),
  );
  assert.deepEqual(
    files,
    release.packs['fixture.a'].files.filter((path) => files.includes(path)),
  );
});

test('consumed declares nothing for a pack without a release entry or without consumers', () => {
  assert.deepEqual(consumed('fixture.missing', consumers, release), { files: [], sources: [] });
  assert.deepEqual(consumed('fixture.a', [], release), { files: [], sources: [] });
});

test('consumed makes one source per distinct credit, listing only that credit consumed files in order', () => {
  const { sources } = consumed('fixture.a', consumers, release);
  const byAuthor = Object.fromEntries(sources.map((source) => [`${source.author}/${source.licence}`, source.files]));
  assert.deepEqual(byAuthor, {
    'Ann/CC0-1.0': ['models/spare.glb'],
    'Ann/CC-BY-4.0': ['sounds/shot/1.ogg', 'sounds/shot/2.ogg'],
    'Zoë/CC0-1.0': ['models/rifle.glb'],
  });
  assert.equal(sources.length, 3);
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

test('motions lists only the named entry of the named pack, by key and declared files', () => {
  assert.deepEqual(motions('fixture.a', 'swing', release), [
    { id: 'swing', rig: 'motions/rig.json', clips: 'motions/swing.json' },
  ]);
  assert.deepEqual(motions('fixture.a', 'absent', release), []);
});
