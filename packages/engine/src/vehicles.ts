export type { VehicleTyre } from './core/schema.ts';
export { seatedPose, stowedKit } from './core/stowage.ts';
export { startMicrojoules } from './core/vehicleBattery.ts';
export {
  type AssembledVehicle,
  needsLiftingGear,
  PEDAL_CONTROLS,
  type PedalControl,
  type PlacedFitting,
  rollingRadius,
} from './core/vehicleBlueprint.ts';
export { brakesOf, brakeTorque, type WheelBrake } from './core/vehicleBrakes.ts';
export { type CarModel, carModelOf, parkedPlacementOf, type WheelFitting } from './core/vehicleCarModel.ts';
export { type LostJob, type PartConsequence, partConsequences } from './core/vehicleConsequences.ts';
export { type DrivePlace, type MissingForDrive, missingForDrive } from './core/vehicleDriveGaps.ts';
export { type DriveInput, IDLE_INPUT, STRAIGHT_AHEAD, type WheelPose } from './core/vehicleDriveInput.ts';
export {
  type DriveDemand,
  type DriveLeg,
  type DrivePlan,
  type DriveRange,
  type DriveReading,
  type DriveTopology,
  drivePlanOf,
  drivesAWheel,
  type EngineWork,
  type LockChange,
  type LockStage,
  NEUTRAL_GEAR,
  Powertrain,
  type PowertrainState,
  peakRevsOf,
  REVERSE_GEAR,
  selectableCouplingsOf,
} from './core/vehicleDriveline.ts';
export { envelopesOf, type VehicleEnvelope } from './core/vehicleEnvelopes.ts';
export { fillerBounds, vehicleFillers } from './core/vehicleFillers.ts';
export { axlesOf, wheelbaseOf } from './core/vehicleFrame.ts';
export { engineOf, fuelLevel, fuelTanksOf } from './core/vehicleFuel.ts';
export { type StarterRefusal, starterRefusal, starterRefusalMessage } from './core/vehicleIgnition.ts';
export {
  buildDrive,
  type CarriedVehicle,
  copyVehicleWorkPlacement,
  type PartSwing,
  type ReadonlyView,
  swingClock,
  underRemoval,
  type VehicleInstance,
  VehicleInstances,
  type VehicleView,
  type VehicleWorkPlacement,
  type VehicleWorkTarget,
  validVehicleWorkPlacement,
  vehicleName,
  vehicleSiteName,
} from './core/vehicleInstances.ts';
export type {
  MotionStep,
  MotionStepRequest,
  MovingBuild,
  VehicleMotionPort,
  Velocity,
} from './core/vehicleMotionPort.ts';
export {
  type EngineJob,
  failedForControl,
  failedForEngine,
  type MissingForControl,
  missingForControl,
  missingForEngine,
} from './core/vehicleNeeds.ts';
export {
  NO_OBSTACLES,
  type ObstacleReach,
  type ObstacleShape,
  type ObstacleSource,
  type VehicleObstacle,
  VehicleObstacles,
  type WorldBox,
} from './core/vehicleObstacles.ts';
export { VehicleOccupancy } from './core/vehicleOccupancy.ts';
export { fittedOpening } from './core/vehicleOpening.ts';
export { VehicleParts } from './core/vehicleParts.ts';
export {
  applyPose,
  type BodyPose,
  carriedPose,
  composePoses,
  IDENTITY_POSE,
  invertPose,
  type ParkedPlacement,
  type RigidPose,
} from './core/vehiclePose.ts';
export {
  assembledBuild,
  blockingBoxes,
  placedFittings,
  projectedPiece,
  projectVehicleParts,
  savedClock,
  type VehiclePartProjection,
  vehiclePartPoses,
  yawForFacing,
} from './core/vehicleProjection.ts';
export { completeVehiclePart } from './core/vehicleRemoval.ts';
export { resistanceOf } from './core/vehicleResistance.ts';
export { asksToStart, atRest, type RestState, restStep, type StandingControls } from './core/vehicleRest.ts';
export { type SeatRoute, seatRoute } from './core/vehicleRoute.ts';
export { driverSeatOf, type SeatPlace, type VehicleSeat } from './core/vehicleSeat.ts';
export { type Stance, stanceOf } from './core/vehicleStability.ts';
export { type SteeredWheel, steeringOf, type WheelHeading } from './core/vehicleSteering.ts';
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
export {
  type GearTraction,
  type TractionBuild,
  type TractionLimit,
  type TractionWheel,
  type TractionWorld,
  tractionOf,
} from './core/vehicleTraction.ts';
export {
  creepPush,
  creepRecovery,
  NO_CREEP,
  type TyreCreep,
  type TyreForce,
  type TyreMotion,
  tyreCreep,
  tyreForce,
  tyreSlip,
} from './core/vehicleTyres.ts';
export { type RestingWheel, restingLoadShares, standingAtRest, staticLoadShares } from './core/vehicleWeight.ts';
export {
  type BandForces,
  type BandSpin,
  type BandStepped,
  bandStep,
  beltHeld,
  heldRate,
  type WheelGround,
  type WheelSpin,
  type WheelStepped,
  type WheelTorques,
  wheelStep,
} from './core/vehicleWheel.ts';
export {
  driveEffort,
  driveRequest,
  passCommands,
  readingNow,
  steersByTracks,
  tracksAsBody,
} from './core/vehicleWheelDrive.ts';
