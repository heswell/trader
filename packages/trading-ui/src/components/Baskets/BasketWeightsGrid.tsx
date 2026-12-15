import { ALGO_STRATEGIES } from "@heswell/trading-schemas";
import {
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { formatPrice, formatQuantity } from "../../utils/formatting";
import { useInstrumentLookup } from "../InstrumentLookup";
import {
  type BasketLine,
  formatUsd,
  formatWeight,
  lineCheckLabel,
  parseWeight,
} from "./basketModel";

const classBase = "tradingBasketGrid";

export interface BasketWeightsGridProps {
  lines: readonly BasketLine[];
  /** The panel's columns: RIC, Weight %, Quantity, Value USD, Check. */
  compact?: boolean;
  /** Sent or someone else's: nothing to edit. */
  readOnly?: boolean;
  onWeight: (line: BasketLine, weightPct: number) => Promise<boolean>;
  onLeftOut: (line: BasketLine, leftOut: boolean) => Promise<boolean>;
  onStrategy?: (line: BasketLine, strategy: string) => Promise<boolean>;
}

/** Text typed into a weight cell and not committed yet, by ric. */
type Drafts = Readonly<Record<string, string>>;

const without = (drafts: Drafts, ric: string): Drafts => {
  const { [ric]: _, ...rest } = drafts;
  return rest;
};

/**
 * The weights grid (the Main and EditWeights boards). The weight is the
 * only cell typed in: typing or Enter edits it, Enter commits and goes to
 * the next line, Esc reverts, Up and Down move (committing), Delete leaves
 * the name out (and puts it back). Changing a weight never moves the other
 * lines; an edited weight has a bar on its left.
 */
export const BasketWeightsGrid = ({
  compact = false,
  lines,
  onLeftOut,
  onStrategy,
  onWeight,
  readOnly = false,
}: BasketWeightsGridProps) => {
  const lookup = useInstrumentLookup();
  const ref = useRef<HTMLTableElement>(null);
  const [drafts, setDrafts] = useState<Drafts>({});
  const [invalid, setInvalid] = useState<string>();
  /** Committed weights not yet back from the server, by ric. */
  const [pending, setPending] = useState<Readonly<Record<string, number>>>({});

  // a pending weight is done once the row shows it
  useEffect(() => {
    setPending((current) => {
      const left = Object.entries(current).filter(([ric, weight]) => {
        const line = lines.find((l) => l.ric === ric);
        return line !== undefined && Math.abs(line.weightPct - weight) > 1e-6;
      });
      return left.length === Object.keys(current).length
        ? current
        : Object.fromEntries(left);
    });
  }, [lines]);

  const inputs = () =>
    Array.from(
      ref.current?.querySelectorAll<HTMLInputElement>("input[data-ric]") ?? [],
    );

  const focusRow = (ric: string, step: number) => {
    const all = inputs();
    const index = all.findIndex((i) => i.dataset.ric === ric);
    const next = all[index + step];
    if (next) {
      next.focus();
      next.select();
    }
  };

  /** Commit the typed text; false if it is not a weight. */
  const commit = (line: BasketLine): boolean => {
    const text = drafts[line.ric];
    if (text === undefined) return true;
    const weight = parseWeight(text);
    if (!Number.isFinite(weight)) {
      setInvalid(line.ric);
      return false;
    }
    setInvalid(undefined);
    setDrafts((d) => without(d, line.ric));
    if (Math.abs(weight - line.weightPct) < 1e-6) return true;
    setPending((p) => ({ ...p, [line.ric]: weight }));
    void onWeight(line, weight).then((ok) => {
      if (ok) return;
      setPending(({ [line.ric]: _, ...rest }) => rest);
    });
    return true;
  };

  const handleKeyDown = (
    line: BasketLine,
    e: KeyboardEvent<HTMLInputElement>,
  ) => {
    const typing = drafts[line.ric] !== undefined;
    switch (e.key) {
      case "Enter":
        if (e.ctrlKey || e.metaKey) return; // Ctrl+Enter: Check and send
        e.preventDefault();
        if (line.leftOut) {
          void onLeftOut(line, false);
        } else if (commit(line)) {
          focusRow(line.ric, 1);
        }
        return;
      case "Escape":
        if (!typing && invalid !== line.ric) return;
        e.preventDefault();
        e.stopPropagation();
        setInvalid(undefined);
        setDrafts((d) => without(d, line.ric));
        {
          const input = e.currentTarget;
          requestAnimationFrame(() => input.select());
        }
        return;
      case "ArrowDown":
      case "ArrowUp":
        e.preventDefault();
        if (commit(line)) focusRow(line.ric, e.key === "ArrowDown" ? 1 : -1);
        return;
      case "Delete":
        if (typing) return;
        e.preventDefault();
        void onLeftOut(line, !line.leftOut);
        return;
    }
  };

  const handleChange = (line: BasketLine, e: ChangeEvent<HTMLInputElement>) => {
    if (line.leftOut) return;
    const text = e.target.value;
    setInvalid(undefined);
    setDrafts((d) => ({ ...d, [line.ric]: text }));
  };

  const handleBlur = (line: BasketLine, _e: FocusEvent<HTMLInputElement>) => {
    if (drafts[line.ric] !== undefined && !commit(line)) {
      // not a weight: back to what it was
      setInvalid(undefined);
      setDrafts((d) => without(d, line.ric));
    }
  };

  return (
    <div className={classBase} data-compact={compact || undefined}>
      <table aria-label="Basket lines" ref={ref}>
        <thead>
          <tr>
            <th scope="col">RIC</th>
            {compact ? null : <th scope="col">Name</th>}
            {compact ? null : (
              <th className={`${classBase}-num`} scope="col">
                Index %
              </th>
            )}
            <th className={`${classBase}-num`} scope="col">
              Weight %
            </th>
            {compact ? null : (
              <th className={`${classBase}-num`} scope="col">
                Price
              </th>
            )}
            <th className={`${classBase}-num`} scope="col">
              Quantity
            </th>
            <th className={`${classBase}-num`} scope="col">
              Value USD
            </th>
            {compact ? null : <th scope="col">Strategy</th>}
            <th scope="col">Check</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => {
            const instrument = lookup.get(line.ric);
            const check = lineCheckLabel(line, { compact });
            const shown =
              drafts[line.ric] ??
              formatWeight(
                line.leftOut ? 0 : (pending[line.ric] ?? line.weightPct),
              );
            return (
              <tr
                aria-label={line.ric}
                data-check={check.tone}
                data-left-out={line.leftOut || undefined}
                key={line.ric}
              >
                <td className={`${classBase}-ric`}>{line.ric}</td>
                {compact ? null : (
                  <td className={`${classBase}-name`}>
                    {instrument?.description ?? ""}
                  </td>
                )}
                {compact ? null : (
                  <td className={`${classBase}-num ${classBase}-index`}>
                    {line.added ? "–" : formatWeight(line.indexWeightPct)}
                  </td>
                )}
                <td
                  className={`${classBase}-num ${classBase}-weight`}
                  data-edited={(line.edited && !line.leftOut) || undefined}
                >
                  {readOnly ? (
                    formatWeight(line.weightPct)
                  ) : (
                    <input
                      aria-invalid={invalid === line.ric || undefined}
                      aria-label={`Weight of ${line.ric}, %`}
                      autoComplete="off"
                      data-ric={line.ric}
                      inputMode="decimal"
                      onBlur={(e) => handleBlur(line, e)}
                      onChange={(e) => handleChange(line, e)}
                      onFocus={(e) => e.currentTarget.select()}
                      onKeyDown={(e) => handleKeyDown(line, e)}
                      readOnly={line.leftOut}
                      title={
                        line.leftOut
                          ? "Left out: Delete or Enter puts it back"
                          : "Type a weight; Esc reverts, Delete leaves it out"
                      }
                      value={shown}
                    />
                  )}
                </td>
                {compact ? null : (
                  <td className={`${classBase}-num`}>
                    {line.price > 0 ? formatPrice(line.price, instrument) : "–"}
                  </td>
                )}
                <td className={`${classBase}-num`}>
                  {formatQuantity(line.quantity)}
                </td>
                <td className={`${classBase}-num`}>
                  {formatUsd(line.valueUsd)}
                </td>
                {compact ? null : (
                  <td className={`${classBase}-strategy`}>
                    {line.leftOut ? null : readOnly || !onStrategy ? (
                      line.strategy || "As basket"
                    ) : (
                      <select
                        aria-label={`Strategy of ${line.ric}`}
                        onChange={(e) => void onStrategy(line, e.target.value)}
                        value={line.strategy}
                      >
                        <option value="">As basket</option>
                        {ALGO_STRATEGIES.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    )}
                  </td>
                )}
                <td
                  className={`${classBase}-check`}
                  data-tone={check.tone}
                  title={check.title || undefined}
                >
                  {check.label}
                  {line.leftOut && !readOnly ? (
                    <>
                      {" · "}
                      <button
                        className={`${classBase}-link`}
                        onClick={() => void onLeftOut(line, false)}
                        tabIndex={-1}
                        type="button"
                      >
                        Put back
                      </button>
                    </>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
