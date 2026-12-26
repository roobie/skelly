/**
 * Every shipped seat with a way in can be worked from: some look from its eye, within the look's limits, picks each of
 * its openings, however the doors stand. Aiming only, with no session.
 */

import { BlockEntities } from '@skelly/engine/internal/core/blockEntities.ts';
import { reachTuning } from '@skelly/engine/internal/core/reach.ts';
import { pickFromSeat } from '@skelly/engine/internal/core/seatAim.ts';
import { livePartBoxes } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { type SeatOpening, seatOpenings } from '@skelly/engine/internal/core/vehicleRoute.ts';
import { seatPlaceOf, seatsByFitting } from '@skelly/engine/internal/core/vehicleSeat.ts';
import { Inventory } from '@skelly/engine/inventory';
import type { Vec3 } from '@skelly/engine/world';
import { DriveLook, seatedAim } from '@skelly/presentation/vehicles';
import { describe, expect, it } from 'vitest';
import { registry, shippedBlueprints, withDependents } from './seatBuildFixtures.ts';

/** Fractions of an opening's clear volume, along its own axes, that are aimed at. */
const fractions = [0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95];

const pointsIn = ({ origin, axes, box }: SeatOpening['volume']): Vec3[] =>
  fractions.flatMap((x) =>
    fractions.flatMap((y) =>
      fractions.map((z) => {
        const local = [x, y, z].map((share, axis) => box.min[axis]! + (box.max[axis]! - box.min[axis]!) * share);
        return origin.map((value, to) =>
          axes.reduce((sum, axis, from) => sum + axis[to]! * local[from]!, value),
        ) as Vec3;
      }),
    ),
  );

/** The doors of a shipped build, and all that rests on them. */
const doorsOf = (blueprint: string): string[] => {
  const { fittings } = registry.vehicleBlueprints.get(blueprint)!;
  const doors = fittings.filter(({ part }) => registry.items.get(part)?.vehicle?.capabilities.includes('entry'));
  return [
    ...withDependents(
      doors.map(({ id }) => id),
      fittings,
    ),
  ];
};

/**
 * Every seat with a way in, of every shipped build, with its doors all shut, all open and all gone, and the openings its
 * content names a way through.
 */
const seatsToTry = () =>
  shippedBlueprints.flatMap((blueprint) =>
    (['shut', 'open', 'gone'] as const).flatMap((doors) => {
      const inventory = new Inventory(registry, undefined, new BlockEntities(registry, 1));
      const id = inventory.registerVehicle(
        { blueprint, placementKey: 'seat.pick', origin: [8, 1, 8], facing: 'n' },
        doors === 'gone' ? doorsOf(blueprint) : [],
      );
      const vehicle = () => inventory.vehicles.get(id)!;
      for (const fitting of vehicle().fittings) {
        if (registry.items.get(fitting.item.type)?.vehicle?.opening) {
          inventory.vehicles.setOpen(registry, id, fitting.id, doors === 'open');
        }
      }
      return vehicle().fittings.flatMap(({ id: seat, wayIn }) =>
        wayIn ? [{ blueprint, doors, vehicle, seat, named: wayIn.flat() }] : [],
      );
    }),
  );

describe('the doorways of a seat, aimed at from it', () => {
  it('are each picked by some look within the look’s limits, shut, open and gone, on every shipped seat', () => {
    const { useReachMetres: reachMetres } = reachTuning(registry);
    const seats = seatsToTry();
    expect(seats.length, 'shipped seats with a way in').toBeGreaterThan(0);

    const missed = seats.flatMap(({ blueprint, doors, vehicle, seat, named }) => {
      const parts = livePartBoxes(registry, vehicle(), new Map());
      const doorways = seatOpenings(registry, vehicle(), seat);
      expect(named, `openings named for ${blueprint} ${seat}`).not.toEqual([]);
      const { hips } = seatPlaceOf(registry, vehicle(), seat)!;
      const { eye } = seatedAim(hips, { yaw: 0, pitch: 0 });
      const query = { parts, seats: seatsByFitting(registry, vehicle()), occupied: seat, doorways, reachMetres };
      return named.flatMap(({ owner, opening }) => {
        const volume = doorways.find((each) => each.owner === owner && each.opening === opening)?.volume;
        const hit = (volume ? pointsIn(volume) : []).some((point) => {
          const [x, y, z] = point.map((value, axis) => value - eye[axis]!) as unknown as Vec3;
          // One radian a pixel, so the movements are the angles.
          const look = new DriveLook(1);
          look.turn(-Math.atan2(x, z), -Math.atan2(y, Math.hypot(x, z)));
          const picked = pickFromSeat({ ...query, ...seatedAim(hips, look) });
          return picked?.kind === 'doorway' && picked.owner === owner && picked.opening === opening;
        });
        return hit ? [] : [`${blueprint} ${seat} ${opening} ${doors}`];
      });
    });

    expect(missed).toEqual([]);
  });
});
