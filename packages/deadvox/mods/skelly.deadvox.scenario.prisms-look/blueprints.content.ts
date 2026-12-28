// The tracked fighting vehicle as it is, but for its driver's periscopes, which are this look's.
import vehicles from '../../../mods/skelly.ground-vehicles/vehicles.json' with { type: 'json' };

const tracked = vehicles.vehicleBlueprints.find((blueprint) => blueprint.id === 'cv9040')!;

// The shipped periscopes number from the driver's left.
const fitted: Readonly<Record<string, string>> = {
  driver_periscope_0: 'prisms_look_periscope_left',
  driver_periscope_1: 'prisms_look_periscope_ahead',
  driver_periscope_2: 'prisms_look_periscope_right',
};

export default {
  vehicleBlueprints: [
    {
      ...tracked,
      id: 'prisms_look_tracked',
      fittings: tracked.fittings.map((fitting) => ({ ...fitting, part: fitted[fitting.id] ?? fitting.part })),
    },
  ],
};
