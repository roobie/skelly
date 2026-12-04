// What every vehicle piece shares. `solidFill` is low enough that a car's low bonnet block stays open,
// so a jump lands on the bonnet, and high enough that the cabin, roof and wheels still block.
local landings = import 'packages/mods/skelly.audio.impact/landings.libsonnet';
// A released vehicle's sites come from the release, so a pin bump moves its parts; only what holds each part up, its
// finish and which sites spin are authored here. A site's near and far twins and its numbered row share a stem, and a
// support named by stem resolves to the fitting's own twin and row, its row alone or its side alone, whichever the
// release has, so a road wheel rests on its own road arm or axle and a side plate on its own hull side without a
// support per site. A stem the release has only as a numbered row the fitting is not in resolves to that whole row on
// the fitting's side, so a track rests on every road wheel it wraps however many the release gives it.
local siteName(id) =
  local words = std.split(id, '_');
  local sided = std.member(['near', 'far'], words[std.length(words) - 1]);
  local unsided = if sided then words[:std.length(words) - 1] else words;
  local last = unsided[std.length(unsided) - 1];
  local numbered = std.length(unsided) > 1 && std.all([std.member('0123456789', c) for c in std.stringChars(last)]);
  local stem = std.join('_', if numbered then unsided[:std.length(unsided) - 1] else unsided);
  {
    stem: stem,
    suffix: std.substr(id, std.length(stem), std.length(id) - std.length(stem)),
    row: if numbered then '_' + last else '',
    side: if sided then '_' + words[std.length(words) - 1] else '',
  };
{
  solidFill: 0.4,
  // A body's half-metre sky cells are mostly air between thin panels, so a cell stops only part of the sky light:
  // the ground under a car and its cabin read shaded, not enclosed. Hidden, since placed vehicles extend this object
  // and a part's shade is not theirs to carry.
  bodyShade:: 0.35,
  // `packages/engine/src/core/inventoryScale.ts`, `PILE_GRID`. A body panel is larger than a floor pile; the cap costs
  // nothing until a carrying design gives oversized parts their own class. Hidden like the shade.
  pileSize:: [12, 6],
  // How each family of moving part is opened by hand. A part names its family rather than its own timing and sounds,
  // so every door handles alike and one change retunes them all; a part unlike its family authors its own.
  opens:: {
    door: {
      handlingSimSeconds: 0.6,
      openSound: 'vehicle_door_open',
      closeSound: 'vehicle_door_close',
      verbs: { open: 'Open', close: 'Shut' },
    },
    // A bonnet, tailgate or boot lid is lifted on its hinge and dropped shut.
    lid: {
      handlingSimSeconds: 0.8,
      openSound: 'vehicle_lid_open',
      closeSound: 'vehicle_lid_close',
      verbs: { open: 'Lift', close: 'Drop' },
    },
    // An armoured hatch or ramp is heavy plate, slower to swing than a road car's door.
    hatch: {
      handlingSimSeconds: 1.2,
      openSound: 'vehicle_hatch_open',
      closeSound: 'vehicle_hatch_close',
      verbs: { open: 'Open', close: 'Close' },
    },
    // A locker's roller shutter is a light panel rolled up into its head and pulled down shut, so it sounds a lid's
    // weight.
    shutter: {
      handlingSimSeconds: 1,
      openSound: 'vehicle_lid_open',
      closeSound: 'vehicle_lid_close',
      verbs: { open: 'Raise', close: 'Lower' },
    },
  },
  // How a family of tyre grips (`packages/engine/src/core/schema/items.ts`, `VehicleTyreSchema`): the friction each
  // direction peaks at as a multiple of the load, and the slip it peaks at. A wheel names its family rather than its own
  // figures, so one change retunes them all; a part unlike its family authors its own.
  tyres:: {
    road: { longitudinal: { friction: 1.05, peakSlip: 0.12 }, lateral: { friction: 0.95, peakSlip: 0.14 } },
    allTerrain: { longitudinal: { friction: 0.8, peakSlip: 0.14 }, lateral: { friction: 0.75, peakSlip: 0.18 } },
    heavy: { longitudinal: { friction: 0.75, peakSlip: 0.12 }, lateral: { friction: 0.7, peakSlip: 0.16 } },
    // A track grips along its run as well as a tyre, and scrubs across it far more freely, which is how a build turns on it.
    track: { longitudinal: { friction: 1.0, peakSlip: 0.1 }, lateral: { friction: 0.5, peakSlip: 0.3 } },
  },
  // The part a tyre family gives to a wheel or track.
  tyred(tyre):: { vehicle+: { tyre: tyre } },
  // A hand-authored build's drive links: fittings by id, each taking its drive from the fitting (and output) `links`
  // names. A fitting not named takes none.
  linked(fittings, links):: [
    if std.objectHas(links, fitting.id) then fitting { drive: if std.isString(links[fitting.id]) then { from: links[fitting.id] } else links[fitting.id] } else fitting
    for fitting in fittings
  ],
  // A vehicle part: an item whose exported model carries its physics. Hidden like the shade, for the same reason. A
  // part whose model moves names how it opens (`opens`); content validation refuses one that moves without it.
  part(id, name, size, capabilities, description=null, opening=null):: {
    id: id,
    name: name,
    category: 'misc',
    model: id,
    size: size,
    vehicle: {
      drops: { default: 'item_drop_wood' } + landings.on('metal'),
      capabilities: capabilities,
      obstruction: {
        // Glazing retains body collision but admits sight and light.
        sight: !std.member(capabilities, 'glazing'),
        light: if std.member(capabilities, 'glazing') then 0 else $.bodyShade,
        // Sound and combat remain explicit rather than inferred from a part name or model.
        sound: true,
        combat: true,
      },
    } + (if opening == null then {} else { opening: opening }),
  } + (if description == null then {} else { description: description }),
  // A stowage part's inside is the release's slots, one pocket each, so a pack bump that moves or adds a slot changes
  // the container with it. A pocket is named for what its slot seats, by the slot's first word; a word with no name
  // stops the compile, so a new kind of slot is named before it ships.
  stowagePockets:: {
    handlingSimSeconds: 0.8,
    names: {
      'hung-tool': 'Tool hook',
      bottle: 'Bottle bay',
      case: 'Case shelf',
      sheet: 'Sheet rack',
      'hose-roll': 'Hose rack',
      bar: 'Bar clip',
      machine: 'Machine bay',
      cone: 'Cone bay',
    },
  },
  stowageContainer(model):: {
    local slots = model.stowage.slots,
    local names = $.stowagePockets.names,
    maxCount: std.length(slots),
    pockets: [
      assert std.objectHas(names, slot.accepts[0]) : 'name the stowage pocket for "%s"' % slot.accepts[0];
      { name: names[slot.accepts[0]], layout: 'pile', slot: slot.id, handlingSimSeconds: $.stowagePockets.handlingSimSeconds }
      for slot in slots
    ],
  },
  // A finish repaints only the materials a model marks paintable, so every site takes it and the models decide. A
  // spinning site turns about its axle, the model's x axis through its place, as the vehicle travels. `stowed` is the
  // load-out by site stem, slot id to item. `drives` is where a site stem takes its drive from, `{ from: stem, output }`
  // (or the id of one site of a numbered row), resolved like a support so a wheel's axle is its own side's and row's.
  // `parts` fits another part than the release names at a site id, as a build whose gearbox also divides the drive.
  releasedFittings(sites, supports, finish, spins=[], stowed={}, drives={}, parts={})::
    local ids = std.set([site.id for site in sites]);
    [
      local name = siteName(site.id);
      local driveKey = if std.objectHas(drives, site.id) then site.id else name.stem;
      local own(support) =
        local found = [candidate for candidate in [support + name.suffix, support + name.row, support + name.side] if std.setMember(candidate, ids)];
        local row = [id for id in ids if siteName(id).stem == support && siteName(id).side == name.side];
        if std.length(found) > 0 then [found[0]] else if std.setMember(support, ids) || std.length(row) == 0 then [support] else row;
      assert std.objectHas(supports, name.stem) : 'author what holds up the released site ' + site.id;
      // A site's swing says how far a part opens before it touches something, and `rides` names the swinging part a
      // site moves with; Deadvox plays no swing, so the fitting leaves both out rather than carry fields nothing reads.
      // A rider rests on the part it rides instead (its authored support). A stowage site's `stowed` is the release's
      // load-out of its own kit, which this game need not have, so the game authors its own; `behind` stays, since the
      // closure it names keeps the stowage out of reach while shut.
      std.foldl(std.objectRemoveKey, ['swing', 'rides', 'stowed'], site) + { supportedBy: std.flattenArrays([own(support) for support in supports[name.stem]]), finish: finish }
      + (if std.objectHas(parts, site.id) then { part: parts[site.id] } else {})
      + (if std.member(spins, name.stem) then { spin: true } else {})
      + (if std.objectHas(stowed, name.stem) then { stowed: stowed[name.stem] } else {})
      + (if std.objectHas(drives, driveKey) then { drive: drives[driveKey] { from: own(drives[driveKey].from)[0] } } else {})
      for site in sites
    ],
}
