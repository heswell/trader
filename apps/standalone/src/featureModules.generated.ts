// GENERATED from apps/features/trading/src/catalog.ts by
// `bun run features:sync` (CI checks it): edit the catalog, not this file.
export const FEATURE_MODULES: Record<string, () => Promise<unknown>> = {
  "tradingWatchlist/Watchlist": () =>
    import("@heswell/trading-features/src/features/Watchlist"),
  "tradingOrders/Orders": () =>
    import("@heswell/trading-features/src/features/Orders"),
  "tradingFills/Fills": () =>
    import("@heswell/trading-features/src/features/Fills"),
  "tradingLadder/Ladder": () =>
    import("@heswell/trading-features/src/features/Ladder"),
  "tradingBaskets/Baskets": () =>
    import("@heswell/trading-features/src/features/Baskets"),
  "tradingTicket/Ticket": () =>
    import("@heswell/trading-features/src/features/Ticket"),
  "tradingDepth/Depth": () =>
    import("@heswell/trading-features/src/features/Depth"),
  "tradingTape/Tape": () =>
    import("@heswell/trading-features/src/features/Tape"),
  "tradingTrades/Trades": () =>
    import("@heswell/trading-features/src/features/Trades"),
  "tradingChart/Chart": () =>
    import("@heswell/trading-features/src/features/Chart"),
  "tradingHistory/History": () =>
    import("@heswell/trading-features/src/features/History"),
  "tradingDepthChart/DepthChart": () =>
    import("@heswell/trading-features/src/features/DepthChart"),
  "tradingOptionChain/OptionChain": () =>
    import("@heswell/trading-features/src/features/OptionChain"),
  "tradingPositions/Positions": () =>
    import("@heswell/trading-features/src/features/Positions"),
  "tradingPnl/Pnl": () => import("@heswell/trading-features/src/features/Pnl"),
  "tradingExposure/Exposure": () =>
    import("@heswell/trading-features/src/features/Exposure"),
  "tradingExecutionQuality/ExecutionQuality": () =>
    import("@heswell/trading-features/src/features/ExecutionQuality"),
  "tradingSupervisor/Supervisor": () =>
    import("@heswell/trading-features/src/features/Supervisor"),
  "tradingLimits/Limits": () =>
    import("@heswell/trading-features/src/features/Limits"),
  "simulatorOverview/SimulatorOverview": () =>
    import("@heswell/trading-features/src/features/SimulatorOverview"),
  "simulatorBots/SimulatorBots": () =>
    import("@heswell/trading-features/src/features/SimulatorBots"),
  "simulatorInstrument/SimulatorInstrument": () =>
    import("@heswell/trading-features/src/features/SimulatorInstrument"),
  "serverMetrics/ServerMetrics": () =>
    import("@heswell/trading-features/src/features/ServerMetrics"),
};
