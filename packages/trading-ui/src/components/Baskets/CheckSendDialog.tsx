import {
  BasketCheckState,
  type BasketCheckLine,
  type BasketCheckResponse,
  basketLineKey,
  Side,
} from "@heswell/trading-schemas";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogHeader,
} from "@salt-ds/core";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { formatQuantity } from "../../utils/formatting";
import { useTradingAccounts } from "../AccountSelector";
import {
  BASKET_SEND_RATE,
  type Basket,
  type BasketLine,
  basketTotals,
  formatUsd,
  sendDuration,
} from "./basketModel";
import { isSendKey } from "./BasketDraft";
import type { BasketActions } from "./useBaskets";

const classBase = "tradingCheckSend";

export interface CheckSendDialogProps {
  actions: BasketActions;
  basket: Basket;
  lines: readonly BasketLine[];
  onClose: () => void;
  /** After sendBasket was accepted. */
  onSent: () => void;
}

/** A sentence: ends with a full stop. */
const sentence = (text: string) =>
  /[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`;

/** Names listed in a group before "and N more". */
const MAX_NAMES = 6;

const namesText = (rics: readonly string[]) =>
  rics.length <= MAX_NAMES
    ? rics.join(", ")
    : `${rics.slice(0, MAX_NAMES).join(", ")} and ${rics.length - MAX_NAMES} more`;

/** Cut to the largest whole lot within `maxQty`. */
const lotCut = (maxQty: number, line?: BasketLine) => {
  const lot = line?.lotSize ?? 1;
  return Math.floor(maxQty / lot) * lot;
};

/**
 * Blocked lines with the same cause: one limit (the same largest quantity)
 * or the same reason. They are cut to what the limit allows, or left out,
 * one by one or all together.
 */
const BlockedGroup = ({
  checks,
  lineOf,
  onCut,
  onLeaveOut,
}: {
  checks: readonly BasketCheckLine[];
  lineOf: (ric: string) => BasketLine | undefined;
  onCut: (cuts: readonly (readonly [string, number])[]) => void;
  onLeaveOut: (rics: readonly string[]) => void;
}) => {
  const [check] = checks;
  const rics = checks.map((c) => c.ric);
  const single = checks.length === 1;
  const maxQty = check.maxQty;
  const overLimit = maxQty !== undefined;
  const cuts = overLimit
    ? checks.flatMap((c) => {
        const line = lineOf(c.ric);
        const cut = lotCut(maxQty, line);
        return cut > 0 && line && cut < line.quantity
          ? [[c.ric, cut] as const]
          : [];
      })
    : [];
  const title = single
    ? `${check.ric} ${overLimit ? "is over a limit" : "cannot be sent"}`
    : `${checks.length} names ${overLimit ? "are over a limit" : "cannot be sent"}`;
  const line = single ? lineOf(check.ric) : undefined;
  const sizes = checks.map((c) => {
    const quantity = lineOf(c.ric)?.quantity;
    return quantity ? `${c.ric} ${formatQuantity(quantity)}` : c.ric;
  });
  return (
    <fieldset aria-label={title} className={`${classBase}-blocked`}>
      <b>{title}</b>
      <p>
        {single || !overLimit
          ? sentence(check.text)
          : `Each is over a limit that allows ${formatQuantity(maxQty)} shares.`}
        {line && line.quantity > 0
          ? ` The line is ${formatQuantity(line.quantity)} shares.`
          : ""}
        {overLimit ? " A basket never overrides a limit." : ""}
      </p>
      {single ? null : (
        <p className={`${classBase}-names`}>{namesText(sizes)}</p>
      )}
      <div className={`${classBase}-choices`}>
        {cuts.length > 0 && maxQty !== undefined ? (
          <Button
            appearance="bordered"
            onClick={() => onCut(cuts)}
            sentiment="neutral"
          >
            {single || cuts.length < checks.length
              ? `Cut to ${formatQuantity(cuts[0][1])}`
              : `Cut all to ${formatQuantity(lotCut(maxQty))}`}
          </Button>
        ) : null}
        <Button
          appearance="bordered"
          onClick={() => onLeaveOut(rics)}
          sentiment="neutral"
        >
          {single ? "Leave out" : `Leave out all ${checks.length}`}
        </Button>
      </div>
    </fieldset>
  );
};

/** Blocked lines grouped by their limit (else their reason), in order. */
const byCause = (checks: readonly BasketCheckLine[]) => {
  const groups = new Map<string, BasketCheckLine[]>();
  for (const check of checks) {
    const key =
      check.maxQty !== undefined ? `max:${check.maxQty}` : `text:${check.text}`;
    const group = groups.get(key);
    if (group) group.push(check);
    else groups.set(key, [check]);
  }
  return [...groups.values()];
};

/**
 * Check and send (the CheckSend board): what will be sent, the check of
 * the whole basket, and the lines over a limit, each cut or left out here.
 * Opens with focus on Keep editing; F9 (or Ctrl+Enter) sends, Esc goes
 * back. The check runs again after each change, and once more on send.
 */
export const CheckSendDialog = ({
  actions,
  basket,
  lines,
  onClose,
  onSent,
}: CheckSendDialogProps) => {
  const accounts = useTradingAccounts();
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  const [result, setResult] = useState<BasketCheckResponse>();
  const [checking, setChecking] = useState(false);
  const [sending, setSending] = useState(false);
  const { rpc } = actions;
  const id = basket.basketId;

  // check on open, and again whenever a change clears the check
  const inFlight = useRef(false);
  const runCheck = useCallback(() => {
    if (inFlight.current) return;
    inFlight.current = true;
    setChecking(true);
    void rpc("checkBasket", { basketId: id }).then((response) => {
      inFlight.current = false;
      setChecking(false);
      if (response) setResult(response);
    });
  }, [id, rpc]);
  const cleared = basket.checkState === BasketCheckState.None;
  const opened = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: lastUpdate: each change to the basket
  useEffect(() => {
    if (!opened.current || cleared) runCheck();
    opened.current = true;
  }, [cleared, basket.lastUpdate, runCheck]);

  const totals = basketTotals(basket, lines);
  const orders = lines.filter((l) => !l.leftOut && l.quantity > 0).length;
  const blockedLines =
    result?.lines.filter((l) => l.state === BasketCheckState.Blocked) ?? [];
  const warningLines =
    result?.lines.filter((l) => l.state === BasketCheckState.Warning) ?? [];
  const state = result?.state;
  const canSend =
    !checking &&
    !sending &&
    state !== undefined &&
    state !== BasketCheckState.Blocked &&
    orders > 0;
  const account = accounts.find((a) => a.account === basket.account);
  const lineOf = (ric: string) => lines.find((l) => l.ric === ric);

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    const sent = await rpc("sendBasket", {
      basketId: id,
      ...(state === BasketCheckState.Warning ? { confirmed: true } : {}),
    });
    setSending(false);
    if (sent) onSent();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (isSendKey(e)) {
      e.preventDefault();
      void send();
    }
  };

  const edit = (ric: string, column: string, value: number | boolean) =>
    void actions.edit("lines", basketLineKey(id, ric), column, value);

  const side = basket.side === Side.Sell ? "Sell" : "Buy";
  const until = basket.endTime ? `until ${basket.endTime}` : "to the close";

  return (
    <Dialog
      className={classBase}
      initialFocus={keepEditingRef}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
      size="medium"
    >
      <DialogHeader disableAccent header={`${side} ${basket.name}?`} />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: F9 anywhere in the dialog sends */}
      <div onKeyDown={handleKeyDown}>
        <DialogContent className={`${classBase}-content`}>
          <dl className={`${classBase}-facts`}>
            <dt>Orders</dt>
            <dd>
              {orders}, {basket.strategy} {until}
            </dd>
            <dt>Value</dt>
            <dd>{formatUsd(totals.valueUsd)} USD</dd>
            <dt>Account</dt>
            <dd>
              {account?.name
                ? `${basket.account} · ${account.name}`
                : basket.account}
            </dd>
            <dt>Sending</dt>
            <dd>
              {BASKET_SEND_RATE} orders a second, {sendDuration(orders)}
            </dd>
          </dl>
          <div aria-live="polite" className={`${classBase}-result`}>
            {checking && !result ? <p>Checking the basket…</p> : null}
            {result?.messages.map((text) => (
              <p
                className={`${classBase}-message`}
                data-state={state}
                key={text}
              >
                {text}
              </p>
            ))}
            {byCause(blockedLines).map((checks) => (
              <BlockedGroup
                checks={checks}
                key={checks[0].ric}
                lineOf={lineOf}
                onCut={(cuts) => {
                  for (const [ric, qty] of cuts) edit(ric, "capQty", qty);
                }}
                onLeaveOut={(rics) => {
                  for (const ric of rics) edit(ric, "leftOut", true);
                }}
              />
            ))}
            {byCause(warningLines).map((checks) => (
              <p className={`${classBase}-warning`} key={checks[0].ric}>
                {checks.length === 1
                  ? `${checks[0].ric}: ${sentence(checks[0].text)}`
                  : `${checks[0].text.trim().replace(/[.!?]$/, "")} for ${checks.length} names: ${namesText(checks.map((c) => c.ric))}.`}{" "}
                No action needed.
              </p>
            ))}
            {state === BasketCheckState.Ok && !checking ? (
              <p className={`${classBase}-ok`}>
                Every line is within its limits.
              </p>
            ) : null}
            {actions.error ? (
              <p className={`${classBase}-error`} role="alert">
                {actions.error}
              </p>
            ) : null}
          </div>
        </DialogContent>
        <DialogActions className={`${classBase}-actions`}>
          <span className={`${classBase}-keys`}>F9 sends · Esc goes back</span>
          <Button
            appearance="bordered"
            onClick={onClose}
            ref={keepEditingRef}
            sentiment="neutral"
          >
            Keep editing
          </Button>
          <Button
            appearance="solid"
            disabled={!canSend}
            onClick={() => void send()}
            sentiment="accented"
          >
            {sending ? "Sending…" : `Send ${orders} orders`}
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
};
