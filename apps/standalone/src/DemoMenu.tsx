import {
  DEFAULT_LINK_GROUP,
  getInstrumentLinkBus,
  useOptionalWorkspaceChannel,
} from "@heswell/trading-ui";
import { PortalNavUserMenuItem } from "@vuu-ui/core/portal";
import { useNotifications } from "@vuu-ui/vuu-notifications";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { DEMO_SCENARIOS, type DemoControls, type DemoScenario } from "./demo";
import { MenuFlyout } from "./MenuFlyout";

import "./DemoMenu.css";

const classBase = "standaloneDemo";
const ITEM = '[role="menuitem"]:not([aria-disabled="true"])';

export interface DemoMenuProps {
  demo: DemoControls;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}

/** The scenarios and Reset, read when the list opens. */
const DemoItems = ({ demo }: Pick<DemoMenuProps, "demo">) => {
  const { showNotification } = useNotifications();
  const channel =
    useOptionalWorkspaceChannel()?.activeChannel ?? DEFAULT_LINK_GROUP;
  const [running] = useState(() => demo.running());
  const [confirming, setConfirming] = useState(false);
  const cancelRef = useRef<HTMLDivElement>(null);
  const selected = getInstrumentLinkBus().getSelection(channel)?.instrument;
  const ric = selected && demo.hasBook(selected.ric) ? selected.ric : undefined;

  useEffect(() => {
    if (confirming)
      cancelRef.current?.querySelector<HTMLElement>(ITEM)?.focus();
  }, [confirming]);

  const run = ({ name, single, title }: DemoScenario) => {
    try {
      const targets = demo.run(name, single ? ric : undefined);
      showNotification({
        content: targets.length > 3 ? "The whole market" : targets.join(", "),
        header: `${title} started`,
        status: "info",
        type: "toast",
      });
    } catch (error) {
      showNotification({
        content: error instanceof Error ? error.message : String(error),
        header: `${title} did not start`,
        status: "error",
        type: "toast",
      });
    }
  };
  /** Keeps the menu open: the item changes what the list shows. */
  const confirm = (next: boolean) => (event: MouseEvent) => {
    event.preventDefault();
    setConfirming(next);
  };

  if (confirming)
    return (
      <div ref={cancelRef} role="none">
        <p className={`${classBase}-question`}>
          Reset the demo? Every user’s orders, layouts and watchlists are
          cleared and a new market starts.
        </p>
        <PortalNavUserMenuItem onClick={confirm(false)}>
          Keep it
        </PortalNavUserMenuItem>
        <PortalNavUserMenuItem
          className={`${classBase}-reset`}
          onClick={() => demo.reset()}
        >
          Reset
        </PortalNavUserMenuItem>
      </div>
    );

  return (
    <>
      <div aria-hidden="true" className="standaloneFlyout-heading">
        {ric ? `Run a scenario on ${ric}` : "Run a scenario"}
      </div>
      {DEMO_SCENARIOS.map((scenario) => {
        const isRunning = running.includes(scenario.name);
        return (
          <PortalNavUserMenuItem
            className={`${classBase}-scenario`}
            disabled={isRunning}
            endAdornment={isRunning ? "Running" : undefined}
            key={scenario.name}
            onClick={() => run(scenario)}
          >
            <span>{scenario.title}</span>
            <span className={`${classBase}-detail`}>{scenario.detail}</span>
          </PortalNavUserMenuItem>
        );
      })}
      <div className={`${classBase}-end`} role="none">
        <PortalNavUserMenuItem onClick={confirm(true)}>
          Reset the demo…
        </PortalNavUserMenuItem>
      </div>
    </>
  );
};

/** Demo in the user menu: run a market scenario, or start again. */
export const DemoMenu = ({ demo, onOpenChange, open }: DemoMenuProps) => (
  <MenuFlyout
    itemSelector={ITEM}
    label="Demo"
    onOpenChange={onOpenChange}
    open={open}
  >
    <DemoItems demo={demo} />
  </MenuFlyout>
);
