import {
  BasketStatus,
  isFinishedBasket,
  RpcName,
  Side,
} from "@heswell/trading-schemas";
import { Button, ToggleButton, ToggleButtonGroup } from "@salt-ds/core";
import { type ReactNode, type SyntheticEvent, useState } from "react";
import { formatPrice, formatQuantity } from "../../utils/formatting";
import { useInstrumentLookup } from "../InstrumentLookup";
import { CancelAllPrompt } from "../OrderBlotter/CancelAllPrompt";
import { OrderStatusBadge } from "../OrderStatusBadge";
import {
  type Basket,
  type BasketLine,
  type BasketLineFilter,
  formatBps,
  formatUsd,
  formatUsdShort,
  lineCounts,
  lineState,
  lineStatusLabel,
  sentLines,
  sentSummary,
  slippageCostUsd,
  statusLabel,
} from "./basketModel";
import type { BasketActions } from "./useBaskets";

const classBase = "tradingBasketWorking";

/** A cost with a real minus sign, as the bps figures have: −6. */
const signedUsd = (usd: number) =>
  `${Math.round(usd) < 0 ? "−" : ""}${formatUsd(Math.abs(usd))}`;

const FILTERS: readonly { id: BasketLineFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "working", label: "Working" },
  { id: "filled", label: "Filled" },
  { id: "rejected", label: "Rejected" },
];

export interface BasketWorkingProps {
  actions: BasketActions;
  basket: Basket;
  lines: readonly BasketLine[];
  /** The panel layout (board 6): fewer columns and figures. */
  compact?: boolean;
  /** The panel's basket picker, in place of the name. */
  picker?: ReactNode;
  /** Delete it once finished (asks first). Not in the panel. */
  onDelete?: () => void;
  onOpenPage?: () => void;
  /** Show in Orders: the Orders blotter filtered to this basket. */
  onShowInOrders?: () => void;
}

/**
 * A sent basket (the Live board): progress against the schedule, slippage
 * to arrival, and each line's order, rejected lines first with Retry and
 * Leave out. Cancel the rest cancels the working orders and drops the lines
 * not sent yet, after the same prompt as Cancel all in Orders.
 */
export const BasketWorking = ({
  actions,
  basket,
  compact = false,
  lines,
  onDelete,
  onOpenPage,
  onShowInOrders,
  picker,
}: BasketWorkingProps) => {
  const lookup = useInstrumentLookup();
  const [filter, setFilter] = useState<BasketLineFilter>("all");
  const [cancelling, setCancelling] = useState(false);
  const { basketId } = basket;
  const sent = sentLines(lines);
  const counts = lineCounts(sent);
  const shown =
    filter === "all" ? sent : sent.filter((l) => lineState(l) === filter);
  const finished = isFinishedBasket(basket.status);
  const canRetry = basket.status !== BasketStatus.Cancelled;
  const filled = Math.round(basket.filledPct);
  const schedule = Math.round(basket.targetPct);
  const leftOut = lines.filter((l) => l.leftOut).length;

  const retry = (rics?: readonly string[]) =>
    void actions.rpc(RpcName.RetryBasketLines, {
      basketId,
      ...(rics ? { rics: rics.join(",") } : {}),
    });
  const leaveOut = (rics?: readonly string[]) =>
    void actions.rpc(RpcName.LeaveOutBasketLines, {
      basketId,
      ...(rics ? { rics: rics.join(",") } : {}),
    });

  const sideLabel = basket.side === Side.Sell ? "SELL" : "BUY";
  const progress = (
    <div className={`${classBase}-progress`}>
      <span>
        <b>{filled}% filled</b>
        <span className={`${classBase}-muted`}>
          {compact ? "schedule" : `${basket.strategy} schedule`} {schedule}%
        </span>
      </span>
      <span
        aria-label={`${filled}% filled, schedule ${schedule}%`}
        className={`${classBase}-track`}
        role="img"
      >
        <i style={{ width: `${Math.min(100, basket.filledPct)}%` }} />
        {finished ? null : (
          <em style={{ left: `${Math.min(100, basket.targetPct)}%` }} />
        )}
      </span>
    </div>
  );

  return (
    <div className={classBase} data-compact={compact || undefined}>
      <div className={`${classBase}-header`}>
        {picker ?? <b className={`${classBase}-name`}>{basket.name}</b>}
        <span className={`${classBase}-side`} data-side={basket.side}>
          {sideLabel}
        </span>
        {compact ? null : (
          <span className={`${classBase}-muted`}>{sentSummary(basket)}</span>
        )}
        <span className={`${classBase}-spacer`} />
        {!compact && onShowInOrders ? (
          <Button
            appearance="bordered"
            onClick={onShowInOrders}
            sentiment="neutral"
          >
            Show in Orders
          </Button>
        ) : null}
        {finished ? (
          compact ? null : (
            <>
              <span className={`${classBase}-muted`}>
                {statusLabel(basket.status)}
              </span>
              {onDelete ? (
                <Button
                  appearance="bordered"
                  onClick={onDelete}
                  sentiment="negative"
                >
                  Delete
                </Button>
              ) : null}
            </>
          )
        ) : (
          <Button
            appearance="bordered"
            onClick={() => setCancelling(true)}
            sentiment="negative"
          >
            Cancel the rest
          </Button>
        )}
      </div>
      <div className={`${classBase}-summary`}>
        {progress}
        <dl>
          {compact ? null : (
            <>
              <dt>Filled value</dt>
              <dd>
                {formatUsdShort(basket.filledValueUsd)} of{" "}
                {formatUsdShort(basket.sentValueUsd)} USD
              </dd>
            </>
          )}
          <dt>{compact ? "Slippage" : "Slippage to arrival"}</dt>
          <dd>{formatBps(basket.slippageBps)} bps</dd>
          {compact ? (
            <>
              <dt>Rejected</dt>
              <dd data-bad={basket.rejectedCount > 0 || undefined}>
                {basket.rejectedCount}
              </dd>
            </>
          ) : (
            <>
              <dt>Cost of slippage</dt>
              <dd>{signedUsd(slippageCostUsd(basket))} USD</dd>
            </>
          )}
        </dl>
      </div>
      {compact ? null : (
        <div className={`${classBase}-filters`}>
          <ToggleButtonGroup
            aria-label="Show"
            onChange={(e: SyntheticEvent<HTMLButtonElement>) =>
              setFilter(e.currentTarget.value as BasketLineFilter)
            }
            value={filter}
          >
            {FILTERS.map(({ id, label }) => (
              <ToggleButton key={id} value={id}>
                {label} {counts[id]}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          {counts.rejected > 1 && canRetry ? (
            <>
              <span className={`${classBase}-spacer`} />
              <Button
                appearance="bordered"
                onClick={() => retry()}
                sentiment="neutral"
              >
                Retry all {counts.rejected}
              </Button>
              <Button
                appearance="bordered"
                onClick={() => leaveOut()}
                sentiment="neutral"
              >
                Leave out all {counts.rejected}
              </Button>
            </>
          ) : null}
        </div>
      )}
      {actions.error ? (
        <p className={`${classBase}-error`} role="alert">
          {actions.error}
        </p>
      ) : null}
      <div className={`${classBase}-lines`}>
        <table aria-label="Basket orders">
          <thead>
            <tr>
              <th scope="col">RIC</th>
              {compact ? null : <th scope="col">Name</th>}
              <th scope="col">Status</th>
              {compact ? null : (
                <th className={`${classBase}-num`} scope="col">
                  Quantity
                </th>
              )}
              <th
                className={compact ? `${classBase}-num` : undefined}
                scope="col"
              >
                Filled
              </th>
              {compact ? null : (
                <>
                  <th className={`${classBase}-num`} scope="col">
                    Arrival
                  </th>
                  <th className={`${classBase}-num`} scope="col">
                    Avg price
                  </th>
                </>
              )}
              <th className={`${classBase}-num`} scope="col">
                {compact ? "Slip bps" : "Slippage bps"}
              </th>
              {compact ? null : <th scope="col">Order</th>}
            </tr>
          </thead>
          <tbody>
            {shown.map((line) => {
              const instrument = lookup.get(line.ric);
              const rejected = lineState(line) === "rejected";
              const label = lineStatusLabel(line);
              const pct =
                line.quantity > 0 ? (line.filledQty / line.quantity) * 100 : 0;
              return (
                <tr
                  aria-label={line.ric}
                  data-left-out={line.leftOut || undefined}
                  data-rejected={rejected || undefined}
                  key={line.ric}
                >
                  <th scope="row">{line.ric}</th>
                  {compact ? null : (
                    <td className={`${classBase}-muted`}>
                      {instrument?.description ?? ""}
                    </td>
                  )}
                  <td>
                    {label ? (
                      <span
                        className={`${classBase}-lineStatus`}
                        data-tone={rejected ? "error" : undefined}
                        title={line.text || undefined}
                      >
                        {label}
                      </span>
                    ) : (
                      <OrderStatusBadge
                        status={line.lineStatus}
                        text={line.text}
                      />
                    )}
                  </td>
                  {compact ? null : (
                    <td className={`${classBase}-num`}>
                      {formatQuantity(line.quantity)}
                    </td>
                  )}
                  <td className={compact ? `${classBase}-num` : undefined}>
                    {rejected && canRetry ? (
                      <span className={`${classBase}-actions`}>
                        <button
                          aria-label={`Retry ${line.ric}`}
                          className={`${classBase}-link`}
                          onClick={() => retry([line.ric])}
                          type="button"
                        >
                          Retry
                        </button>
                        {" · "}
                        <button
                          aria-label={`Leave out ${line.ric}`}
                          className={`${classBase}-link`}
                          onClick={() => leaveOut([line.ric])}
                          type="button"
                        >
                          Leave out
                        </button>
                      </span>
                    ) : compact ? (
                      line.filledQty > 0 ? (
                        formatQuantity(line.filledQty)
                      ) : (
                        "–"
                      )
                    ) : (
                      <span className={`${classBase}-filled`}>
                        <span className={`${classBase}-track`}>
                          <i
                            data-done={pct >= 100 || undefined}
                            style={{ width: `${Math.min(100, pct)}%` }}
                          />
                        </span>
                        {formatQuantity(line.filledQty)}
                      </span>
                    )}
                  </td>
                  {compact ? null : (
                    <>
                      <td className={`${classBase}-num`}>
                        {line.arrivalPrice > 0
                          ? formatPrice(line.arrivalPrice, instrument)
                          : "–"}
                      </td>
                      <td className={`${classBase}-num`}>
                        {line.filledQty > 0
                          ? formatPrice(line.avgPx, instrument)
                          : "–"}
                      </td>
                    </>
                  )}
                  <td
                    className={`${classBase}-num`}
                    data-tone={
                      line.filledQty > 0 && line.slippageBps > 0
                        ? "cost"
                        : undefined
                    }
                  >
                    {line.filledQty > 0 ? formatBps(line.slippageBps) : "–"}
                  </td>
                  {compact ? null : (
                    <td className={`${classBase}-muted`}>
                      {line.orderId || "–"}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className={`${classBase}-footer`}>
        <span>
          {sent.length} names
          {leftOut > 0 ? ` · ${leftOut} left out` : ""}
        </span>
        {compact ? null : (
          <span>Positive slippage is worse than the price when sent</span>
        )}
        <span className={`${classBase}-spacer`} />
        {compact && onShowInOrders ? (
          <button
            className={`${classBase}-link`}
            onClick={onShowInOrders}
            type="button"
          >
            Show in Orders
          </button>
        ) : null}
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
      {cancelling ? (
        <CancelAllPrompt
          basket={{ name: basket.name, pending: basket.pendingCount }}
          onCancel={() => setCancelling(false)}
          onConfirm={() => {
            setCancelling(false);
            void actions.rpc(RpcName.CancelBasket, { basketId });
          }}
          summary={{
            byRic: [],
            count: basket.workingCount,
            loaded: true,
            others: 0,
          }}
        />
      ) : null}
    </div>
  );
};
