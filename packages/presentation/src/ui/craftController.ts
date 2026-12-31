// One screen owner retains browsing and review choices; the planner owns feasibility.
import type { ReplayActionPayload } from '@skelly/engine/input';
import {
  type AlternativeRef,
  type CraftPreference,
  type CraftSources,
  claimed,
  hasRepairTarget,
  planCraft,
} from '@skelly/engine/inventory';
import type { Session } from '@skelly/engine/session';
import { type ActionRefusal, fillText, refusalText } from '@skelly/engine/text';
import type { WorldDestination } from '@skelly/engine/world';
import { Group, type Matrix4, type Object3D, Vector3 } from 'three';
import { type ItemPictures, type ReferencePose, surfaceRect, viewCamera } from '../render/itemPictures.ts';
import type { Depiction } from '../render/powerInstruments.ts';
import { siteMarks, socketBoxes } from '../render/slotSockets.ts';
import { cataloguePage, categoryPath, craftCatalogue, initialCraftCatalogue } from './craftCatalogue.ts';
import { type CraftCatalogueView, type CraftPanelActions, type CraftPartsView, renderCrafting } from './crafting.ts';
import { type CraftRow, craftingText, craftRows, pieceWorkRow, takeApartRow } from './craftReadout.ts';
import type { FindActions } from './findField.ts';
import { type FloorPlanView, floorPlanDraft, type PlanCell } from './floorPlan.ts';
import type { WorldOperation } from './inventoryTabs.ts';
import { type WorkSite, type WorkSiteProducer, type WorkTarget, workTargetKey } from './workSite.ts';

const RADIANS_PER_DEGREE = Math.PI / 180;
/** A piece's front in its own frame (`packages/engine/src/core/orientation.ts`, `Tip`). */
const OWN_FRONT = new Vector3(0, 0, -1);

/** The view yaw that looks straight at the target's front, as `frame` stands it in its depiction's frame. */
const frontYaw = (frame: Matrix4): number => {
  const front = OWN_FRONT.clone().transformDirection(frame);
  return Math.atan2(front.x, front.z);
};

/** Draws the pinned target with the item pictures' renderer and reference lighting. */
interface TargetView {
  pictures: Pick<ItemPictures, 'view' | 'siteMarkMaterials'>;
  /** A depiction per draw, disposed once drawn. */
  depiction: (target: WorkTarget) => Depiction;
  /** Changes when a depiction of the target would look different, beyond what the screen itself knows of it. */
  version?: (target: WorkTarget) => unknown;
  /** The yaw the view opens at in place of the target's front, such as the side the player stands at. */
  openingYaw?: (target: WorkTarget) => number | undefined;
  /**
   * Where the target's own frame, in which its sites' anchors stand, lies in the frame its depiction stands in. The
   * view opens on the front that frame turns.
   */
  frame: (target: WorkTarget) => Matrix4;
}

/** What the panel's drawing and its catalogue answer to, besides its own choices and the reach snapshot. */
interface Readings {
  knowledge: string;
  skills: string;
  stations: string;
}

/** The pinned target and what is done to it, with the site the review was asked to open at. */
interface WorldWork {
  target: WorkTarget;
  operation: WorldOperation;
  site?: string | undefined;
}

export const mountCraftPanel = (
  panel: HTMLElement,
  session: Pick<Session, 'inventory' | 'character' | 'reach'> & {
    sim: Pick<Session['sim'], 'time'>;
    crafting: Pick<
      Session['crafting'],
      | 'startReason'
      | 'previewEntityRepair'
      | 'previewPlacement'
      | 'previewTakeApartEntity'
      | 'previewPieceWork'
      | 'previewCellRepair'
      | 'previewTakeApartCell'
    >;
  },
  controls: {
    notice: (text: string) => void;
    dispatch: (payload: ReplayActionPayload) => ActionRefusal | undefined;
    sites: WorkSiteProducer;
    /** Opens the ordinary details of a site's part, from the site that shows it. */
    details: (itemUid: number, site: string) => void;
    /** Absent in render-free play. */
    targetView?: TargetView | undefined;
    /** Enters spot picking for a placement recipe; the screen closes while the crosshair picks. */
    pickSpot: (recipeId: string) => void;
  },
) => {
  const preferences: Record<string, CraftPreference> = {};
  const sources: Record<string, CraftSources> = {};
  const state = initialCraftCatalogue();
  const { registry } = session.inventory;
  const text = craftingText(registry);
  const tuning = claimed(registry.ui, 'interface')!.crafting;
  const { itemViewer: viewTuning, siteMark } = claimed(registry.graphics, 'graphics')!;
  let world: WorldWork | undefined;
  let cellWorld: import('./cellWork.ts').CellWorldWork | undefined;
  /** The pinned piece, for the reviews of a whole piece, which no other model has. */
  const piece = () => {
    const { target } = world!;
    if (target.kind !== 'piece') {
      throw new Error('This review takes a piece');
    }
    return target.piece;
  };
  const targetName = () => {
    if (cellWorld) {
      return registry.blocks[registry.blockIds.get(cellWorld.block)!]!.name;
    }
    if (!world) {
      return text.heading;
    }
    return servicesParts(world) ? controls.sites.name(world.target) : session.inventory.entities.defOf(piece()).name;
  };
  /** Whether the group of sites without work is open: when it holds the site the review picked, or as the player left it. */
  let othersOpen = false;
  /** Turn steps applied to the pinned target's view; a new target starts at the opening pose. */
  let turns = 0;
  /** The yaw the pinned target's view opened at, kept while it is pinned. */
  let openingYaw: number | undefined;
  let openGroup: number | undefined;
  /** The site the parts review shows; a first open sets it, then only the player's pick moves it. */
  let shownSlot: string | undefined;
  /**
   * The shown slot's service the player picked, as last drawn; until a pick the commitment strip commits the slot's
   * first. A picked spare that leaves reach stays picked and refused, so Start never silently commits another spare.
   */
  let pickedService: CraftRow | undefined;
  /** The parts review the panel last drew, so a pick remembers the service the player chose. */
  let shownParts: CraftPartsView | undefined;
  /** The rectangle drawn on the shown floor plan, which leaving the review or changing its model discards. */
  const plans = floorPlanDraft();
  let open = false;
  let revision = 0;
  let drawn = '';
  /**
   * What the parts review and a vehicle's picture were last made from. A step changes reach without usually changing
   * either, and then neither is made again.
   */
  let renderedParts = '';
  let pictured = '';
  /** The spot a placement recipe's picking pinned, judged live until its Start commits; one build, one pin. */
  let placement: { recipeId: string; destination: WorldDestination; spot?: string } | undefined;
  /** A take-apart or Continue review just opened: its commitment is the one choice left, so focus lands on it. */
  let focusStart = false;
  let lastReach: ReturnType<Session['reach']> | undefined;
  let catalogueKey = '';
  let catalogue: CraftCatalogueView | undefined;
  /** The command behind each drawn row the engine projected, so Start sends what the player reviewed. */
  let requests = new Map<string, ReplayActionPayload>();
  /** The command behind a world review's Start; a parts service without a projected request sends nothing. */
  const worldStart = (work: WorldWork, id: string): ReplayActionPayload | undefined => {
    const request = requests.get(id);
    if (request || servicesParts(work)) {
      return request;
    }
    const { target, operation } = work;
    if (operation === 'take_apart') {
      return { kind: 'craft.take-apart-entity', entityUid: target.id };
    }
    return {
      kind: 'craft.repair-entity',
      recipeId: id,
      entityUid: target.id,
      preference: preferences[id] ?? {},
      ...(sources[id] ? { sources: sources[id] } : {}),
    };
  };
  const dispatch = (payload: ReplayActionPayload | undefined): ActionRefusal | undefined => {
    if (!payload) {
      return undefined;
    }
    const reason = controls.dispatch(payload);
    if (reason) {
      controls.notice(refusalText(reason));
    }
    return reason;
  };
  /** A placement recipe's Start: with a pin it commits `craft.place`, without one a spot-first recipe picks its spot. */
  const placementStart = (id: string): void => {
    if (placement?.recipeId === id) {
      const reason = dispatch({
        kind: 'craft.place',
        recipeId: id,
        destination: placement.destination,
        ...(preferences[id] ? { preference: preferences[id] } : {}),
        ...(sources[id] ? { sources: sources[id] } : {}),
      });
      // A finished build is one and done: the player reopens the recipe each time, so its pin leaves with it.
      if (reason === undefined) {
        placement = undefined;
      }
      return;
    }
    // Without a pin no placement recipe starts from the list: spot-first picks its spot first, and the review-first
    // Start stays refused until a pin exists.
    if (registry.recipes.get(id)?.placementReviewOrder === 'spot-first') {
      controls.pickSpot(id);
    }
  };
  const startPayload = (id: string): ReplayActionPayload | undefined => {
    if (cellWorld?.operation === 'take_apart') {
      return {
        kind: 'craft.take-apart-cell',
        cell: cellWorld.cell,
        expected: { block: cellWorld.block, epoch: cellWorld.epoch },
      };
    }
    if (cellWorld) {
      return {
        kind: 'craft.repair-cell',
        recipeId: id,
        cell: cellWorld.cell,
        expected: { epoch: cellWorld.epoch },
        preference: preferences[id] ?? {},
        ...(sources[id] ? { sources: sources[id] } : {}),
      };
    }
    if (world) {
      return worldStart(world, id);
    }
    return {
      kind: 'craft.start',
      recipeId: id,
      ...(preferences[id] ? { preference: preferences[id] } : {}),
      ...(sources[id] ? { sources: sources[id] } : {}),
    };
  };
  const actions: CraftPanelActions = {
    start: (id) => {
      if (!(world || cellWorld) && registry.recipes.get(id)?.placementReviewOrder !== undefined) {
        placementStart(id);
        return;
      }
      dispatch(startPayload(id));
    },
    pickSpot: (id) => {
      if (registry.recipes.get(id)?.placementReviewOrder !== undefined) {
        controls.pickSpot(id);
      }
    },
    prefer: (id, group, item) => {
      const next = { ...preferences[id] };
      if (item) {
        next[group] = JSON.parse(item) as AlternativeRef;
      } else {
        Reflect.deleteProperty(next, group);
      }
      preferences[id] = next;
      revision += 1;
      refresh();
    },
    source: (id, group, uid) => {
      const next = { ...sources[id] };
      if (uid === undefined) {
        if (next[group] === undefined) {
          next[group] = [];
        } else {
          Reflect.deleteProperty(next, group);
        }
      } else {
        const selected = next[group] ?? [];
        next[group] = selected.includes(uid) ? selected.filter((value) => value !== uid) : [...selected, uid];
      }
      sources[id] = next;
      revision += 1;
      refresh();
    },
    browse: (change) => {
      if (change.selected !== undefined && change.selected !== state.selected) {
        openGroup = undefined;
      }
      Object.assign(state, change);
      refresh();
    },
    openGroup: (group) => {
      openGroup = group;
      revision += 1;
      refresh();
    },
    closeGroup: () => {
      const group = openGroup;
      openGroup = undefined;
      revision += 1;
      refresh();
      panel.querySelector<HTMLElement>(`[data-craft-group="${group}"]`)?.focus();
    },
    turn: (step) => {
      turns += step;
      drawTarget();
    },
    selectSlot: (slot) => {
      if (slot !== shownSlot) {
        shownSlot = slot;
        pickedService = undefined;
      }
      revision += 1;
      refresh();
    },
    select: (id) => {
      pickedService = shownParts?.slot.services.find(({ row }) => row.id === id)?.row;
      revision += 1;
      refresh();
    },
    toggleOthers: () => {
      othersOpen = !othersOpen;
      revision += 1;
      refresh();
    },
    details: (itemUid) => controls.details(itemUid, shownSlot!),
    plan: {
      press: (cell, drag) => planned((plan) => plans.press(plan, cell, drag)),
      drag: (cell: PlanCell) => planned((plan) => plans.drag(plan, cell)),
      release: () => planned(() => plans.release()),
      cancel: () => planned(() => plans.cancel()),
      activate: (cell) => planned((plan) => plans.activate(plan, cell)),
      move: (cell) => planned((plan) => plans.move(plan, cell)),
    },
  };
  /** Changes the shown plan's rectangle and redraws. */
  const planned = <T>(change: (plan: FloorPlanView['source']) => T): T => {
    const result = change(shownParts!.plan!.source);
    revision += 1;
    refresh();
    return result;
  };
  /** Whether the pinned target's take apart offers its parts as options of one review. */
  const servicesParts = (work: WorldWork | undefined) =>
    (work?.operation === 'take_apart' || work?.operation === 'work_on') && controls.sites.serves(work.target);
  /**
   * What a vehicle's picture is made from; empty for a piece, whose look hangs on more than this names, so it is drawn
   * with every redraw.
   */
  const pictureKey = (
    target: WorkTarget,
    drawnAs: { pose: ReferencePose; frame: Matrix4; size: readonly number[]; sites: readonly WorkSite[] },
  ): string =>
    target.kind === 'vehicle'
      ? JSON.stringify([
          workTargetKey(target),
          controls.targetView!.version?.(target),
          controls.sites.drawState(target),
          session.inventory.version,
          drawnAs.pose,
          drawnAs.frame.elements,
          drawnAs.size,
          drawnAs.sites.map(({ id, anchor }) => [id, anchor]),
        ])
      : '';
  const drawTarget = (): void => {
    const canvas = panel.querySelector<HTMLCanvasElement>('.craft-target-canvas');
    if (!(world && controls.targetView && canvas)) {
      return;
    }
    const scale = globalThis.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(canvas.clientWidth * scale));
    const height = Math.max(1, Math.round(canvas.clientHeight * scale));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const frame = controls.targetView.frame(world.target);
    openingYaw ??= controls.targetView.openingYaw?.(world.target) ?? frontYaw(frame);
    const pose = {
      yaw: openingYaw + (viewTuning.startYawDegrees + turns * viewTuning.turnStepDegrees) * RADIANS_PER_DEGREE,
      pitch: viewTuning.startPitchDegrees * RADIANS_PER_DEGREE,
      framing: viewTuning.framing,
    };
    // A site without work has no pick on the model, so no mark either.
    const sites = shownParts?.workable ?? [];
    const picture = pictureKey(world.target, { pose, frame, size: [width, height], sites });
    if (picture !== '' && picture === pictured) {
      return;
    }
    const depiction = controls.targetView.depiction(world.target);
    const marks = siteMarks(sites, frame, siteMark, controls.targetView.pictures.siteMarkMaterials);
    const model = new Group().add(depiction.model, marks.model);
    const image = controls.targetView.pictures.view(model, pose, width, height);
    const context = canvas.getContext('2d');
    if (image && context) {
      context.clearRect(0, 0, width, height);
      context.drawImage(image, 0, 0, width, height);
      pictured = picture;
    }
    placeSockets(sites, frame, { model, pose, canvas });
    depiction.dispose();
    marks.dispose();
  };
  /** Centres each anchored site's socket pick on its pick box, as the view just drawn shows it. */
  const placeSockets = (
    sites: readonly WorkSite[],
    frame: Matrix4,
    { model, pose, canvas }: { model: Object3D; pose: ReferencePose; canvas: HTMLCanvasElement },
  ): void => {
    const picks = panel.querySelectorAll<HTMLElement>('[data-craft-socket]');
    if (picks.length === 0) {
      return;
    }
    const camera = viewCamera(model, pose, canvas.width, canvas.height);
    const boxes = socketBoxes(sites, frame);
    for (const pick of picks) {
      const { corners } = boxes.find(({ site }) => site === pick.dataset.craftSocket)!;
      const rect = surfaceRect(camera, corners, canvas.clientWidth, canvas.clientHeight);
      pick.style.left = `${rect.left + rect.width / 2}px`;
      pick.style.top = `${rect.top + rect.height / 2}px`;
      pick.style.width = `${rect.width}px`;
      pick.style.height = `${rect.height}px`;
    }
  };
  /** Which stations in reach can be used, and why not: power comes and goes without the reach snapshot changing. */
  const stationStates = (reach: ReturnType<Session['reach']>): string =>
    JSON.stringify(
      reach.workstations.map(({ entity }) => [entity.uid, session.inventory.machineRefusal(entity)?.key ?? null]),
    );
  const updateCatalogue = (reach: ReturnType<Session['reach']>, { knowledge, skills, stations }: Readings): void => {
    const filterKey = JSON.stringify([state, knowledge, skills, stations]);
    if (filterKey !== catalogueKey || reach !== lastReach) {
      const result = craftCatalogue(registry, session.character.knownRecipes, state, {
        makeable: (recipe) => 'plan' in planCraft(recipe, reach, session.character),
        hasTarget: (recipe) => hasRepairTarget(registry, reach, recipe),
      });
      if (state.selected === undefined || !session.character.knownRecipes.has(state.selected)) {
        state.selected = result.results[0]?.id;
      }
      const results = cataloguePage(result.results, state.page, tuning.pageSize);
      state.page = results.page;
      catalogue = {
        state,
        results,
        categories: cataloguePage(result.categories, state.categoryPage, tuning.facetPageSize),
        tags: cataloguePage(result.tags, state.tagPage, tuning.facetPageSize),
        categoryName: state.category
          ? categoryPath(registry, state.category)
              .map((id) => registry.recipeCategories.get(id)!.label)
              .join(' / ')
          : text.all,
        activeTags: state.tags.map((id) => ({ id, name: registry.recipeTags.get(id)!.label })),
      };
      catalogueKey = JSON.stringify([state, knowledge, skills, stations]);
    }
  };
  /** The pinned operation as the heading names it; a continued job is the repair or take apart that began it. */
  const headingOperation = ({ target, operation }: WorldWork) => {
    if (operation === 'continue') {
      return target.work?.work?.kind === 'craft' ? text.repairName : text.takeApartName;
    }
    return operation === 'repair' ? text.repairName : text.takeApartName;
  };
  const reviewHeading = () => {
    if (cellWorld) {
      return fillText(cellWorld.operation === 'repair' ? text.repairName : text.takeApartName, { item: targetName() });
    }
    return fillText(headingOperation(world!), { item: targetName() });
  };
  const rowContext = () => {
    if (cellWorld) {
      return { cellRepair: { target: cellWorld, crafting: session.crafting } };
    }
    return world
      ? { entityRepair: { target: piece(), crafting: session.crafting } }
      : { recipeIds: state.selected ? [state.selected] : [], allKnown: state.allKnown };
  };
  const reviewOptions = () => ({
    text,
    ...(world || cellWorld
      ? {
          world: {
            heading: reviewHeading(),
            depicted: world !== undefined && controls.targetView !== undefined,
            turnable: world !== undefined,
          },
        }
      : { catalogue: catalogue! }),
    ...(openGroup === undefined ? {} : { openGroup }),
  });
  const rows = (reach: ReturnType<Session['reach']>): CraftRow[] => {
    requests = new Map();
    if (cellWorld?.operation === 'take_apart') {
      return [takeApartRow(registry, cellWorld, session.crafting)];
    }
    if (world?.operation === 'continue') {
      const owned = pieceWorkRow(registry, piece().uid, session.crafting);
      if (!owned) {
        return [];
      }
      requests.set(owned.row.id, { kind: 'inventory.work', itemUid: owned.workUid, operation: 'continue' });
      return [owned.row];
    }
    if (world?.operation === 'take_apart') {
      return [takeApartRow(registry, piece(), session.crafting)];
    }
    return craftRows({
      registry,
      character: session.character,
      reach,
      preferences,
      sources,
      startReason: session.crafting.startReason(),
      ...(!(world || cellWorld) && placement && placement.recipeId === state.selected
        ? { placementPreview: { ...placement, crafting: session.crafting } }
        : {}),
      ...rowContext(),
    });
  };
  /**
   * The service the shown slot commits: the pick, refreshed from its live service; a picked spare gone while the slot
   * still takes a fit, kept as last drawn but refused and no longer saying where it lay; otherwise the slot's first
   * service, as a finished service leaves nothing picked.
   */
  const shownService = (slot: WorkSite): { row: CraftRow | undefined; gone?: true } => {
    const picked = pickedService;
    const live = picked && slot.services.find(({ row }) => row.id === picked.id)?.row;
    if (live) {
      pickedService = live;
      return { row: live };
    }
    if (picked?.kind === 'fit_part' && slot.services.some(({ row }) => row.kind === 'fit_part')) {
      const { where: _gone, ...lastDrawn } = picked;
      return { row: { ...lastDrawn, reason: text.pickedSpareGone }, gone: true };
    }
    pickedService = undefined;
    return { row: slot.services[0]?.row };
  };
  /**
   * The shown slot with its chosen service as the floor plan leaves it, where it has one: judged once a rectangle is
   * drawn that something can stand on, and refused with no command before, while dragging among them.
   */
  const markedOut = (
    slot: WorkSite,
    row: CraftRow | undefined,
  ): { slot: WorkSite; row: CraftRow | undefined; plan?: FloorPlanView } => {
    const chosen = slot.services.find((service) => service.row.id === row?.id);
    const source = chosen?.plan?.();
    if (!source) {
      return { slot, row };
    }
    const plan = plans.view(source);
    if (!plan.outline) {
      return { slot, row, plan };
    }
    const standing = plan.drawn ? plan.outline.placement : undefined;
    const judged = standing
      ? source.judge(standing)
      : { row: { ...chosen!.row, reason: source.text.planNoArea }, start: undefined };
    if (judged.start) {
      requests.set(judged.row.id, judged.start);
    } else {
      requests.delete(judged.row.id);
    }
    return {
      slot: { ...slot, services: slot.services.map((service) => (service === chosen ? judged : service)) },
      row: judged.row,
      plan,
    };
  };
  /**
   * A pinned model's review by its sites, those with work ahead of the rest, with the command each service's Start
   * sends. A first open, or a shown site that is gone, shows the asked-for site, else the first needing attention, a
   * faulted or an empty one, else the first; the group of sites without work opens if it holds that site. A gone pick
   * joins its site's services with no command, so it reads refused where the player left it.
   */
  const partsView = ({ target, site }: WorldWork): CraftPartsView => {
    const sites = controls.sites.sites(target);
    // `kept` first: reading a site's services may judge them.
    const withWork = (entry: WorkSite) => entry.kept === true || entry.services.length > 0;
    const workable = sites.filter(withWork);
    const others = sites.filter((entry) => !withWork(entry));
    const slots = [...workable, ...others];
    if (!slots.some(({ id }) => id === shownSlot)) {
      const firstOpen = shownSlot === undefined;
      shownSlot = (
        slots.find(({ id }) => id === site) ??
        slots.find((entry) => entry.fault !== undefined || entry.part === undefined) ??
        slots[0]!
      ).id;
      pickedService = undefined;
      // With nothing to work on, the other parts are all there is to see.
      othersOpen =
        (othersOpen && !firstOpen) || (firstOpen && workable.length === 0) || others.some(({ id }) => id === shownSlot);
    }
    const listed = slots.find(({ id }) => id === shownSlot)!;
    requests = new Map(
      listed.services.flatMap(({ row, start }): [string, ReplayActionPayload][] => (start ? [[row.id, start]] : [])),
    );
    const service = shownService(listed);
    const {
      slot,
      row: shownRow,
      plan,
    } = markedOut(
      service.gone ? { ...listed, services: [...listed.services, { row: service.row!, start: undefined }] } : listed,
      service.row,
    );
    const withShown = (entry: WorkSite) => (entry === listed ? slot : entry);
    return {
      status: controls.sites.status?.(target) ?? [],
      workable: workable.map(withShown),
      others: others.map(withShown),
      othersOpen,
      slot,
      service: shownRow,
      plan,
    };
  };
  /** The drawn surface, since the picture's backing size and the socket picks' pixel positions follow it. */
  const surface = () => {
    const canvas = panel.querySelector<HTMLCanvasElement>('.craft-target-canvas');
    return canvas && [canvas.clientWidth, canvas.clientHeight, globalThis.devicePixelRatio];
  };
  const drawKey = ({ knowledge, skills, stations }: Readings) =>
    JSON.stringify([
      state,
      knowledge,
      skills,
      stations,
      revision,
      world && workTargetKey(world.target),
      world && controls.targetView?.version?.(world.target),
      cellWorld,
      cellWorld &&
        (cellWorld.operation === 'repair'
          ? session.inventory.cellRepair?.state(cellWorld.cell)
          : session.crafting.previewTakeApartCell(cellWorld.cell)),
      world?.operation,
      world?.target.work?.work?.elapsed,
      session.crafting.startReason(),
      placement?.recipeId,
      placement?.destination,
      world && controls.sites.drawState(world.target),
      surface(),
    ]);
  /** Everything the parts review's template reads of a view; a site without work is read for no mark. */
  const partsKey = (view: CraftPartsView, heading: string) => {
    const { status, workable, others, slot, service, plan } = view;
    const listed = ({ id, name, part, fault, blocked, holds }: WorkSite) => [id, name, part, fault, blocked, holds];
    return JSON.stringify([
      heading,
      status,
      // A site with work has a pick on the model only while it has a place there.
      workable.map((site) => [...listed(site), site.anchor !== undefined]),
      others.map(listed),
      view.othersOpen,
      listed(slot),
      slot.services.map(({ row }) => row),
      service,
      plan && [plan.source.key, plan.source.squares, plan.outline, plan.cursor],
    ]);
  };
  const render = (reach: ReturnType<Session['reach']>, key: string): void => {
    const options = reviewOptions();
    if (key !== '' && key === renderedParts) {
      return;
    }
    renderedParts = key;
    renderCrafting(panel, shownParts ? [] : rows(reach), actions, {
      ...options,
      ...(shownParts ? { parts: shownParts } : {}),
    });
  };
  /** Known recipes and stations in reach say nothing on a review of parts. */
  const readingsAt = (reach: ReturnType<Session['reach']>): Readings => {
    const parts = servicesParts(world);
    return {
      knowledge: parts ? '' : [...session.character.knownRecipes].join('\0'),
      skills: JSON.stringify(session.character.skills),
      stations: parts ? '' : stationStates(reach),
    };
  };
  /** The pinned target's review by its sites, where it has one; a drag held on a plan it no longer shows ends. */
  const judgedParts = (): CraftPartsView | undefined => {
    const view = world && servicesParts(world) ? partsView(world) : undefined;
    if (!view?.plan) {
      plans.cancel();
    }
    return view;
  };
  const refresh = (): void => {
    if (!open) {
      return;
    }
    const reach = session.reach();
    const readings = readingsAt(reach);
    // A review of parts is judged on every update, ahead of asking whether anything changed: a body walks up to a car
    // or off it with nothing else to tell of it, and no verdict shown may be older than the update that shows it.
    shownParts = judgedParts();
    const partsShown = () => (shownParts ? partsKey(shownParts, reviewHeading()) : '');
    if (reach === lastReach && drawKey(readings) === drawn && partsShown() === renderedParts) {
      return;
    }
    if (!(world || cellWorld)) {
      updateCatalogue(reach, readings);
    }
    panel.setAttribute('aria-label', targetName());
    render(reach, partsShown());
    drawTarget();
    if (focusStart && (world || cellWorld || placement)) {
      focusStart = false;
      panel.querySelector<HTMLElement>('.craft-start')?.focus();
    }
    lastReach = reach;
    drawn = drawKey(readings);
  };
  const updateWorldData = () => {
    if (world || cellWorld) {
      panel.dataset.worldTarget = cellWorld ? cellWorld.cell.join(',') : workTargetKey(world!.target);
      panel.dataset.worldOperation = cellWorld?.operation ?? world!.operation;
    } else {
      Reflect.deleteProperty(panel.dataset, 'worldTarget');
      Reflect.deleteProperty(panel.dataset, 'worldOperation');
    }
  };
  const catalogueFind: FindActions = {
    focus: () => panel.querySelector<HTMLInputElement>('.craft-query')?.focus(),
    clear: () => actions.browse!({ query: '', page: 0 }),
  };
  return {
    /**
     * Back's step within the review, taken before it leaves: drops the rectangle drawn on a floor plan and keeps the
     * site and the scroll place. False where there is nothing to drop.
     */
    back: (): boolean => {
      const plan = open ? shownParts?.plan : undefined;
      if (!(plan && plans.drop(plan.source))) {
        return false;
      }
      revision += 1;
      refresh();
      return true;
    },
    /** The catalogue owns its query; world-work reviews have no Find. */
    find: () => (open && !(world || cellWorld) ? catalogueFind : undefined),
    /** Pins a spot a placement recipe's picking confirmed, and points the review at its recipe. */
    pinPlacement: (recipeId: string, destination: WorldDestination, spot?: string) => {
      if (session.character.knownRecipes.has(recipeId)) {
        placement = { recipeId, destination, ...(spot === undefined ? {} : { spot }) };
        state.selected = recipeId;
        focusStart = true;
        revision += 1;
        refresh();
      }
    },
    update: (isOpen: boolean, work?: WorldWork, cellWork?: import('./cellWork.ts').CellWorldWork) => {
      open = isOpen;
      const repinned =
        (work && workTargetKey(work.target)) !== (world && workTargetKey(world.target)) ||
        work?.operation !== world?.operation ||
        work?.site !== world?.site;
      if (cellWork !== cellWorld || repinned) {
        openGroup = undefined;
        shownSlot = undefined;
        pickedService = undefined;
        turns = 0;
        openingYaw = undefined;
        drawn = '';
        renderedParts = '';
        pictured = '';
        plans.reset();
        focusStart = open && (cellWork !== undefined || (work !== undefined && work.operation !== 'repair'));
      }
      world = open ? work : undefined;
      cellWorld = open ? cellWork : undefined;
      panel.hidden = !open;
      updateWorldData();
      if (!open) {
        plans.reset();
        drawn = '';
        renderedParts = '';
        pictured = '';
      }
      refresh();
    },
  };
};
