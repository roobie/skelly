{
  "layouts": [
    {
      "id": "playtest",
      "lootContext": {
        "usage": ["Residential"],
        "tier": "Tier1"
      },
      "bounds": {
        "x0": 0,
        "z0": 0,
        "x1": 700,
        "z1": 580
      },
      "ground": 21,
      "terrain": [
        {
          "kind": "ridge",
          "points": [[296, 146], [372, 146]],
          "rise": 10,
          "width": 60
        },
        {
          "kind": "hill",
          "centre": [455, 194],
          "radii": [35, 24],
          "rise": 6
        }
      ],
      "buildings": [
        {
          "template": "playtest_house",
          "position": [100, 21, 70],
          "rotation": 0,
          "storeys": 1,
          "fixedLoot": [
            {
              "at": [12, 1, 2],
              "items": [
                {
                  "item": "canned_beans",
                  "count": 1
                },
                {
                  "item": "aa_battery",
                  "count": 1
                },
                {
                  "item": "matches",
                  "count": 1
                },
                {
                  "item": "stick",
                  "count": 1
                },
                {
                  "item": "water_bottle",
                  "count": 1
                },
                {
                  "item": "kitchen_knife",
                  "count": 1
                },
                {
                  "item": "rag",
                  "count": 2
                },
                {
                  "item": "wax",
                  "count": 1
                }
              ]
            },
            {
              "at": [12, 1, 7],
              "items": [
                {
                  "item": "can_opener",
                  "count": 1
                },
                {
                  "item": "evacuation_note",
                  "count": 1,
                  "key": true
                },
                {
                  "item": "flashlight",
                  "count": 1,
                  "key": true
                },
                {
                  "item": "bandage",
                  "count": 1
                },
                {
                  "item": "cartridge_box_357_h_magnum",
                  "count": 1
                }
              ]
            },
            {
              "at": [12, 9, 11],
              "items": [
                {
                  "item": "school_backpack",
                  "count": 1
                },
                {
                  "item": "baseball_cap",
                  "count": 1
                },
                {
                  "item": "revolver_357",
                  "count": 1
                }
              ]
            }
          ]
        },
        {
          "template": "playtest_tool_shack",
          "position": [84, 21, 82],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "hen_house",
          "position": [110, 21, 82],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [115, 21, 82],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "bungalow",
          "position": [178, 21, 48],
          "rotation": 0,
          "storeys": 1,
          "fixedLoot": [
            {
              "at": [4, 1, 13],
              "items": [
                {
                  "item": "home_repair_manual",
                  "count": 1,
                  "key": true
                }
              ]
            },
            {
              "at": [1, 1, 5],
              "items": [
                {
                  "item": "rag",
                  "count": 2
                },
                {
                  "item": "wax",
                  "count": 1
                }
              ]
            },
            {
              "at": [14, 1, 14],
              "items": [
                {
                  "item": "jacket",
                  "count": 1
                }
              ]
            }
          ]
        },
        {
          "template": "playtest_store",
          "position": [198, 21, 63],
          "rotation": 0,
          "storeys": 1,
          "fixedLoot": [
            {
              "at": [1, 1, 13],
              "items": [
                {
                  "item": "duct_tape",
                  "count": 1
                }
              ]
            },
            {
              "at": [8, 1, 12],
              "items": [
                {
                  "item": "painkillers",
                  "count": 24
                },
                {
                  "item": "bandage",
                  "count": 1
                }
              ]
            },
            {
              "at": [14, 1, 13],
              "items": [
                {
                  "item": "canned_soup",
                  "count": 1
                },
                {
                  "item": "crackers",
                  "count": 1
                },
                {
                  "item": "soda_can",
                  "count": 1
                }
              ]
            }
          ]
        },
        {
          "template": "small_house",
          "position": [166, 21, 56],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "playtest_gas_station",
          "position": [208, 21, 90],
          "rotation": 0,
          "storeys": 1,
          "fixedLoot": [
            {
              "at": [12, 1, 13],
              "items": [
                {
                  "item": "portable_radio",
                  "count": 1,
                  "condition": 0.2,
                  "key": true
                },
                {
                  "item": "compass",
                  "count": 1,
                  "key": true
                }
              ]
            },
            {
              "at": [1, 1, 22],
              "items": [
                {
                  "item": "scrap_metal",
                  "count": 1
                }
              ]
            }
          ]
        },
        {
          "template": "playtest_dads_cabin",
          "position": [333, 31, 142],
          "rotation": 0,
          "storeys": 1,
          "fixedLoot": [
            {
              "at": [2, 7, 12],
              "items": [
                {
                  "item": "pump_shotgun",
                  "count": 1,
                  "key": true,
                  "fitted": {
                    "sling": "weapon_sling"
                  }
                }
              ]
            },
            {
              "at": [11, 7, 1],
              "items": [
                {
                  "item": "dad_cabin_key",
                  "count": 1,
                  "key": true
                }
              ]
            },
            {
              "at": [4, 1, 12],
              "items": [
                {
                  "item": "canned_beans",
                  "count": 1
                },
                {
                  "item": "water_bottle",
                  "count": 1
                },
                {
                  "item": "shotshell_box",
                  "count": 1,
                  "key": true
                }
              ]
            }
          ]
        },
        {
          "template": "playtest_hunter_cabin",
          "position": [349, 30, 155],
          "rotation": 0,
          "storeys": 1,
          "fixedLoot": [
            {
              "at": [1, 1, 11],
              "items": [
                {
                  "item": "hunter_logbook",
                  "count": 1,
                  "key": true
                },
                {
                  "item": "machete",
                  "count": 1
                }
              ]
            },
            {
              "at": [6, 1, 10],
              "items": [
                {
                  "item": "hiking_backpack",
                  "count": 1
                }
              ]
            }
          ]
        },
        {
          "template": "woodshed",
          "position": [329, 29.5, 158],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "shed",
          "position": [194, 21, 82],
          "rotation": 0,
          "storeys": 1,
          "fixedLoot": [
            {
              "at": [5, 1, 3],
              "items": [
                {
                  "item": "crowbar",
                  "count": 1,
                  "condition": 0.6,
                  "key": true
                }
              ]
            }
          ]
        },
        {
          "template": "medical_hall",
          "position": [418.5, 21, 239],
          "rotation": 0,
          "storeys": 1,
          "fixedLoot": [
            {
              "at": [4, 1, 20],
              "items": [
                {
                  "item": "antiseptic",
                  "count": 1,
                  "key": true
                },
                {
                  "item": "pharmacy_key",
                  "count": 1,
                  "key": true
                }
              ]
            },
            {
              "at": [25, 1, 3],
              "items": [
                {
                  "item": "antibiotics",
                  "count": 1,
                  "key": true
                }
              ]
            },
            {
              "at": [3, 1, 10],
              "items": [
                {
                  "item": "medical_research_log",
                  "count": 1,
                  "key": true
                }
              ]
            },
            {
              "at": [12, 1, 1],
              "items": [
                {
                  "item": "camp_armoury_key",
                  "count": 1,
                  "key": true
                }
              ]
            }
          ]
        },
        {
          "template": "triage_tent",
          "position": [407, 21, 242],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "triage_tent",
          "position": [436.5, 21, 242],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [402, 21, 230],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [409, 21, 230],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [416, 21, 230],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [423, 21, 230],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [430, 21, 230],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [437, 21, 230],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [402, 21, 265.5],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [409, 21, 265.5],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [416, 21, 265.5],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [430, 21, 265.5],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [437, 21, 265.5],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [401.5, 21, 230.5],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [401.5, 21, 237.5],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [401.5, 21, 244.5],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [401.5, 21, 251.5],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [401.5, 21, 258.5],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [444, 21, 230.5],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [444, 21, 237.5],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [444, 21, 244.5],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [444, 21, 251.5],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "rickety_fence",
          "position": [444, 21, 258.5],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "camp_sandbag_post",
          "position": [468, 21, 495],
          "rotation": 0,
          "storeys": 1,
          "lootContext": {
            "usage": ["Military"],
            "tier": "Tier2"
          },
          "fixedLoot": [
            {
              "at": [6, 1, 6],
              "items": [
                {
                  "item": "shotshell_box",
                  "count": 1
                }
              ]
            }
          ]
        },
        {
          "template": "camp_sandbag_post",
          "position": [480, 21, 495],
          "rotation": 0,
          "storeys": 1,
          "lootContext": {
            "usage": ["Military"],
            "tier": "Tier2"
          }
        },
        {
          "template": "camp_sandbag_post",
          "position": [486, 21, 537],
          "rotation": 0,
          "storeys": 1,
          "lootContext": {
            "usage": ["Military"],
            "tier": "Tier2"
          }
        },
        {
          "template": "camp_watchtower",
          "position": [486, 21, 516],
          "rotation": 0,
          "storeys": 1,
          "lootContext": {
            "usage": ["Military"],
            "tier": "Tier2"
          }
        },
        {
          "template": "camp_command_tent",
          "position": [452, 21, 516],
          "rotation": 0,
          "storeys": 1,
          "lootContext": {
            "usage": ["Military"],
            "tier": "Tier2"
          }
        },
        {
          "template": "camp_tent",
          "position": [452, 21, 525],
          "rotation": 0,
          "storeys": 1,
          "lootContext": {
            "usage": ["Military"],
            "tier": "Tier2"
          }
        },
        {
          "template": "camp_container",
          "position": [452, 21, 533],
          "rotation": 0,
          "storeys": 1,
          "lootContext": {
            "usage": ["Military"],
            "tier": "Tier2"
          }
        },
        {
          "template": "camp_hq",
          "position": [476, 21, 517],
          "rotation": 0,
          "storeys": 1,
          "lootContext": {
            "usage": ["Military"],
            "tier": "Tier2"
          },
          "fixedLoot": [
            {
              "at": [5, 1, 4],
              "items": [
                {
                  "item": "rifle_assault",
                  "count": 1,
                  "placement": "surface"
                },
                {
                  "item": "magazine_stanag_30",
                  "count": 1,
                  "placement": "surface"
                }
              ]
            },
            {
              "at": [10, 1, 4],
              "items": [
                {
                  "item": "camp_hq_safe_key",
                  "count": 1,
                  "key": true
                },
                {
                  "item": "portable_radio",
                  "count": 1,
                  "placement": "surface"
                }
              ]
            },
            {
              "at": [11, 7, 5],
              "items": [
                {
                  "item": "baseball_cap",
                  "count": 1,
                  "placement": "surface"
                }
              ]
            },
            {
              "at": [1, 7, 12],
              "items": [
                {
                  "item": "camp_hq_safe_note",
                  "count": 1
                }
              ]
            },
            {
              "at": [12, 7, 15],
              "items": [
                {
                  "item": "real_suppressor",
                  "count": 1
                },
                {
                  "item": "camp_supply_manifest",
                  "count": 1,
                  "placement": "surface"
                }
              ]
            }
          ]
        },
        {
          "template": "camp_armoury",
          "position": [470, 21, 526],
          "rotation": 0,
          "storeys": 1,
          "lootContext": {
            "usage": ["Military"],
            "tier": "Tier2"
          },
          "fixedLoot": [
            {
              "at": [3, 1, 3],
              "items": [
                {
                  "item": "rifle_assault",
                  "count": 1,
                  "key": true
                },
                {
                  "item": "rifle_ak",
                  "count": 1,
                  "key": true
                }
              ]
            },
            {
              "at": [7, 1, 5],
              "items": [
                {
                  "item": "magazine_stanag_30",
                  "count": 3
                },
                {
                  "item": "magazine_akm_30",
                  "count": 3
                },
                {
                  "item": "frag_grenade",
                  "count": 3
                },
                {
                  "item": "breach_charge",
                  "count": 2
                }
              ]
            },
            {
              "at": [13, 1, 7],
              "items": [
                {
                  "item": "cartridge_5_d_56x45",
                  "count": 150
                },
                {
                  "item": "cartridge_7_d_62x39",
                  "count": 150
                }
              ]
            },
            {
              "at": [3, 1, 9],
              "items": [
                {
                  "item": "camp_closing_note",
                  "placement": "surface"
                }
              ]
            }
          ]
        },
        {
          "template": "workshop_hall",
          "position": [410, 21, 198],
          "rotation": 0,
          "storeys": 1,
          "fixedLoot": [
            {
              "at": [13, 1, 3],
              "items": [
                {
                  "item": "shotshell_box",
                  "count": 1
                },
                {
                  "item": "bandage",
                  "count": 1
                },
                {
                  "item": "scrap_metal",
                  "count": 1
                },
                {
                  "item": "electrical_tape",
                  "count": 1
                },
                {
                  "item": "fastener_pack",
                  "count": 1,
                  "key": true
                },
                {
                  "item": "rubber_strip",
                  "count": 1,
                  "key": true
                },
                {
                  "item": "screwdriver",
                  "count": 1
                },
                {
                  "item": "wrench",
                  "count": 1
                }
              ]
            },
            {
              "at": [13, 1, 8],
              "items": [
                {
                  "item": "portable_radio",
                  "count": 1,
                  "condition": 0
                },
                {
                  "item": "jerry_can",
                  "count": 1
                }
              ]
            }
          ]
        },
        {
          "template": "workshop_office",
          "position": [422, 21, 198],
          "rotation": 0,
          "storeys": 1,
          "fixedLoot": [
            {
              "at": [4, 1, 4],
              "items": [
                {
                  "item": "workshop_manual",
                  "count": 1,
                  "key": true
                }
              ]
            }
          ]
        },
        {
          "template": "workshop_parts_store",
          "position": [422, 21, 202],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "workshop_yard",
          "position": [410, 21, 189],
          "rotation": 0,
          "storeys": 1,
          "fixedLoot": [
            {
              "at": [7, 1, 7],
              "items": [
                {
                  "item": "steel_pipe",
                  "count": 1,
                  "key": true
                }
              ]
            }
          ]
        },
        {
          "template": "workshop_roof_ladder",
          "position": [409.5, 21, 203],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "camp_wall_run",
          "position": [440, 21, 494],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "camp_wall_run",
          "position": [456, 21, 494],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "camp_wall_run",
          "position": [480, 21, 494],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "camp_wall_run",
          "position": [496, 21, 494],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "camp_wall_run",
          "position": [440, 21, 559],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "camp_wall_run",
          "position": [456, 21, 559],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "camp_wall_run",
          "position": [480, 21, 559],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "camp_wall_run",
          "position": [496, 21, 559],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "camp_wall_run",
          "position": [440, 21, 495],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "camp_wall_run",
          "position": [440, 21, 511],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "camp_wall_run",
          "position": [440, 21, 527],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "camp_wall_run",
          "position": [440, 21, 543],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "camp_wall_run",
          "position": [511, 21, 495],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "camp_wall_run_crouch_hole",
          "position": [511, 21, 511],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "camp_wall_run",
          "position": [511, 21, 527],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "camp_wall_run",
          "position": [511, 21, 543],
          "rotation": 90,
          "storeys": 1
        },
        {
          "template": "camp_gate",
          "position": [472, 21, 494],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "camp_gate_return",
          "position": [472, 21, 495],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "camp_gate_return",
          "position": [479, 21, 495],
          "rotation": 0,
          "storeys": 1
        },
        {
          "template": "camp_gate_damaged",
          "position": [472, 21, 503],
          "rotation": 0,
          "storeys": 1
        }
      ],
      "player": {
        "position": [92, 21.5, 85],
        "bearing": 330
      },
      "woodlands": [
        {
          "polygon": [[48, 12], [150, 12], [152, 51], [48, 54]],
          "profile": "woodland"
        },
        {
          "polygon": [[430, 24], [540, 32], [550, 72], [452, 98]],
          "profile": "woodland"
        },
        {
          "polygon": [[300, 128], [321, 128], [325, 139], [304, 142]],
          "profile": "woodland"
        }
      ],
      "tracks": [
        {
          "points": [
            [92, 85],
            [97, 81],
            [97, 70],
            [102, 68],
            [150, 68],
            [174, 75],
            [220, 75],
            [222, 87],
            [230, 108],
            [290, 130],
            [318, 145],
            [330, 151],
            [330, 140],
            [342, 140],
            [372, 146],
            [390, 180],
            [398, 220],
            [399, 260],
            [400, 270],
            [426.5, 270],
            [426.5, 252],
            [426.5, 270],
            [440, 300],
            [455, 360],
            [470, 430],
            [476, 480],
            [476, 510]
          ],
          "width": 2,
          "surface": "dirt"
        },
        {
          "points": [[428.5, 274.5], [440, 300], [455, 360], [470, 380], [470, 430], [476, 480], [476, 510]],
          "width": 8,
          "surface": "dirt"
        },
        {
          "points": [[390, 180], [398, 184], [405, 192], [410, 196.5]],
          "width": 2,
          "surface": "dirt"
        },
        {
          "points": [[476, 552], [476, 568]],
          "width": 3,
          "surface": "dirt"
        }
      ],
      "attemptPolicy": (import 'tools/jsonnet/lib/attempt-policy.libsonnet').persistent,
      "startTimeGameTimeOfDay": "15:00",
      "actors": [
        {
          "type": "shambler",
          "position": [196, 21.5, 77],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [354, 30.5, 160],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [203.5, 21.5, 69],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [210, 21.5, 101],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [181, 21.5, 74],
          "chance": 1,
          "window": {
            "fromGameTimeOfDay": "dusk"
          }
        },
        {
          "type": "shambler",
          "position": [304, 30.5, 134],
          "chance": 1,
          "window": {
            "fromGameTimeOfDay": "dusk"
          }
        },
        {
          "type": "military_shambler",
          "position": [474, 21.5, 486],
          "chance": 1
        },
        {
          "type": "military_shambler",
          "position": [520, 21.5, 534],
          "chance": 1
        },
        {
          "type": "amalgam",
          "position": [490, 21.5, 545],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [445, 21.5, 503],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [445, 21.5, 515],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [465, 21.5, 508],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [500, 21.5, 510],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [434, 21.5, 510],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [434, 21.5, 540],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [520, 21.5, 510],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [520, 21.5, 550],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [460, 21.5, 487],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [492, 21.5, 487],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [421, 21.5, 243],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [431, 21.5, 243],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [421, 21.5, 248],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [431, 21.5, 248],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [414, 21.5, 236],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [439, 21.5, 236],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [414, 21.5, 256],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [439, 21.5, 256],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [412, 21.5, 200],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [432, 21.5, 208],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [416, 21.5, 193],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [406, 21.5, 200],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [429, 21.5, 199],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [350, 30.5, 157],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [342, 31.5, 153],
          "chance": 1
        },
        {
          "type": "shambler",
          "position": [358, 30, 163],
          "chance": 1
        }
      ],
      "hordes": [
        {
          "id": "fob_west",
          "position": [427, 21.5, 526]
        }
      ],
      "beats": [
        {
          "id": "lone_house",
          "area": {
            "x0": 76,
            "z0": 60,
            "x1": 130,
            "z1": 95
          }
        },
        {
          "id": "hamlet",
          "area": {
            "x0": 160,
            "z0": 42,
            "x1": 222,
            "z1": 109
          }
        },
        {
          "id": "hunting_cabins",
          "area": {
            "x0": 322,
            "z0": 135,
            "x1": 362,
            "z1": 170
          }
        },
        {
          "id": "workshop",
          "area": {
            "x0": 404,
            "z0": 184,
            "x1": 433,
            "z1": 213
          }
        },
        {
          "id": "medical_site",
          "area": {
            "x0": 400,
            "z0": 228,
            "x1": 446,
            "z1": 268
          }
        },
        {
          "id": "military_camp",
          "area": {
            "x0": 434,
            "z0": 486,
            "x1": 518,
            "z1": 566
          }
        }
      ]
    }
  ]
}
