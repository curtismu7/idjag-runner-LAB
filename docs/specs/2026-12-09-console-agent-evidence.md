# Console → Agent + Evidence spec

**Status:** conversion and review remediations complete, including first-action Reset invalidation with failing-first coverage; final exact-diff execution-backed independent re-review pending — **Owner:** curtismu7 (Tier 2, tester conversion)

## Goal
Open ID-JAG Runner on the shared Console and make **Show details** reveal the shared Agent + Evidence views without losing the conversation, manual controls, session, or working real-PingFederate flow. This lab has no LLM: Chat is a protocol-command surface, not a simulated assistant.

## Acceptance criteria
1. A new session loads **Console** with its default ID-JAG topology, title, four steps, collapsed API guide, preset commands, Chat/Send/Step, activity and shared token viewer before any call.
2. A preset fills the controlled command and runs once. Send runs only a recognized listed command; unmatched text explains the choices locally and sends nothing. Passwords and client secrets are accepted only by the existing sign-in dialog.
3. Acts 1–4 keep their prerequisites and existing redacted PF request/response traces. Each completed action produces validated `demo-hop/1` entries only for calls that really happened; failed and refused calls remain visible and no MCP/tool call is invented.
4. Show details retains the same turns, controller state and selected run. Shared AgentColumn and EvidenceColumn render Sequence, Movie reel, Topology, Tokens and Flow (no `views` restriction), with a neutral decision appropriate to the actual result.
5. The shared Run record shows one bounded run per workspace and action. Real PF replies are `response`; absent layers are `not-logged` with true reasons. No file/network log reader, Docker socket, `RUN_OBS_*` setting, raw credential or raw real token is added.
6. Existing Flow, Trace, JWKS/Inspector, Diagram, Talk track, setup guide and About destinations remain available; resetting clears the run and unsent command without changing runtime settings.
7. Tests cover before/after Console defaults, preset/Send de-duplication, view-state retention, hop validation, empty/refused/overlapping run records, masking and core-only pin integrity. The production build and lab gates pass.
8. Browser checks at 1600/375 in light/dark cover empty, long text, a stubbed run, sign-in modal and all five Detail views. No demo password is automated.

## Unhappy paths
- Missing subject token/ID-JAG/access token: action is unavailable with its existing prerequisite; evidence never substitutes an older run's token.
- PF refusal, expired grant, timeout or malformed command: retain the command, show the recorded error/refusal, and never convert a 4xx to ALLOWED.
- Repeated Send while busy: at most one request. Concurrent sessions/runs stay separate; reset and unmounted responses cannot publish stale evidence.
- No tokens and no product logs: explicit empty states; masked real tokens cannot be decoded from another copy.

## Out of scope
PKCE, runtime issuer, tenant/client configuration, credentials, outbound/netguard, token exchange semantics, public admin ingress, mocks, product-log ingestion, unrelated styling and new shared-kit features.

## Protected / must not break
The two-phase pi.flow dialog, in-memory sessions and write-only secrets; same-origin writes and Host allow-list; all current routes and traces; fixed Real mode and its honest modal; redacted traces and no raw real tokens.

## Verification plan
Run Node/Vitest suites, pins, CSS/UI checks, conformance, doctor and build (Air first; this Mac is heavily loaded and Air was unreachable). Use fake PF/browser fixtures for Real behavior, inspect desktop/mobile screenshots, save the exact diff for independent review. Owner approval is required before merge or deployment. Meta source is merged `a7c1078`; open shared-kit PRs #1219/#1220 are recorded pending upstream fixes, and canonical files remain unmodified.
