import { type InferOutput, strictObject } from 'valibot';
import { Id } from './primitives.ts';

/** The sounds for blows that resist and those that damage; both must alert hearing, since every blow is heard. */
export const BlowSoundsSchema = strictObject({ noDamage: Id, damage: Id });
export type BlowSounds = InferOutput<typeof BlowSoundsSchema>;
