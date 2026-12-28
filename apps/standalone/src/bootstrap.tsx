import {
  createTradingTestData,
  setCurrentUser,
} from "@heswell/trading-test-data";
import { createTradingLocalServer } from "@heswell/trading-test-data/react";
import { ensureLinkBusBroadcast } from "@heswell/trading-ui";
import { createRoot } from "react-dom/client";
import { StandaloneApp } from "./StandaloneApp";
import { ALICE } from "./user";

import "@vuu-ui/vuu-icons/index.css";

// Popped-out panels stay linked (docs/ui-guide.md §5).
ensureLinkBusBroadcast();

// strict: roles are enforced as on the trading server
// (apps/portal-config/application.trading.conf).
const testData = createTradingTestData({
  exchange: { permissionMode: "strict" },
  oms: { permissionMode: "strict" },
});
const localServers = [createTradingLocalServer(testData)];

const container = document.getElementById("root");
if (!container) throw Error("No react root defined in page");

setCurrentUser({ authorizations: [...ALICE.roles], name: ALICE.username });
createRoot(container).render(
  <StandaloneApp
    key={ALICE.username}
    localServers={localServers}
    user={ALICE}
  />,
);
