// A 4×4 stripped on a workshop floor: its wheels, tow hitch and front and rear body panels are off. With no wheels
// nobody drives it off as found, so it needs no state.
local stripped = import 'packages/mods/skelly.ground-vehicles/stripped.libsonnet';
{
  vehicle: {
    blueprint: 'classic_4x4',
    facing: 'e',
    removed: stripped('classic_4x4', [
      'bonnet',
      'front_wing_near',
      'front_wing_far',
      'headlamp_near',
      'headlamp_far',
      'front_bumper',
      'rear_bumper',
      'front_door_near',
      'front_door_far',
      'tailgate_upper',
      'tailgate_lower',
      'spare_wheel',
      'front_wheel_near',
      'front_wheel_far',
      'rear_wheel_near',
      'rear_wheel_far',
      'tow_hitch',
    ]),
  },
}
