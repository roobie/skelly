---
read_if:
  - you stage or check individual appliance switches independently of a grid breaker
  - you review the plant panel's load gauge or how a consumer shows its supply
---

# Consumer controls look

Start with `/?start-mod=skelly.deadvox.scenario.power-controls-look#{debug:true}`.

The pad stands a running plant module, a breaker and its consumers together at night, without threats or a
restoration; see `starts.content.ts`. Three load banks together ask more than the module produces, so the look starts
overloaded; see `load-bank.jsonnet`.

1. Gauge: the needle on the module's LOAD plate rests on the red overload mark. One load bank is shed: its hint
   offers to switch it off and says it is overloaded. Switch another load bank off: the needle drops below the
   full-load mark and the shed bank's hint no longer says overloaded.
2. Switches: switch one lamp off and leave the other lit. Open and close the breaker: the deliberately switched-off
   lamp stays off, and while the breaker is open the lit lamp's hint says it has no power.
3. Opened appliance: opening the fridge still searches and opens its contents. Its inventory surface offers its
   switch and shows its supply apart from the switch.
4. Moved consumer: lift the loose lamp, the one farther from the fridge, and set it down on the ground off the pad.
   It stays switched on but dark, and its hint says it is not wired in. Set it back on the pad: it lights again.

This fixture checks consumer control and the load gauge. Moved pieces joining another grid, and cable, are checked in
`mods/skelly.deadvox.scenario.power-cable-look/README.md`, "Power cable look".
