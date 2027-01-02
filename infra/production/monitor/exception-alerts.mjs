import { randomUUID } from "node:crypto";
import {
  classifications,
  services,
  slots,
  unknownWorld,
} from "./runtime-log-format.mjs";

const minute = 60_000;
const restartConfirmationDelay = 5_000;
export const trialLimits = Object.freeze({
  repeatAfter: 60 * minute,
  unclassifiedWithin: 5 * minute,
  unclassifiedCount: 3,
  heartbeatTimeout: 3 * minute,
});

const exceptionCategories = new Set(classifications);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const validWorld = (world) =>
  world === unknownWorld || uuid.test(String(world));
const slotService = (slot) => (slot === "worker" ? "worker" : "api");
const iso = (at) => new Date(at).toISOString();
const groupKey = (world, service, category) =>
  JSON.stringify([world, service, category]);

function groupFor(state, { world, service, category }) {
  return (state.groups[groupKey(world, service, category)] ??= {
    world,
    service,
    category,
  });
}

function count(group, at) {
  const total = (group.total ??= { first: at, last: at, count: 0 });
  total.count++;
  total.first = Math.min(total.first, at);
  total.last = Math.max(total.last, at);
}

function queue(group, now) {
  const { world, service, category, total } = group;
  if (group.pending || !total) return;
  group.pending = {
    event: "gestaloka.monitor",
    kind: "exception-alert",
    at: iso(now),
    caseKey: randomUUID(),
    summary: "API・ワーカーの監視",
    details: {
      world,
      service,
      period: { from: iso(total.first), to: iso(total.last) },
      category,
      count: total.count,
    },
  };
  delete group.total;
}

function recordException(state, event, now, limits) {
  const group = groupFor(state, event);
  if (group.last !== undefined && event.at >= group.last + limits.repeatAfter) {
    if (group.due <= now) queue(group, now);
    delete group.last;
    delete group.due;
  }
  if (group.last === undefined && event.category === "unknown_format_error") {
    group.threshold = [...(group.threshold ?? []), event.at]
      .sort((a, b) => a - b)
      .filter((at, _, times) => at >= times.at(-1) - limits.unclassifiedWithin);
    if (group.threshold.length < limits.unclassifiedCount) return;
    for (const at of group.threshold) count(group, at);
    delete group.threshold;
  } else {
    count(group, event.at);
  }
  group.last = Math.max(group.last ?? event.at, event.at, group.total.last);
  group.due ??= now;
}

function collectLiveness(state, batch, now, limits) {
  // The reader supplies closed intervals as well as active plans when replaying
  // old controls. Plan end never exceeds the time announced before the stop.
  const plans = batch.plans;
  const planEnd = (plan) => Math.min(plan.expectedEnd, plan.end ?? Infinity);
  const plannedBetween = (slot, from, through) =>
    plans.some((plan) => {
      const end = planEnd(plan);
      return (
        plan.slots.includes(slot) &&
        end > plan.start &&
        plan.start <= through &&
        from < end
      );
    });
  const latestPlanEnd = (slot) =>
    plans.reduce(
      (last, plan) =>
        plan.slots.includes(slot) && plan.start <= now
          ? Math.max(last, planEnd(plan))
          : last,
      -Infinity,
    );

  const workerOutageKey = groupKey(unknownWorld, "worker", "interruption");
  for (const control of batch.lifecycle.toSorted((a, b) => a.at - b.at)) {
    const { slot, generation, kind, at, savedAt = at } = control;
    if (
      !slots.includes(slot) ||
      !["start", "heartbeat", "stop"].includes(kind) ||
      !Number.isFinite(at) ||
      !(Number.isSafeInteger(generation) || uuid.test(String(generation)))
    )
      continue;
    const old = state.sources[slot];
    if (
      (old && at < old.at) ||
      state.retiredSources[slot]?.includes(generation)
    )
      continue;
    const outage = slot === "worker" ? state.unhealthy[workerOutageKey] : null;
    if (outage && kind !== "stop" && at < outage.at) continue;
    if (old && old.generation !== generation) {
      if (kind === "stop") continue;
      if (
        slot === "worker" &&
        kind === "start" &&
        !old.stopped &&
        !outage &&
        !plannedBetween(slot, old.at, at)
      )
        (state.restartCandidates ??= []).push({
          from: old.at,
          at,
          readyAt: savedAt + restartConfirmationDelay,
        });
      (state.retiredSources[slot] ??= []).push(old.generation);
    }
    if (outage && kind !== "stop") {
      recordRecovery(state, outage, now);
      delete state.unhealthy[workerOutageKey];
    }
    state.sources[slot] = { generation, at, stopped: kind === "stop" };
  }

  // A planned stop may be saved just after its worker's startup. Apply
  // all available plans before deciding which mature startups to report.
  const waiting = [];
  for (const candidate of state.restartCandidates ?? []) {
    if (plannedBetween("worker", candidate.from, candidate.at)) continue;
    if (now < candidate.readyAt) {
      waiting.push(candidate);
      continue;
    }
    recordException(
      state,
      {
        world: unknownWorld,
        service: "worker",
        category: "unexpected-restart",
        at: candidate.at,
      },
      now,
      limits,
    );
  }
  state.restartCandidates = waiting;

  const missing = [];
  for (const service of services) {
    const serviceSlots = slots.filter((slot) => slotService(slot) === service);
    const category = service === "worker" ? "interruption" : "monitor-gap";
    const key = groupKey(unknownWorld, service, category);
    const hadOutage = state.unhealthy[key];
    const fresh = (slot) => {
      const source = state.sources[slot];
      return (
        source && !source.stopped && now - source.at < limits.heartbeatTimeout
      );
    };
    for (const slot of serviceSlots) {
      const end = latestPlanEnd(slot);
      const source = state.sources[slot];
      if (
        plannedBetween(slot, now, now) ||
        (end <= now && now - end < limits.heartbeatTimeout)
      ) {
        if (hadOutage) missing.push(hadOutage);
        continue;
      }
      const fromPlan = source ? end >= source.at : Number.isFinite(end);
      if (fresh(slot)) continue;
      if (fromPlan && serviceSlots.some(fresh)) {
        delete state.sources[slot];
        continue;
      }
      if (
        (fromPlan && end <= now) ||
        (source && now - source.at >= limits.heartbeatTimeout)
      )
        missing.push({
          world: unknownWorld,
          service,
          category,
          at: (fromPlan ? end : source.at) + limits.heartbeatTimeout,
        });
    }
  }
  return missing;
}

function recordRecovery(state, signal, now) {
  count(
    groupFor(state, { ...signal, category: signal.category + "-recovered" }),
    now,
  );
}

function transitionHealth(state, signals, now) {
  const current = {};
  for (const signal of signals) {
    const key = groupKey(signal.world, signal.service, signal.category);
    if (current[key]) continue;
    current[key] = signal;
    if (!state.unhealthy[key]) count(groupFor(state, signal), signal.at);
  }
  for (const [key, signal] of Object.entries(state.unhealthy)) {
    if (!current[key]) recordRecovery(state, signal, now);
  }
  state.unhealthy = current;
}

// Cursor and pending deliveries are committed together before attempting the
// transport. A lost response or process restart therefore retries the same body.
export async function pollExceptionAlerts({
  state,
  batch,
  now,
  save,
  deliver,
  limits = trialLimits,
}) {
  state.groups ??= {};
  state.sources ??= {};
  state.retiredSources ??= {};
  state.unhealthy ??= {};
  if (batch) {
    if (state.cursor && batch.cursor.generation !== state.cursor.generation) {
      state.sources = {};
      state.retiredSources = {};
      state.restartCandidates = [];
    }
    for (const event of batch.events.toSorted((a, b) => a.at - b.at)) {
      if (
        validWorld(event.world) &&
        services.includes(event.service) &&
        exceptionCategories.has(event.category) &&
        Number.isFinite(event.at)
      )
        recordException(state, event, now, limits);
    }
    const signals = collectLiveness(state, batch, now, limits);
    for (const gap of batch.gaps) {
      if (
        validWorld(gap.world) &&
        services.includes(gap.service) &&
        Number.isFinite(gap.at)
      )
        signals.push({
          world: gap.world,
          service: gap.service,
          category: "monitor-gap",
          at: gap.at,
        });
    }
    transitionHealth(state, signals, now);
    state.cursor = batch.cursor;
    state.plans = batch.plans;
  } else {
    transitionHealth(
      state,
      [
        ...Object.values(state.unhealthy),
        ...services.map((service) => ({
          world: unknownWorld,
          service,
          category: "monitor-gap",
          at: now,
        })),
      ],
      now,
    );
  }

  for (const [key, group] of Object.entries(state.groups)) {
    if (group.due <= now || group.last === undefined) {
      const hadPending = Boolean(group.pending);
      queue(group, now);
      if (!hadPending && group.pending && group.last !== undefined)
        group.due +=
          (Math.floor((now - group.due) / limits.repeatAfter) + 1) *
          limits.repeatAfter;
    }
    const windowExpired =
      !group.threshold ||
      now - group.threshold.at(-1) > limits.unclassifiedWithin;
    if (
      !group.total &&
      !group.pending &&
      windowExpired &&
      (group.last === undefined || now - group.last >= limits.repeatAfter)
    )
      delete state.groups[key];
  }
  await save(state);
  const delivered = await Promise.all(
    Object.values(state.groups).map(async (group) => {
      if (!group.pending) return false;
      try {
        await deliver(group.pending);
      } catch {
        return false;
      }
      delete group.pending;
      return true;
    }),
  );
  if (delivered.some(Boolean)) await save(state);
}
