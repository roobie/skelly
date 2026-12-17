---
read_if:
  - you stage or check individual appliance switches independently of a grid breaker
  - you review the plant panel's load gauge or how a consumer shows its supply
  - you check charger pause, restart or relocation with a partially charged cell
---

# Consumer controls look

Start with `/?start-mod=skelly.deadvox.scenario.power-controls-look#{debug:true}`.

The pad starts overloaded so one switch gives a comparison without waiting for a change in production. The banks
shed before the charger, so use a bank to check overload; see `starts.content.ts` and `load-bank.jsonnet`.

1. Gauge: the needle on the module's LOAD plate rests on the red overload mark. One load bank is shed: its hint
   offers to switch it off and says it is overloaded. Switch another load bank off: the needle drops below the
   full-load mark and the shed bank's hint no longer says overloaded.
2. Switches: switch one lamp off and leave the other lit. Open and close the breaker: the deliberately switched-off
   lamp stays off, and while the breaker is open the lit lamp's hint says it has no power.
3. Opened appliance: opening the fridge still searches and opens its contents. Its inventory surface offers its
   switch and shows its supply apart from the switch.
4. Moved consumer: lift the loose lamp, the one farther from the fridge, and set it down on the ground off the pad.
   It stays switched on but dark, and its hint says it is not wired in. Set it back on the pad: it lights again.
5. Charger: open the small charger on the near edge of the pad by the fridge. Start charging its cell. Switch the
   charger off and back on, then open and close the breaker. The single status should distinguish off from no power;
   both interruptions should leave the job ready to resume without another Start.
6. Lift the running charger and place it off the pad. Check that the cell stays inside and the job stops. The status
   should explain the missing wiring both before and after Start. Move it back onto the pad: charging should wait
   for another Start.

This fixture checks consumer control and the load gauge. Moved pieces joining another grid, and cable, are checked in
`mods/skelly.deadvox.scenario.power-cable-look/README.md`, "Power cable look".
