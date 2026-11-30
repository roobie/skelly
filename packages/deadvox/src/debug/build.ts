// Debug block editing. Gated semantic slot selection and the wheel share the same selected block.

import { blockId } from '@skelly/engine/content';
import type { BindingRegistry } from '@skelly/engine/input';
import { actionText, fillText } from '@skelly/engine/input';
import type { BlockBlow } from '@skelly/engine/sim';
import { playerTuning } from '@skelly/engine/sim';
import { decimalText } from '@skelly/engine/text';
import { type Body, bodyOverlapsBlock, type RayAt, raycast, type Vec3 } from '@skelly/engine/world';
import type { Engine } from '@skelly/presentation/play';
import { html, render } from 'lit-html';
import { BoxGeometry, EdgesGeometry, LineBasicMaterial, LineSegments } from 'three';

const hotbarTemplate = (
  blocks: readonly { color: string; name: string }[],
  selected: number,
  bindings: BindingRegistry,
) => html`
  ${blocks.slice(0, 9).map(
    (block, i) => html`
    <div class=${i === selected ? 'selected' : ''}>
      <span style=${`background: ${block.color}`}></span>${bindings.label(`debug.build-slot.${i + 1}`)} ${block.name}
    </div>
  `,
  )}
`;

export class BuildMode {
  on = false;
  private selected = 0;
  private readonly engine: Engine;
  private readonly rayCells: RayAt;
  private hotbar: HTMLElement | undefined;
  private readonly body: Body;
  private readonly reach: number;
  private readonly outline: LineSegments;
  private readonly strikeTerrainCell: (cell: Vec3, blow: BlockBlow) => boolean;
  private readonly repairCell: (cell: Vec3) => string | undefined;
  private readonly takeApartCell: (cell: Vec3) => string | undefined;
  private readonly igniteTerrainCell: (cell: Vec3, strength: number) => boolean;
  private readonly bindings: BindingRegistry;

  constructor(
    engine: Engine,
    body: Body,
    reachBlocks: number,
    {
      rayCells,
      strikeTerrainCell,
      repairCell,
      takeApartCell,
      igniteTerrainCell,
      bindings,
    }: {
      readonly rayCells: RayAt;
      readonly strikeTerrainCell: (cell: Vec3, blow: BlockBlow) => boolean;
      readonly repairCell: (cell: Vec3) => string | undefined;
      readonly takeApartCell: (cell: Vec3) => string | undefined;
      readonly igniteTerrainCell: (cell: Vec3, strength: number) => boolean;
      readonly bindings: BindingRegistry;
    },
  ) {
    this.engine = engine;
    this.rayCells = rayCells;
    this.strikeTerrainCell = strikeTerrainCell;
    this.repairCell = repairCell;
    this.takeApartCell = takeApartCell;
    this.igniteTerrainCell = igniteTerrainCell;
    this.bindings = bindings;
    bindings.subscribe(() => this.draw());
    this.body = body;
    this.reach = reachBlocks;
    const s = engine.config.scale.blockSize;
    this.outline = new LineSegments(
      new EdgesGeometry(new BoxGeometry(s * 1.002, s * 1.002, s * 1.002)),
      new LineBasicMaterial({ color: 0x11_11_11 }),
    );
    this.outline.visible = false;
    engine.scene.add(this.outline);
  }

  private get placeable() {
    return this.engine.registry.blocks.slice(1);
  }

  setHotbar(hotbar: HTMLElement): void {
    this.hotbar = hotbar;
    this.draw();
  }

  toggle(): void {
    this.on = !this.on;
    this.outline.visible = false;
    this.draw();
  }

  selectSlot(slot: number): boolean {
    if (!(this.on && Number.isInteger(slot)) || slot < 0 || slot >= Math.min(9, this.placeable.length)) {
      return false;
    }
    this.selected = slot;
    this.draw();
    return true;
  }

  wheel(delta: number): void {
    if (!this.on) {
      return;
    }
    const n = Math.min(9, this.placeable.length);
    this.selected = (this.selected + (delta > 0 ? 1 : -1) + n) % n;
    this.draw();
  }

  /** Breaks (left) or places (right) at the targeted block. */
  click(button: number, eye: Vec3, dir: Vec3): void {
    const { simulationWorld: world, streamer, registry } = this.engine;
    const hit = this.on ? raycast(eye, dir, this.reach, this.rayCells) : undefined;
    if (!hit) {
      return;
    }
    if (button === 0) {
      streamer.markEdited(world.setBlock(...hit.block, 0), 'debugBuild');
    } else if (button === 2) {
      const target: Vec3 = hit.block.map((value, axis) => value + Math.sign(hit.normal[axis]!)) as Vec3;
      const block = this.placeable[this.selected];
      if (block && !bodyOverlapsBlock(this.body, target)) {
        streamer.markEdited(world.setBlock(...target, blockId(registry, block.id)), 'debugBuild');
      }
    }
  }

  /** Starts mending the damaged targeted block; returns why not, so the panel can say it. */
  repair(eye: Vec3, dir: Vec3): string | undefined {
    const { config, registry } = this.engine;
    if (!(config.debug && this.on)) {
      return undefined;
    }
    const tuning = playerTuning(registry).debugBlockTool;
    const hit = raycast(eye, dir, tuning.reachMetres / config.scale.blockSize, this.rayCells);
    return hit ? this.repairCell(hit.block) : undefined;
  }

  /** Starts clearing the targeted rubble cell; returns why not, so the panel can say it. */
  takeApart(eye: Vec3, dir: Vec3): string | undefined {
    const { config, registry } = this.engine;
    if (!(config.debug && this.on)) {
      return undefined;
    }
    const tuning = playerTuning(registry).debugBlockTool;
    const hit = raycast(eye, dir, tuning.reachMetres / config.scale.blockSize, this.rayCells);
    return hit ? this.takeApartCell(hit.block) : undefined;
  }

  ignite(eye: Vec3, dir: Vec3): boolean {
    const { config, registry } = this.engine;
    if (!(config.debug && this.on)) {
      return false;
    }
    const tuning = playerTuning(registry).debugBlockTool;
    const hit = raycast(eye, dir, tuning.reachMetres / config.scale.blockSize, this.rayCells);
    return hit ? this.igniteTerrainCell(hit.block, tuning.ignitionStrength) : false;
  }

  strike(mode: 'step' | 'destroy', eye: Vec3, dir: Vec3): boolean {
    const { config, registry, simulationWorld: world } = this.engine;
    if (!(config.debug && this.on)) {
      return false;
    }
    const tuning = playerTuning(registry).debugBlockTool;
    const hit = raycast(eye, dir, tuning.reachMetres / config.scale.blockSize, this.rayCells);
    if (!hit) {
      return false;
    }
    const terrainId = world.getBlock(...hit.block);
    const block = typeof terrainId === 'number' ? registry.blocks[terrainId] : undefined;
    const material = block?.solid ? registry.blockMaterials.get(block.material) : undefined;
    if (!material) {
      return false;
    }
    const effective = Math.max(
      material.minimumStrength,
      material.durability * (mode === 'step' ? tuning.stepDurabilityFraction : 1),
    );
    if (!Object.hasOwn(material.resistance, tuning.damageKind)) {
      throw new Error(`Unsupported block damage kind "${tuning.damageKind}"`);
    }
    const admitted = 1 - material.resistance[tuning.damageKind]!;
    return this.strikeTerrainCell(hit.block, {
      kind: tuning.damageKind,
      strength: admitted > 0 ? effective / admitted : 0,
    });
  }

  target(eye: Vec3, dir: Vec3, active: boolean): string {
    const { simulationWorld: world, registry, config } = this.engine;
    const reach = playerTuning(registry).debugBlockTool.reachMetres / config.scale.blockSize;
    const hit = this.on && active ? raycast(eye, dir, reach, this.rayCells) : undefined;
    this.outline.visible = hit !== undefined;
    if (!hit) {
      return '';
    }
    const s = this.engine.config.scale.blockSize;
    this.outline.position.set((hit.block[0] + 0.5) * s, (hit.block[1] + 0.5) * s, (hit.block[2] + 0.5) * s);
    const terrainId = world.getBlock(...hit.block);
    const block = typeof terrainId === 'number' ? registry.blocks[terrainId] : undefined;
    const material = block?.solid ? registry.blockMaterials.get(block.material) : undefined;
    return block && material
      ? fillText(actionText(registry).debugBuild.target, {
          block: block.name,
          damage: decimalText(world.blockDamage.get(hit.block)?.damage ?? 0),
          durability: decimalText(material.durability),
          stepKey: this.bindings.label('debug.build-damage'),
          destroyKey: this.bindings.label('debug.build-destroy'),
          igniteKey: this.bindings.label('debug.build-ignite'),
          fire: world.fire.has(hit.block) ? actionText(registry).debugBuild.burning : '',
        })
      : (block?.name ?? '');
  }

  private draw(): void {
    if (!this.hotbar) {
      return;
    }
    this.hotbar.hidden = !this.on;
    render(hotbarTemplate(this.placeable, this.selected, this.bindings), this.hotbar);
  }
}
