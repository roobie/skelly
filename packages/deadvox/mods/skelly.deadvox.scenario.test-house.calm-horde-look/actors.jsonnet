local shambler = (import '../skelly.deadvox.actors/enemies.jsonnet').actors[0];
// Keep the observer from riling the horde while standing beside it.
{
  actors: [shambler + { agent: shambler.agent + { sight: 0.01, nightSight: 0.01, hearing: 0 } }],
}
