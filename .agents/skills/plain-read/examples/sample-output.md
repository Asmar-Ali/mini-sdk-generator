# Example `plain-read` Output

Below is the target tone, density, and formatting style for a `plain-read`
walkthrough.

---

## Plain Read: `src/auth/session.ts` (142 lines)

**TL;DR:** Manages login sessions for incoming API requests. Given a raw request
cookie, it verifies the token, reloads the user's permissions if the cache is
stale, and either attaches the active user to the request or rejects it.

**Flow:**
`verifySession [F1]` → `parseCookieToken [F2]` → `loadUserOrCache [F3]` → `refreshIfExpiring [F4]`

---

### `[F1]` `verifySession` (`L18-L67`)
**In plain English:** The main gatekeeper — checks if a request belongs to a
valid, non-expired user session.
- **`F1.1`** (`L19-L25`) ↩️ Extracts the session token from cookies; if missing
  or malformed, immediately returns "unauthorized".
- **`F1.2`** (`L27-L38`) Looks up the session record (`[F3]`). ↩️ If no session
  exists or it has expired, clears the cookie ⚡ and returns "unauthorized".
- **`F1.3`** (`L40-L54`) If the session expires within 15 minutes, silently
  extends its expiry time in the database (`[F4]`) ⚡.
- **`F1.4`** (`L56-L67`) Attaches the user profile and role list to the request
  context and lets the request continue.

### `[F3]` `loadUserOrCache` (`L84-L118`)
**In plain English:** Fetches the user's session from an in-memory cache first,
falling back to the database on a miss.
- **`F3.1`** (`L85-L93`) Checks the in-memory `Map` cache; if an entry exists
  and is under 60 seconds old, returns it immediately.
- **`F3.2`** (`L95-L108`) ⚡ Queries the database for the session and joins the
  user's active roles. ⚠️ If the DB query throws, it catches the error and
  returns `null` without logging (caller treats a DB outage the same as "logged
  out").
- **`F3.3`** (`L110-L118`) ⚡ Stores the fresh record in the in-memory cache and
  returns it.

**Small Helpers:**
- `[F2]` `parseCookieToken` (`L69-L82`): Splits the raw `Cookie` header and URL-decodes the `sid` value.
- `[F4]` `refreshIfExpiring` (`L120-L142`): ⚡ Writes a new +24h expiry timestamp to the DB and updates the cache entry.

---

### Watch-Outs
1. **Silent DB failures (`L102-L105`, `F3.2`):** Database errors are swallowed
   and converted into `null`, which makes infrastructure outages look like
   invalid user logins.
2. **Unbounded cache (`L112`, `F3.3`):** `sessionCache` inserts entries with no
   max size or eviction sweep — memory will grow indefinitely on long-running
   servers.

> **Interact:** `zoom F1.2` (line-by-line detail) · `code F1.2` (show raw code) · `trace F1` (inline called functions) · `group F1.1-F1.3 as "..."` (fold steps) · `risks F3` (deep bug/edge-case audit) · `diff` (plain-English git changes)
