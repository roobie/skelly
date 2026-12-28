// The driver's three periscopes of the tracked fighting vehicle with the optical data a finished periscope model will
// export, on parts of this look's own, so no vehicle outside it changes. The two side ones are turned outward in that
// data alone: the drawn glass still faces forward.
import vehicles from '../../../mods/skelly.ground-vehicles/vehicles.json' with { type: 'json' };

const periscope = vehicles.items.find((item) => item.id === 'apc_periscope')!;

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** The picture's size, and how far its middle looks below level. */
const field = { horizontalDegrees: 70, verticalDegrees: 30 };
const down = radians(5);
/** How far the side periscopes look out from straight ahead. */
const outward = 40;

// A positive turn looks toward +x, the model frame's side a driver facing forward has on the left.
const turned = (side: string, degrees: number) => {
  const turn = radians(degrees);
  return {
    ...periscope,
    id: `prisms_look_periscope_${side}`,
    name: `Periscope, ${side}`,
    vehicle: {
      ...periscope.vehicle,
      observation: [
        {
          id: 'glass',
          // The middle of the front face, where the glass is.
          centre: [0, 0.047, 0.125],
          direction: [Math.sin(turn) * Math.cos(down), -Math.sin(down), Math.cos(turn) * Math.cos(down)],
          up: [Math.sin(turn) * Math.sin(down), Math.cos(down), Math.cos(turn) * Math.sin(down)],
          field,
          eyeWithinMetres: 1,
        },
      ],
    },
  };
};

export default {
  items: [turned('left', outward), turned('ahead', 0), turned('right', -outward)],
};
