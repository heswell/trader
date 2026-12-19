import { BasketStatus } from "@heswell/trading-schemas";
import { type KeyboardEvent, useRef } from "react";
import {
  type Basket,
  basketSections,
  basketSummary,
  isDraft,
} from "./basketModel";

const classBase = "tradingBasketList";

export interface BasketListProps {
  baskets: readonly Basket[];
  selected?: string;
  onSelect: (basketId: string) => void;
}

const Progress = ({ basket }: { basket: Basket }) => {
  const pct = Math.round(Math.min(100, Math.max(0, basket.filledPct)));
  const done = basket.status === BasketStatus.Done;
  return (
    <span className={`${classBase}-progress`}>
      <span className={`${classBase}-track`}>
        <i data-done={done || undefined} style={{ width: `${pct}%` }} />
      </span>
      <span className={`${classBase}-pct`}>{pct}%</span>
    </span>
  );
};

/**
 * The page's basket list: Drafts, Working and Done, newest first. Up and
 * Down move between baskets, Home and End go to the first and last.
 */
export const BasketList = ({
  baskets,
  onSelect,
  selected,
}: BasketListProps) => {
  const ref = useRef<HTMLElement>(null);
  const { drafts, working, done } = basketSections(baskets);
  const sections = [
    { title: "Drafts", items: drafts },
    { title: "Working", items: working },
    { title: "Done", items: done },
  ].filter((s) => s.items.length > 0);
  const order = sections.flatMap((s) => s.items);

  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const index = order.findIndex((b) => b.basketId === selected);
    const to =
      e.key === "ArrowDown"
        ? Math.min(order.length - 1, index + 1)
        : e.key === "ArrowUp"
          ? Math.max(0, index - 1)
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? order.length - 1
              : undefined;
    if (to === undefined || to < 0 || order.length === 0) return;
    e.preventDefault();
    const next = order[to];
    onSelect(next.basketId);
    ref.current
      ?.querySelector<HTMLButtonElement>(`[data-basket-id="${next.basketId}"]`)
      ?.focus();
  };

  return (
    <nav
      aria-label="Baskets"
      className={classBase}
      onKeyDown={handleKeyDown}
      ref={ref}
    >
      {sections.length === 0 ? (
        <p className={`${classBase}-empty`}>
          No baskets yet. New basket starts one from an index.
        </p>
      ) : null}
      {sections.map(({ title, items }) => (
        <section aria-label={title} key={title}>
          <h3 className={`${classBase}-heading`}>{title}</h3>
          {items.map((basket) => {
            const current = basket.basketId === selected;
            return (
              <button
                aria-pressed={current}
                className={`${classBase}-item`}
                data-basket-id={basket.basketId}
                key={basket.basketId}
                onClick={() => onSelect(basket.basketId)}
                tabIndex={
                  current || (!selected && basket === order[0]) ? 0 : -1
                }
                type="button"
              >
                <b>{basket.name}</b>
                <span className={`${classBase}-summary`}>
                  {basketSummary(basket)}
                </span>
                {isDraft(basket) ? null : <Progress basket={basket} />}
              </button>
            );
          })}
        </section>
      ))}
    </nav>
  );
};
