---
read_if:
  - you're checking each powered device of the home powered and unpowered by eye, ear and play
  - you're checking what the player sees when the supply cannot carry everything
  - you're changing the powered home look's yard or its supply
---

# Powered home look

Start with `/?start-mod=skelly.deadvox.scenario.powered-home-look#{debug:true,save:true}`; no debug key is needed. You
stand at noon in a yard, facing north and a row of devices. From the left: two floodlights, the fence's energiser, the
saw bench, the furnace, the fridge, the siren and the laser turret. The fence runs along the north side, behind the row.
The plant module that feeds them all stands behind you: turn round to read its LOAD gauge. It burns no fuel, and it is
too small to run everything at once. The fridge starts on, the two machines stand idle and the rest are off.

Tap **F** on a device to switch it, and again to switch it back. The fridge is switched on its inventory surface: stand
beside it, open the inventory and press **S** to search it. A machine draws only while it makes something.

The group far out to the north is what the fence and the turret act on. The siren is what calls it, so keep the siren
for last. The group takes no notice of your ordinary movement, but other noises and a carried light still draw it.

1. Switch each floodlight on and off. Aim at one that is off and one that is on, and look at the gauge.
2. Switch the fence's energiser on. Aim at a panel close up: it reads live. Switch it off: it reads dead.
3. Search the fridge and hover the status line above its switch. Switch it off, read it again, switch it on.
4. Switch the turret on. Its lens is on the side that faces the fence, so walk round to see it glow. Switch it off: the
   lens goes dark.
5. Now switch on both floodlights, the energiser and the turret, with the fridge on. The gauge goes past full and the
   turret is shed: aim at it and read its hint. Switch a floodlight off and it comes back by itself.
6. Switch that floodlight on again. With both floodlights, the energiser, the fridge and the turret on, saw a batch:
   stand beside the saw bench by its sticks, so that a refusal is about power and not reach. In the inventory's Crafting
   tab type `saw` in Find and pick Wooden plank: it is refused. Switch off the turret, the fridge and one floodlight and
   craft it: the bench runs. Put the plank down (**Tab**, click it, **D**).
7. Make nails. Switch off everything but the fridge or the energiser, stand beside the furnace by its scrap, type
   `furnace` in Find and craft Nails: it runs. With more than that on it is refused. The one batch takes all the scrap,
   so to try the other of the two, pause it with **X** straight away, swap which one is on, face the furnace and press
   **Enter** to go on.
8. Now the group. Leave the turret off and the floodlights off, switch the energiser on, then the siren. Watch the group
   reach the live fence and strike it. Once it has, switch the turret on and watch it fire at them. Tap the siren again
   to silence it.

A floodlight can't be judged by day, so judge the floodlights a second time, on their own, in the same yard in the early
evening, getting dark as you play:
`/?start-mod=skelly.deadvox.scenario.powered-home-dusk-look#{debug:true,save:true}`. Switch one floodlight on and compare
the two. A lit floodlight draws the group once it is dark.

To save and continue, switch to another browser tab for a moment (hiding the page saves), come back, reload and choose
Continue.

Judge: whether each device reads as on or off at a glance, what tells you the supply is overloaded, and whether the
choice it forces is clear.

See `docs/electricity.md` for the rules.
