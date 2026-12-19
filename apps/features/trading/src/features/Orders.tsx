import { OrderBlotter } from "@heswell/trading-ui";
import { useInRouterContext, useSearchParams } from "react-router-dom";
import {
  FeatureFrame,
  fillStyle,
  useEntitlements,
  withFeatureRoot,
} from "./shared";

interface OrdersViewProps {
  basketId?: string;
  basketName?: string;
  onBasketClear?: () => void;
}

const OrdersView = ({
  basketId,
  basketName,
  onBasketClear,
}: OrdersViewProps) => {
  const { canTrade } = useEntitlements();
  return (
    <OrderBlotter
      basketId={basketId}
      basketLabel={basketName}
      // one basket's orders: every status, not only the working ones
      defaultTab={basketId ? "all" : undefined}
      id="orders"
      // a new basket filter starts again on its own tab
      key={basketId ?? ""}
      onBasketClear={onBasketClear}
      readOnly={!canTrade}
      style={fillStyle}
      useEditSession
    />
  );
};

/** Baskets' Show in Orders comes here with `?basket=` (and `basketName=`). */
const RoutedOrders = () => {
  const [params, setParams] = useSearchParams();
  const basketId = params.get("basket") ?? undefined;
  return (
    <OrdersView
      basketId={basketId}
      basketName={params.get("basketName") ?? undefined}
      onBasketClear={basketId ? () => setParams({}) : undefined}
    />
  );
};

const Orders = () => (
  <FeatureFrame>
    {useInRouterContext() ? <RoutedOrders /> : <OrdersView />}
  </FeatureFrame>
);

export default withFeatureRoot(Orders, "TradingOrders");
