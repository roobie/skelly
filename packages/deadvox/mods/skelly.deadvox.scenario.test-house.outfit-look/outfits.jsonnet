local shambler = [actor for actor in (import '../skelly.deadvox.actors/enemies.jsonnet').actors if actor.id == 'shambler'][0];
local passive = import 'tools/jsonnet/lib/passive-actor.libsonnet';
{
  actors: [passive.of(shambler, 'outfit_look_shambler')],
  actorOutfits: [
    { id: 'fixture_outfit_empty' },
    { id: 'fixture_outfit_medical', carried: { kind: 'fixed', items: [{ item: 'bandage', condition: 0.6 }] } },
    { id: 'fixture_outfit_tools', carried: { kind: 'table', table: 'fixture_outfit_tools' } },
    { id: 'fixture_outfit_area', carried: { kind: 'fixed', items: [{ item: 'matches', condition: 1 }] } },
  ],
  outfitMixes: [
    { id: 'fixture_outfit_empty', entries: [{ outfit: 'fixture_outfit_empty', weight: 1 }] },
    { id: 'fixture_outfit_area', entries: [{ outfit: 'fixture_outfit_area', weight: 1 }] },
    { id: 'fixture_outfit_medical', entries: [{ outfit: 'fixture_outfit_medical', weight: 1 }] },
    { id: 'fixture_outfit_tools', entries: [{ outfit: 'fixture_outfit_tools', weight: 1 }] },
  ],
  loot: [{ id: 'fixture_outfit_tools', rolls: [1, 1], entries: [
    { id: 'tool', weight: 1, item: 'screwdriver', condition: [0.4, 0.8] },
    { id: 'tape', weight: 1, item: 'duct_tape', condition: [0.4, 0.8] },
  ] }],
}
