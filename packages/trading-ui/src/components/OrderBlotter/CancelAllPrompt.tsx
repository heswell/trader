import { Button } from "@salt-ds/core";
import { useComponentCssInjection } from "@salt-ds/styles";
import { useWindow } from "@salt-ds/window";
import { Prompt } from "@vuu-ui/vuu-ui-controls";
import { useEffect, useRef } from "react";
import cancelAllPromptCss from "./CancelAllPrompt.css";
import type { WorkingOrderSummary } from "./useWorkingOrderSummary";

const classBase = "tradingCancelAllPrompt";

export interface CancelAllPromptProps {
  onCancel: () => void;
  onConfirm: () => void;
  /** Cancel all for one instrument (the ladder); default: every instrument. */
  ric?: string;
  /**
   * The account cancelAll is sent with. The server then cancels everyone's
   * orders on it, not only the user's.
   */
  account?: string;
  summary: WorkingOrderSummary;
}

const ordersLabel = (n: number) => `${n} ${n === 1 ? "order" : "orders"}`;

/**
 * "Are you sure" before Cancel all, in the blotter and the ladder. Says how
 * many working orders it covers: the user's in every instrument, listed per
 * RIC, or with `ric` the ones in that instrument. Focus starts on the safe button, Keep orders; Esc and
 * the close button keep the orders too.
 */
export const CancelAllPrompt = ({
  onCancel,
  onConfirm,
  ric: onlyRic,
  account,
  summary: { byRic, count, others },
}: CancelAllPromptProps) => {
  useComponentCssInjection({
    testId: "trading-cancel-all-prompt",
    css: cancelAllPromptCss,
    window: useWindow(),
  });
  const keepRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // after the Dialog has moved focus into itself
    const timer = setTimeout(() => keepRef.current?.focus(), 50);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Prompt
      className={classBase}
      customAction={
        <>
          <Button
            appearance="bordered"
            onClick={onCancel}
            ref={keepRef}
            sentiment="neutral"
          >
            Keep orders
          </Button>
          <Button appearance="solid" onClick={onConfirm} sentiment="negative">
            Cancel {ordersLabel(count)}
          </Button>
        </>
      }
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      open
      showCancelButton={false}
      showConfirmButton={false}
      status="error"
      title="Cancel all orders?"
    >
      {onlyRic ? (
        <p className={`${classBase}-text`}>
          This sends a cancel for{" "}
          <strong>
            {count === 1
              ? `the 1 working order in ${onlyRic}`
              : `all ${count} working orders in ${onlyRic}`}
          </strong>
          {account ? ` on account ${account}` : ""}, including stops waiting to
          trigger and algo orders, which stop slicing.
          {others > 0 ? (
            <>
              {" "}
              <strong>
                {others === count
                  ? count === 1
                    ? "It was"
                    : "All were"
                  : others === 1
                    ? "1 was"
                    : `${others} were`}{" "}
                placed by someone else.
              </strong>
            </>
          ) : null}
        </p>
      ) : (
        <p className={`${classBase}-text`}>
          This sends a cancel for{" "}
          <strong>
            {count === 1
              ? "your 1 working order"
              : `all ${count} of your working orders`}
          </strong>
          , in every instrument, not only the rows in this view. Algo orders
          stop slicing.
        </p>
      )}
      {!onlyRic && byRic.length > 0 ? (
        <ul
          aria-label="Working orders by instrument"
          className={`${classBase}-rics`}
        >
          {byRic.map(({ ric, count: n }) => (
            <li className={`${classBase}-ric`} key={ric}>
              {n > 1 ? `${ric} ×${n}` : ric}
            </li>
          ))}
        </ul>
      ) : null}
    </Prompt>
  );
};
