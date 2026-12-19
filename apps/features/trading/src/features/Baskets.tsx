import {
  Baskets as BasketsView,
  useWorkspaceItemState,
} from "@heswell/trading-ui";
import {
  useInRouterContext,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import { FeatureFrame, fillStyle, withFeatureRoot } from "./shared";

/** The page's route (catalog.ts `path`); `?basket=` picks the basket. */
const BASKETS_PATH = "/trading/baskets";
/** Orders' route; `?basket=` (and `basketName=`) filters it to one basket. */
const ORDERS_PATH = "/trading/orders";

interface BasketsFeatureProps {
  /** A workspace panel: one basket, picked from a list (board 6). */
  panel: boolean;
}

/** In the portal: Open in Baskets goes to the page, which reads `?basket=`. */
const RoutedBaskets = ({ panel }: BasketsFeatureProps) => {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  return (
    <BasketsView
      defaultBasketId={panel ? undefined : (params.get("basket") ?? undefined)}
      onOpenPage={
        panel
          ? (basketId) =>
              navigate(`${BASKETS_PATH}?basket=${encodeURIComponent(basketId)}`)
          : undefined
      }
      onShowInOrders={(basketId, name) =>
        navigate(
          `${ORDERS_PATH}?${new URLSearchParams({ basket: basketId, basketName: name })}`,
        )
      }
      panel={panel}
      style={fillStyle}
    />
  );
};

/**
 * Trading › Baskets: index baskets, from a draft sized by USD notional to
 * one order per line (docs/design/basket-trading). The page lists the
 * user's drafts and the sent baskets they can see; as a workspace panel it
 * shows one basket, picked from a list, with fewer columns.
 */
const Baskets = () => {
  const panel = useWorkspaceItemState() !== undefined;
  const inRouter = useInRouterContext();
  return (
    <FeatureFrame flush>
      {inRouter ? (
        <RoutedBaskets panel={panel} />
      ) : (
        <BasketsView panel={panel} style={fillStyle} />
      )}
    </FeatureFrame>
  );
};

export default withFeatureRoot(Baskets, "TradingBaskets");
