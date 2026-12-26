/** The moving car's physics world, drawn as the solver outlines it, as lines in the game's scene. */

import type { ColliderLines } from '@skelly/presentation/debug';
import { BufferAttribute, BufferGeometry, LineBasicMaterial, LineSegments, type Scene } from 'three';

export class ColliderWireframe {
  private readonly lines: LineSegments;

  constructor(scene: Scene) {
    this.lines = new LineSegments(
      new BufferGeometry(),
      new LineBasicMaterial({ vertexColors: true, depthTest: false }),
    );
    this.lines.renderOrder = 1000;
    this.lines.frustumCulled = false;
    this.lines.visible = false;
    scene.add(this.lines);
  }

  get shown(): boolean {
    return this.lines.visible;
  }

  set shown(shown: boolean) {
    this.lines.visible = shown;
  }

  /** Redraws from what the solver holds now; `read` is not asked while the lines are hidden. */
  update(read: () => ColliderLines | undefined): void {
    if (!this.shown) {
      return;
    }
    // With no car moving there is no world to outline.
    const { vertices, colors } = read() ?? { vertices: new Float32Array(), colors: new Float32Array() };
    const { geometry } = this.lines;
    geometry.dispose();
    // The solver may answer in doubles, which the GPU cannot read.
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(vertices), 3));
    geometry.setAttribute('color', new BufferAttribute(colors, 4));
    geometry.setDrawRange(0, vertices.length / 3);
  }
}
