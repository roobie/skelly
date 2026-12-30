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
  // What every engine takes from the battery to start and gives back while it runs, a car starter's and alternator's
  // figures.
  engineElectrics:: { startWattHours: 7.2, chargingWatts: 500 },
  // How far an engine carries to the dead (`packages/engine/src/core/vehicleNoise.ts`, `engineRadiusMetres`), and the
  // places its silencer takes: the whole way through it, so a gap ahead of it undoes it and a tailpipe past it does
  // not. An engine with no modelled exhaust names no places, and its radius is what it is as built.
  engineNoise(radiusMetres, silencedBy=null)::
    local silenced = silencedBy != null;
    {
      vehicle+: {
        engine+: {
          noise: { radiusMetres: radiusMetres, revRise: 0.8, loadRise: 1.2 } + (if silenced then { silencedScale: 0.5 } else {}),
        } + (if silenced then { needs+: { silence: silencedBy } } else {}),
      },
    },
  // How each family of moving part is opened by hand. A part names its family rather than its own timing and sounds,
  // so every door handles alike and one change retunes them all; a part unlike its family authors its own.
  opens:: {
    door: {
      handlingSimSeconds: 0.3,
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
    // A tailgate that drops is a lid that swings down, so it is lowered and raised.
    tailgate: self.lid { verbs: { open: 'Lower', close: 'Raise' } },
    // An armoured hatch or ramp is heavy plate, slower to swing than a road car's door.
    hatch: {
      handlingSimSeconds: 0.6,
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
    // A seat that slides on its runners, or a seat back, bench or squab that tips forward, clears the way past it; it
    // has no latch to sound.
    seat: {
      handlingSimSeconds: 0.6,
      verbs: { open: 'Tip forward', close: 'Set back' },
    },
  },
  // How the engines and tyres of a family sound; a part names its family, so every engine of a class sounds alike and one
  // change retunes them all, and a part unlike its family authors its own. A part with none is silent; see
  // `packages/engine/src/core/schema/vehicleVoices.ts`, `EngineVoiceSchema`. The resonances are fixed pipes and a body,
  // sized by the engine, so a bigger engine reads bigger at any revs; only the pulses follow the revs.
  voices:: {
    // The four-stroke family a part belongs to: how a cylinder's pulse is shaped and what rattles beside it.
    local petrol = {
      unevenness: { timing: 0.04, gain: 0.05 },
      wobble: { timing: 0.03, gain: 0.06, hz: 20 },
      pulse: { attackDegrees: { idle: 3, redline: 14 }, decayDegrees: { idle: 16, redline: 70 }, gain: { off: 0.35, full: 1 }, lowCutHz: 55 },
      turbulence: { depth: 0.4, surge: 3, surgeRealSeconds: 0.3, hz: 2000, max: 1.5 },
      intake: { gain: { off: 0.04, full: 0.18 }, hz: 900, valveDepth: 0.6 },
      mechanical: { gain: { off: 0.05, full: 0.02 }, hz: 2500, q: 1.2 },
      overrun: { closedThrottle: 0.1, airflow: 0.06, airflowHz: 700, tone: 0.04, toneOrder: 1.5, pops: { chance: 0.15, thinning: 0.6, gain: 0.6, decayRealSeconds: 0.004 } },
      pipe: { feedback: 0.5, dampingHz: 700, bankLengthMetres: 0.4, mix: 0.7 },
      openExhaust: { gainDb: 6, mixScale: 0.6 },
      virtualBass: { hz: 120, gain: 0.6, drive: 4, reach: 4 },
      subCutHz: 28,
      noiseMakeup: 3,
      loadExponent: 0.7,
      cabin: { lowpassHz: 1800, gain: 0.9 },
      whines: [],
      inertiaRealSeconds: 0.1,
    },
    // A diesel's pulse is sharper and rattles more, with a knock on each firing, and its flywheel is heavier.
    local diesel = petrol + {
      unevenness: { timing: 0.07, gain: 0.1 },
      wobble: { timing: 0.05, gain: 0.1, hz: 20 },
      pulse: { attackDegrees: { idle: 2, redline: 8 }, decayDegrees: { idle: 12, redline: 50 }, gain: { off: 0.3, full: 1 }, lowCutHz: 50 },
      mechanical: { gain: { off: 0.025, full: 0.03 }, hz: 1800, q: 0.9 },
      knock: { gain: { off: 0.25, full: 0.3 }, hz: 600, q: 0.8, decayDegrees: 10 },
      overrun: { closedThrottle: 0.1, airflow: 0.08, airflowHz: 500, tone: 0.05, toneOrder: 1.5 },
      pipe: { feedback: 0.55, dampingHz: 450, bankLengthMetres: 0.6, mix: 0.7 },
      virtualBass: { hz: 90, gain: 0.5, drive: 4, reach: 4 },
      cabin: { lowpassHz: 1200, gain: 0.55 },
      inertiaRealSeconds: 0.3,
    },
    // A V8 with its banks crossed fires them in an uneven order, which is its burble.
    local crossPlane = { firingBanks: [0, 0, 1, 0, 1, 1, 0, 1] },
    // An engine is authored by its displacement in litres and its family. A bigger engine is louder, and its pipes and
    // body ring lower and wider, so a mod sets one number to size a voice.
    local engine(litres, cylinders, family, extra={}) = family + {
      local pipeMetres = 1.2 + 0.12 * litres,
      local bodyHz = 90 + 120 / litres,
      cylinders: cylinders,
      level: std.min(0.5, 0.18 + 0.03 * litres),
      pipe: family.pipe + { lengthsMetres: [pipeMetres, pipeMetres * 0.68] },
      body: [
        { hz: bodyHz, q: std.max(0.8, 4 - litres / 3), gainDb: std.min(6, 3 + litres / 4) },
        { hz: bodyHz * 1.6, q: std.max(1, 5 - litres / 2), gainDb: 3 },
      ],
    } + extra,
    engines: {
      petrolSmall: engine(1.2, 4, petrol),
      petrolFour: engine(2, 4, petrol),
      petrolSix: engine(3, 6, petrol),
      petrolV8: engine(5.7, 8, petrol, crossPlane + { inertiaRealSeconds: 0.18 }),
      dieselSix: engine(7, 6, diesel, {
        whines: [{ kind: 'gear', gain: { off: 0.01, full: 0.03 }, order: 14 }],
      }),
      // The truck's engine: a big cross-plane diesel with a gearbox's whine and a turbo's whistle on top.
      dieselV8: engine(12, 8, diesel, crossPlane + {
        inertiaRealSeconds: 0.45,
        whines: [
          { kind: 'gear', gain: { off: 0.005, full: 0.02 }, order: 18 },
          { kind: 'turbo', gain: { off: 0, full: 0.02 }, hz: 2200, lagRealSeconds: 1.2, spoolFloor: 0.15 },
        ],
      }),
    },
    // A tyre reads as a rumble that deepens with weight, and a loose ground is lower still. The grounds are named by the
    // footstep event of their block, and a ground not named sounds as the road does.
    local ground(gain, bandHz, q, riseHz, squeal) = { gain: gain, bandHz: bandHz, q: q, riseHz: riseHz, squeal: squeal },
    tyres: {
      road: {
        fullSpeedMetresPerSimSecond: 25,
        ground: ground(0.5, 300, 0.7, 150, 1),
        grounds: {
          footstep_heather: self.footstep_grass,
          footstep_wet_mud: self.footstep_mud,
          footstep_grass: ground(0.5, 200, 0.6, 120, 0.15),
          footstep_leaves: ground(0.45, 250, 0.6, 120, 0.1),
          footstep_mud: ground(0.6, 130, 0.6, 80, 0.05),
          footstep_sand: ground(0.55, 180, 0.5, 100, 0),
          footstep_wood: ground(0.45, 500, 0.7, 250, 0.5),
        },
        squeal: { hz: 1100, q: 14, gain: 0.45, onsetSlip: 0.3, fullSlip: 0.7 },
      },
      // A heavy, knobbly tyre runs lower and reaches its full rumble at a lower speed.
      heavy: {
        fullSpeedMetresPerSimSecond: 18,
        ground: ground(0.7, 160, 0.6, 90, 0.7),
        grounds: {
          footstep_heather: self.footstep_grass,
          footstep_wet_mud: self.footstep_mud,
          footstep_grass: ground(0.65, 130, 0.6, 70, 0.1),
          footstep_leaves: ground(0.6, 150, 0.6, 70, 0.08),
          footstep_mud: ground(0.8, 90, 0.6, 60, 0.03),
          footstep_sand: ground(0.7, 110, 0.5, 70, 0),
          footstep_wood: ground(0.6, 300, 0.7, 150, 0.4),
        },
        squeal: { hz: 800, q: 12, gain: 0.4, onsetSlip: 0.35, fullSlip: 0.75 },
      },
    },
  },
  // How a family of tyre grips (`packages/engine/src/core/schema/items.ts`, `VehicleTyreSchema`): the friction each
  // direction peaks at as a multiple of the load, the slip it peaks at, and its relaxation length. A wheel names its
  // family rather than its own figures, so one change retunes them all; a part unlike its family authors its own.
  // A tyre's relaxation length is of the order of its wheel's radius at its nominal load (Pacejka, "Tyre and Vehicle
  // Dynamics", 2nd ed., SAE 2006, p. 22, ISBN 978-0-7680-1702-1), and measured ones run from about 0.12 to 0.45 m,
  // longer for heavier loads; so each family takes about its wheels' radius, held within that range.
  tyres:: {
    road: {
      longitudinal: { friction: 1.05, peakSlip: 0.12, relaxationMetres: 0.3 },
      lateral: { friction: 0.95, peakSlip: 0.14, relaxationMetres: 0.3 },
    },
    allTerrain: {
      longitudinal: { friction: 0.8, peakSlip: 0.14, relaxationMetres: 0.35 },
      lateral: { friction: 0.75, peakSlip: 0.18, relaxationMetres: 0.35 },
    },
    heavy: {
      longitudinal: { friction: 0.75, peakSlip: 0.12, relaxationMetres: 0.45 },
      lateral: { friction: 0.7, peakSlip: 0.16, relaxationMetres: 0.45 },
    },
    // A track grips along its run as well as a tyre, and scrubs across it far more freely, which is how a build turns on
    // it. Its belt has no measured relaxation length; its road wheels carry a heavy build's load, so it takes the heavy
    // tyre's.
    track: {
      longitudinal: { friction: 1.0, peakSlip: 0.1, relaxationMetres: 0.45 },
      lateral: { friction: 0.5, peakSlip: 0.3, relaxationMetres: 0.45 },
    },
  },
  // What every part of a kind asks, whatever vehicle carries it (`packages/deadvox/docs/vehicles.md`, "Every part of a
  // kind comes off"): the work, which a place completes with its mount, and the most one person handles by hand. A kind
  // is named for the capability its parts have; `otherHandKilograms` speaks for every part no row names.
  partKinds:: {
    wheel: { timeGameMinutes: 8, qualities: { wrenching: 1, jacking: 1 }, handKilograms: 200 },
    // A track is broken at a link and walked off its wheels, far longer work than one wheel's nuts.
    track: { timeGameMinutes: 30, qualities: { wrenching: 1, jacking: 1 }, handKilograms: 120 },
    battery: { timeGameMinutes: 4, qualities: { wrenching: 1 }, handKilograms: 120 },
    bonnet: { timeGameMinutes: 4, qualities: { wrenching: 1 }, handKilograms: 120 },
    // The drive is worked from below. Its hand limit lets one person refit a car's box but no truck's.
    transmission: { timeGameMinutes: 20, qualities: { wrenching: 1, jacking: 1 }, handKilograms: 60 },
    shaft: { timeGameMinutes: 6, qualities: { wrenching: 1, jacking: 1 }, handKilograms: 60 },
    sprocket: { timeGameMinutes: 12, qualities: { wrenching: 1, jacking: 1 }, handKilograms: 60 },
    strut: { timeGameMinutes: 4, qualities: { wrenching: 1, jacking: 1 }, handKilograms: 60 },
    axle: { timeGameMinutes: 10, qualities: { wrenching: 1, jacking: 1 }, handKilograms: 60 },
    brake: { timeGameMinutes: 4, qualities: { wrenching: 1 }, handKilograms: 60 },
    // Links, springs, steering linkage and the gear that holds them.
    suspension: { timeGameMinutes: 6, qualities: { wrenching: 1, jacking: 1 }, handKilograms: 60 },
    // An engine is named for the capability its drive comes from. Its hand limit is under every engine's mass, so a jack
    // gives room to work on it but lifting it out takes a hoist.
    power: { timeGameMinutes: 30, qualities: { wrenching: 1, jacking: 1 }, handKilograms: 60 },
    // What bolts onto an engine and comes off it.
    engine_accessory: { timeGameMinutes: 4, qualities: { wrenching: 1 }, handKilograms: 60 },
    exhaust: { timeGameMinutes: 5, qualities: { wrenching: 1 }, handKilograms: 60 },
  },
  otherHandKilograms:: 120,
  // The rows content validation and part jobs read.
  partKindRows:: [
    { id: kind, capability: kind, handKilograms: $.partKinds[kind].handKilograms }
    for kind in std.objectFields($.partKinds)
  ] + [{ id: 'other', handKilograms: $.otherHandKilograms }],
  kindService(kind, mount):: {
    mount: mount,
    timeGameMinutes: $.partKinds[kind].timeGameMinutes,
    qualities: $.partKinds[kind].qualities,
  },
  // Work for `worked` on a part of a kind, at the place `provider` names by `key`, behind the fitting `behind` where a
  // lid lies over it.
  kindWork(kind, mount, provider, key, behind=null):: {
    service: $.kindService(kind, mount),
    site: { provider: provider, key: key },
  } + (if behind == null then {} else { behind: behind }),
  // Work for `worked` on the parts an engine carries, each at the place `engine` names. `grade` picks the engine's set of
  // parts, and each part is its own mount.
  ancillaries(engine, grade, behind=null):: {
    [place]: $.kindWork('engine_accessory', place + '_' + grade, engine, place, behind)
    for place in ['alternator', 'starter_motor', 'air_box', 'fuel_pump', 'drive_belt']
  },
  // A wheel fits wherever its hub does, so a mount is named for the hub's bolt pattern, never for a vehicle.
  // The hubs one of the pack's files names and another fits. Their tyres differ in width, and dual wheels spaced for
  // the narrower leave no room for the wider, so the two are not one hub.
  truckRimHub:: 'hub_10x285',
  smallCircleRimHub:: 'hub_10x225',
  wheelService(hub):: $.kindService('wheel', hub),
  // Work for `worked`: `tray` and `body` are the parts that name the place. `under` is the bonnet fitting that lies
  // over the tray, which content validation checks against the models.
  batteryWork(tray, under=null):: {
    service: $.kindService('battery', 'car_battery'),
    site: { provider: tray, key: 'battery' },
  } + (if under == null then {} else { behind: under }),
  bonnetWork(body, mount):: { service: $.kindService('bonnet', mount), site: { provider: body, key: 'bonnet' } },
  // Gives each fitting the work and site name `work` has for its id, else its numbered row, else its stem; a site on a
  // pair takes the fitting's side. Without the check, a fitting renamed would drop its work unnoticed.
  worked(fittings, work)::
    local keysOf(id) = local name = siteName(id); [id, name.stem + name.row, name.stem];
    local unmatched = std.setDiff(std.objectFields(work), std.set(std.flattenArrays([keysOf(fitting.id) for fitting in fittings])));
    assert unmatched == [] : 'no fitting for the work authored on: ' + std.join(', ', unmatched);
    [
      local found = [key for key in keysOf(fitting.id) if std.objectHas(work, key)];
      local side = siteName(fitting.id).side;
      if found == [] then fitting else fitting + {
        service: work[found[0]].service,
        site: work[found[0]].site + (if side == '' then {} else { position: std.substr(side, 1, std.length(side) - 1) }),
      } + (if std.objectHas(work[found[0]], 'behind') then { behind: work[found[0]].behind } else {})
      for fitting in fittings
    ],
  // The part a tyre family gives to a wheel or track.
  tyred(tyre):: { vehicle+: { tyre: tyre } },
  // The brakes a part gives the wheels resting on it, or the track round it (`packages/engine/src/core/schema/items.ts`,
  // `VehicleBrakeSchema`): what they hold those wheels with together, in newton metres, and what its handbrake does
  // where it has one. The pedal's are sized to stay just inside the grip of the build's tyres at its own weight on a
  // dry road, so a full pedal does not lock an empty build and the weight it carries shows in how far it takes to stop.
  // An axle at the end the weight shifts to gets more than one at the other end, except where one axle part serves both
  // ends and so holds both alike. A car's handbrake is sized to lock its axle; a heavy build's to hold it loaded on a
  // slope.
  braked(torqueNewtonMetres, handbrakeNewtonMetres=null):: {
    vehicle+: {
      brake: { torqueNewtonMetres: torqueNewtonMetres } +
             (if handbrakeNewtonMetres == null then {} else { handbrakeNewtonMetres: handbrakeNewtonMetres }),
    },
  },
  // A fuel tank holds what real vehicles of its class hold, in whole litres; the voxel tank models are smaller than real
  // tanks, so their volume is not the measure. It takes the one fuel its vehicle's engine burns, and leaves the factory
  // empty; a placement fills it.
  fuelTank(litres, fuel):: {
    vessel: { capacityMicrolitres: litres * 1000000, accepts: [fuel], initialContents: { kind: 'empty' } },
  },
  // A hand-authored build's drive links: fittings by id, each taking its drive from the fitting (and output) `links`
  // names. A fitting not named takes none.
  linked(fittings, links):: [
    if std.objectHas(links, fitting.id) then fitting { drive: if std.isString(links[fitting.id]) then { from: links[fitting.id] } else links[fitting.id] } else fitting
    for fitting in fittings
  ],
  // A vehicle part: an item whose exported model carries its physics. Hidden like the shade, for the same reason. A
  // part whose model opens names how (`opens`); content validation refuses one that opens without it. Carried, it
  // sinks like the steel it lands as, or like glass where it glazes.
  part(id, name, size, capabilities, description=null, opening=null, engineVoice=null, tyreVoice=null):: {
    id: id,
    name: name,
    category: 'misc',
    buoyancy: if std.member(capabilities, 'glazing') then 'mineral' else 'metal',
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
    } + (if opening == null then {} else { opening: opening })
    + (if engineVoice == null then {} else { engineVoice: engineVoice })
    + (if tyreVoice == null then {} else { tyreVoice: tyreVoice }),
  } + (if description == null then {} else { description: description }),
  // A part of the drive too bulky for one hand: a box, a drive sprocket or a long shaft.
  bulky:: { twoHanded: true },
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
      'wheel-205r16': 'Wheel mount',
      'wheel-cab-over-field-car': 'Wheel mount',
      'wheel-military-truck': 'Wheel mount',
      'jerry-can': 'Can bracket',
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
  // load-out by site stem, slot id to item, and `stowedFill` how full each stowed vessel comes, by the same keys.
  // `drives` is where a site stem takes its drive from, `{ from: stem, output }` (or the id of one site of a numbered
  // row), resolved like a support so a wheel's axle is its own side's and row's.
  // `parts` fits another part than the release names at a site id, as a build whose gearbox also divides the drive.
  // A seat's one way in, through one opening of the fitting that owns it. A seat reached from more than one side adds
  // these together.
  through(owner, opening):: [[{ owner: owner, opening: opening }]],
  // A skelly-assets blueprint is authored with its front on +x, where a released placement already faces +z. The turn
  // is the one in `packages/skelly-assets/tools/packages/thing-core/src/frame.ts`, `toModelFrame`; `0 - x` keeps a
  // centred site at 0, since -0 doesn't survive a JSON round trip.
  blueprintSites(fittings):: [site { at: [0 - site.at[2], site.at[1], site.at[0]] } for site in fittings],
  // `wayIn` is how a body gets to each seat, by site id or stem; a release places seats but not the way to them.
  // `work` is what a site lets a player do, as `worked` takes it: `service` to fit and remove its part, and `site`,
  // the part-provided site that names it, without its side.
  // A null `supports` keeps each site's own, as a blueprint authors them. A null `finish` keeps the release's paint: a
  // site it paints only `paint` takes that finish, as a panel borrowed from another body is drawn in that body's colour.
  // A site it paints in more colours is pressed for its car, so its model has them already and a finish would paint
  // them all one.
  releasedFittings(sites, supports, finish, spins=[], stowed={}, drives={}, parts={}, stowedFill={}, wayIn={}, work={})::
    local ids = std.set([site.id for site in sites]);
    $.worked([
      local name = siteName(site.id);
      local driveKey = if std.objectHas(drives, site.id) then site.id else name.stem;
      local wayInKey = if std.objectHas(wayIn, site.id) then site.id else name.stem;
      local own(support) =
        local found = [candidate for candidate in [support + name.suffix, support + name.row, support + name.side] if std.setMember(candidate, ids)];
        local row = [id for id in ids if siteName(id).stem == support && siteName(id).side == name.side];
        if std.length(found) > 0 then [found[0]] else if std.setMember(support, ids) || std.length(row) == 0 then [support] else row;
      assert supports == null || std.objectHas(supports, name.stem) : 'author what holds up the released site ' + site.id;
      // Deadvox plays a model's own motion and carries a rider by its authored support, so it reads neither `swing`
      // nor `rides`. `stowed` is the release's own kit, which this game need not have, so the game authors its own.
      std.foldl(std.objectRemoveKey, ['swing', 'rides', 'stowed', 'finish'], site)
      + (if supports == null then {} else { supportedBy: std.flattenArrays([own(support) for support in supports[name.stem]]) })
      + (if finish != null then { finish: finish }
         else if std.objectHas(site, 'finish') && std.objectFields(site.finish) == ['paint'] then { finish: site.finish.paint }
         else {})
      + (if std.objectHas(parts, site.id) then { part: parts[site.id] } else {})
      + (if std.member(spins, name.stem) then { spin: true } else {})
      + (if std.objectHas(stowed, name.stem) then { stowed: stowed[name.stem] } else {})
      + (if std.objectHas(stowedFill, name.stem) then { stowedFill: stowedFill[name.stem] } else {})
      + (if std.objectHas(drives, driveKey) then { drive: drives[driveKey] { from: own(drives[driveKey].from)[0] } } else {})
      + (if std.objectHas(wayIn, wayInKey) then { wayIn: wayIn[wayInKey] } else {})
      for site in sites
    ], work),
}
