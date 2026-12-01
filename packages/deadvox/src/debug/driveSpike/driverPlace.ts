import type { Body, Vec3 } from '@skelly/engine/world';

interface Look {
  yaw: number;
  pitch: number;
}

/**
 * Where the player stood and looked when they took the wheel. The avatar stays behind while the camera drives, so
 * leaving the car hands back the player exactly as they were, not wherever the car ended up.
 */
export class DriverPlace {
  private left: { readonly pos: Vec3; readonly yaw: number; readonly pitch: number } | undefined;

  get driving(): boolean {
    return this.left !== undefined;
  }

  /** Remembers the player's place unless they are already driving, so changing cars keeps where they started. */
  enter(body: Readonly<Pick<Body, 'pos'>>, look: Readonly<Look>): void {
    this.left ??= { pos: [...body.pos], yaw: look.yaw, pitch: look.pitch };
  }

  /** Puts the player back, at rest, where they took the wheel. */
  leave(body: Pick<Body, 'pos' | 'vel'>, look: Look): void {
    const { left } = this;
    if (!left) {
      return;
    }
    body.pos = [...left.pos];
    body.vel = [0, 0, 0];
    look.yaw = left.yaw;
    look.pitch = left.pitch;
    this.left = undefined;
  }
}
