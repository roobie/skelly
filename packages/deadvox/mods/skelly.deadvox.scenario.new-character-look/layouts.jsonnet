local house = (import '../skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet').layouts[0];
local roof = { template: 'new_character_low_roof', position: [-12, 20.5, 8], rotation: 0 };
{
  layouts: [house + {
    id: 'testHouseNewCharacter',
    buildings+: [roof],
    // Shamblers wander south of the garden wall, so the world visibly moves on while the character is dead.
    actors: [
      { type: 'shambler', position: [-6, 21, 14] },
      { type: 'shambler', position: [-12, 21, 16] },
      { type: 'shambler', position: [-3, 21, 18] },
    ],
    // The default spawn stands under the low roof, so a new character's standing body never fits there and the search
    // moves it; a first entry with a `focus` prop stands at that prop on the showroom deck instead.
    player: { position: [-10, 21, 10], bearing: 0 },
  }],
}
