---
read_if:
  - you're checking each powered device of the home powered and unpowered by eye, ear and play
  - you're checking what the player sees when the supply cannot carry everything
  - you're changing the powered home look's yard or its supply
---

# Powered home look

Start with `/?start-mod=skelly.deadvox.scenario.powered-home-look#{debug:true,save:true}`; no debug key is needed. You
stand at noon in a yard, facing north and a row of devices. From the left: two floodlights, the siren, the fence's
energiser, the saw bench, the furnace, the fridge and the laser turret. The fence runs along the north side, behind the
row. The plant module that feeds them all stands behind you: turn round to read its LOAD gauge. It burns no fuel, and it
is too small to run everything at once. The fridge starts on, the two machines stand idle and the rest are off.

A floodlight can't be judged by day. The same yard in the early evening, getting dark as you play, is
`/?start-mod=skelly.deadvox.scenario.powered-home-dusk-look#{debug:true,save:true}`. There, switch one floodlight on and
compare the two. A lit floodlight draws the group once it is dark.

Tap **F** on a device to switch it, and again to switch it back. The fridge is switched on its inventory surface: open
the inventory beside it. A machine draws only while it makes something.

The group far out to the north is what the fence and the turret act on. The siren is what calls it, so keep the siren
for last. The group neither sees nor hears you.

1. Switch each floodlight on and off. Aim at one that is off and one that is on, and look at the gauge.
2. Switch the fence's energiser on. Aim at a panel close up: it reads live. Switch it off: it reads dead.
3. Open the fridge and read the status line above its switch. Switch it off, read it again, switch it on.
4. Switch the turret on. Its lens is on the side that faces the fence, so walk round to see it glow. Switch it off: the
   lens goes dark.
5. Now switch on both floodlights, the energiser and the turret, with the fridge on. The gauge goes past full and the
   turret is shed: aim at it and read its hint. Switch a floodlight off and it comes back by itself.
6. With both floodlights, the energiser, the fridge and the turret on, saw a batch: in the inventory's Crafting tab type
   `saw` in Find, pick Wooden plank and craft it. It is refused. Switch off the turret, the fridge and one floodlight and
   craft it again: the bench runs. Put the plank down (**Tab**, click it, **D**).
7. Make nails: type `furnace` in Find and craft Nails. It runs only with everything off but the fridge or the energiser.
8. Now the group. Leave the turret off, switch the energiser on, then the siren. Watch the group reach the live fence and
   strike it. Switch the turret on, with a floodlight off if the supply sheds it, and watch it fire. Tap the siren again
   to silence it.

To save and continue, switch to another browser tab for a moment (hiding the page saves), come back, reload and choose
Continue.

Judge: whether each device reads as on or off at a glance, what tells you the supply is overloaded, and whether the
choice it forces is clear.

See `docs/electricity.md` for the rules.
