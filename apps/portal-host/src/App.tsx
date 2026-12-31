import { Button } from "@salt-ds/core";
import {
  InstrumentLinkPersistence,
  type InstrumentLinkPersistenceProps,
} from "@heswell/trading-ui";
import { useModuleRegistry } from "@vuu-ui/core";
import {
  createPortalComponentRegistries,
  type PanelsPaletteProps,
  PortalLandingPage,
  PortalShell,
  type PortalWorkspacesOptions,
  type WorkspaceEmptyContent,
  WorkspaceDropZone,
} from "@vuu-ui/core/portal";
import type { ReactNode } from "react";
import { AddPanelIconButton } from "./AddPanelIconButton";
import { ColourModePersistence, ColourModeProvider } from "./colourMode";
import { TraderNav } from "./nav/TraderNav";
import { TraderHome } from "./TraderHome";
import {
  PortalWorkspaceChannel,
  WorkspaceChannelPicker,
} from "./WorkspaceChannelPicker";
import { SYSTEM_WORKSPACES } from "./workspaces/traderWorkspace";

import "./App.css";

/** The portal id keys saved state (layouts) in the browser: keep it stable. */
export const PORTAL_ID = "trader-portal";

const registries = createPortalComponentRegistries();

/**
 * Panels palette: Modules and Recent only. Raw Vuu tables (the opt-in
 * Tables tab) are not offered: a table Trader needs is a pre-configured
 * module, with its formatting, link groups and actions.
 */
export const PALETTE: PanelsPaletteProps = { tabs: ["modules", "recent"] };

/** An empty workspace, e.g. after + New workspace. */
export const EMPTY_WORKSPACE: WorkspaceEmptyContent = ({ openPalette }) => (
  <WorkspaceDropZone title="This workspace is empty">
    Drag a module from the Panels palette, or click one to add it.
    <Button
      className="traderEmptyWorkspace-open"
      onClick={openPalette}
      sentiment="accented"
    >
      Open Panels palette
    </Button>
  </WorkspaceDropZone>
);

/**
 * Portal workspaces: the Trader system workspace and the user's own, made
 * of `portal-module` items. The workspace header centres the channel picker
 * (panels in the `active` link group follow its channel); its actions hold
 * "Add panel", which opens the Panels palette (the modules with `workspace`
 * metadata) in the shell's context panel. Panels and palette rows dropped on
 * the workspace's outer edges dock across its full width or height. Panel
 * headers offer Maximize / Restore: a maximized panel (the watchlist, say)
 * fills the workspace until restored.
 */
export const WORKSPACES: PortalWorkspacesOptions = {
  componentRenderers: registries.renderers,
  dockable: true,
  emptyContent: EMPTY_WORKSPACE,
  headerActions: <AddPanelIconButton />,
  headerCenter: <WorkspaceChannelPicker />,
  maximizable: true,
  palette: PALETTE,
  settingsCodecs: registries.settingsCodecs,
  systemWorkspaces: SYSTEM_WORKSPACES,
};

export interface AppProps {
  /** Environment chip in the nav brand, from config.json `environment`. */
  environment?: string;
  /**
   * Browser storage key prefix of the last colour mode chosen, read before
   * the saved state loads. Default: one per browser, whoever signs in.
   */
  colourModeId?: string;
  /** Each channel's instrument on a user's first visit. Default: none. */
  defaultInstruments?: InstrumentLinkPersistenceProps["defaultInstruments"];
  /** Items at the end of the user menu, just above Log out. */
  userMenuItems?: ReactNode;
}

/**
 * The context panel (the Panels palette, the ticket launcher) takes its own
 * column beside the content rather than covering it.
 */
const CONTEXT_PANEL = { placement: "inline" } as const;

export const App = ({
  colourModeId = PORTAL_ID,
  defaultInstruments,
  environment,
  userMenuItems,
}: AppProps) => {
  const { modules: remoteModules } = useModuleRegistry();
  return (
    <PortalWorkspaceChannel portalId={PORTAL_ID}>
      <ColourModeProvider portalId={colourModeId}>
        {(mode) => (
          <PortalShell
            contextPanel={CONTEXT_PANEL}
            density="high"
            header={false}
            id={PORTAL_ID}
            mode={mode}
            remoteModules={remoteModules}
            title="Trader"
            workspaces={WORKSPACES}
          >
            <InstrumentLinkPersistence
              defaultInstruments={defaultInstruments}
            />
            <ColourModePersistence />
            <TraderNav
              environment={environment}
              remoteModules={remoteModules}
              userMenuItems={userMenuItems}
            />
            <PortalLandingPage>
              <TraderHome />
            </PortalLandingPage>
          </PortalShell>
        )}
      </ColourModeProvider>
    </PortalWorkspaceChannel>
  );
};
