import { LimitEntityType } from "@heswell/trading-schemas";

// What a user's roles let them do with limits; not exported from the
// package. The OMS enforces the same rules: these only shape the UI.

export interface LimitRoles {
  /**
   * Whether the user is a supervisor, who can change and approve limits and
   * turn trading back on. Default true.
   */
  canSupervise?: boolean;
  /** Whether the user can trade, and so stop an account. Default true. */
  canTrade?: boolean;
}

export const NEEDS_SUPERVISOR = "Needs the trading-supervisor role";

/** Why the user can't stop trading for an entity, if they can't. */
export const killSwitchDenied = (
  entityType: string | undefined,
  { canSupervise = true, canTrade = true }: LimitRoles,
) => {
  if (canSupervise) return undefined;
  if (!canTrade) {
    return "Needs the trading-execute or trading-supervisor role";
  }
  return entityType === undefined || entityType === LimitEntityType.Account
    ? undefined
    : "Stopping a desk or the Firm needs the trading-supervisor role";
};

/**
 * Props for a Button that a role may not use. It can still be focused, so
 * that its title says why to keyboard users too.
 */
export const roleProps = (denied: string | undefined, disabled = false) =>
  denied
    ? { disabled: true, focusableWhenDisabled: true, title: denied }
    : { disabled };
