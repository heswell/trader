import { Side } from "@heswell/trading-schemas";
import type { ReactNode } from "react";
import { formatQuantity } from "../../utils/formatting";
import { OrderStatusBadge } from "../OrderStatusBadge";
import { type Basket, type BasketLine, statusLabel } from "./basketModel";

const classBase = "tradingBasketSent";

const signed = (bps: number) =>
  `${bps > 0 ? "+" : bps < 0 ? "−" : ""}${Math.abs(bps).toFixed(1)}`;

const LINE_STATUS: Record<string, string> = {
  PENDING: "Waiting to send",
  NOT_SENT: "Not sent",
};

export interface BasketSentProps {
  basket: Basket;
  lines: readonly BasketLine[];
  /** The panel's basket picker, in place of the name. */
  picker?: ReactNode;
  onOpenPage?: () => void;
}

/**
 * A sent basket: progress, slippage and each line's order, read-only.
 * Lines not filled come first.
 */
export const BasketSent = ({
  basket,
  lines,
  onOpenPage,
  picker,
}: BasketSentProps) => {
  const sent = lines
    .filter((l) => !l.leftOut)
    .sort(
      (a, b) =>
        Number(b.lineStatus === "REJECTED") -
          Number(a.lineStatus === "REJECTED") ||
        b.valueUsd - a.valueUsd ||
        a.ric.localeCompare(b.ric),
    );
  const filled = Math.round(basket.filledPct);
  return (
    <div className={classBase}>
      <div className={`${classBase}-header`}>
        {picker ?? <b className={`${classBase}-name`}>{basket.name}</b>}
        <span className={`${classBase}-side`} data-side={basket.side}>
          {basket.side === Side.Sell ? "SELL" : "BUY"}
        </span>
        <span className={`${classBase}-status`}>
          {statusLabel(basket.status)}
        </span>
      </div>
      <div className={`${classBase}-summary`}>
        <div className={`${classBase}-progress`}>
          <span>
            <b>{filled}% filled</b>
            <span className={`${classBase}-muted`}>
              schedule {Math.round(basket.targetPct)}%
            </span>
          </span>
          <span className={`${classBase}-track`}>
            <i style={{ width: `${Math.min(100, filled)}%` }} />
            <em style={{ left: `${Math.min(100, basket.targetPct)}%` }} />
          </span>
        </div>
        <dl>
          <dt>Slippage</dt>
          <dd>{signed(basket.slippageBps)} bps</dd>
          <dt>Rejected</dt>
          <dd data-bad={basket.rejectedCount > 0 || undefined}>
            {basket.rejectedCount}
          </dd>
        </dl>
      </div>
      <div className={`${classBase}-lines`}>
        <table aria-label="Basket orders">
          <thead>
            <tr>
              <th scope="col">RIC</th>
              <th scope="col">Status</th>
              <th className={`${classBase}-num`} scope="col">
                Filled
              </th>
              <th className={`${classBase}-num`} scope="col">
                Quantity
              </th>
              <th className={`${classBase}-num`} scope="col">
                Slip bps
              </th>
            </tr>
          </thead>
          <tbody>
            {sent.map((line) => (
              <tr aria-label={line.ric} key={line.ric}>
                <td>{line.ric}</td>
                <td>
                  {LINE_STATUS[line.lineStatus] ?? (
                    <OrderStatusBadge
                      status={line.lineStatus}
                      text={line.text}
                    />
                  )}
                </td>
                <td className={`${classBase}-num`}>
                  {formatQuantity(line.filledQty)}
                </td>
                <td className={`${classBase}-num`}>
                  {formatQuantity(line.quantity)}
                </td>
                <td className={`${classBase}-num`}>
                  {line.filledQty > 0 ? signed(line.slippageBps) : "–"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className={`${classBase}-footer`}>
        <span>{sent.length} names</span>
        <span className={`${classBase}-spacer`} />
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
