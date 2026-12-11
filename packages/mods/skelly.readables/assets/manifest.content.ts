import { consumed } from '../../../../tools/content/lib/built-pack.ts';
import modelsReadables from '../models-readables.json' with { type: 'json' };

const release = consumed('skelly.readables', [modelsReadables]);

export const releasedFiles = release.files;

export default {
  sources: [
    ...release.sources,
    {
      title: 'Project-built low-poly hand-tool and content stand-ins',
      url: 'https://github.com/roobie/skelly',
      author: 'Skelly contributors',
      licence: 'CC0-1.0',
      download: null,
      files: ['assets/models/paper_sheet.glb', 'assets/models/folded_note.glb'],
      changes:
        'Built from primitive meshes for readable ground-pile silhouettes; no external asset source or texture is used.',
    },
  ],
};
