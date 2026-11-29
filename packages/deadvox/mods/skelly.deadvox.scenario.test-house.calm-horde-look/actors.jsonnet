local shambler = (import '../skelly.deadvox.actors/enemies.jsonnet').actors[0];
// Keep perception from masking the release hold and its eventual calm.
{
  actors: [shambler + { agent: shambler.agent + { sight: 0.01, nightSight: 0.01, hearing: 0 } }],
}
