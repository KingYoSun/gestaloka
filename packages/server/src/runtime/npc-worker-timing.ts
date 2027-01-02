import { AsyncLocalStorage } from "node:async_hooks";

export const npcWorkerTiming = new AsyncLocalStorage<NpcWorkerTiming>();
export const npcJudgmentTiming = new AsyncLocalStorage<
  (stage: string) => void
>();

export class NpcWorkerTiming {
  readonly #started: number;
  #previous: number;
  #phase = "loadAssignment";
  readonly #phases = new Map<string, number>();
  readonly #models = new Map<string, { calls: number; ms: number }>();
  readonly #locks = new Map<
    string,
    { calls: number; checkoutMs: number; waitMs: number; holdMs: number }
  >();
  readonly responseIds: string[] = [];
  readonly submissions: { requestId: string; command: string }[] = [];

  constructor(readonly claimId: string) {
    this.#previous = this.#started = performance.now();
  }

  mark(phase: string) {
    const now = performance.now();
    this.#phases.set(
      this.#phase,
      (this.#phases.get(this.#phase) ?? 0) + now - this.#previous,
    );
    this.#previous = now;
    this.#phase = phase;
  }

  async model<T>(role: string, run: () => Promise<T>) {
    const start = performance.now();
    try {
      return await run();
    } finally {
      const total = this.#models.get(role) ?? { calls: 0, ms: 0 };
      total.calls++;
      total.ms += performance.now() - start;
      this.#models.set(role, total);
    }
  }

  lock(mode: string, checkoutMs: number, waitMs: number, holdMs: number) {
    const total = this.#locks.get(mode) ?? {
      calls: 0,
      checkoutMs: 0,
      waitMs: 0,
      holdMs: 0,
    };
    total.calls++;
    total.checkoutMs += checkoutMs;
    total.waitMs += waitMs;
    total.holdMs += holdMs;
    this.#locks.set(mode, total);
  }

  finish() {
    this.mark("finished");
    return {
      executionMs: Math.round(this.#previous - this.#started),
      phasesMs: Object.fromEntries(
        [...this.#phases].map(([phase, ms]) => [phase, Math.round(ms)]),
      ),
      modelCalls: Object.fromEntries(
        [...this.#models].map(([role, stat]) => [
          role,
          { calls: stat.calls, ms: Math.round(stat.ms) },
        ]),
      ),
      worldLocks: Object.fromEntries(this.#locks),
      responseIds: this.responseIds,
      submissions: this.submissions,
    };
  }
}
