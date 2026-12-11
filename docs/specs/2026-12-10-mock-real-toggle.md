# Mock / Real protocol execution spec

**Status:** built; desktop verification found one failed-evidence lifecycle defect under repair **Owner:** curtismu7 **Tier:** 2

## Goal
Give ID-JAG Runner a visible, working Mock / Real choice. Demonstrators can exercise the complete protocol UI offline, while the existing PingFederate flow remains available only in Real.

## Acceptance criteria
1. `GET /api/info` exposes `{source:"mock"|"real",realAvailable:true}`; the default is Real because this lab's PF runtime is always user-configurable (including loopback test PF). The shared header toggle posts exactly `{source}` to `/api/mode`, reloads both modes' state, and the shared modal accurately identifies each mode.
2. For this new feature branch the browser workspace owns one mode and its own Real runtime settings, PF client, discovery cache and outbound/netguard configuration. Per-tab workspace identity survives reload/navigation and is regenerated for duplicated/new tabs, despite copied sessionStorage; deliberately choosing one workspace in several tabs still shares its mode and parked state, and a refresh does not change mode. Separate workspaces remain isolated, and changing workspace B's runtime cannot redirect workspace A's parked credentials. Switching clears all cookies belonging to that workspace. Switching or Reset clears that workspace's parked sign-in, tokens, traces and run records. A response from the previous epoch cannot restore it.
3. Mock drives Acts 1–4, token views, Console/Details, traces and JWKS entirely in process. Mock makes zero outbound calls, accepts no real credentials, and returns deterministic, clearly simulated protocol responses with `source:"mock"` observability.
4. Real preserves the existing PF 13.1+ pi.flow, refresh, exchange, redeem, introspection, refusals, client-secret rules and `response` observability; Real checks use only the in-process fake PF.
5. Act ordering, wrong flow ids, bad mock credentials and repeat submissions fail without issuing tokens. All four expected Mock refusals retain their existing refusal precedence.
6. Desktop and phone, light and dark: both mode buttons, modal text, successful Mock flow, expected refusal and fake-Real flow are exercised in Chromium; screenshots are inspected.
7. Unknown mode is never presented as Real. When `/api/info` is unavailable, both mode choices and protocol actions are unavailable behind an explicit metadata error with Retry. An accepted switch still uses its authoritative response and remounts protocol state even if the optional follow-up metadata refresh fails.
8. A terminal Act 1 refresh failure keeps its recorded hops and Run record available while its settings-only fresh sign-in is pending and if that replacement attempt is cancelled. Details can inspect the failed run before a later successful action replaces the shared evidence. The fresh request contains no prior `flowId` or password; the password field is blank.

## Unhappy paths
- Invalid `/api/mode` bodies return 400 with no state change. Delayed actions after a switch return `session_reset` and cannot publish old evidence. Unknown initial mode presents no Real-labelled flow or credential prompt, cannot issue protocol actions, and exposes a working metadata Retry. A rejected early switch leaves the initial metadata request valid and its refusal error visible after metadata arrives. Only an accepted switch invalidates that request. Flow's view controls never remain active on another tab; the App-owned verification mark does.
- Mock does not use the configured PF origin, `fetch`, discovery cache, demo client secrets or typed client secrets.
- Missing prerequisite tokens, stale/replayed/falsified assertions, unknown resources and out-of-policy scopes fail closed.
- A duplicated tab inherits sessionStorage but gets a different workspace, so switching mode there cannot clear or fail the original tab's parked or in-flight action. Reloading either tab preserves its own workspace and in-memory protocol controls.
- Cancelling an unsuccessful fresh Act 1 attempt adds no recorded response, leaves its own Console turn cancelled and preserves the previous failed run. Reset/Start over still clears it; success from any later action still replaces shared evidence. Failed evidence never issues tokens or marks a cancelled attempt successful.

## Out of scope
Production claims of PF behavior from Mock; a resource/MCP API call; live sign-in automation or live credentials; product-log readers; supplied-diagram changes; deployment, merge, submodule-pin changes or live-mode reconfiguration.

## Protected / must not break
Loopback/Host/same-origin/netguard boundaries, in-memory write-only Real secrets, session isolation, Reset, supplied geometry, protocol evidence, refusal precedence, Console/Details and shared byte-vendored UI.

## Verification plan
Fail-first server and UI tests for default mode, switching, isolation, zero-fetch Mock and simulated records; full Node/Vitest suites, build, doctor and rule-19 conformance on Node 26 (Air); fake-Real and offline-Mock browser evidence; independent exact-diff review. Owner gates publication, deployment and live Acts.
