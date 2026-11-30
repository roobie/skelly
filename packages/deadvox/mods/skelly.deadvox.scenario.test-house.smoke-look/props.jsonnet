local sign = (import 'packages/mods/skelly.readables/readables.libsonnet').furniture[0];
local calm = (import '../skelly.deadvox.scenario.test-house.calm-horde-look/actors.jsonnet').actors[0];
{
  furniture: [
    sign + { id: 'smoke_label_small', name: '4×4 block cells', readable: { title: '4×4 block cells', text: 'Small covered floor' } },
    sign + { id: 'smoke_label_medium', name: '16×16 block cells', readable: { title: '16×16 block cells', text: 'Medium covered floor' } },
    sign + { id: 'smoke_label_large', name: '32×32 block cells', readable: { title: '32×32 block cells', text: 'Large covered floor' } },
  ],
  actors: [calm + { id: 'smoke_look_target', name: 'Smoke target' }],
}
