local fire = (import '../skelly.deadvox.scenario.test-house.fire-look/starts.jsonnet').starts[0];
{
  starts: [std.objectRemoveKey(fire, 'defaultForSite') + { id: 'smokelook' }],
}
