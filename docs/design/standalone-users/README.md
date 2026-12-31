# Standalone mode: sign-in and switch user

These are the source files of the design canvas, kept with the code as the spec.

- Live canvas: https://claude.ai/artifact/WC8UiRq7dcPqk35HyaPUai
- Build plan (phase 2): https://claude.ai/artifact/GqYrLTeQd1qXgTifqbT8Fe

| Board | Shows |
| --- | --- |
| Main.dc.html | 1A, sign in: one list of the seven users, grouped by what they can do (built) |
| MainDark.dc.html | The same, dark |
| SignInCards.dc.html | 1B, sign in: a card for each kind of user |
| SwitchUser.dc.html | 2A, Switch user in the user menu opens a list beside it, light and dark (built) |
| SwitchUserPage.dc.html | 2B, Switch user goes back to the sign-in page |
| Unknown.dc.html | A link naming a user that does not exist, `?user=samm` |

**Chosen 2026-12-29: 1A and 2A, built in `apps/standalone`.** 1B and 2B are kept for reference.

## Behaviour

- **Sign in:** the first user has focus; ↑ ↓ move and Enter signs in. There are no passwords.
- **`?user=sam`** goes straight in as Sam. An unknown name shows the sign-in page with a message.
- **Reload** keeps the user for that tab. A new tab asks again.
- **Switch user** sits above Log out in the user menu. The market keeps running and orders stay; the new user gets
  their own layouts, account and colour mode. An order typed into the ticket but not sent is dropped.
- **Demo** (added 2026-12-30, no board) sits above Switch user and opens the same kind of list: market scenarios, then
  Reset the demo…, which asks inside the list, with focus on Keep it. One list is open at a time.
- **Log out** returns to the sign-in page, with the market still running.
- Demo and Switch user appear only in standalone mode. The full stack keeps Keycloak's sign-in.

This shows roles. It is not security: anyone can pick any user, and all the data is in the page.
