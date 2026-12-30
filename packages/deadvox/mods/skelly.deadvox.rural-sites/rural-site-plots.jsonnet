// Each rural service post with its yard as one building, so a scenario that scatters destinations draws the whole
// place. The geometry is the sites' own literal templates, set side by side where their demo layouts set them.
local kit = import 'tools/jsonnet/lib/kit-piece.libsonnet';
local police = import 'rural-police.jsonnet';
local medical = import 'rural-medical.jsonnet';
local substation = import 'rural-substation.jsonnet';
local style = 'rural_site';
local find(site, id) = [t for t in site.templates if t.id == id][0];

local claim(entry) =
  if std.type(entry) == 'string' then (if entry == 'air' then 'R' else 'S')
  else if std.get(entry, 'ground', false) then '.'
  else if std.objectHas(entry, 'groundLoot') then 'A'
  else 'S';

local piece(template) = {
  local palette = template.palette,
  id: template.id + '_plot_body', size: template.size, style: style, lootContext: template.lootContext,
  palette: {
    [mark]: if std.type(palette[mark]) == 'string' then {
      role: if palette[mark] == 'air' then 'opening' else 'shell', material: palette[mark],
    } else palette[mark]
    for mark in std.objectFields(palette)
  },
  layers: template.layers,
  ownership: kit.ownership(template.layers, { [mark]: claim(palette[mark]) for mark in std.objectFields(palette) }),
  anchors: {}, ports: [],
};

// The demo's police yard stands the station's front to the north. The plot is that yard turned about, so it fronts
// south as the station does. The duty officer's body is left out, because what a body wears is certain loot and a
// scattered destination promises none.
local policeStation = find(police, 'rural_police_station') + { palette+: { X: 'air' } };
local policeFront = find(police, 'rural_police_front_fence');
local policeBack = find(police, 'rural_police_back_fence');
local policeSide = find(police, 'rural_police_side_fence');
local medicalPost = find(medical, 'rural_medical_post');
local medicalGrounds = find(medical, 'rural_medical_grounds') + { palette+: { '.': { ground: true } } };
local substationHouse = find(substation, 'rural_substation');
local substationYard = find(substation, 'rural_substation_yard');
local substationPole = find(substation, 'rural_substation_pole');

local slot(id, template, at, turn=0) = {
  id: id, at: at, turn: turn,
  size: if turn % 2 == 0 then template.size else [template.size[2], template.size[1], template.size[0]],
  choices: [{ ref: { kind: 'piece', id: template.id + '_plot_body' }, weight: 1 }],
};
// `main` is the building the plot is entered at, set at `mainAt`; its front, south, is the plot's.
local plot(id, size, main, mainAt, yard) = {
  id: id, size: size, lootContext: main.lootContext, eligibility: { settlementKinds: ['rural'] },
  slots: [slot('building', main, mainAt)] + yard,
  joins: [], ports: [], anchors: {},
  access: {
    ground: 'ground',
    entrance: [mainAt[axis] + main.access.entrance[axis] for axis in std.range(0, 2)],
    front: 's',
    storeys: main.access.storeys,
    stairs: [],
  },
};
local pieces = [
  policeStation, policeFront, policeBack, policeSide,
  medicalPost, medicalGrounds,
  substationHouse, substationYard, substationPole,
];
{
  mapStyles: [{
    id: style,
    bindings: {
      [block]: { role: if block == 'air' then 'opening' else 'shell', block: block }
      for block in std.set([
        t.palette[mark]
        for t in pieces
        for mark in std.objectFields(t.palette)
        if std.type(t.palette[mark]) == 'string'
      ])
    },
  }],
  mapPieces: [piece(t) for t in pieces],
  mapAssemblies: [
    plot('rural_police_plot', [54, 12, 43], policeStation, [8, 0, 9], [
      slot('front_fence', policeFront, [0, 0, 42], 2),
      slot('back_fence', policeBack, [0, 0, 0], 2),
      slot('west_fence', policeSide, [0, 0, 1], 1),
      slot('east_fence', policeSide, [53, 0, 1], 1),
    ]),
    plot('rural_medical_plot', [21, 8, 38], medicalPost, [0, 0, 0], [
      slot('grounds', medicalGrounds, [0, 0, 14]),
    ]),
    plot('rural_substation_plot', [28, 21, 26], substationHouse, [4, 0, 0], [
      slot('yard', substationYard, [4, 0, 15]),
      slot('pole', substationPole, [0, 0, 19]),
    ]),
  ],
}
