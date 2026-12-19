# FBS-1.1 — staff revocation and sessions: findings

Spec: `specs/fbs-1-1-staff-revocation.specs.mjs`, 8 tests, isolated CI database, synthetic data.

## How a gym staff session works today

- Sign-in issues a FitFlex JWT carrying `userType` and `aclPermissions`. It lasts **7 days** in production and 30 days elsewhere (`src/auth/jwt.mjs`).
- On every request `requireAuth` re-reads the account status, cached for up to **30 seconds** per process. A suspended account is refused. A session issued before a PIN or password reset is ended (`sessionsValidAfter`).
- With `V2_ORG_AUTHZ` off (production), **what** staff may do comes from the token's `aclPermissions`. **Which gyms** they act on comes from the account row, which is fresh.
- With `V2_ORG_AUTHZ=true`, both come from the active `OrgMembership` rows, read on each request. They are synced from the account row whenever it is saved.

## Results

| Event | Legacy (off, production today) | Enforce (intended) | Before a branded pilot |
|---|---|---|---|
| **Termination** (owner removes staff; account deleted) | Token still passes the guard. Member routes answer `404 user_not_found`; the desk list answers `200 []`. No data is returned, but the session is not ended | 403 on the next request | Acceptable for data, but end the session explicitly (401) |
| **Permission reduction** (e.g. `members` removed) | **GAP**: the old scope keeps working until the token expires (up to 7 days). Member data stays readable | Refused on the next request; scopes still granted keep working | **Must fix** |
| **Role change, more permissions** | New scope refused until a new token (sign out and in) | Works at once | Usability only |
| **Branch reassignment** | Follows the account row at once: the old branch's members are no longer visible | Same | OK |
| **Account suspension** (by owner) | Refused everywhere (`account_suspended`), after up to 30 s of cache | Same | OK (30 s window accepted) |
| **Gym suspension** | Staff and owner keep **read** access to the suspended gym (suspension stops sales and visits, not management). The membership stays active | Same | Decision needed: should a suspended gym's staff keep reading member data? |
| **Ownership transfer** (gym moves from owner A's row to owner C's) | The old owner loses the gym at once. **GAP**: staff appointed by the old owner keep working at the gym for the new owner, who never confirmed them | Same (their memberships stay active) | **Must fix** (end or re-confirm staff on transfer) |
| **Staff shared by two owners** | **Defects FBS11-D2 / D3**: one owner's edit replaces the shared staff member's gyms and ACL everywhere, and one owner's removal deletes the account for both | Same (row-level) | **Must fix** before multi-gym or chain pilots |

> **Update 2026-12-17 (FBS-1.0b).** Items 2, 3 (option B1) and 4 below, and defects FBS10-D1, FBS10-D2 and FBS11-D1, are now implemented behind dormant flags (`STAFF_SESSION_REVOCATION`, `STRICT_GYM_SCOPE`). See [fbs-1-0b-hardening.md](fbs-1-0b-hardening.md). The table above still describes behaviour with the flags off, which is production today.

## Recommended backward-compatible approach (as written for FBS-1.1)

1. **Shadow first, then enforce for gym routes only.** FBS-1.0 already puts every gym operator route on the compatibility layer. Running `V2_ORG_AUTHZ=shadow` in a test environment and then in production shows where legacy and membership decisions differ. Once clean, `enforce` closes the stale-permission gap without touching tokens: staff keep their sessions, and only what they may do follows the membership. This is the D-FBS-10 path. It is the owner's call per environment.
2. **Bump `sessionsValidAfter` on revocation** (removal, ACL reduction, ownership transfer). The field and the check already exist for PIN resets (B3a), so this works in legacy mode too and needs no new infrastructure. Cost: the staff member signs in again.
3. **On ownership transfer**, end or suspend the transferred gym's staff memberships until the new owner confirms them.
4. **Per-gym staff edits** (FBS11-D2/D3): change only the caller's gyms. Keep per-gym ACL on `OrgMembership` (FBS-1.4) rather than on the global row.
5. **Shorter staff tokens** (e.g. 12–24 h with silent refresh). This is a platform-wide change and **out of scope** for FBS-1 per the owner's instruction. It is listed only for completeness.

Items 1 and 2 are the minimum before a branded pilot. Item 3 is needed before any pilot where gyms can change hands. Item 4 is needed before multi-owner or chain pilots.
