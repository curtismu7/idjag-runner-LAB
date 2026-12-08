# Branding and trace empty states

**Status:** agreed from owner screenshots  **Owner:** Curtis Muir

## Goal
Remove the personal name from every lab label. Make incomplete flows understandable without presenting missing prerequisites as unexpected failures.

## Acceptance criteria
1. The removed personal name (case-insensitive) no longer occurs in the lab, including setup assets and fixtures; the browser and visible header say ID-JAG Runner.
2. Before Act 1 supplies the selected subject token, Run Act 2 is disabled with an explanation and sends no request.
3. Last redeem and Last introspect only read the session's recorded trace. With no trace they show a neutral empty state; they never call a real Act 3 endpoint.
4. A recorded redeemption or introspection still renders its trace, including genuine refused responses.
5. Existing Act 3 empty-input validation and the deliberate Act 4 refusal cases remain available.

## Unhappy paths
- Missing prerequisite: clear instruction, no false error and no PF call.
- Refusal from an actual run: retained rather than hidden as an empty state.
- No session: read-only trace returns an empty list.
- Name replacement must not change the demo id, routes, ports, client identifiers, or tokens.

## Out of scope
PF OAuth client permissions, modal authentication logic, token behavior, and unrelated server/UI changes.

## Verification plan
Regression tests fail against the old Trace/Act 2 behavior and pass after the change; full suites, build, doctor and approved-waiver conformance. Browser verification of the header, disabled Act 2 and empty Trace with zero calls before submission. No credentials submitted.
