local actors = (import '../skelly.deadvox.actors/enemies.jsonnet').actors;
{
  // No controller: the same figure casts shadows without chasing or attacking the observer.
  actors: [{ [key]: actor[key] for key in std.objectFields(actor) if key != 'agent' }
           for actor in actors if std.member(['shambler', 'crawler'], actor.id)],
}
