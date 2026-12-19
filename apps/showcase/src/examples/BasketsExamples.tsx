import { getTradingTestData } from "@heswell/trading-test-data";
import { Baskets, OrderBlotter } from "@heswell/trading-ui";
import { useState } from "react";

const fill = { height: "100%", minHeight: 0 } as const;

/** Whether the local simulator has live UK 100 books (?baskets=UK100). */
const useUk100Books = () =>
  useState(() => {
    try {
      const books = new Set(getTradingTestData().sim.books.map((b) => b.ric));
      const uk100 = getTradingTestData().sim.basketDefinitions.find(
        (d) => d.id === "UK100",
      );
      return uk100?.constituents.every((c) => books.has(c.ric)) ?? false;
    } catch {
      return true; // remote: the server's own books
    }
  })[0];

const BooksNote = () =>
  useUk100Books() ? null : (
    <p style={{ margin: 0, padding: "4px 8px" }}>
      Most UK 100 names have no live book here, so they cannot be sent.{" "}
      <a href="?baskets=UK100">Reload with ?baskets=UK100</a> for a book on
      every name, as on the servers.
    </p>
  );

/**
 * The page. Show in Orders opens the Orders blotter below, filtered to the
 * basket, as the portal's Orders page does with `?basket=`.
 */
export const BasketsPageExample = () => {
  const [orders, setOrders] = useState<{ basketId: string; name: string }>();
  return (
    <div style={{ ...fill, display: "flex", flexDirection: "column" }}>
      <BooksNote />
      <Baskets
        onShowInOrders={(basketId, name) => setOrders({ basketId, name })}
        style={{ flex: 1, minHeight: 0 }}
      />
      {orders ? (
        <OrderBlotter
          basketId={orders.basketId}
          basketLabel={orders.name}
          defaultTab="all"
          key={orders.basketId}
          onBasketClear={() => setOrders(undefined)}
          showChildOrders={false}
          style={{ flex: "0 0 40%", minHeight: 0 }}
        />
      ) : null}
    </div>
  );
};

/** Board 6: two panels side by side, each one basket picked from a list. */
export const BasketsPanelsExample = () => {
  const [opened, setOpened] = useState<string>();
  return (
    <div style={{ ...fill, display: "flex", flexDirection: "column" }}>
      <BooksNote />
      {opened ? (
        <p style={{ margin: 0, padding: "4px 8px" }}>{opened}</p>
      ) : null}
      <div style={{ display: "flex", flex: 1, gap: 8, minHeight: 0 }}>
        <Baskets
          onOpenPage={(id) => setOpened(`Open in Baskets: ${id}`)}
          onShowInOrders={(id) => setOpened(`Show in Orders: ${id}`)}
          panel
          persistKey="showcase-left"
          style={{ flex: 1, minWidth: 0 }}
        />
        <Baskets
          onOpenPage={(id) => setOpened(`Open in Baskets: ${id}`)}
          onShowInOrders={(id) => setOpened(`Show in Orders: ${id}`)}
          panel
          persistKey="showcase-right"
          style={{ flex: 1, minWidth: 0 }}
        />
      </div>
    </div>
  );
};
