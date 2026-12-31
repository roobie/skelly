import { roadLayout } from '../skelly.deadvox.scenario.engine-noise-look/site.ts';

export default {
  layouts: [
    roadLayout('engineNoiseTruckLook', 'engine_noise_truck_look', {
      blueprint: 'military_cargo_truck',
      tank: 'fuel_tank',
      liquid: 'diesel',
      litres: 100,
    }),
  ],
};
