import type { ContentSource } from '@skelly/engine/content';
import { baseContentSources } from '../baseContentFiles.ts';
import { vehicleContent } from './vehicleContent.ts';

/** The base content a parked vehicle needs and no more. */
export const parkedVehicleSources = (): ContentSource[] => vehicleContent(baseContentSources());
