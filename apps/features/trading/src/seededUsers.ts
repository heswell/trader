import { TRADING_ACCESS_ROLE, type TradingRole } from "./catalog";

/** Navigation roles that come from no trading role. */
export type PortalOnlyRole = "module-admin-access" | "vuu-table-viewer-access";

export interface SeededUser {
  name: string;
  /** Portal roles beyond the navigation role each trading role grants. */
  portal?: readonly PortalOnlyRole[];
  /** Trading server roles. */
  roles: readonly TradingRole[];
  username: string;
}

const TRADER: readonly TradingRole[] = ["trading-view", "trading-execute"];

/**
 * The development users: the Keycloak realm (scripts/stack/keycloak-realm.ts)
 * and standalone mode's sign-in page both use this list. Their accounts are
 * SEED_ACCOUNTS in @heswell/oms, by owner.
 */
export const SEEDED_USERS: readonly SeededUser[] = [
  { username: "alice", name: "Alice Trader", roles: TRADER },
  { username: "bob", name: "Bob Trader", roles: TRADER },
  { username: "carol", name: "Carol Trader", roles: TRADER },
  { username: "dave", name: "Dave Viewer", roles: ["trading-view"] },
  { username: "erin", name: "Erin Trader", roles: TRADER },
  {
    username: "sam",
    name: "Sam Supervisor",
    roles: ["trading-view", "trading-supervisor"],
  },
  {
    username: "admin",
    name: "Portal Admin",
    roles: ["trading-view", "trading-supervisor", "sim-admin"],
    portal: ["module-admin-access", "vuu-table-viewer-access"],
  },
];

/** A user's portal roles: they decide which modules the nav shows. */
export const portalRolesOf = ({ portal = [], roles }: SeededUser) => [
  ...roles.map((role) => TRADING_ACCESS_ROLE[role]),
  ...portal,
];

/** First name, last name and email, as the login gives them to the portal. */
export const profileOf = ({ name, username }: SeededUser) => {
  const [firstName, lastName] = name.split(" ");
  return { email: `${username}@trader.example`, firstName, lastName };
};
