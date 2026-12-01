import { isTerminalStatus } from "@heswell/trading-schemas";
import type { ChildOrder, Fill, ParentOrder } from "../engine/OmsEngine";
import { SIM_CLIENTS_OWNER } from "../reference/accounts";

/** Which finished orders to keep (0 = no limit). Working orders always stay. */
export interface RetentionPolicy {
  /** Keep users' finished orders this long (ms). */
  userOrdersMs: number;
  /** Keep the simulated clients' finished orders this long (ms). */
  simOrdersMs: number;
  /**
   * Keep at most this many finished orders. Simulated ones go first, then
   * users', oldest first.
   */
  maxFinishedOrders: number;
}

export interface OrderRows {
  parents: ParentOrder[];
  children: ChildOrder[];
  fills: Fill[];
}

/**
 * Entered by a simulated client. Everything else counts as a user's, e.g. a
 * client bot pointed at a user's account (it enters orders as the owner).
 */
export const isSimulatedOrder = ({ trader }: { trader: string }) =>
  trader === SIM_CLIENTS_OWNER;

/**
 * The orders `policy` no longer keeps, with their children and fills. An
 * order goes as a whole, and only once it and all its children are finished.
 * A fill with no order (a settlement) goes by its own age. Positions don't
 * depend on any of them.
 */
export const selectExpired = (
  rows: {
    parents: Iterable<ParentOrder>;
    children: Iterable<ChildOrder>;
    fills: Iterable<Fill>;
  },
  policy: RetentionPolicy,
  now: number,
  /** Child orders to keep, with the whole of their parent order. */
  keep: (child: ChildOrder) => boolean = () => false,
): OrderRows => {
  const children = [...rows.children];
  const held = new Set<string>();
  for (const child of children) {
    if (!isTerminalStatus(child.state.status) || keep(child))
      held.add(child.parentOrderId);
  }
  const tooOld = (row: { trader: string }, time: number) => {
    const ms = isSimulatedOrder(row) ? policy.simOrdersMs : policy.userOrdersMs;
    return ms > 0 && now - time >= ms;
  };

  const known = new Set<string>();
  const removed = new Map<string, ParentOrder>();
  const kept: ParentOrder[] = [];
  let finished = 0;
  for (const parent of rows.parents) {
    known.add(parent.orderId);
    if (!isTerminalStatus(parent.state.status)) continue;
    finished++;
    if (held.has(parent.orderId)) continue;
    if (tooOld(parent, parent.lastUpdate)) removed.set(parent.orderId, parent);
    else kept.push(parent);
  }
  const excess = finished - removed.size - policy.maxFinishedOrders;
  if (policy.maxFinishedOrders > 0 && excess > 0) {
    kept.sort(
      (a, b) =>
        Number(isSimulatedOrder(b)) - Number(isSimulatedOrder(a)) ||
        a.lastUpdate - b.lastUpdate,
    );
    for (const parent of kept.slice(0, excess))
      removed.set(parent.orderId, parent);
  }

  const fills: Fill[] = [];
  for (const fill of rows.fills) {
    if (known.has(fill.orderId)) {
      if (removed.has(fill.orderId)) fills.push(fill);
    } else if (tooOld(fill, fill.timestamp)) {
      fills.push(fill);
    }
  }
  return {
    parents: [...removed.values()],
    children: children.filter((c) => removed.has(c.parentOrderId)),
    fills,
  };
};

/** One line of an archive file: the saved record, and which kind it is. */
export type ArchiveRecord =
  | { type: "parentOrder"; row: ParentOrder }
  | { type: "childOrder"; row: ChildOrder }
  | { type: "fill"; row: Fill };

/**
 * Users' rows to archive (the simulated clients' are not), by the UTC day
 * the order finished (YYYY-MM-DD).
 */
export const archiveRecords = ({ parents, children, fills }: OrderRows) => {
  const days = new Map<string, ArchiveRecord[]>();
  const dayOfOrder = new Map<string, string>();
  const add = (day: string, record: ArchiveRecord) => {
    const records = days.get(day);
    if (records) records.push(record);
    else days.set(day, [record]);
  };
  const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);
  for (const row of parents) {
    if (isSimulatedOrder(row)) continue;
    const day = dayOf(row.lastUpdate);
    dayOfOrder.set(row.orderId, day);
    add(day, { type: "parentOrder", row });
  }
  for (const row of children) {
    const day = dayOfOrder.get(row.parentOrderId);
    if (day) add(day, { type: "childOrder", row });
  }
  for (const row of fills) {
    const day = dayOfOrder.get(row.orderId);
    if (day) add(day, { type: "fill", row });
    else if (!isSimulatedOrder(row))
      add(dayOf(row.timestamp), { type: "fill", row });
  }
  return days;
};
