import { restorationStart } from '../../../../tools/content/lib/restoration-start.ts';

const pocket = { kind: 'pocket', parent: 'debug_start_kit', pocket: 0 } as const;

// A spare for every slot the seed can fail and the tools every service needs, so the check starts at the module.
export default {
  starts: [
    restorationStart('holdoutrestorationlook', [
      { id: 'screwdriver', item: 'screwdriver', condition: 1, destination: pocket },
      { id: 'pliers', item: 'adjustable_pliers', condition: 1, destination: pocket },
      { id: 'brushes', item: 'exciter_brush_set', condition: 1, destination: pocket },
      { id: 'governor', item: 'governor_linkage', condition: 1, destination: pocket },
      { id: 'fuse', item: 'field_fuse', condition: 1, destination: pocket },
    ]),
  ],
};
