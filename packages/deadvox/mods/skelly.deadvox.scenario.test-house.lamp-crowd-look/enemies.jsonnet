local actors = (import '../skelly.deadvox.actors/enemies.jsonnet').actors;
local passive = import 'tools/jsonnet/lib/passive-actor.libsonnet';
local named(id) = [actor for actor in actors if actor.id == id][0];
{
  // No controller: the same figures cast shadows without chasing or attacking the observer.
  actors: [passive.of(named('shambler'), 'lamp_crowd_shambler'), passive.of(named('crawler'), 'lamp_crowd_crawler')],
}
