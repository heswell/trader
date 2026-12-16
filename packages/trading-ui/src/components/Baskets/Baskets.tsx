import { Button, Dropdown, Option } from "@salt-ds/core";
import { useComponentCssInjection } from "@salt-ds/styles";
import { useWindow } from "@salt-ds/window";
import {
  type CSSProperties,
  type SyntheticEvent,
  useEffect,
  useState,
} from "react";
import { useComponentSetting } from "../../instrument-context/useComponentSetting";
import { InstrumentLookupProvider } from "../InstrumentLookup";
import basketsCss from "./Baskets.css";
import { BasketList } from "./BasketList";
import { basketSections, isDraft } from "./basketModel";
import { BasketDraft, basketOptionLabel } from "./BasketDraft";
import { BasketWorking } from "./BasketWorking";
import { CheckSendDialog } from "./CheckSendDialog";
import { NewBasketDialog } from "./NewBasketDialog";
import {
  findBasket,
  useBasketActions,
  useBasketDefinitions,
  useBasketLines,
  useBaskets,
} from "./useBaskets";

const classBase = "tradingBaskets";

export interface BasketsProps {
  className?: string;
  style?: CSSProperties;
  /** The basket shown first (e.g. from Open in Baskets). */
  defaultBasketId?: string;
  /**
   * The workspace panel (board 6): one basket, picked from a list, with
   * fewer columns. Its choice is saved with the panel under `persistKey`.
   */
  panel?: boolean;
  /** Saves the panel's basket (default "baskets"). */
  persistKey?: string;
  /** The panel's Open in Baskets: go to the page with this basket. */
  onOpenPage?: (basketId: string) => void;
  /**
   * Show in Orders on a sent basket: the Orders blotter filtered to its
   * orders (OrderBlotter's `basketId`). Without it the button is hidden.
   */
  onShowInOrders?: (basketId: string, name: string) => void;
}

const useBasketsCss = () => {
  const targetWindow = useWindow();
  useComponentCssInjection({
    testId: "trading-baskets",
    css: basketsCss,
    window: targetWindow,
  });
};

/**
 * Baskets (the basket-trading boards): the user's drafts and the sent
 * baskets they can see. A draft is sized and checked here, then sent as
 * one order per line; see packages/oms/README.md#baskets. As a page it
 * lists the baskets beside the one selected; as a panel it shows one,
 * picked from a list.
 */
export const Baskets = (props: BasketsProps) => {
  useBasketsCss();
  return (
    <InstrumentLookupProvider>
      <BasketsContent {...props} />
    </InstrumentLookupProvider>
  );
};

const BasketsContent = ({
  className,
  defaultBasketId,
  onOpenPage,
  onShowInOrders,
  panel = false,
  persistKey = "baskets",
  style,
}: BasketsProps) => {
  const { baskets, dataSource } = useBaskets();
  const [pageSelected, setPageSelected] = useState(defaultBasketId);
  const [panelSelected, setPanelSelected] = useComponentSetting(
    "basket",
    defaultBasketId ?? "",
    { persistKey },
  );
  const chosen = panel ? panelSelected || undefined : pageSelected;
  const setChosen = panel ? setPanelSelected : setPageSelected;
  const [creating, setCreating] = useState(false);
  const [checking, setChecking] = useState(false);
  const definitions = useBasketDefinitions();

  // nothing chosen (or it went): the first draft, else the newest basket
  const { drafts, working, done } = basketSections(baskets);
  const fallback = (drafts[0] ?? working[0] ?? done[0])?.basketId;
  const basket = findBasket(baskets, chosen) ?? findBasket(baskets, fallback);
  const { lines, dataSource: lineSource } = useBasketLines(basket?.basketId);
  const actions = useBasketActions(dataSource, lineSource);
  const { setError } = actions;

  // an error belongs to the basket it was about
  // biome-ignore lint/correctness/useExhaustiveDependencies: clear on a change of basket
  useEffect(() => setError(""), [basket?.basketId, setError]);

  const openPage =
    onOpenPage && basket ? () => onOpenPage(basket.basketId) : undefined;
  const newButton = (
    <Button
      appearance="bordered"
      onClick={() => setCreating(true)}
      sentiment="neutral"
    >
      New basket
    </Button>
  );

  const picker = panel ? (
    <Dropdown<string>
      aria-label="Basket"
      bordered
      className={`${classBase}-picker`}
      onSelectionChange={(_e: SyntheticEvent, [id]: string[]) => {
        if (id) setChosen(id);
      }}
      selected={basket ? [basket.basketId] : []}
      value={basket ? basketOptionLabel(basket) : ""}
    >
      {[...drafts, ...working, ...done].map((b) => (
        <Option key={b.basketId} value={b.basketId}>
          {basketOptionLabel(b)}
        </Option>
      ))}
    </Dropdown>
  ) : undefined;

  const detail = !basket ? (
    <div className={`${classBase}-empty`}>
      <p>
        No baskets yet. A basket starts from an index, sized by a USD notional.
      </p>
      {panel ? newButton : null}
    </div>
  ) : isDraft(basket) ? (
    <BasketDraft
      actions={actions}
      basket={basket}
      compact={panel}
      lines={lines}
      onCheckAndSend={() => setChecking(true)}
      onOpenPage={openPage}
      picker={picker}
    />
  ) : (
    <BasketWorking
      actions={actions}
      basket={basket}
      compact={panel}
      lines={lines}
      onOpenPage={openPage}
      onShowInOrders={
        onShowInOrders
          ? () => onShowInOrders(basket.basketId, basket.name)
          : undefined
      }
      picker={picker}
    />
  );

  return (
    <div
      className={[classBase, className].filter(Boolean).join(" ")}
      data-panel={panel || undefined}
      style={style}
    >
      {panel ? (
        detail
      ) : (
        <>
          <div className={`${classBase}-toolbar`}>
            <h2 className={`${classBase}-title`}>Baskets</h2>
            <span className={`${classBase}-spacer`} />
            {newButton}
          </div>
          <div className={`${classBase}-body`}>
            <BasketList
              baskets={baskets}
              onSelect={setChosen}
              selected={basket?.basketId}
            />
            <div className={`${classBase}-detail`}>{detail}</div>
          </div>
        </>
      )}
      {creating ? (
        <NewBasketDialog
          actions={actions}
          definitions={definitions}
          onClose={() => setCreating(false)}
          onCreated={(basketId) => {
            setCreating(false);
            setChosen(basketId);
          }}
        />
      ) : null}
      {checking && basket && isDraft(basket) ? (
        <CheckSendDialog
          actions={actions}
          basket={basket}
          lines={lines}
          onClose={() => setChecking(false)}
          onSent={() => setChecking(false)}
        />
      ) : null}
    </div>
  );
};
