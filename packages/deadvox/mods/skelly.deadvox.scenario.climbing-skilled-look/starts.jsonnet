// The climbing look for a survivor who has practised, so the two can be played side by side.
local look = import '../skelly.deadvox.scenario.climbing-look/starts.jsonnet';
{
  starts: [start { id: 'climbingskilledlook', skills+: { athletics: 10 } } for start in look.starts],
}
