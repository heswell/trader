import { ACTIVE_LINK_GROUP, PriceLadder } from "@heswell/trading-ui";
import {
  FeatureFrame,
  fillStyle,
  type PickerFeatureProps,
  ToolbarPicker,
  useAccountSelector,
  useFeatureLinkGroup,
  withFeatureRoot,
} from "./shared";

/** Click-to-trade price ladder (module gated by trading-execute). */
const Ladder = ({
  defaultLinkGroup = ACTIVE_LINK_GROUP,
  showInstrumentPicker = true,
}: PickerFeatureProps) => {
  const { followsActive, linkGroup, setLinkGroup } = useFeatureLinkGroup(
    "PriceLadder:ladder",
    defaultLinkGroup,
  );
  // the book sits with the other order settings, in the ladder's footer
  const { account, selector } = useAccountSelector();
  return (
    <FeatureFrame
      toolbar={
        showInstrumentPicker && !followsActive ? (
          <ToolbarPicker id="ladder-picker" linkGroup={linkGroup} />
        ) : undefined
      }
    >
      <PriceLadder
        account={account}
        footerContent={selector}
        defaultQuantity={100}
        id="ladder"
        linkGroup={linkGroup}
        onLinkGroupChange={setLinkGroup}
        showLinkGroupSelector
        style={fillStyle}
      />
    </FeatureFrame>
  );
};

export default withFeatureRoot(Ladder, "TradingLadder");
