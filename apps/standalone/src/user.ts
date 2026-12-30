import {
  TRADING_ACCESS_ROLE,
  type TradingRole,
} from "@heswell/trading-features/src/catalog";

export interface StandaloneUser {
  /** Trading server roles, which the in-browser OMS enforces. */
  roles: readonly TradingRole[];
  username: string;
}

export const ALICE: StandaloneUser = {
  roles: ["trading-view", "trading-execute"],
  username: "alice",
};

/** The navigation roles that go with a user's trading roles. */
export const accessRolesOf = ({ roles }: StandaloneUser) =>
  roles.map((role) => TRADING_ACCESS_ROLE[role]);
