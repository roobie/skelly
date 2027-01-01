// The words the player's actions use: refusals, handling labels and held-item details (`packages/deadvox/DESIGN.md`,
// "Action text is content"). Content authors every line; code only fills named placeholders.

import { check, type InferOutput, nonEmpty, pipe, strictObject, string, transform } from 'valibot';
import { claimed } from './capabilities.ts';
import type { Registry } from './content.ts';

const PLACEHOLDER = /\{(\w+)\}/g;

const placeholdersIn = (text: string): Set<string> =>
  new Set([...text.matchAll(PLACEHOLDER)].map((match) => match[1]!));

/** A line with no placeholder. */
const Line = pipe(
  string(),
  nonEmpty('must not be empty'),
  check((text) => placeholdersIn(text).size === 0, 'must not contain a {placeholder}'),
);

declare const templateNames: unique symbol;
/** A validated template whose placeholders are exactly `N`. */
type Template<N extends string> = string & { readonly [templateNames]: N };

/** A line that must use every named placeholder, and no other. */
const Template = <const N extends string>(...names: readonly N[]) =>
  pipe(
    string(),
    nonEmpty('must not be empty'),
    check(
      (text) => {
        const used = placeholdersIn(text);
        return used.size === names.length && names.every((name) => used.has(name));
      },
      `must use exactly the placeholders ${names.map((name) => `{${name}}`).join(', ')}`,
    ),
    transform((text) => text as Template<N>),
  );

/** Fills a template's placeholders; validation guaranteed each one is named. A number must pass `src/core/numberText.ts` first, so raw floats cannot reach the player. */
export const fillText = <N extends string>(template: Template<N>, values: Readonly<Record<N, string>>): string =>
  template.replace(PLACEHOLDER, (_, name: string) => values[name as N]);

export const ActionTextSchema = strictObject({
  debugBuild: strictObject({
    target: Template('block', 'damage', 'durability', 'stepKey', 'destroyKey', 'igniteKey', 'fire'),
    burning: Template(),
  }),
  /** Refusals many actions share. */
  common: strictObject({ tooFar: Line, busy: Line, gone: Line, notHeld: Line, notCarried: Line }),
  /** The names of the cable and remote jobs. */
  cables: strictObject({ plug: Line, unplug: Line, pair: Line, untie: Line }),
  /** What the death screen names as the cause, for harm the game deals without a weapon of its own. */
  causes: strictObject({
    foodPoisoning: Line,
    grenade: Line,
    bearTrap: Line,
    fence: Line,
    /** An actor that is gone by the time its hit lands, so its type's own cause can't be read. */
    actor: Line,
  }),
  /** Refusals and notices of the play loop: resting, dropping, throwing, quickbar and fuses. */
  climb: strictObject({
    hint: strictObject({ up: Template('jump'), upCrouched: Template('jump'), down: Template('jump') }),
    refused: strictObject({
      tooLaden: Line,
      tooTired: Line,
      noHand: Line,
      tooHigh: Line,
      noRoom: Line,
      noLanding: Line,
    }),
  }),
  play: strictObject({
    restRefused: Template('reason'),
    sleepRefused: Template('reason'),
    continueRefused: Template('reason'),
    dropRefused: Template('reason'),
    throwRefused: Template('reason'),
    throwLostItem: Line,
    waitingForHandling: Line,
    quickbarEmpty: Template('slot'),
    onQuickbar: Template('item', 'slot'),
    notHoldingGun: Line,
    gunNotReady: Line,
    pinPulled: Line,
    pinIn: Line,
    fuseBurning: Line,
    noRoomToStand: Line,
    noRoomToCrouch: Line,
    search: Template('furniture'),
    /** A hash `focus` start names no prop this site shows, so the player starts at the default spawn. */
    focusUnknown: Template('focus'),
  }),
  /** Door handling labels, and the fragments the interaction hint shows for a lock or a locked door. */
  doors: strictObject({
    operate: Template('action', 'door'),
    lock: Template('door'),
    unlock: Template('door'),
    lockHint: Line,
    unlockHint: Line,
    refusedHint: Template('hint', 'reason'),
    pryWith: Template('tool'),
    pryWithAny: Template('tools', 'reason'),
    anyTool: Line,
    toolSeparator: Line,
  }),
  /** The handling label for opening or shutting a vehicle part; `{action}` is the part's own verb. */
  vehicleParts: strictObject({
    operate: Template('action', 'part'),
    /** Why a part will not open or shut: the player, or something else, stands where it would go. */
    inTheWay: strictObject({ player: Line, other: Line }),
    /** Why the player will not get into or out of a seat: the door by it is shut. */
    doorShut: Line,
    /** Why the player will not get into or out of a seat: the door by it is still opening or shutting. */
    doorMoving: Line,
    /** Why the player will not get into or out of a seat: it has no door to pass through. */
    noDoor: Line,
    /** Why the player will not get into a seat: its door is on the other side of the build. */
    wrongSide: Line,
    /** Why the player will not get out of a seat: no standing room can be reached through its door. */
    noRoom: Line,
    /** Why the player will not get into a seat: they already sit in one. */
    seated: Line,
    /** Why the player will not get into a seat: a trap holds them. */
    trapped: Line,
    /** Why the player will not get into a seat: they are part way up or down a ledge. */
    climbing: Line,
    /** Why the player will not get out of a seat, or leave the driver's: the vehicle is moving. */
    stillMoving: Line,
  }),
  /** Interaction hints; `{key}` is drawn as the bound key's cap. */
  hints: strictObject({
    cancel: Template('key'),
    activate: Template('key', 'name'),
    setDown: Template('key', 'name'),
    buildHere: Template('key', 'name'),
    groundItem: Template('key', 'item'),
    /** An item whose hold offers more than wielding, as a placed charge's pin pull does. */
    groundItemActions: Template('key', 'item'),
  }),
  attachments: strictObject({
    gone: Line,
    notExported: Line,
    noSuchSlot: Line,
    slotTaken: Line,
    unsupportedView: Line,
    viewUnavailable: Line,
    slingOnly: Line,
    slotEmpty: Line,
    onShoulder: Line,
    noLongerFits: Line,
    nowhereToPut: Line,
    fit: Template('item'),
    remove: Template('item'),
  }),
  /** Loading rounds into a gun or magazine. */
  loading: strictObject({
    roundsNotCarried: Line,
    noRounds: Line,
    noRoundsOf: Template('round'),
    full: Line,
    wrongRounds: Line,
    noRoomForRound: Line,
    otherHandFull: Line,
    cantReachRound: Line,
    loadRound: Template('count', 'capacity'),
    removeRound: Line,
  }),
  /** Firearm refusals, handling labels and the lines its details show. */
  firearm: strictObject({
    cylinderOpen: Line,
    cylinderClosed: Line,
    boltOpen: Line,
    chamberSpent: Line,
    chamberEmpty: Line,
    noMagazine: Line,
    takesNoMagazine: Line,
    noMagazineFitted: Line,
    noPressCheck: Line,
    unworked: Line,
    coverShut: Line,
    magazineGone: Line,
    noRoomForMagazine: Line,
    changeMagazine: Line,
    insertMagazine: Line,
    removeMagazine: Line,
    rack: Template('gun'),
    charge: Template('gun'),
    pressCheck: Template('gun'),
    shutCover: Template('gun'),
    cylinderDetail: Template('loaded', 'chambers'),
    openCylinderDetail: Template('loaded', 'chambers'),
    chamberDetail: Template('contents'),
    magazineDetail: Template('count', 'capacity'),
    noMagazineDetail: Line,
    boltOpenDetail: Line,
    boltClosedDetail: Line,
    retainedRoundDetail: Template('round'),
    tubeDetail: Template('count', 'capacity'),
    spentCase: Line,
    firedHull: Line,
    emptyChamber: Line,
  }),
  /** The revolver's handling steps but loading, each a label in the handling queue. */
  revolver: strictObject({
    open: Line,
    eject: Line,
    pick: Line,
    close: Line,
    cock: Line,
    pull: Line,
  }),
  magazine: strictObject({ empty: Line, cartridgesDetail: Template('count', 'capacity') }),
  trap: strictObject({ notInHands: Line, noGround: Line, notSet: Line }),
  downedBody: strictObject({
    gone: Line,
    noTool: Template('quality'),
    finishOff: Template('actor'),
    dismember: Template('actor', 'tool'),
  }),
  rest: strictObject({ unusable: Line }),
  unpacking: strictObject({
    cannot: Line,
    needTool: Line,
    notInHands: Line,
    toolGone: Line,
    noCan: Line,
    unpack: Template('item'),
  }),
  /** Using what's in the hands or on the quickbar, lights, and their details. */
  survival: strictObject({
    notInHands: Line,
    itemNotInHands: Template('item'),
    itemGone: Template('item'),
    itemMoved: Template('item'),
    itemOutOfReach: Template('item'),
    lightNotInHands: Line,
    noWound: Template('item'),
    cantUseFromHere: Template('item'),
    nothingLeft: Line,
    rotten: Template('item'),
    needFirestarter: Line,
    outOfFuel: Line,
    burnedOut: Line,
    lightDied: Template('item'),
    freshnessDetail: Template('freshness'),
    fillDetail: Template('percent'),
    lightOnDetail: Template('charge'),
    lightOffDetail: Template('charge'),
    igniterDetail: Line,
    stoveNeedsFirestarter: Line,
    firestarterSpent: Line,
    noFuel: Line,
    alreadyLit: Line,
    notACharge: Line,
    processUnknown: Line,
    processSkill: Line,
    chargeInUse: Line,
    processRuined: Line,
    processNotLit: Line,
  }),
  /** Labels in the held-item action menu whose wording does not depend on the item or wound. */
  itemActions: strictObject({ stripRound: Line, swing: Line, use: Line, openCan: Line, place: Line }),
  /** What a treatment's action label calls a wound's infection, by stage. */
  infection: strictObject({ none: Line, early: Line, advanced: Line, resolved: Line }),
  melee: strictObject({ tooTired: Line }),
  /** Why a cast did not happen, one line per refusal (`src/game/castCommit.ts`, `CastRefusal`). */
  cast: strictObject({
    source: Line,
    unknown: Line,
    unprepared: Line,
    unaffordable: Template('pool'),
    invalid: Line,
    fizzled: Line,
  }),
  /** Labels of long actions in the handling readout. */
  longActions: strictObject({
    reading: Template('item'),
    readingUnnamed: Line,
    forcingPadlock: Line,
    cutting: Line,
    treating: Template('item'),
    treatingUnnamed: Line,
  }),
  treatment: strictObject({ gone: Line, doesNotApply: Line }),
  objective: strictObject({ survivorDied: Line, notObjective: Line, blocked: Line, nothingToRead: Line }),
});

export type ActionText = InferOutput<typeof ActionTextSchema>;

/** The core UI entry's action text; content validation requires that entry. */
export const actionText = (registry: Pick<Registry, 'ui'>): ActionText => {
  const ui = claimed(registry.ui, 'interface');
  if (!ui) {
    throw new Error('Missing core UI tuning');
  }
  return ui.actionText;
};
