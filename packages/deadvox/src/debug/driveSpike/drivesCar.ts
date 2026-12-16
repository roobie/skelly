/**
 * The player drives while the session seats their living body in the taken build. A restored seat the spike has not
 * yet rebuilt a car for, or a seat in another vehicle, leaves the driving context and its keys off.
 */
export const drivesTakenCar = (
  sim: { readonly dead: object | undefined },
  seatedVehicleId: number | undefined,
  takenId: number | undefined,
): boolean => !sim.dead && takenId !== undefined && seatedVehicleId === takenId;
