import type { PoolState } from './character.ts';
import type { Registry } from './content.ts';
import { type ConditionInputs, type EffectActor, modified } from './modifiers.ts';
import type { GameSeconds, SimSeconds } from './time.ts';

const validAmount = (value: number): boolean => Number.isFinite(value) && value >= 0;

/** Actor-owned resources; Character and Body share this store rather than mirroring amounts. */
export class ResourcePools {
  private readonly states = new Map<string, PoolState>();
  private readonly debitListeners = new Map<string, ((paid: number) => void)[]>();
  onDebit(pool: string, listener: (paid: number) => void): void {
    const listeners = this.debitListeners.get(pool) ?? [];
    listeners.push(listener);
    this.debitListeners.set(pool, listeners);
  }
  private readonly registry: Pick<Registry, 'pools'>;
  private readonly actor: EffectActor;
  constructor(registry: Pick<Registry, 'pools'>, actor: EffectActor) {
    this.registry = registry;
    this.actor = actor;
  }

  held(): string[] {
    return [...this.states.keys()].sort();
  }
  amount(pool: string): number | undefined {
    return this.states.get(pool)?.amount;
  }
  delay(pool: string): number | undefined {
    return this.states.get(pool)?.depletionDelayRemainingSimSeconds;
  }
  maximum(pool: string): number | undefined {
    if (!this.states.has(pool)) {
      return undefined;
    }
    return this.resolveMaximum(pool);
  }
  private resolveMaximum(pool: string): number {
    const def = this.registry.pools.get(pool)!;
    return modified('pool.maximum', def.maximum, this.actor, {
      attributes: def.attributes?.maximum,
      skills: def.skills?.maximum,
    });
  }
  initialize(pools: readonly { readonly pool: string }[]): void {
    for (const [index, { pool }] of pools.entries()) {
      if (
        !this.registry.pools.has(pool) ||
        this.states.has(pool) ||
        pools.findIndex((row) => row.pool === pool) !== index
      ) {
        throw new Error(`Invalid starting pool ${pool}`);
      }
    }
    for (const { pool } of pools) {
      this.states.set(pool, { amount: this.resolveMaximum(pool), depletionDelayRemainingSimSeconds: 0 });
    }
  }
  canSpend(pool: string, amount: number): boolean {
    const state = this.states.get(pool);
    return state !== undefined && validAmount(amount) && state.amount >= amount;
  }
  /** Full refusal is atomic; partial callers pay only what is available. */
  debit(pool: string, amount: number, mode: 'full' | 'partial' = 'full'): number {
    if (!validAmount(amount)) {
      throw new Error(`Invalid spend from pool ${pool}`);
    }
    const state = this.states.get(pool);
    if (!state || (mode === 'full' && amount > state.amount)) {
      return 0;
    }
    const paid = Math.min(amount, state.amount);
    const before = state.amount;
    state.amount -= paid;
    if (before > 0 && state.amount === 0) {
      state.depletionDelayRemainingSimSeconds = this.registry.pools.get(pool)!.depletionDelaySimSeconds;
    }
    if (paid > 0) {
      for (const listener of this.debitListeners.get(pool) ?? []) {
        listener(paid);
      }
    }
    return paid;
  }
  recover(
    game: GameSeconds,
    sim: SimSeconds,
    eligible: (pool: string) => boolean = () => true,
    inputs?: ConditionInputs,
  ): void {
    if (!(validAmount(game) && validAmount(sim))) {
      throw new Error('Invalid pool recovery step');
    }
    for (const [pool, state] of this.states) {
      // Active exertion must not earn recovery by waiting out its delay.
      if (!eligible(pool)) {
        continue;
      }
      const def = this.registry.pools.get(pool)!;
      const waiting = Math.min(sim, state.depletionDelayRemainingSimSeconds);
      state.depletionDelayRemainingSimSeconds -= waiting;
      let share = Number(state.depletionDelayRemainingSimSeconds === 0);
      if (sim > 0) {
        share = (sim - waiting) / sim;
      }
      const span = (def.recovery.clock === 'game' ? game : sim) * share;
      const rate = def.recovery.clock === 'game' ? def.recovery.perGameSecond : def.recovery.perSimSecond;
      const change =
        modified('pool.recoveryRate', rate, this.actor, {
          attributes: def.attributes?.recovery,
          skills: def.skills?.recovery,
          conditions: def.conditions?.recovery,
          conditionInputs: inputs,
        }) * span;
      const maximum = this.resolveMaximum(pool);
      state.amount =
        state.amount < maximum ? Math.min(maximum, state.amount + change) : Math.max(maximum, state.amount - change);
    }
  }
  snapshot(): Record<string, PoolState> {
    return Object.fromEntries(this.held().map((id) => [id, { ...this.states.get(id)! }]));
  }
  restore(pools: Readonly<Record<string, PoolState>>): void {
    for (const [id, state] of Object.entries(pools)) {
      const def = this.registry.pools.get(id);
      if (
        !(def && validAmount(state.amount) && validAmount(state.depletionDelayRemainingSimSeconds)) ||
        state.depletionDelayRemainingSimSeconds > def.depletionDelaySimSeconds ||
        (state.amount > 0 && state.depletionDelayRemainingSimSeconds !== 0)
      ) {
        throw new Error(`Invalid pool ${id}`);
      }
    }
    this.states.clear();
    for (const [id, state] of Object.entries(pools)) {
      this.states.set(id, { ...state });
    }
  }
}
