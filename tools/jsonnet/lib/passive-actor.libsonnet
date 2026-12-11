// A look's stand-in for an actor type: the same baked figure and body, without the agent that chases, the capability
// claims that would compete with the original's, or a place in ordinary settlement spawns. Its own id leaves the
// shared type every other pack loads untouched.
{
  of(actor, id):: { [key]: actor[key] for key in std.objectFields(actor) if !std.member(['agent', 'capability'], key) } + {
    id: id,
    figureOf: actor.id,
    authoredOnly: true,
  },
}
