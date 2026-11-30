local shambler = (import '../skelly.deadvox.actors/enemies.jsonnet').actors[0];
{
  // No controller: the same figure casts shadows without chasing or attacking the observer.
  actors: [{ [key]: shambler[key] for key in std.objectFields(shambler)
              if key != 'agent' }],
}
