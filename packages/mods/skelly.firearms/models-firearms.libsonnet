// Grounded in Crate Club's timed rifle reloads, which drop the old magazine:
// https://crateclub.com/blogs/loadout/how-long-does-it-take-to-reload-an-assault-rifle
// Changing a magazine here stows it instead, so skill 0 sits at the slow end.
local magazineHandling = { rackSound: 'rifle_charge', handling: { magazine: { removeSimSeconds: 3, insertSimSeconds: 3, changeSound: 'magazine_change' } } };
local longGunHands = import 'long-gun-hands.libsonnet';
local pressCheck = import 'press-check.libsonnet';
local antiMateriel = import 'packages/skelly-assets/built/skelly.firearms/gungen/rifle_anti_materiel.model.json';
// A slung long gun (`packages/deadvox/DESIGN.md`, "Shoulder and sling") hangs muzzle down at the wearer's right side, behind the arm
// and clear of a pack: its top faces forward and its ejection side out. The point on its bore level with its grip sits
// at the sling's foot (`packages/skelly-assets/models/kits/worn-carry.libsonnet`, `sling`), so every gun hangs from the
// strap whatever its length.
local slung(model) = [{
  model: model.id, frame: 'torso', pivot: [0, 0, model.grip.at[2]], at: [-0.25, 0.26, -0.19], turn: [90, 0, 0],
}];

{
  "items": [
    {
      id: 'rifle_hunting', name: 'Hunting rifle', category: 'weapon',
      description: '.308 Winchester bolt-action rifle with an internal magazine.',
      model: 'rifle_hunting', size: [2, 11], twoHanded: true,
      figureModels: slung(import 'packages/skelly-assets/built/skelly.firearms/gungen/rifle_hunting.model.json'),
      lightMountSite: { kind: 'strap', at: [0, -0.03, 0.42], turn: [0, 0, 0] },
      firearm: {
        bolt: true, handling: {}, roundLoadSimSeconds: 1.2, roundInsertSound: 'shotgun_insert',
        recoilKickRadians: 0.025, dispersionRadians: 0.006, pelletSpreadScale: 1,
        shotSound: 'gunshot_tikka', suppressedShotSound: 'gunshot_m4_suppressed',
        dryFireSound: 'firearm_dry_click', boltOpenSound: 'rifle_bolt_open', boltCloseSound: 'rifle_bolt_close',
        skillZeroHandling: {
          singleShot: { recoilKickScale: 6, recoilRecoveryScale: 0.5, variance: 20 },
          automaticFollowup: { recoilKickScale: 12, recoilRecoveryScale: 0.25, variance: 40 },
        },
      },
    },
    {
      "category": "weapon",
      "description": "12-gauge pump shotgun. The tube holds four shells, with one more in the chamber.",
      "firearm": {
        "handling": {},
        "roundLoadSimSeconds": 0.9,
        "dispersionRadians": 0,
        "pelletSpreadScale": 1,
        "pump": true,
        "rackSound": "shotgun_rack_back",
        "rackForwardSound": "shotgun_rack_forward",
        "roundInsertSound": "shotgun_insert",
        "caseDropSound": "shotgun_hull_drop",
        "recoilKickRadians": 0.035,
        "shotSound": "shotgun_blast",
        "shotBodySound": "shotgun_boom",
        "dryFireSound": "shotgun_dry_click",
        "skillZeroHandling": {
          "automaticFollowup": { "recoilKickScale": 20, "recoilRecoveryScale": 0.18, "variance": 60 },
          "singleShot": { "recoilKickScale": 10, "recoilRecoveryScale": 0.35, "variance": 30 }
        }
      },
      "id": "pump_shotgun",
      "lightMountSite": { "kind": "strap", "at": [0, -0.045, 0.34], "turn": [0, 0, 0] },
      "model": "shotgun_pump",
      "figureModels": slung(import 'packages/skelly-assets/built/skelly.firearms/gungen/shotgun_pump.model.json'),
      "name": "Pump shotgun",
      "size": [2, 10],
      "twoHanded": true
    },
    {
      "category": "weapon",
      "description": "Curated 12-gauge hunting-cabin pump from the gun authoring tool, with a hand-racked action and four-shell tube. No loot table has it; it is available only in debug mode. Runtime pumping/loading is not implemented yet.",
      "id": "debug_shotgun_pump",
      "model": "shotgun_pump",
      "figureModels": slung(import 'packages/skelly-assets/built/skelly.firearms/gungen/shotgun_pump.model.json'),
      "name": "Pump shotgun (debug)",
      "size": [2, 10],
      "twoHanded": true
    },
    {
      "category": "weapon",
      "description": "5.56×45 rifle fed from STANAG magazines.",
      "firearm": magazineHandling {
        "dispersionRadians": 0.012,
        "pelletSpreadScale": 1,
        "recoilKickRadians": 0.006,
        "shotSound": "gunshot_m4",
        "suppressedShotSound": "gunshot_m4_suppressed",
        "dryFireSound": "firearm_dry_click",
        "skillZeroHandling": {
          "automaticFollowup": { "recoilKickScale": 7, "recoilRecoveryScale": 0.4, "variance": 25 },
          "singleShot": { "recoilKickScale": 3, "recoilRecoveryScale": 0.75, "variance": 15 }
        }
      },
      "id": "rifle_assault",
      "model": "rifle_assault",
      "figureModels": slung(import 'packages/skelly-assets/built/skelly.firearms/gungen/rifle_assault.model.json'),
      "name": "AR-pattern rifle",
      "size": [2, 9],
      "twoHanded": true
    },
    {
      "category": "weapon",
      "description": "7.62×39 rifle fed from AKM magazines.",
      "firearm": magazineHandling {
        "dispersionRadians": 0.017999999999999999,
        "pelletSpreadScale": 1,
        "recoilKickRadians": 0.012,
        "shotSound": "gunshot",
        "suppressedShotSound": "gunshot_m4_suppressed",
        "dryFireSound": "firearm_dry_click",
        "skillZeroHandling": {
          "automaticFollowup": { "recoilKickScale": 12, "recoilRecoveryScale": 0.25, "variance": 40 },
          "singleShot": { "recoilKickScale": 6, "recoilRecoveryScale": 0.5, "variance": 20 }
        }
      },
      "id": "rifle_ak",
      "model": "rifle_ak",
      "figureModels": slung(import 'packages/skelly-assets/built/skelly.firearms/gungen/rifle_ak.model.json'),
      "name": "AK-pattern rifle",
      "size": [2, 9],
      "twoHanded": true
    },
    // The export carries no action, ejection port or support anchor, so the gun is held and fitted but not yet
    // loaded, racked or fired; its magazine and .50 BMG rounds join it with that export.
    {
      id: 'rifle_anti_materiel', name: 'Anti-materiel rifle', category: 'weapon',
      description: '.50 BMG semi-automatic rifle with a muzzle brake and bipod.',
      model: 'rifle_anti_materiel', size: [2, 12], twoHanded: true,
      figureModels: slung(antiMateriel),
      firearm: magazineHandling {
        recoilKickRadians: 0.04, dispersionRadians: 0.004, pelletSpreadScale: 1,
        shotSound: 'gunshot_tikka', suppressedShotSound: 'gunshot_m4_suppressed', dryFireSound: 'firearm_dry_click',
        skillZeroHandling: {
          singleShot: { recoilKickScale: 8, recoilRecoveryScale: 0.4, variance: 25 },
          automaticFollowup: { recoilKickScale: 16, recoilRecoveryScale: 0.2, variance: 50 },
        },
      },
    }
  ],
  // Imports keep the export writer from overwriting authored handling constructors.
  "models": [
    pressCheck(longGunHands((import 'packages/skelly-assets/built/skelly.firearms/gungen/rifle_assault.model.json') { gun+: { chargingHandleDegrees: 0 } }, -0.38)),
    longGunHands((import 'packages/skelly-assets/built/skelly.firearms/gungen/rifle_ak.model.json') { gun+: { chargingHandleDegrees: 90 } }, -0.484),
    // The support hand cups the shroud's underside just behind the folded bipod's hinge, as the AR's does its handguard.
    longGunHands(antiMateriel { anchors+: { support: [0, -0.028, 0.03] } }, antiMateriel.anchors.butt[2]),
    import 'packages/skelly-assets/built/skelly.firearms/gungen/round_7_d_62x39.model.json',
    import 'packages/skelly-assets/built/skelly.firearms/gungen/case_7_d_62x39.model.json',
    import 'packages/skelly-assets/built/skelly.firearms/gungen/round_5_d_56x45.model.json',
    import 'packages/skelly-assets/built/skelly.firearms/gungen/case_5_d_56x45.model.json',
    import 'packages/skelly-assets/built/skelly.firearms/gungen/round_12_h_gauge_h_00_h_buck.model.json',
    import 'packages/skelly-assets/built/skelly.firearms/gungen/case_12_h_gauge_h_00_h_buck.model.json',
    (import 'packages/skelly-assets/built/skelly.firearms/gungen/revolver.model.json') { gun+: { adsStandoffMetres: 0.4 } },
    import 'packages/skelly-assets/built/skelly.firearms/gungen/round_357_h_magnum.model.json',
    import 'packages/skelly-assets/built/skelly.firearms/gungen/case_357_h_magnum.model.json',
    longGunHands(import 'packages/skelly-assets/built/skelly.firearms/gungen/shotgun_pump.model.json', -0.568) { hands+: { ads: { stockShoulderLimitMetres: 0.09 } } },
    longGunHands(import 'packages/skelly-assets/built/skelly.firearms/gungen/rifle_hunting.model.json', -0.504),
    import 'packages/skelly-assets/built/skelly.firearms/gungen/round_308_h_winchester.model.json',
    import 'packages/skelly-assets/built/skelly.firearms/gungen/case_308_h_winchester.model.json',
    import 'packages/skelly-assets/built/skelly.firearms/gungen/optic_hunting_3_9x.model.json',
  ]
}
