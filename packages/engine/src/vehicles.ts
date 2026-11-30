export { assembledVehicle, type PlacedFitting, placeFitting, rollingRadius } from './core/vehicleBlueprint.ts';
export {
  copyVehicleWorkPlacement,
  type VehicleInstance,
  VehicleInstances,
  type VehicleWorkPlacement,
  type VehicleWorkTarget,
  validVehicleWorkPlacement,
  vehicleName,
  vehicleSiteName,
} from './core/vehicleInstances.ts';
export { fittedOpening } from './core/vehicleOpening.ts';
export { VehicleParts } from './core/vehicleParts.ts';
export {
  projectVehicleParts,
  savedClock,
  VehicleOccupancy,
  type VehiclePartProjection,
  vehiclePartPoses,
} from './core/vehicleProjection.ts';
export { completeVehicleRemoval } from './core/vehicleRemoval.ts';
export { vehicleWorkHooks } from './core/vehicleWork.ts';
