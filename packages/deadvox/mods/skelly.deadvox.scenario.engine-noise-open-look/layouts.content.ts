import { roadLayout } from '../skelly.deadvox.scenario.engine-noise-look/site.ts';

export default {
  layouts: [
    roadLayout('engineNoiseOpenLook', 'engine_noise_open_look', {
      blueprint: 'saloon',
      tank: 'fuel_tank',
      liquid: 'gasoline',
      litres: 20,
      removed: ['exhaust_tailpipe', 'muffler'],
    }),
  ],
};
