export type { VehicleTyre } from './core/schema.ts';
export { seatedPose, stowedKit } from './core/stowage.ts';
export { type AssembledVehicle, type PlacedFitting, rollingRadius } from './core/vehicleBlueprint.ts';
export {
  couplingsOf,
  type DriveDemand,
  type DriveLeg,
  type DrivePlan,
  type DriveRange,
  type DriveReading,
  drivePlanOf,
  NEUTRAL_GEAR,
  Powertrain,
  REVERSE_GEAR,
} from './core/vehicleDriveline.ts';
export {
  type CarriedVehicle,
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
export { composePoses, invertPose, type RigidPose } from './core/vehiclePose.ts';
export {
  assembledBuild,
  placedFittings,
  projectVehicleParts,
  savedClock,
  VehicleOccupancy,
  type VehiclePartProjection,
  vehiclePartPoses,
  yawForFacing,
} from './core/vehicleProjection.ts';
export { completeVehicleRemoval } from './core/vehicleRemoval.ts';
export { driverSeatOf, type SeatPlace, type VehicleSeat } from './core/vehicleSeat.ts';
export {
  type AntiRollBar,
  type BeamPose,
  barDamping,
  beamPose,
  type HungWheel,
  hangWheels,
  type SuspendedWheel,
  type SuspensionBeam,
  type SuspensionReading,
  suspensionOf,
  type WheelCoupling,
} from './core/vehicleSuspension.ts';
export { type TyreForce, type TyreMotion, tyreForce, tyreSlip } from './core/vehicleTyres.ts';
export {
  beltHeld,
  beltRate,
  groundedTrackMates,
  type WheelGround,
  type WheelSpin,
  type WheelStepped,
  type WheelTorques,
  wheelStep,
} from './core/vehicleWheel.ts';
export { vehicleWorkHooks } from './core/vehicleWork.ts';
