import { roadLayout } from './site.ts';

export default {
  layouts: [
    roadLayout('engineNoiseLook', 'engine_noise_look', {
      blueprint: 'saloon',
      tank: 'fuel_tank',
      liquid: 'gasoline',
      litres: 20,
    }),
  ],
};
