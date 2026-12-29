import { ALGO_STRATEGIES, Side } from "@heswell/trading-schemas";
import {
  Button,
  Dropdown,
  Input,
  Option,
  ToggleButton,
  ToggleButtonGroup,
} from "@salt-ds/core";
import {
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { SelectedInstrument } from "../../instrument-context/selectedInstrument";
import { AccountSelector, useTradingAccounts } from "../AccountSelector";
import { InstrumentPicker } from "../InstrumentPicker";
import {
  type Basket,
  type BasketLine,
  basketTotals,
  formatUsd,
  formatUsdShort,
  formatWeight,
  parseNotional,
  parseWeight,
  sortBasketLines,
  statusLabel,
  weightsShort,
} from "./basketModel";
import { BasketWeightsGrid } from "./BasketWeightsGrid";
import type { BasketActions } from "./useBaskets";

const classBase = "tradingBasketDraft";

/** Whether a key opens Check and send: F9, or Ctrl / Cmd + Enter. */
export const isSendKey = (e: KeyboardEvent) =>
  e.key === "F9" || (e.key === "Enter" && (e.ctrlKey || e.metaKey));

interface CommitInputProps {
  "aria-label": string;
  className?: string;
  placeholder?: string;
  /** The value on the server. */
  value: string;
  /** Shown while not editing (e.g. 10,000,000 for 10m). */
  format?: (value: string) => string;
  /** Write the typed text; resolve false to keep it for correcting. */
  onCommit: (text: string) => Promise<boolean>;
}

/**
 * A header field written on Enter or leaving it; Esc reverts. Follows the
 * server's value while not being edited.
 */
const CommitInput = ({
  "aria-label": ariaLabel,
  className,
  format = (v) => v,
  onCommit,
  placeholder,
  value,
}: CommitInputProps) => {
  const [text, setText] = useState<string>();
  const commit = async () => {
    if (text === undefined) return;
    if (text.trim() === value) {
      setText(undefined);
      return;
    }
    if (await onCommit(text.trim())) setText(undefined);
  };
  return (
    <Input
      bordered
      className={className}
      inputProps={{
        "aria-label": ariaLabel,
        autoComplete: "off",
        onBlur: () => void commit(),
        onChange: (e) => setText(e.target.value),
        onFocus: (e) => e.currentTarget.select(),
        onKeyDown: (e) => {
          if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            void commit();
          } else if (e.key === "Escape" && text !== undefined) {
            e.preventDefault();
            e.stopPropagation();
            setText(undefined);
          }
        },
        placeholder,
      }}
      value={text ?? format(value)}
    />
  );
};

const AddName = ({
  actions,
  basketId,
  onDone,
}: {
  actions: BasketActions;
  basketId: string;
  onDone: () => void;
}) => {
  const [ric, setRic] = useState<string>();
  const [weightText, setWeightText] = useState("1");
  const weight = parseWeight(weightText);
  const valid = ric !== undefined && Number.isFinite(weight) && weight > 0;
  const add = async () => {
    if (!valid || !ric) return;
    const ok = await actions.rpc("addBasketLine", {
      basketId,
      ric,
      weightPct: weight,
    });
    if (ok) onDone();
  };
  return (
    <fieldset
      aria-label="Add a name"
      className={`${classBase}-add`}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onDone();
        } else if (
          e.key === "Enter" &&
          valid &&
          e.target instanceof HTMLInputElement &&
          e.target.getAttribute("aria-label") === "Weight %"
        ) {
          e.preventDefault();
          void add();
        }
      }}
    >
      <InstrumentPicker
        aria-label="Name to add"
        autoFocus
        linked={false}
        onSelect={(instrument: SelectedInstrument) => setRic(instrument.ric)}
        placeholder="Find a name"
        value={ric}
      />
      <Input
        bordered
        className={`${classBase}-addWeight`}
        inputProps={{
          "aria-label": "Weight %",
          autoComplete: "off",
          onChange: (e) => setWeightText(e.target.value),
          onFocus: (e) => e.currentTarget.select(),
        }}
        value={weightText}
      />
      <span className={`${classBase}-unit`}>%</span>
      <Button
        appearance="solid"
        disabled={!valid}
        onClick={() => void add()}
        sentiment="accented"
      >
        Add
      </Button>
      <Button appearance="transparent" onClick={onDone} sentiment="neutral">
        Cancel
      </Button>
      <span className={`${classBase}-note`}>
        An equity in the basket's currency
      </span>
    </fieldset>
  );
};

export interface BasketDraftProps {
  actions: BasketActions;
  basket: Basket;
  lines: readonly BasketLine[];
  /** F9, Ctrl+Enter or the button. */
  onCheckAndSend: () => void;
  /** Delete the draft (asks first). Not in the panel. */
  onDelete?: () => void;
  /** The panel's layout (board 6): fewer columns, no header fields. */
  compact?: boolean;
  /** The panel's basket picker, in place of the name. */
  picker?: ReactNode;
  /** The panel's link to the page. */
  onOpenPage?: () => void;
}

/**
 * A draft basket (the Main and EditWeights boards): its settings, the
 * weights grid and the totals. Every change is written at once; the check
 * runs in Check and send (F9).
 */
export const BasketDraft = ({
  actions,
  basket,
  compact = false,
  lines,
  onCheckAndSend,
  onDelete,
  onOpenPage,
  picker,
}: BasketDraftProps) => {
  const accounts = useTradingAccounts();
  const [adding, setAdding] = useState(false);
  const [keepCash, setKeepCash] = useState(false);
  const sorted = useMemo(() => sortBasketLines(lines), [lines]);
  const totals = basketTotals(basket, lines);
  const short = weightsShort(totals.weightPct);
  const id = basket.basketId;
  const editBasket = (column: string, value: string | number) =>
    actions.edit("baskets", id, column, value);

  // a new shortfall asks again
  const lastWeight = useRef(totals.weightPct);
  useEffect(() => {
    if (totals.weightPct < lastWeight.current - 1e-6) setKeepCash(false);
    lastWeight.current = totals.weightPct;
  }, [totals.weightPct]);

  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (isSendKey(e)) {
      e.preventDefault();
      onCheckAndSend();
    }
  };

  const sendButton = (
    <Button
      appearance="solid"
      onClick={onCheckAndSend}
      sentiment="accented"
      title="F9"
    >
      Check and send
    </Button>
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: F9 and Ctrl+Enter anywhere in the basket
    <div
      className={classBase}
      data-compact={compact || undefined}
      onKeyDown={handleKeyDown}
    >
      {compact ? (
        <div className={`${classBase}-header`}>
          {picker}
          <SideToggle
            onChange={(side) => void editBasket("side", side)}
            side={basket.side}
          />
          <span className={`${classBase}-muted`}>
            {formatUsdShort(basket.notional)} USD
          </span>
          <span className={`${classBase}-spacer`} />
          {sendButton}
        </div>
      ) : (
        <div className={`${classBase}-header`}>
          <CommitInput
            aria-label="Basket name"
            className={`${classBase}-name`}
            onCommit={(text) => editBasket("name", text)}
            value={basket.name}
          />
          <SideToggle
            onChange={(side) => void editBasket("side", side)}
            side={basket.side}
          />
          <span className={`${classBase}-label`}>Notional</span>
          <CommitInput
            aria-label="Notional, USD"
            className={`${classBase}-notional`}
            format={(v) => formatUsd(Number(v))}
            onCommit={async (text) => {
              const notional = parseNotional(text);
              if (!(notional > 0)) {
                actions.setError("Notional: a USD amount such as 10m or 750k");
                return false;
              }
              return editBasket("notional", notional);
            }}
            value={String(basket.notional)}
          />
          <span className={`${classBase}-label`}>USD</span>
          <AccountSelector
            accounts={accounts}
            className={`${classBase}-account`}
            onChange={(account) => void editBasket("account", account)}
            value={basket.account}
          />
          <Dropdown<string>
            aria-label="Strategy"
            bordered
            className={`${classBase}-strategy`}
            onSelectionChange={(_e: SyntheticEvent, [strategy]: string[]) => {
              if (strategy) void editBasket("strategy", strategy);
            }}
            selected={[basket.strategy]}
            value={basket.strategy}
          >
            {ALGO_STRATEGIES.map((s) => (
              <Option key={s} value={s}>
                {s}
              </Option>
            ))}
          </Dropdown>
          <span className={`${classBase}-label`}>until</span>
          <CommitInput
            aria-label="Until"
            className={`${classBase}-until`}
            onCommit={(text) => editBasket("endTime", text)}
            placeholder="close"
            value={basket.endTime}
          />
          <span className={`${classBase}-actions`}>
            {onDelete ? (
              <Button
                appearance="bordered"
                onClick={onDelete}
                sentiment="negative"
              >
                Delete
              </Button>
            ) : null}
            <Button
              appearance="bordered"
              onClick={() => setAdding((a) => !a)}
              sentiment="neutral"
            >
              Add name
            </Button>
            {sendButton}
          </span>
        </div>
      )}
      {adding && !compact ? (
        <AddName
          actions={actions}
          basketId={id}
          onDone={() => setAdding(false)}
        />
      ) : null}
      {short && !keepCash && !compact ? (
        <output className={`${classBase}-banner`}>
          <span>
            <b>Weights add up to {formatWeight(totals.weightPct)}%.</b>{" "}
            {formatUsd(totals.cashUsd)} USD of the notional is not used.
          </span>
          <span className={`${classBase}-spacer`} />
          <Button
            appearance="bordered"
            onClick={() =>
              void actions.rpc("scaleBasketWeights", { basketId: id })
            }
            sentiment="neutral"
          >
            Scale the rest to 100%
          </Button>
          <Button
            appearance="bordered"
            onClick={() => setKeepCash(true)}
            sentiment="neutral"
          >
            Keep as cash
          </Button>
        </output>
      ) : null}
      {actions.error ? (
        <div className={`${classBase}-error`} role="alert">
          {actions.error}
        </div>
      ) : null}
      <BasketWeightsGrid
        compact={compact}
        lines={sorted}
        onLeftOut={(line, leftOut) =>
          actions.edit("lines", line.key, "leftOut", leftOut)
        }
        onStrategy={(line, strategy) =>
          actions.edit("lines", line.key, "strategy", strategy)
        }
        onWeight={(line, weight) =>
          actions.edit("lines", line.key, "weightPct", weight)
        }
      />
      <div className={`${classBase}-footer`}>
        <span className={`${classBase}-status`}>
          {totals.over > 0 ? (
            <span className={`${classBase}-over`}>
              {totals.over} over limit
            </span>
          ) : null}
          {totals.near > 0 ? (
            <span>
              {totals.over > 0 ? "· " : ""}
              {totals.near} near{compact ? "" : " a limit"}
            </span>
          ) : null}
          {!compact && basket.changedCount > 0 ? (
            <span>
              {totals.over + totals.near > 0 ? "· " : ""}
              {basket.changedCount}{" "}
              {basket.changedCount === 1 ? "change" : "changes"} from the index
              ·{" "}
              <button
                className={`${classBase}-link`}
                onClick={() =>
                  void actions.rpc("resetBasketWeights", { basketId: id })
                }
                type="button"
              >
                Reset to index
              </button>
            </span>
          ) : null}
        </span>
        <span className={`${classBase}-spacer`} />
        <span>{totals.names} names</span>
        <span>
          Weights{" "}
          <b data-short={short || undefined}>
            {formatWeight(totals.weightPct)}%
          </b>
        </span>
        {compact ? null : (
          <>
            <span>
              Value <b>{formatUsd(totals.valueUsd)}</b> USD
            </span>
            <span>
              {short ? "Not used" : "Left by rounding"}{" "}
              <b>{formatUsd(totals.cashUsd)}</b> USD
            </span>
          </>
        )}
        {onOpenPage ? (
          <button
            className={`${classBase}-link`}
            onClick={onOpenPage}
            type="button"
          >
            Open in Baskets
          </button>
        ) : null}
      </div>
    </div>
  );
};

const SideToggle = ({
  onChange,
  side,
}: {
  onChange: (side: Side) => void;
  side: Side;
}) => (
  <ToggleButtonGroup
    aria-label="Side"
    className={`${classBase}-side`}
    data-side={side}
    onChange={(e: SyntheticEvent<HTMLButtonElement>) =>
      onChange(e.currentTarget.value as Side)
    }
    value={side}
  >
    <ToggleButton value={Side.Buy}>Buy</ToggleButton>
    <ToggleButton value={Side.Sell}>Sell</ToggleButton>
  </ToggleButtonGroup>
);

/** "UK 100 buy · Draft" for the panel's picker. */
export const basketOptionLabel = (basket: Basket) =>
  `${basket.name} · ${statusLabel(basket.status)}`;
