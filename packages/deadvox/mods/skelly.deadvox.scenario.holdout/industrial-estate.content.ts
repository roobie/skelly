// The metalworks the industrial estate stands, the work sites' own with its sheet bearers emptied: a visit adds chances
// to find supplies without guaranteeing more sheet metal. The estate's plan is `holdout-industrial-estate.libsonnet`.
import { metalworks } from '../skelly.deadvox.work-sites/industry.ts';
import { thing } from '../skelly.deadvox.work-sites/things.ts';

const works = metalworks('estate_metalworks', ['work_site_brick'], thing('sheet_metal_stack', 1));

// A fencer's stock left in the court: a short electric run on its energiser and spare pieces stood apart from it, none
// of it fed by a grid; see `packages/deadvox/docs/electricity.md`, "Electric fence".
const course = (run: string, spares: string): string[] => [run, '............', '............', spares];
const fenceStock = {
  id: 'estate_fence_stock',
  lootContext: { usage: [], tier: 'Tier1' },
  size: [12, 5, 4],
  palette: {
    '.': 'air',
    g: 'gravel',
    E: { furniture: 'fence_energiser', facing: 's' },
    P: { furniture: 'fence_panel' },
    G: { furniture: 'fence_gate' },
  },
  layers: [
    Array.from({ length: 4 }, () => 'gggggggggggg'),
    course('EPPPPPPPP...', 'PPPP..GG....'),
    course('EPPPPPPPP...', 'PPPP..GG....'),
    course('EPPPPPPPP...', 'PPPP..GG....'),
    course('.PPPPPPPP...', 'PPPP..GG....'),
  ],
};

export default {
  furniture: works.furniture,
  mapPieces: works.mapPieces,
  mapAssemblies: works.mapAssemblies,
  templates: [fenceStock],
};
