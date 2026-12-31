import { useState } from "react";
import { DemoMenu, type DemoMenuProps } from "./DemoMenu";
import { SwitchUserMenu, type SwitchUserMenuProps } from "./SwitchUserMenu";

export type StandaloneMenuItemsProps = Pick<DemoMenuProps, "demo"> &
  Pick<SwitchUserMenuProps, "onLeave" | "user">;

/** What standalone mode adds to the user menu; one list open at a time. */
export const StandaloneMenuItems = ({
  demo,
  onLeave,
  user,
}: StandaloneMenuItemsProps) => {
  const [list, setList] = useState<"demo" | "user">();
  return (
    <div className="standaloneMenuItems" role="none">
      <DemoMenu
        demo={demo}
        onOpenChange={(open) => setList(open ? "demo" : undefined)}
        open={list === "demo"}
      />
      <SwitchUserMenu
        onLeave={onLeave}
        onOpenChange={(open) => setList(open ? "user" : undefined)}
        open={list === "user"}
        user={user}
      />
    </div>
  );
};
