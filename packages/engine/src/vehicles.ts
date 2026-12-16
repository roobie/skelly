export type { VehicleTyre } from './core/schema.ts';
export { seatedPose, stowedKit } from './core/stowage.ts';
export { type AssembledVehicle, type PlacedFitting, rollingRadius } from './core/vehicleBlueprint.ts';
export { brakesOf, brakeTorque, type WheelBrake } from './core/vehicleBrakes.ts';
export type { DriveInput } from './core/vehicleDriveInput.ts';
export {
  couplingsOf,
  type DriveDemand,
  type DriveLeg,
  type DrivePlan,
  type DriveRange,
  type DriveReading,
  type DriveTopology,
  drivePlanOf,
  NEUTRAL_GEAR,
  Powertrain,
  peakRevsOf,
  REVERSE_GEAR,
} from './core/vehicleDriveline.ts';
export {
  CLOSING_REST_SPEED,
  IMPACT_BOUNDS,
  NOISE_IMPULSE,
  SOLVER_PENETRATION_BLOCKS,
  STOPPED_SPEED,
} from './core/vehicleImpactBounds.ts';
export {
  contactVelocity,
  decayedContact,
  MIN_GROUND_DECELERATION,
} from './core/vehicleImpactCarry.ts';
export { MovementClock } from './core/vehicleImpactClock.ts';
export {
  type Advance,
  type BoxTravel,
  type LegalityContext,
  legalAdvance,
  type OrientedBox,
  orientedPiece,
  type Placement,
  sinksInto,
} from './core/vehicleImpactLegality.ts';
export {
  type AppliedPressure,
  anchorReaction,
  type Compression,
  type ContactPush,
  compressionOf,
  type GroupMember,
  PARTICIPANT_SOURCE,
  ParticipantPressure,
  type PressureOutcome,
  type PressureState,
  type PressureStep,
  type PressureTuning,
  type Reaction,
  reactionsOf,
  refusedMembers,
} from './core/vehicleImpactPressure.ts';
export {
  BUILD_BOUND,
  fastestPoint,
  overCeiling,
  type ReachBody,
  type ReachComponent,
  reachComponents,
  reachMetres,
  SOFT_CCD_PREDICTION_METRES,
  TRAVEL_CEILING,
} from './core/vehicleImpactReach.ts';
export {
  type EpisodeStep,
  type EpisodesState,
  ImpactEpisodes,
  type PairObservation,
  type StrikeCommit,
} from './core/vehicleImpactStrikes.ts';
export {
  buildDrive,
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
export { VehicleOccupancy } from './core/vehicleOccupancy.ts';
export { fittedOpening } from './core/vehicleOpening.ts';
export { VehicleParts } from './core/vehicleParts.ts';
export { composePoses, invertPose, type RigidPose } from './core/vehiclePose.ts';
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
export { completeVehicleRemoval } from './core/vehicleRemoval.ts';
export { driverSeatOf, type SeatPlace, seatDoorOf, type VehicleSeat } from './core/vehicleSeat.ts';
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
export { vehicleWorkHooks } from './core/vehicleWork.ts';
