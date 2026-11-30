import { getTradingTestData, setCurrentUser } from "@heswell/trading-test-data";
import { LimitState, OrdType, Side } from "@heswell/trading-schemas";
import {
  AddLimitDialog,
  ApproveLimitChangesDialog,
  IncreaseRequestDialog,
  KillSwitchDialog,
  LimitBreaches,
  LimitMonitor,
  LimitSetup,
  LimitStateBadge,
  OrderTicket,
  type PendingChangeSet,
  SaveLimitChangesDialog,
  UtilisationBar,
  useTradingDataSource,
} from "@heswell/trading-ui";
import { Button, ToggleButton, ToggleButtonGroup } from "@salt-ds/core";
import { type SyntheticEvent, useEffect, useState } from "react";
import { SHOWCASE_USER } from "../useShowcaseDataMode";

const fill = { height: "100%", minHeight: 0, padding: 8 } as const;

/**
 * Desk and firm limits tight enough for the background flow to reach them
 * within a minute or two (local mode only; the trading server has its own
 * in application.trading.conf).
 */
export const DEMO_LIMITS = [
  "FIRM:GROSS_POSITION_NOTIONAL=6000000",
  "FIRM:ORDER_RATE=6",
  "FIRM:DAILY_LOSS=60000",
  "EQ-US:GROSS_POSITION_NOTIONAL=1500000",
  "EQ-EU:GROSS_POSITION_NOTIONAL=1500000",
  "EQ-US:DAILY_LOSS=25000",
  "ACC-US-01:ORDER_NOTIONAL=30000",
  "ACC-EU-01:ORDER_NOTIONAL=30000",
].join(",");

/** Adds DEMO_LIMITS to the local test data once (a no-op when remote). */
const useDemoLimits = () => {
  useEffect(() => {
    try {
      getTradingTestData().omsService.addLimits(DEMO_LIMITS);
    } catch {
      // remote mode: no local data
    }
  }, []);
};

export const LimitMonitorExample = () => {
  useDemoLimits();
  return (
    <div style={fill}>
      <LimitMonitor />
    </div>
  );
};

export const LimitBreachesExample = () => {
  useDemoLimits();
  return (
    <div style={fill}>
      <LimitBreaches defaultStatus="all" />
    </div>
  );
};

const BARS = [
  { utilisation: 0.42, state: LimitState.Ok },
  { utilisation: 0.88, state: LimitState.Warning },
  { utilisation: 1.04, state: LimitState.SoftBreach },
  { utilisation: 1.22, state: LimitState.HardBreach },
];

export const UtilisationBarExamples = () => (
  <div style={{ display: "grid", gap: 12, padding: 16, width: 320 }}>
    {BARS.map(({ utilisation, state }) => (
      <div
        key={state}
        style={{ alignItems: "center", display: "flex", gap: 12 }}
      >
        <div style={{ flex: 1 }}>
          <UtilisationBar
            hardPct={1.1}
            state={state}
            utilisation={utilisation}
            warningPct={0.8}
          />
        </div>
        <LimitStateBadge state={state} />
      </div>
    ))}
  </div>
);

const DEMO_TARGET = {
  limitKey: "ACC-US-01:ORDER_NOTIONAL",
  entityId: "ACC-US-01",
  metric: "ORDER_NOTIONAL",
  ric: "",
  used: 27_400,
  soft: 30_000,
  hard: 33_000,
};

const DEMO_CHAIN = [
  { entityId: "ACC-US-01", entityType: "ACCOUNT", label: "ACC-US-01" },
  { entityId: "EQ-US", entityType: "DESK", label: "EQ-US" },
  { entityId: "FIRM", entityType: "FIRM", label: "Firm" },
];

/** The two dialogs on their own, on a demo limit (sending is real). */
export const LimitDialogsExample = () => {
  useDemoLimits();
  const dataSource = useTradingDataSource("limitUtilisation");
  const [open, setOpen] = useState<"increase" | "kill">();
  return (
    <div style={{ display: "flex", gap: 8, padding: 16 }}>
      <Button appearance="bordered" onClick={() => setOpen("increase")}>
        Request increase…
      </Button>
      <Button onClick={() => setOpen("kill")} sentiment="negative">
        Kill switch…
      </Button>
      {open === "increase" ? (
        <IncreaseRequestDialog
          approver="sam"
          dataSource={dataSource}
          onClose={() => setOpen(undefined)}
          target={DEMO_TARGET}
        />
      ) : null}
      {open === "kill" ? (
        <KillSwitchDialog
          dataSource={dataSource}
          entities={DEMO_CHAIN}
          onClose={() => setOpen(undefined)}
          workingOrders={(entityId) => (entityId === "FIRM" ? 12 : 3)}
        />
      ) : null}
    </div>
  );
};

/** ACC-US-02's position limit, low enough to reach from the ticket. */
const TICKET_LIMIT = "ACC-US-02:POSITION_NOTIONAL=600000";

const TICKET_PREFILL = {
  ric: "AAPL.OQ",
  account: "ACC-US-02",
  side: Side.Buy,
  ordType: OrdType.Limit,
} as const;

/**
 * The order ticket's limit check on ACC-US-02 (position limit 600k USD,
 * hard 660k): a quantity worth 80% of it warns, over 600k needs an override
 * reason, over 660k is blocked.
 */
export const LimitTicketExample = () => {
  useEffect(() => {
    try {
      getTradingTestData().omsService.addLimits(TICKET_LIMIT);
    } catch {
      // remote mode: no local data
    }
  }, []);
  return (
    <div style={{ padding: 16, width: 380 }}>
      <OrderTicket prefill={TICKET_PREFILL} rememberAccount={false} />
    </div>
  );
};

const SETUP_USERS = [SHOWCASE_USER, "sam"] as const;

/**
 * Limit setup, List view. Local mode signs in as admin (the maker) or sam,
 * another supervisor (the checker): edit limits as admin, save them for
 * approval, then switch to sam and Review changes to approve them.
 */
export const LimitSetupExample = () => {
  useDemoLimits();
  const [user, setUser] = useState<string>(SHOWCASE_USER);
  const signInAs = (name: string) => {
    setCurrentUser({
      name,
      authorizations: name === SHOWCASE_USER ? [] : ["trading-supervisor"],
    });
    setUser(name);
  };
  // back to the showcase user when the example closes
  useEffect(
    () => () => setCurrentUser({ name: SHOWCASE_USER, authorizations: [] }),
    [],
  );
  return (
    <div style={{ ...fill, display: "flex", flexDirection: "column", gap: 8 }}>
      <ToggleButtonGroup
        aria-label="Signed in as"
        onChange={(e: SyntheticEvent<HTMLButtonElement>) =>
          signInAs(e.currentTarget.value)
        }
        style={{ alignSelf: "flex-start" }}
        value={user}
      >
        {SETUP_USERS.map((name) => (
          <ToggleButton key={name} value={name}>
            Signed in as {name}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      {/* the local engine takes the user at subscribe: remount on a switch */}
      <LimitSetup key={user} style={{ flex: 1, minHeight: 0 }} user={user} />
    </div>
  );
};

const DEMO_CHANGES = [
  {
    limitKey: "ACC-US-01:ORDER_QTY",
    entityId: "ACC-US-01",
    label: "Order quantity",
    field: "Warn %",
    was: "80%",
    now: "75%",
    action: "EDIT" as const,
  },
  {
    limitKey: "FIRM:ORDER_QTY",
    entityId: "FIRM",
    label: "Order quantity",
    field: "",
    was: "",
    now: "5,000",
    action: "NEW" as const,
  },
];

/**
 * The limit setup dialogs on their own. Save and Add only report what they
 * would do; Approve works on a change set risk-admin saved (local mode).
 */
export const LimitSetupDialogsExample = () => {
  const dataSource = useTradingDataSource("limitChangeSets");
  const [open, setOpen] = useState<"save" | "add" | "approve">();
  const [result, setResult] = useState("");
  const [changeSets, setChangeSets] = useState<PendingChangeSet[]>([]);
  useEffect(() => {
    try {
      const { omsService } = getTradingTestData();
      const limits = omsService.limitSetup;
      const key = "ACC-EU-01:ORDER_NOTIONAL";
      const row = limits.row(key);
      if (!row || limits.lockOf(key)) return;
      const maker = {
        user: "risk-admin",
        access: omsService.accessFor({
          name: "risk-admin",
          authorizations: ["trading-supervisor"],
        }),
      };
      limits.stageReason("risk-admin", "Demo: lower EU order notional");
      const saved = limits.save(
        [{ action: "editCell", key, values: { ...row, soft: 25_000 } }],
        maker,
        () => true,
      );
      if (saved.ok) {
        setChangeSets([
          {
            changeSetId: saved.value.changeSetId,
            maker: "risk-admin",
            createdAt: Date.now(),
            reason: "Demo: lower EU order notional",
            changes: 1,
            entities: "ACC-EU-01",
          },
        ]);
      }
    } catch {
      // remote mode: no local data
    }
  }, []);
  return (
    <div style={{ display: "grid", gap: 8, padding: 16 }}>
      <div style={{ display: "flex", gap: 8 }}>
        <Button appearance="bordered" onClick={() => setOpen("save")}>
          Save for approval…
        </Button>
        <Button appearance="bordered" onClick={() => setOpen("add")}>
          Add limit…
        </Button>
        <Button
          appearance="bordered"
          disabled={changeSets.length === 0}
          onClick={() => setOpen("approve")}
        >
          Approve…
        </Button>
      </div>
      <span>{result}</span>
      {open === "save" ? (
        <SaveLimitChangesDialog
          changes={DEMO_CHANGES}
          limitCount={2}
          onCancel={() => setOpen(undefined)}
          onSave={(reason) => {
            setResult(`Would save with reason: ${reason}`);
            setOpen(undefined);
          }}
        />
      ) : null}
      {open === "add" ? (
        <AddLimitDialog
          entities={[
            { entityId: "FIRM", entityType: "FIRM", path: "Firm" },
            { entityId: "EQ-US", entityType: "DESK", path: "Firm › EQ-US" },
            {
              entityId: "ACC-US-01",
              entityType: "ACCOUNT",
              path: "Firm › EQ-US › ACC-US-01",
            },
          ]}
          existingKeys={new Set(["FIRM:ORDER_RATE"])}
          onAdd={(row) => {
            setResult(`Would add ${String(row.limitKey)}`);
            setOpen(undefined);
          }}
          onClose={() => setOpen(undefined)}
        />
      ) : null}
      {open === "approve" ? (
        <ApproveLimitChangesDialog
          changeSets={changeSets}
          dataSource={dataSource}
          onClose={() => setOpen(undefined)}
          user={SHOWCASE_USER}
        />
      ) : null}
    </div>
  );
};
