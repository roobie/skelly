local shambler = (import '../skelly.deadvox.scenario.test-house.calm-horde-look/actors.jsonnet').actors[0];
// Shorten patience for the review, not the cone or look-around that used to interrupt the search.
{
  actors: [shambler + { agent: shambler.agent + {
    stimulusMemorySimSeconds: 20,
    hearingModel: shambler.agent.hearingModel + { searchSimSeconds: { min: 6, max: 8 } },
  } }],
}
