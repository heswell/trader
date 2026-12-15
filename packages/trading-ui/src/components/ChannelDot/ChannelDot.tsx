import { useComponentCssInjection } from "@salt-ds/styles";
import { useWindow } from "@salt-ds/window";
import cx from "clsx";
import type { CSSProperties } from "react";
import channelDotCss from "./ChannelDot.css";

const classBase = "tradingChannelDot";

export interface ChannelDotProps {
  /** The channel colour (any CSS colour, e.g. a `var(...)`). */
  color?: string;
  /**
   * The active channel (or following it): a smaller dot in a soft halo of
   * its colour, in the same outer box.
   */
  active?: boolean;
  /** Nothing on the channel: a hollow ring in its colour. */
  empty?: boolean;
  /** Outer size in px (default 10). */
  size?: number;
  className?: string;
}

/**
 * The marker of a link channel: a dot in its colour, haloed when it is the
 * active channel. Used wherever a channel is shown (link group buttons and
 * menus, the watchlist link column, the channel picker), so the active
 * channel looks the same everywhere. Decorative (`aria-hidden`): the
 * control that holds it names the channel.
 */
export const ChannelDot = ({
  active = false,
  className,
  color,
  empty = false,
  size,
}: ChannelDotProps) => {
  useComponentCssInjection({
    testId: "trading-channel-dot",
    css: channelDotCss,
    window: useWindow(),
  });
  return (
    <span
      aria-hidden
      className={cx(classBase, className, {
        [`${classBase}-active`]: active,
        [`${classBase}-empty`]: empty,
      })}
      data-active={active || undefined}
      style={
        {
          "--tradingChannelDot-color": color,
          "--tradingChannelDot-size": size ? `${size}px` : undefined,
        } as CSSProperties
      }
    />
  );
};
