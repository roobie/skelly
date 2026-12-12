---
read_if:
  - you're checking how a moved powered piece joins the grid it is set down in
  - you review laying, connecting or taking up a power cable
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
2. Cable: open the inventory beside the plant module and pay the cable out from it. Walk to the near shed, open the
   inventory beside its lamp and connect the cable. The shed's lamps light, the moved lamp among them. The plant's
   entry reads the cable to the shed lamp, and the shed lamp's the cable to the plant.
3. Too short: take the cable up at either end; it comes back in pocket or hand as the same cable. Pay it out at the
   shed and connect at the far shed's lamp: it is refused as not reaching, and the cable stays paid out.
4. Moved end: with the cable laid to the near shed, lift the shed lamp the cable is connected to: the shed goes
   dark. Set it back where it stood: the shed lights again.
5. Save: with the cable laid, save and continue. The shed stays lit and the cable is still laid.
6. Built floodlight: build a floodlight from the crafting tab on the pad's open floor. When the work finishes it
   lights at once, on the pad's grid. Build a second on open ground between the buildings: it stands dark, and its
   hint says it is not wired in. Pay the cable out from it and connect at the pad's plant module: it lights. Its
   entry on the inventory screen reads the cable to the plant module.
7. No room: with the cable laid, pick up the filler pile at the pad's east end: a plank into each hand and the
   sheet of metal into the hoodie's front pocket, the only pocket the cable fits. At either end, the cable's take-up
   shows that there is no room on you before you click it, and the cable stays laid. Drop a plank: the take-up is
   offered again.
