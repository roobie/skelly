{
  "layouts": [
    {
      "id": "lone_house",
      "demo": true,
      "lootContext": {
        "usage": ["Residential"],
        "tier": "Tier1"
      },
      "bounds": {
        "x0": 0,
        "z0": 0,
        "x1": 128,
        "z1": 128
      },
      "ground": 21,
      "terrain": [],
      "buildings": [
        {
          "template": "small_house",
          "position": [55, 21, 55],
          "rotation": 180,
          "storeys": 2
        },
        {
          "template": "shed",
          "position": [49, 21, 57],
          "rotation": 90,
          "storeys": 1
        }
      ],
      "player": {
        "position": [72, 21.5, 65],
        "bearing": 300
      },
      "woodlands": [
        {
          "polygon": [[35, 25], [80, 25], [80, 48], [35, 48]],
          "profile": "woodland"
        }
      ],
      "tracks": [
        {
          "points": [[72, 22], [72, 96]],
          "width": 3,
          "surface": "dirt"
        }
      ],
      "attemptPolicy": (import 'tools/jsonnet/lib/attempt-policy.libsonnet').persistent,
      "actors": [
        {
          "type": "shambler",
          "position": [58, 25, 59.5],
          "chance": 1
        }
      ],
      "hordes": []
    }
  ]
}
