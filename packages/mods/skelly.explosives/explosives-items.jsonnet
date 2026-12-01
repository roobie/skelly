// Explosives (`packages/deadvox/DESIGN.md`, "Hand grenade").

// Tuned so one grenade in the middle of a horde shreds it: against shamblers the blast kills within about two
// thirds of its radius and severs limbs nearly to its edge, and one fragment severs a limb. A full-strength level throw
// clears the blast, while fragments reach beyond it as a separate hazard. The fragment count
// stays where one blast into a full horde costs about a frame.
(import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  items: [
    {
      id: 'frag_grenade',
      name: 'Hand grenade',
      category: 'weapon',
      model: 'frag_grenade',
      size: [1, 1],
      description: 'A fragmentation grenade. With the pin pulled, its fuse lights as it leaves the hand.',
      explosive: {
        fuseSimSeconds: 4,
        blast: {
          damageKind: 'blunt',
          materialTargets: 'radial',
          materialKind: 'blast',
          radiusMetres: 7,
          damage: 180,
          materialStrength: 180,
          strikeSoundLimit: 8,
          impulse: 30,
        },
        fragments: { damageKind: 'pierce', count: 600, damage: 30, rangeMetres: 15, impulse: 0.5 },
        sound: 'grenade_blast',
      },
    },
    {
      id: 'breach_charge',
      name: 'Breach charge',
      category: 'weapon',
      model: 'frag_grenade',
      size: [2, 2],
      description: 'An explosive charge. Its fuse lights when released with the pin pulled.',
      explosive: {
        fuseSimSeconds: 8,
        blast: {
          damageKind: 'blunt',
          materialTargets: 'face-neighbours',
          materialKind: 'breach',
          radiusMetres: 4.5,
          damage: 240,
          materialStrength: 720,
          strikeSoundLimit: 8,
          impulse: 45,
        },
        fragments: { damageKind: 'pierce', count: 600, damage: 30, rangeMetres: 18, impulse: 0.5 },
        sound: 'grenade_blast',
      },
    },
  ],
})
