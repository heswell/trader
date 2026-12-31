import { createDemoTradingData } from "@heswell/trading-test-data";
import { createTradingLocalServer } from "@heswell/trading-test-data/react";
import { ensureLinkBusBroadcast } from "@heswell/trading-ui";
import { createRoot } from "react-dom/client";
import { createDemoControls, finishReset } from "./demo";
import { type Market, Standalone } from "./Standalone";

import "@vuu-ui/vuu-icons/index.css";

// Popped-out panels stay linked (docs/ui-guide.md §5).
ensureLinkBusBroadcast();

// before anything reads the saved state
finishReset();

let market: Market | undefined;
/** Once per page, however often React asks. */
const createMarket = () => {
  if (!market) {
    // strict: roles are enforced as on the trading server
    // (apps/portal-config/application.trading.conf).
    const testData = createDemoTradingData({
      exchange: { permissionMode: "strict" },
      oms: { permissionMode: "strict" },
    });
    market = {
      demo: createDemoControls(testData),
      localServers: [createTradingLocalServer(testData)],
    };
  }
  return market;
};

const container = document.getElementById("root");
if (!container) throw Error("No react root defined in page");

createRoot(container).render(<Standalone createMarket={createMarket} />);
