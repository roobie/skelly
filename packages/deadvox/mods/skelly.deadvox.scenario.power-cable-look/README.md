---
read_if:
  - you're checking how a moved powered piece joins the grid it is set down in
  - you review plugging in, unplugging or walking a power cable
  - you stage or check how a floodlight built in play joins the grid
---

# Power cable look

Start with `/?start-mod=skelly.deadvox.scenario.power-cable-look#{debug:true}`.

At night the pad runs a plant module and two lamps; a shed a few metres east has a lamp and no source, and a far
shed lies beyond the cable's reach from both; see `starts.content.ts`. The player holds a power cable, and inputs for two
floodlights and a wrench lie on the pad's open floor, with a filler pile at its east end. The rules are in
`docs/electricity.md`, "Wiring", and `docs/electricity.md`, "Cable".

1. Moved consumer: lift the pad's loose lamp, the one farther from the plant, and set it down elsewhere on the pad.
   It stays switched on and lit where it now stands. Set it down on open ground between the buildings: it stays
   switched on but dark, and its hint says it is not wired in. Set it down in the near shed: it joins the shed's
   grid, which has no source, so it reads no power.
2. Cable: hold the cable, aim at the plant module and hold use until its plug is in. Walk to the near shed with the
   cable in hand, aim at its lamp and hold use again. The shed's lamps light, the moved lamp among them.
3. Too short: aim at either plug, hold the interaction key, pull to Unplug and let go, which puts the cable in your
   hand with the other end still in. Walk toward the far shed: the lead pulls out before you reach its lamp.
   Plug both ends in again, at the plant module and the near shed's lamp.
4. Moved end: with the cable laid to the near shed, lift the shed lamp the cable is connected to: the shed goes
   dark. Set it back where it stood: the shed lights again.
5. Save: with the cable laid, save and continue. The shed stays lit and the cable is still laid.
6. Built floodlight: build a floodlight from the crafting tab on the pad's open floor. When the work finishes it
   lights at once, on the pad's grid. Build a second on open ground between the buildings: it stands dark, and its
   hint says it is not wired in. Unplug both ends of the laid cable, then plug it into this floodlight
   and into the pad's plant module: it lights.
7. No free hand: with the cable laid, take a plank into each hand and aim at a plug. Its unplug is greyed with the
   reason, and the cable stays laid. Drop a plank: the unplug is offered again.
