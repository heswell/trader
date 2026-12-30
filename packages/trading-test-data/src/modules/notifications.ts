import {
  type OmsNotification,
  OmsNotifier,
  type OmsService,
} from "@heswell/oms/engine";
import { Table } from "@heswell/vuu-data-engine-local";
import type { TableSchema } from "@vuu-ui/vuu-data-types";

export const NOTIFICATIONS_MODULE = "NOTIFICATIONS";
export const NOTIFICATIONS_TABLE_NAME = "notifications";

/** How often expired rows are deleted, as on the server. */
const SWEEP_INTERVAL_MS = 15_000;

/** As the server's OmsNotificationModule (a test compares the two). */
export const notificationsSchema: TableSchema = {
  columns: [
    ["id", "string"],
    ["type", "string"],
    ["expiryTime", "epochtimestamp"],
    ["title", "string"],
    ["message", "string"],
    ["level", "string"],
    ["audience", "string"],
    ["topic", "string"],
    ["account", "string"],
    ["ric", "string"],
    ["orderId", "string"],
    ["vuuCreatedTimestamp", "epochtimestamp"],
    ["vuuUpdatedTimestamp", "epochtimestamp"],
    ["vuuMsg", "string"],
  ].map(([name, serverDataType]) => ({
    name,
    serverDataType,
  })) as TableSchema["columns"],
  key: "id",
  table: { module: NOTIFICATIONS_MODULE, table: NOTIFICATIONS_TABLE_NAME },
};

/**
 * The `notifications` table, fed by the OMS's own OmsNotifier, for the
 * portal's bell, toasts and nav dots. `sweep` deletes expired rows; `start`
 * does so on a timer.
 */
export const createNotifications = (oms: OmsService, now: () => number) => {
  const table = new Table(notificationsSchema);
  const { columns } = notificationsSchema;
  const publish = (notification: OmsNotification) => {
    const values: Record<string, string | number> = {
      ...notification,
      vuuCreatedTimestamp: now(),
      vuuUpdatedTimestamp: now(),
    };
    table.insert(columns.map(({ name }) => values[name] ?? ""));
  };
  const stopObserving = oms.engine.observe(
    new OmsNotifier({
      accounts: (account) => oms.engine.accounts.get(account),
      clock: now,
      publish,
    }),
  );
  const sweep = () => {
    const { expiryTime, id } = table.map;
    const time = now();
    const expired = table.data
      .filter((row) => Number(row[expiryTime]) <= time)
      .map((row) => String(row[id]));
    for (const key of expired) table.delete(key);
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
  };
  return {
    table,
    sweep,
    start: () => {
      timer ??= setInterval(sweep, SWEEP_INTERVAL_MS);
    },
    stop,
    dispose: () => {
      stop();
      stopObserving();
    },
  };
};
