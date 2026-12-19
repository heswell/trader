import { type BasketWeighting, Side } from "@heswell/trading-schemas";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogHeader,
  FormField,
  FormFieldHelperText,
  FormFieldLabel,
  Input,
  ToggleButton,
  ToggleButtonGroup,
} from "@salt-ds/core";
import {
  type KeyboardEvent,
  type SyntheticEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTradingRows } from "../../data/useTradingRows";
import { AccountSelector, useSelectedAccount } from "../AccountSelector";
import { formatUsd, parseNotional } from "./basketModel";
import type { BasketActions, BasketDefinitionRow } from "./useBaskets";

const classBase = "tradingNewBasket";

export interface NewBasketDialogProps {
  actions: BasketActions;
  definitions: readonly BasketDefinitionRow[];
  onClose: () => void;
  onCreated: (basketId: string) => void;
}

const WEIGHT_LABEL: Record<string, string> = {
  "Simulated market value": "By market value (simulated)",
  File: "From the definitions file",
};

/** "Largest is JMAT.L at 5.56%, 556,070 USD." for the chosen index and notional. */
const useSizingHint = (
  definitionId: string,
  notional: number,
  weights: BasketWeighting,
) => {
  const { rows } = useTradingRows("basketConstituents", {
    columns: ["key", "basketId", "ric", "weight"],
    filter: `basketId = "${definitionId}"`,
    rowCount: 500,
    enabled: definitionId !== "",
  });
  return useMemo(() => {
    if (rows.length === 0 || !(notional > 0)) return "";
    if (weights === "equal") {
      const pct = 100 / rows.length;
      return `Each name ${pct.toFixed(2)}%, ${formatUsd((notional * pct) / 100)} USD before rounding to the lot.`;
    }
    const largest = rows.reduce((a, b) =>
      Number(b.weight) > Number(a.weight) ? b : a,
    );
    const pct = Number(largest.weight) * 100;
    return `Largest is ${String(largest.ric)} at ${pct.toFixed(2)}%, ${formatUsd((notional * pct) / 100)} USD.`;
  }, [notional, rows, weights]);
};

/**
 * New basket (the NewBasket board): the index, name, side, USD notional
 * (`10m` shorthand), account and starting weights. Creates a draft:
 * nothing is sent. Enter creates, Esc cancels.
 */
export const NewBasketDialog = ({
  actions,
  definitions,
  onClose,
  onCreated,
}: NewBasketDialogProps) => {
  const [definitionId, setDefinitionId] = useState(
    definitions[0]?.basketId ?? "",
  );
  const [side, setSide] = useState<Side>(Side.Buy);
  const [name, setName] = useState("");
  const [notionalText, setNotionalText] = useState("10m");
  const [weights, setWeights] = useState<BasketWeighting>("index");
  const [account, setAccount, accounts] = useSelectedAccount();
  const [sending, setSending] = useState(false);
  const notionalRef = useRef<HTMLInputElement>(null);
  const definition =
    definitions.find((d) => d.basketId === definitionId) ?? definitions[0];
  const notional = parseNotional(notionalText);
  const notionalValid = Number.isFinite(notional) && notional > 0;
  const defaultName = definition
    ? `${definition.name} ${side === Side.Sell ? "sell" : "buy"}`
    : "";
  const hint = useSizingHint(definition?.basketId ?? "", notional, weights);
  const canCreate = Boolean(definition) && notionalValid && !sending;

  const create = async () => {
    if (!canCreate || !definition) return;
    setSending(true);
    const result = await actions.rpc("createBasket", {
      definitionId: definition.basketId,
      name: name.trim() || defaultName,
      side,
      notional,
      ...(account ? { account } : {}),
      ...(weights === "equal" ? { weights } : {}),
    });
    setSending(false);
    if (result) onCreated(result.basketId);
  };

  const handleIndexKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const index = definitions.findIndex((d) => d.basketId === definitionId);
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const next =
      definitions[Math.min(definitions.length - 1, Math.max(0, index + step))];
    if (!next) return;
    setDefinitionId(next.basketId);
    e.currentTarget
      .querySelector<HTMLElement>(`[data-definition-id="${next.basketId}"]`)
      ?.focus();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    if (
      e.key === "Enter" &&
      (e.ctrlKey || e.metaKey || target.tagName === "INPUT")
    ) {
      e.preventDefault();
      void create();
    }
  };

  return (
    <Dialog
      className={classBase}
      initialFocus={notionalRef}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
      size="medium"
    >
      <DialogHeader disableAccent header="New basket" />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Enter anywhere in the form creates */}
      <div onKeyDown={handleKeyDown}>
        <DialogContent className={`${classBase}-content`}>
          <div
            aria-label="Index"
            className={`${classBase}-indices`}
            onKeyDown={handleIndexKeyDown}
            role="radiogroup"
          >
            <div className={`${classBase}-indexHead`} aria-hidden>
              <span>Index</span>
              <span>Names</span>
              <span>Trades in</span>
              <span>Weights</span>
            </div>
            {definitions.map((d) => {
              const checked = d.basketId === definition?.basketId;
              return (
                // biome-ignore lint/a11y/useSemanticElements: a row of four columns, not a native radio
                // biome-ignore lint/a11y/useKeyWithClickEvents: the radiogroup handles the arrow keys
                <div
                  aria-checked={checked}
                  className={`${classBase}-index`}
                  data-definition-id={d.basketId}
                  key={d.basketId}
                  onClick={() => setDefinitionId(d.basketId)}
                  role="radio"
                  tabIndex={checked ? 0 : -1}
                >
                  <b>{d.name}</b>
                  <span>{d.constituentCount}</span>
                  <span>{d.currency}</span>
                  <span>{WEIGHT_LABEL[d.weightSource] ?? d.weightSource}</span>
                </div>
              );
            })}
          </div>
          <div className={`${classBase}-fields`}>
            <FormField>
              <FormFieldLabel>Name</FormFieldLabel>
              <Input
                inputProps={{
                  "aria-label": "Name",
                  autoComplete: "off",
                  maxLength: 64,
                  onChange: (e) => setName(e.target.value),
                  placeholder: defaultName,
                }}
                value={name}
              />
            </FormField>
            <FormField>
              <FormFieldLabel>Side</FormFieldLabel>
              <ToggleButtonGroup
                aria-label="Side"
                onChange={(e: SyntheticEvent<HTMLButtonElement>) =>
                  setSide(e.currentTarget.value as Side)
                }
                value={side}
              >
                <ToggleButton value={Side.Buy}>Buy</ToggleButton>
                <ToggleButton value={Side.Sell}>Sell</ToggleButton>
              </ToggleButtonGroup>
            </FormField>
            <FormField validationStatus={notionalValid ? undefined : "error"}>
              <FormFieldLabel>Notional, USD</FormFieldLabel>
              <Input
                inputProps={{
                  "aria-label": "Notional, USD",
                  autoComplete: "off",
                  onChange: (e) => setNotionalText(e.target.value),
                }}
                inputRef={notionalRef}
                value={notionalText}
              />
              <FormFieldHelperText>
                {notionalValid
                  ? `${formatUsd(notional)} USD`
                  : "A USD amount: 10m, 750k, 2,500,000"}
              </FormFieldHelperText>
            </FormField>
            <FormField>
              <FormFieldLabel>Account</FormFieldLabel>
              <AccountSelector
                accounts={accounts}
                onChange={setAccount}
                value={account}
              />
            </FormField>
            <FormField className={`${classBase}-weights`}>
              <FormFieldLabel>Start from</FormFieldLabel>
              <ToggleButtonGroup
                aria-label="Start from"
                onChange={(e: SyntheticEvent<HTMLButtonElement>) =>
                  setWeights(e.currentTarget.value as BasketWeighting)
                }
                value={weights}
              >
                <ToggleButton value="index">Index weights</ToggleButton>
                <ToggleButton value="equal">Equal weights</ToggleButton>
              </ToggleButtonGroup>
            </FormField>
          </div>
          <p className={`${classBase}-hint`}>{hint}</p>
          {actions.error ? (
            <p className={`${classBase}-error`} role="alert">
              {actions.error}
            </p>
          ) : null}
        </DialogContent>
        <DialogActions className={`${classBase}-actions`}>
          <span className={`${classBase}-note`}>Nothing is sent yet</span>
          <Button appearance="bordered" onClick={onClose} sentiment="neutral">
            Cancel
          </Button>
          <Button
            appearance="solid"
            disabled={!canCreate}
            onClick={() => void create()}
            sentiment="accented"
          >
            Create draft
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
};
