// A short view radius keeps the spike's load fast. An override replaces the whole row, so this one starts from the
// row the actors pack already overrides core with.
local actors = (import '../skelly.deadvox.actors/graphics-actors.jsonnet').graphics[0];
{
  graphics: [actors + { viewRadiusM: 64 }],
}
