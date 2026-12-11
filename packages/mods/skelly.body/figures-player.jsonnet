// A finger is its knuckle phalanx and the two beyond it; the thumb is its three bones (the hand's layout is in
// `packages/skelly-assets/models/measures/hand.libsonnet`). The first-person view curls them as one rigid hand.
local digit(name) = [name + '_01', name + '_02', name + '_03'];
local fingerParts = std.flattenArrays([digit(finger) for finger in ['index', 'middle', 'ring', 'pinky']]);
local thumbParts = digit('thumb');
local quaternion = import 'tools/jsonnet/lib/quaternion.libsonnet';
local segment(part, pivot) = { part: part, pivot: pivot };
local armSegment(parts, pivot, mount=null) = { parts: parts, pivot: pivot }
  + if mount == null then {} else { mount: mount };
local doll = import 'doll.libsonnet';
local armsAtRest = import 'arm-rest.libsonnet';
local bust = doll.bust;
local hipHeight = doll.standingHeight('hip_left');
// A lowered stance is authored by where its hips come to rest, which the legs' and trunk's build sets, not by how far
// they fall from standing.
local hipDropTo(restingMetres) = hipHeight - restingMetres;
local legAnchors = doll.leg.anchors;
// How far a leg-model bone reaches down once the leg turns forward by the given degrees about the hip's x.
local reachDown(from, to, forwardDegrees) =
  local angle = forwardDegrees * std.pi / 180;
  local y = legAnchors[to][1] - legAnchors[from][1];
  local z = legAnchors[to][2] - legAnchors[from][2];
  0 - (y * std.cos(angle) + z * std.sin(angle));
// How far below the hip the ankle stands with the thigh turned forward and the knee bent.
local legReach(legsForwardDegrees, kneeBendDegrees) =
  reachDown('hip', 'knee', legsForwardDegrees) + reachDown('knee', 'ankle', legsForwardDegrees - kneeBendDegrees);
// A crouch's ankle undoes the thigh's and knee's turn, so the foot lies flat as it stands, and the hips drop by
// however much less the bent leg reaches than the straight one.
local crouchLegs(legsForwardDegrees, kneeBendDegrees) = {
  hipDropMetres: legReach(0, 0) - legReach(legsForwardDegrees, kneeBendDegrees),
  legsForwardDegrees: legsForwardDegrees,
  kneeBendDegrees: kneeBendDegrees,
  ankleDegrees: kneeBendDegrees - legsForwardDegrees,
};
// Each limb model is drawn on both sides, so a mirrored site's turn is the turn that model takes on the left.
local restTurn(model, mirrored) = [
  site.turn
  for site in doll.sites
  if site.model == model && std.get(site, 'mirror', false) == mirrored
][0];
local armRest(mirrored) = quaternion.aboutAxisOf(
  restTurn('player_arm', mirrored), doll.armSwingClearingTrunk(armsAtRest.trunkClearanceMetres)
);
local limb(model, joint, turn=null) = { model: model, joint: joint }
  + if turn == null then {} else { turn: turn };
local frame(part, pivot=null) = {
  part: part, at: [0, 0, 0], turn: [0, 0, 0], insideView: false,
} + if pivot == null then {} else { pivot: pivot };
local torsoFrame = frame('body', 'spine') + { at: [0 - value for value in bust.anchors.spine] };
// A garment's clavicle piece is modelled on the right clavicle, so the left frame mirrors it.
local clavicleFrame(joint, mirror) = frame('body', 'spine') + {
  at: [bust.anchors[joint][axis] - bust.anchors.spine[axis] for axis in [0, 1, 2]],
} + if mirror then { mirror: true } else {};
local handPose(fingers, thumbAcross, thumbIn) = {
  fingersDegrees: fingers,
  thumbAcrossDegrees: thumbAcross,
  thumbInDegrees: thumbIn,
};
{
  figures: [
    {
      id: 'player',
      capability: 'player',
      // Stands the figure as the doll stands, barefoot on the ground; the player's eye is the doll's (player.jsonnet).
      hipHeightMetres: hipHeight,
      body: {
        model: 'player_bust',
        joints: {
          leftHip: 'hip_left',
          rightHip: 'hip_right',
          leftShoulder: 'shoulder_left',
          rightShoulder: 'shoulder_right',
        },
        spine: segment('torso', 'spine'),
        neck: segment('neck', 'neck'),
        head: segment('head', 'head'),
        eyes: ['eye_left', 'eye_right'],
        // The girdle is modelled on the right clavicle, so the left mirrors it.
        clavicle: {
          model: 'player_clavicle',
          joints: { left: { anchor: 'clavicle_left', mirror: true }, right: { anchor: 'clavicle_right' } },
        },
      },
      // Each limb is mirror-symmetric, so one model hangs on either side. Hanging straight, the arms sink into the
      // trunk; the doll swings them well clear, which reads stiff. They rest swung out the way the doll swings them,
      // only as far as clears the trunk.
      limbs: {
        leftArm: limb('player_arm', 'shoulder', armRest(true)),
        rightArm: limb('player_arm', 'shoulder', armRest(false)),
        leftLeg: limb('player_leg', 'hip'),
        rightLeg: limb('player_leg', 'hip'),
      },
      // The first-person view turns each arm part about its joint. A fist closes hard; a hand on a grip leaves room
      // for the handle; a hand on a screen's back lies nearly flat. On a long gun the firing hand closes around the
      // pistol grip with the thumb over its top, or wraps the stock wrist with the fingers under it and the thumb over
      // it, and the support hand cups the forend from below with the fingers curling up its far side.
      armRig: {
        upper: armSegment(['upper'], 'shoulder'),
        fore: armSegment(['fore'], 'elbow'),
        hand: armSegment(['palm'], 'wrist'),
        fingers: armSegment(fingerParts, 'knuckles'),
        // The thumb is a model of its own; the doll sets it on the bust, so its turn on the arm is the doll's
        // thumb turn taken back out of the arm's rest swing.
        thumb: armSegment(thumbParts, 'thumb_root', {
          model: 'player_thumb',
          anchor: 'thumb_root',
          turn: quaternion.multiply(
            quaternion.inverse(restTurn('player_arm', false)), restTurn('player_thumb', false),
          ),
        }),
        grip: 'grip',
        elbowPole: {
          up: [std.sqrt(0.5), -std.sqrt(0.5), 0],
          down: [0.5, -0.5, -std.sqrt(0.5)],
        },
        proneAdsElbowPole: {
          up: [0.3, -std.sqrt(1 - 0.09), 0],
          down: [0.3, -std.sqrt(1 - 0.09), 0],
        },
        minimumBendDegrees: { up: 0, down: 45 },
        // A thumb's turns are counted from its rest, where it already leans out from the palm and forward, so it
        // swings further across and less toward the palm than from a thumb hanging along the hand. An open hand
        // leaves it at rest, clear of whatever the palm shows.
        handPoses: {
          fist: handPose(95, 96, 22),
          holding: handPose(80, 78, 4),
          open: handPose(10, 0, 0),
          pistolGrip: handPose(85, 100, 10),
          pistolWrap: handPose(95, 71, -7),
          pistolCup: handPose(95, 45, -18),
          stockWrist: handPose(90, 95, 10),
          forend: handPose(90, 83, 4),
        },
        // Where the view hangs the right arm, from the eye; the left mirrors it.
        shoulderFromEye: [0.3, -0.55, 0.05],
      },
      // Gear shares the body's anchors and camera mask so it cannot reveal a hidden body's interior.
      attachmentFrames: {
        head: {
          part: 'body',
          pivot: 'head',
          // The assets fit head gear on the bust's centre line, under the eyes, at the height of `frame` in
          // `packages/skelly-assets/models/head-band.libsonnet`. The built bust doesn't export it, and that source
          // imports from the assets' own root, so it can't be read from here; this copy stands until the bust
          // exports the frame as an anchor (roobie/skelly-assets#463).
          at: [0, 0.8345 - bust.anchors.head[1], 0 - bust.anchors.head[2]],
          turn: [0, 180, 0],
          insideView: true,
        },
        torso: torsoFrame,
        clothing_body: torsoFrame,
        left_clavicle: clavicleFrame('clavicle_left', true),
        right_clavicle: clavicleFrame('clavicle_right', false),
        left_sleeve: frame('leftArm'),
        right_sleeve: frame('rightArm'),
        left_cuff: frame('leftArm', 'elbow'),
        right_cuff: frame('rightArm', 'elbow'),
        left_hand: frame('leftArm', 'wrist'),
        right_hand: frame('rightArm', 'wrist'),
        left_trouser: frame('leftLeg'),
        right_trouser: frame('rightLeg'),
        left_hem: frame('leftLeg', 'knee'),
        right_hem: frame('rightLeg', 'knee'),
        left_boot: frame('leftLeg', 'ankle'),
        right_boot: frame('rightLeg', 'ankle'),
        left_toes: frame('leftLeg', 'ball'),
        right_toes: frame('rightLeg', 'ball'),
      },
      holds: {
        // The chin-high guard must stay inside both view and world arm reach.
        reachLeadMetres: 0.3,
        oneHand: [0.2, -0.2, -0.38],
        twoHand: [0.08, -0.22, -0.42],
        display: [0.14, -0.13, -0.3],
        supportUpright: [0, 0.14, 0],
        supportForward: [0, 0, -0.14],
        // Firearm readiness is separate from en-garde so aiming keeps its authored bore alignment.
        readyPrimary: { offset: [0.025, 0.085, 0.015], rotation: [0.12, -0.08, -0.04] },
        readySupport: { offset: [-0.025, 0.075, 0.01], rotation: [0.1, 0.08, 0.04] },
        // En-garde draws both hands up close to the chin and inward, whether they are fists or holds.
        guardPrimary: { offset: [-0.04, 0.12, 0.05], rotation: [0.12, -0.08, -0.04] },
        guardSupport: { offset: [0.04, 0.1, 0.06], rotation: [0.1, 0.08, 0.04] },
        // A switched-on off-hand item stays visible and directed forward alongside an aimed firearm.
        aimActiveOffHand: { offset: [0, 0.25, 0.02], rotation: [0, 0, 0] },
      },
      // A stance bends each leg at the knee and ankle about these parts and anchors; the toes ride the foot.
      legRig: {
        shin: segment('shin', 'knee'),
        foot: segment('foot', 'ankle'),
        toes: segment('ball', 'ball'),
      },
      gait: { legSwingDegrees: 12.6, armSwingDegrees: 10 },
      // The eye's keeps what the simulation sees and picks from off a wall's face; a held item's leaves room for the
      // lamp glass or muzzle around its lead point. The camera derives its own from its near plane.
      clearanceMetres: { eye: 0.03, held: 0.05, origin: 0.03 },
      aimPose: {
        torsoShare: { down: 0.1, up: 0.55 },
        neckShare: 0.5,
        torsoLimitDegrees: [45, 80],
        neckLimitDegrees: [35, 35],
        headLimitDegrees: [60, 60],
        stockShoulderOffset: { up: [-0.03, 0.025, 0.02], down: [-0.03, 0.025, -0.06] },
        ads: {
          cameraOffsetLimitMetres: 0.2,
          ownBodyClipMetres: 0.08,
          ownBodyHide: ['spine', 'neck'],
          stockShoulderLimitMetres: 0.1,
          torsoRollDegrees: 25,
          proneTorsoRollDegrees: -12,
          headRollDegrees: 45,
          neckLengthToleranceFraction: 0.05,
          // The butt rides high in the pocket just inside and ahead of the shoulder joint, which stands behind the
          // chest's middle, so the comb comes up under the cheek of a face that stands tall above the jaw.
          stockShoulderOffset: [-0.021, 0.05, -0.015],
          viewBlend: { easing: 'smoothstep', blendBackRealSeconds: 0.2 },
        },
      },
      lookDownLean: { startPitchDegrees: 60, torsoForwardDegrees: 15 },
      mannequinPlacement: { aheadMetres: 1.2, asideMetres: 1.2 },
      // Collision follows stance, not gaze; fitting the drawing back into that box would detach the aimed head.
      stancePoses: {
        crouching: crouchLegs(65, 120) + {
          torsoForwardDegrees: 50,
          armsForwardDegrees: 70,
          elbowBendDegrees: 115,
          headUpDegrees: 45,
        },
        prone: {
          // Tuning, not read from the doll: where the hips rest with the body lying on the ground.
          hipDropMetres: hipDropTo(0.2),
          torsoForwardDegrees: 90,
          legsForwardDegrees: -90,
          kneeBendDegrees: 0,
          ankleDegrees: 0,
          armsForwardDegrees: 150,
          // Bent little: the shoulders stand behind the trunk's centre line, so a lying body lifts them off the ground,
          // and the forearms reach down to lay the hands on it.
          elbowBendDegrees: 20,
          headUpDegrees: 0,
        },
        blendRealSeconds: 0.2,
      },
      proneAdsPose: {
        // The prone hips, tuned the same way.
        hipDropMetres: hipDropTo(0.2),
        // Low enough that an upper arm's length props the shoulders, which stand behind the trunk's centre line.
        torsoForwardDegrees: 70,
        legsForwardDegrees: -90,
        kneeBendDegrees: 0,
        ankleDegrees: 0,
        armsForwardDegrees: 0,
        elbowBendDegrees: 0,
        headUpDegrees: 0,
      },
      // On its back, legs out and a little bent, feet fallen outward and the head tipped back.
      corpsePose: {
        torsoForwardDegrees: -90,
        legsForwardDegrees: 90,
        kneeBendDegrees: 8,
        ankleDegrees: -40,
        armsForwardDegrees: 0,
        elbowBendDegrees: 12,
        headUpDegrees: 10,
      },
      // A driver's seat: leaning back on the backrest with the head held level, thighs along the cushion, feet out to
      // the pedals and hands up to the wheel.
      seatedPose: {
        torsoForwardDegrees: -15,
        legsForwardDegrees: 80,
        kneeBendDegrees: 50,
        ankleDegrees: -10,
        armsForwardDegrees: 60,
        elbowBendDegrees: 30,
        headUpDegrees: -15,
      },
    },
  ],
}
