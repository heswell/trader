import {
  SEEDED_USERS,
  type SeededUser,
} from "@heswell/trading-features/src/seededUsers";
import { SEED_ACCOUNTS } from "@heswell/oms/engine";

export const findUser = (username: string | null | undefined) =>
  SEEDED_USERS.find((user) => user.username === username);

/** As Salt's Avatar, which the user menu shows. */
export const initialsOf = ({ name }: SeededUser) =>
  name
    .split(" ")
    .map((part) => part[0])
    .join("");

export interface UserGroup {
  description: string;
  title: string;
  users: SeededUser[];
}

export const isSupervisor = ({ roles }: SeededUser) =>
  roles.includes("trading-supervisor");
const canTrade = ({ roles }: SeededUser) => roles.includes("trading-execute");

/** The users by what they can do, as the sign-in page and menu list them. */
export const USER_GROUPS: readonly UserGroup[] = [
  {
    title: "Traders",
    description: "Trade on their own accounts",
    users: SEEDED_USERS.filter((u) => canTrade(u) && !isSupervisor(u)),
  },
  {
    title: "View only",
    description: "Sees one account, cannot place orders",
    users: SEEDED_USERS.filter((u) => !canTrade(u) && !isSupervisor(u)),
  },
  {
    title: "Supervisors",
    description: "See every desk, set limits and approve increases",
    users: SEEDED_USERS.filter(isSupervisor),
  },
];

/** The second line and the accounts of a user's row on the sign-in page. */
export const describeUser = (user: SeededUser) => {
  if (isSupervisor(user))
    return {
      accounts: "All accounts",
      detail: user.roles.includes("sim-admin")
        ? "As Sam, plus the simulator controls"
        : "Desk overview, limits, approvals",
    };
  const accounts = SEED_ACCOUNTS.filter(
    ({ enabled, owner }) => enabled && owner === user.username,
  );
  return {
    accounts: accounts.map(({ account }) => account).join(", "),
    detail: accounts.map(({ name }) => name).join(", "),
  };
};
