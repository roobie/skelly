import authored from '../skelly.deadvox.site-generation/site-generation.json' with { type: 'json' };

// The look needs a known shape at a known place, so each of its patches of woodland always grows its one shape and
// nothing grows between them. The wider margin trees keep from a spawn would leave a walk to the nearest one.
const always = (shape: string) => ({ density: 1, treeMix: [shape] });

export default {
  siteGeneration: authored.siteGeneration.map((entry) => ({
    ...entry,
    vegetation: {
      ...entry.vegetation,
      regionProfiles: {
        ...entry.vegetation.regionProfiles,
        look_broadleaf: always('broadleaf'),
        look_conifer: always('conifer'),
        look_young: always('young'),
      },
      crownMarginMetres: 0,
      obstacleMarginMetres: 0,
      openDensity: 0,
      forestDensityField: { ...entry.vegetation.forestDensityField, floor: 1, gain: 0, ceiling: 1 },
    },
  })),
};
