import { restorationStart } from '../../../../tools/content/lib/restoration-start.ts';

// Empty-handed, so the spare and the tools come from the stores as they would in Holdout.
export default { starts: [restorationStart('holdoutrestorationroute', [])] };
