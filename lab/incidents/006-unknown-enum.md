# 006: One new status makes the payment list unreadable

A deliberately injected failure, reproduced in the lab. Reproduce it with `corepack pnpm lab unknown-enum` (after `corepack pnpm bootstrap`).

| Field | Detail |
|---|---|
| Customer complaint | Simulated. "`listPayments` started throwing for some accounts. Nothing changed on our side." |
| Initial hypothesis | An API outage, or an SDK bug after an upgrade. |
| Actual root cause | The API returns a status the spec does not list (`disputed`). Generated enums are closed (decision D9), so validation rejects the response. |
| Affected component | The contract: the API emits a value before the spec and the SDK know it. |
| How it was found | The error names the field and the allowed values: `data.0.status: Invalid option: expected one of "pending"\|"completed"\|"failed"\|"refunded"`. The HTTP status is 200. |
| Workaround | Use a second client with `validation: "off"` for this call, and handle unknown statuses in application code. It disables every response check on that client. |
| Permanent fix | Add the value to the spec, regenerate and release the SDK. Make the API wait to emit a new value until customers have that release. |
| Regression test | `lab/scenarios/unknown-enum.ts`, run in CI. |
| Interview angle | Adding an enum value looks additive and is a breaking change for a strict client. Whether failing loudly is right depends on what the caller does with an unknown value. |

## Evidence

```
--- validation: "compatible" ---
ResponseValidationError: listPayments: response does not match the schema (data.0.status: Invalid option: expected one of "pending"|"completed"|"failed"|"refunded")
--- validation: "strict" ---
ResponseValidationError: listPayments: response does not match the schema (data.0.status: Invalid option: expected one of "pending"|"completed"|"failed"|"refunded")
--- validation: "off", the only way to read the page ---
disputed -> undefined, pending -> waiting
```

Only the first record was altered. The other one was valid and became unreachable with it: the page is validated as a whole.

The last line is the argument for closed enums. The application's `switch` over `status` covers every case the types allow, compiles without a `default`, and returns `undefined` for `disputed`.

## Trade-off

| Option | When a new value appears |
|---|---|
| Closed enum (current) | The call fails. Nothing acts on a value it does not understand. One record blocks the whole page, including pagination past it. |
| `validation: "off"` | The call succeeds. Exhaustive code silently does the wrong thing. |
| Open enum, `"a" \| "b" \| (string & {})` | The call succeeds and the types force a default branch. It is the stretch backlog item that pairs with this report. |

"Compatible" mode tolerates new fields (`corepack pnpm lab extra-field`) but not new values. Customers tend to expect it to tolerate both, so the difference belongs in the SDK documentation.
