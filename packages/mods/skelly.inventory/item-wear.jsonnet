local classes = {
  metal: { color: '#8f5130', mix: 0.65 },
  cloth: { color: '#b0a998', mix: 0.65 },
  wood: { color: '#84847c', mix: 0.65 },
  polymer: { color: '#aaa89c', mix: 0.4 },
  glass: { color: '#b5b5ab', mix: 0.2 },
  paper: { color: '#a9986f', mix: 0.5 },
  organic: { color: '#756752', mix: 0.35 },
  wax: { color: '#998d72', mix: 0.3 },
  mineral: { color: '#8e8a80', mix: 0.25 },
  fuel: { color: '#ba8429', mix: 0 },
};
local pigment(color, mix) = { color: color, mix: mix };
// Sizes are in model metres: chips about one step of the models' coarse grid, patches a palm to a forearm across.
local recipe(rim, core, floor, roughness, metalness=0, coat=0, chipMetres=0.03125, patchMetres=0.25, lowBias=0.6) = {
  chipMetres: chipMetres,
  patchMetres: patchMetres,
  lowBias: lowBias,
  rim: rim,
  core: core,
  floor: floor,
  roughness: roughness,
  metalness: metalness,
  coat: coat,
};
// Which material takes which recipe is in `tools/jsonnet/lib/item-presentation.libsonnet`.
local recipes = {
  // Dull paint, then grey primer, then red earth: never safety orange. The primer is lighter than a dark paint, or
  // the broken edge is lost on it.
  painted: recipe(pigment('#8e8a81', 0.85),pigment('#5a4438', 0.9), pigment('#8a857a', 0.18), roughness=0.7, metalness=0.8, coat=0.9),
  // Bare steel and iron have no primer to show: warm dry edges round dark pits.
  bare: recipe(pigment('#6e5242', 0.65), pigment('#3a2a22', 0.8), pigment('#6e5a4a', 0.2), roughness=0.7, metalness=0.6, coat=1),
  // Coated and nonferrous metal does not rust: cool chalk and rubbed grey.
  protected: recipe(pigment('#b7bcc0', 0.45), pigment('#8b9094', 0.6), pigment('#a8acae', 0.15), roughness=0.5, metalness=0.3, coat=0.8),
  rubber: recipe(pigment('#66656a', 0.4), pigment('#47474b', 0.6), pigment('#55555a', 0.12), roughness=0.5),
  // Haze with no favoured corner or edge.
  glass: recipe(pigment('#9a9890', 0.25), pigment('#8a877c', 0.4), pigment('#a5a49c', 0.12), roughness=0.5, patchMetres=0.35, lowBias=0),
  plastic: recipe(pigment('#8f8d85', 0.25), pigment('#a5a39a', 0.32), pigment('#8a8880', 0.08), roughness=0.4, coat=0.5),
  // Faint, since a little pale pigment shows strongly on dark cloth; patches small enough that each face of a seat
  // takes some.
  cloth: recipe(pigment('#908a7c', 0.07), pigment('#989182', 0.11), pigment('#908b80', 0.05), roughness=0.3, chipMetres=0.0625, lowBias=0.2),
  wood: recipe(pigment('#8f8b82', 0.5), pigment('#6f6b63', 0.65), pigment('#8a857a', 0.18), roughness=0.5),
  // Reflective graphics keep their look at any condition.
  graphic: recipe(pigment('#000000', 0), pigment('#000000', 0), pigment('#000000', 0), roughness=0),
  // Any surface not named above takes a faint rub.
  gentle: recipe(pigment('#9a968c', 0.25), pigment('#77736a', 0.35), pigment('#8a867c', 0.1), roughness=0.3),
};
{
  itemWear: [{
    id: 'core',
    bands: [
      { from: 0, tints: classes },
      { from: 0.4, tints: { [c]: classes[c] + { mix: classes[c].mix * 0.5 } for c in std.objectFields(classes) } },
      { from: 0.8, tints: { [c]: classes[c] + { mix: 0 } for c in std.objectFields(classes) } },
    ],
    recipes: recipes,
    // One per inventory condition band, lowest first: a pristine part is factory clean.
    strengths: [255, 190, 120, 55, 0],
  }],
}
