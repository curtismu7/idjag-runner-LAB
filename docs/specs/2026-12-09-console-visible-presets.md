# Console visible presets and lane colors — Runner re-vendor

Date: 2026-12-09. Tier: 2; existing ID-JAG protocol tester. Canonical behavior is specified in AI-DEMO-Standalone `docs/specs/2026-12-09-console-diagram-lane-colors.md` and `docs/specs/2026-12-09-console-phone-supplied-fit.md`, and merges before this lab consumes it.

## What and for whom

Re-vendor the merged `shared/agent-run` package for operators demonstrating RFC 8693 / ID-JAG. Presets visibly fill the existing Chat composer, pause 600 ms, and submit once through the lab's existing `submitCommand()`. Actor outlines, routes and arrowheads expose lane identity without changing supplied-route geometry or replacing recorded protocol evidence. The lab's supplied graph shows the access-token and introspection returns to the app; it never invents an MCP/resource call.

## Acceptance criteria

- Every vendored agent-run file is byte-identical to canonical main and every Runner pin matches it; no local kit patch.
- Clicking a preset displays its exact protocol command and composer focus, sends nothing during 599 ms, then calls the existing action once at 600 ms. A repeated press or Send while busy cannot duplicate it.
- Editing preserves the edited draft and cancels automatic Send. Reset, unmount, Show details, and a busy transition cannot later submit a stale command. Returning to Console never re-arms the cancelled request.
- Ordinary typed submission, protocol prerequisite guidance, direct Act controls, Console/Details persistence, diagram placement, passports and evidence gating remain intact.
- All five anonymous supplied edges remain distinct and retain their labels, IDs and supplied geometry through reveal, resize, passport open/close and Reset. Before a run they are neutral, blank and unselectable; ordinary Evidence never reveals them early. The two `as2 → app` records depict returned token/introspection metadata, never an MCP/tool call.
- Every recorded hop survives static-graph joining: `bff → idp` in the recorded Act 1–4 evidence falls back to run-derived routes using the supplied `app` actor, and the Act 4 refusal is visible in its route, trace and passport.
- A hold arriving during the 600 ms fill cancels pending submission and disables ordinary typed Send. Answering the hold retains the unsent draft and does not re-arm either action. Send-busy remains composer-owned.
- Local fixture tests prove the visible-fill lifecycle and stubbed-Real protocol/evidence behavior. Production browser checks cover desktop/phone and light/dark. Browser results never claim live-PF evidence.
- `npm run build`, `npm test`, `npm run doctor`, waivered conformance, pins, attribution, forbidden-string and Gitleaks checks pass; the new regressions are observed failing against the old kit.

## Unhappy paths

A cancelled request remains a visible unsent draft except Reset, which clears it. A missing prior-token prerequisite produces only the existing local guidance and no network request. Unsupported text still gets local help without echoing secrets. Busy and held states remain blocked. A late hold cancels the pending fill without erasing it; answering that hold never resends. Unmatched static routes never discard evidence. Late protocol responses retain their existing generation/reset protection.

## Out of scope

No credential automation, live sign-in, tenant or PF configuration change, deployment, new protocol implementation, fabricated evidence, live Acts 2–4 execution, or running-demo restart. Existing live Acts 2–4 resume only after the owner manually signs in and explicitly says done.
