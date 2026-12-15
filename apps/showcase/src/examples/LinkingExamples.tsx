import {
  AccountSelector,
  ACTIVE_LINK_GROUP,
  ChannelDot,
  ChannelPicker,
  DEFAULT_LINK_GROUPS,
  InstrumentContextProvider,
  InstrumentLookupProvider,
  InstrumentPicker,
  type LinkGroupId,
  LinkGroupMenuButton,
  LinkGroupProvider,
  LinkGroupSelector,
  LinkGroupSwatch,
  PanelLinkGroupSelector,
  useInstrumentLookup,
  useSelectedAccount,
  useSelectedInstrument,
  WorkspaceChannelProvider,
} from "@heswell/trading-ui";
import { Text } from "@salt-ds/core";
import { GridLayout, GridLayoutItem } from "@vuu-ui/grid-layout";
import { Fragment, useState } from "react";

const column = {
  display: "flex",
  flexDirection: "column",
  gap: 12,
  padding: 16,
} as const;

/** The selection of the inherited (or given) link group. */
const SelectionReadout = ({ linkGroup }: { linkGroup?: LinkGroupId }) => {
  const { selectedInstrument, linkGroup: group } = useSelectedInstrument({
    linkGroup,
  });
  return (
    <Text>
      <LinkGroupSwatch group={group} /> {group}:{" "}
      <strong>{selectedInstrument?.ric ?? "–"}</strong>{" "}
      {selectedInstrument?.description ?? ""}
    </Text>
  );
};

/**
 * InstrumentContextProvider with a private bus: the pickers below are not
 * linked to the rest of the showcase. Each LinkGroupProvider puts its
 * subtree in a group; the third readout follows the LinkGroupSelector.
 */
export const LinkingProvidersExample = () => {
  const [group, setGroup] = useState<LinkGroupId>("green");
  return (
    <InstrumentContextProvider
      initialInstrument={{ ric: "VOD.L" }}
      linkGroup="red"
    >
      <div style={column}>
        <Text>
          A private bus (not linked to the header): red starts on VOD.L.
        </Text>
        <LinkGroupProvider linkGroup="red">
          <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
            <InstrumentPicker style={{ width: 260 }} />
            <SelectionReadout />
          </div>
        </LinkGroupProvider>
        <LinkGroupProvider linkGroup="green">
          <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
            <InstrumentPicker style={{ width: 260 }} />
            <SelectionReadout />
          </div>
        </LinkGroupProvider>
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <LinkGroupSelector onChange={setGroup} value={group} />
          <SelectionReadout linkGroup={group} />
        </div>
      </div>
    </InstrumentContextProvider>
  );
};

/** Static data of the selected instrument, from the nearest lookup. */
const LookupReadout = () => {
  const lookup = useInstrumentLookup();
  const { selectedInstrument } = useSelectedInstrument();
  const instrument = selectedInstrument && lookup.get(selectedInstrument.ric);
  return (
    <Text>
      {lookup.size} instruments loaded. Selected:{" "}
      {instrument
        ? `${instrument.ric} tick ${instrument.tickSize} lot ${instrument.lotSize} ${instrument.currency}`
        : "pick one"}
    </Text>
  );
};

/** InstrumentLookupProvider, AccountSelector and LinkGroupSelector. */
export const SelectorsExample = () => {
  const [account, setAccount, accounts] = useSelectedAccount();
  const [group, setGroup] = useState<LinkGroupId>("red");
  return (
    <div style={column}>
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <Text>Account</Text>
        <AccountSelector
          accounts={accounts}
          onChange={setAccount}
          value={account}
        />
        <Text>
          useSelectedAccount: <strong>{account ?? "–"}</strong>
        </Text>
      </div>
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <Text>Link group</Text>
        <LinkGroupSelector onChange={setGroup} value={group} />
        <InstrumentPicker linkGroup={group} style={{ width: 260 }} />
      </div>
      <InstrumentLookupProvider>
        <LookupReadout />
      </InstrumentLookupProvider>
    </div>
  );
};

/** Grid and item ids of PanelLinkGroupExample. */
const PANEL_ID = {
  grid: "panel-link-group-grid",
  red: "panel-link-group-red",
  green: "panel-link-group-green",
} as const;

/** A panel's content: its link group selector and the group's selection. */
const LinkedPanel = ({ defaultGroup }: { defaultGroup: LinkGroupId }) => {
  const [group, setGroup] = useState<LinkGroupId>(defaultGroup);
  return (
    <div style={column}>
      <PanelLinkGroupSelector onChange={setGroup} value={group} />
      <InstrumentPicker linkGroup={group} style={{ width: 220 }} />
      <SelectionReadout linkGroup={group} />
    </div>
  );
};

/**
 * PanelLinkGroupSelector in grid-layout panels: an icon-only
 * LinkGroupMenuButton in each panel header (a GridLayoutHeaderContribution
 * at `start`). Outside a GridLayoutItem it is an inline LinkGroupSelector.
 */
export const PanelLinkGroupExample = () => {
  const [group, setGroup] = useState<LinkGroupId>("blue");
  return (
    <div style={{ ...column, height: 360 }}>
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <Text>LinkGroupMenuButton</Text>
        <LinkGroupMenuButton onChange={setGroup} value={group} />
        <Text>{group}</Text>
      </div>
      <GridLayout
        colsAndRows={{ cols: ["1fr", "1fr"], rows: ["1fr"] }}
        id={PANEL_ID.grid}
        style={{ flex: 1, minHeight: 0 }}
      >
        <GridLayoutItem
          header
          id={PANEL_ID.red}
          style={{ gridArea: "1/1/2/2" }}
          title="Red panel"
        >
          <LinkedPanel defaultGroup="red" />
        </GridLayoutItem>
        <GridLayoutItem
          header
          id={PANEL_ID.green}
          style={{ gridArea: "1/2/2/3" }}
          title="Green panel"
        >
          <LinkedPanel defaultGroup="green" />
        </GridLayoutItem>
      </GridLayout>
    </div>
  );
};

/**
 * ChannelDot, the one channel marker: plain, active (haloed) and empty
 * (hollow), for each default channel, at the default and a larger size.
 */
export const ChannelDotExample = () => (
  <div style={column}>
    <WorkspaceChannelProvider defaultActiveChannel="red">
      <div style={{ alignItems: "center", display: "flex", gap: 24 }}>
        <Text styleAs="label">In use, following the active channel</Text>
        <LinkGroupMenuButton
          onChange={() => undefined}
          value={ACTIVE_LINK_GROUP}
        />
        <LinkGroupSelector
          onChange={() => undefined}
          value={ACTIVE_LINK_GROUP}
        />
        <ChannelPicker density="compact" />
      </div>
    </WorkspaceChannelProvider>
    {[undefined, 16].map((size) => (
      <div
        key={size ?? "default"}
        style={{
          display: "grid",
          gap: 16,
          gridTemplateColumns: "80px repeat(3, 80px)",
          alignItems: "center",
        }}
      >
        <Text styleAs="label">{size ? `${size}px` : "default"}</Text>
        <Text styleAs="label">plain</Text>
        <Text styleAs="label">active</Text>
        <Text styleAs="label">empty</Text>
        {DEFAULT_LINK_GROUPS.map((group) => (
          <Fragment key={group.id}>
            <Text>{group.label}</Text>
            <ChannelDot color={group.color} size={size} />
            <ChannelDot active color={group.color} size={size} />
            <ChannelDot color={group.color} empty size={size} />
          </Fragment>
        ))}
      </div>
    ))}
  </div>
);
