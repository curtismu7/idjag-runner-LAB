# ID-JAG Runner — Final UI conversion

Date: 2026-12-09. Scope: **Console → Show details → Agent + Evidence**, per
`docs/specs/2026-12-09-console-agent-evidence.md`.

## Layout and preserved behavior

The first screen is the shared Console. **Show details** opens the Details layout
with the shared `AgentColumn` beside `EvidenceColumn`; **Console view** returns.
The existing `FlowTab` stays mounted behind the other destinations, so their
navigation does not clear the session or the run.

The shared Agent handles conversation and the existing Act 1–4 buttons. Exact
recognized commands call the existing handlers; unmatched input gets local help,
is not echoed, and makes no PingFederate request. The floating sign-in dialog is
portaled to the document body so it remains usable from either layout. The
password is never automated, stored, echoed or added to evidence.

A settled run has exactly one `RunObservability` panel, inside Evidence and
following its shared **Run record** preference. Details exposes Sequence, Movie
reel, Topology, Tokens and Flow using the shared components unmodified.
Evidence is restricted to the redacted protocol record: PF replies are `response`
entries, missing PF product logs are `not-logged`, and there are no fabricated
LLM replies, MCP/tool calls, decisions or product log lines. Act 4 refusals use
the PF error that was actually returned.

## Shared packages

All shared packages remain byte-pinned; no shared conversion PR is needed for
this snapshot. `bash scripts/check-pins.sh <lab>` passed for run-observability,
diagram-kit, evidence, agent-run, top-menu, mode-modal, story and floating-dialog
(the two run-observability checks cover their separate paths).
`node scripts/run-observability-checkPin.mjs .` and the canonical standalone-ui
pin check passed independently as well.

The shared-pattern check is advisory for this lab (`0 enforced`). Its shared CSS
findings are in the pinned stylesheets and were not hidden or hand-edited. The
Shelf link check is a documented SKIP: this app composes its shell in `App.jsx`
and does not directly render `TopMenu` or `ShellBar`. Open shared-package PRs
in the meta repository are not
part of this diff and were not incorporated into these pinned copies.

## Verification on the revised conversion snapshot

- `npm test --workspace=server`: **51/51**. `npm test --workspace=web`: **47 files,
  1,145 passed, 1 skipped**. The Air connection timed out, so the tests ran locally.
- `npm run build`: passed. `npm run doctor`: passed.
- `scripts/conformance-ci.sh`: passed with only the existing, approved rule-19
  waiver for the real-PF-only tester.
- `npm audit --audit-level=high`: **0 vulnerabilities**.
- Attribution and all vendored-pin checks passed. The complete-diff check reports
  only an extra blank line at EOF in `AgentColumn.jsx` and `consumer.css`; both files
  are byte-identical to their canonical shared sources and were intentionally not
  edited to hide those warnings. Round-trip evidence and the independent-review
  outcome are recorded below before commit.
- Two isolated fake-PF production browser walks (not live-PF proof) passed **267
  checks (superseded before the second review)**: 1600px and 375px, light and dark; all five Details
  views, destination preservation, restored in-app Setup guide and three downloads,
  direct sign-in plus one-turn evidence, direct Act 2 evidence, cancellation and
  enabled retry, truthful Act 4 `invalid_grant`, both Run record toggle directions,
  absent-product-log wording, empty password dialog, and long unmatched input with no
  protocol request. Screenshots were inspected; none had horizontal overflow.
- Regression coverage exercises sign-in completion/cancellation and stale responses,
  direct-control evidence, neutral non-refusal outcomes, truthful Act 4 presentation,
  Setup-guide access, bounded/evicted abandoned runs, and the Run-record integration.
  After each lifecycle defect was found, its regression passed with the fix in place.
- The second independent exact-diff review found three edge cases: unmasked standard
  `issued_token` responses, retry evidence consumed by the refused attempt, and a stale
  flow ID consuming the newest run. New server regressions cover JWT and opaque issued
  tokens, distinct refused/successful retry runs with four successful hops, and valid
  completion after an evicted stale flow ID. Reverting only the three fixes made all
  three tests fail; restoring them made the focused 4/4 and full suites pass. The
  expanded fake-PF browser walk independently passed **196 checks** with no page or
  console errors, covering those fixes in all four viewport/theme combinations; the
  four expected credential-refusal 401 resource messages were recorded as warnings.
  Desktop-light and mobile-dark response screenshots were inspected again. The second
  walk then passed **110 checks** with no browser errors, for a revised total of **306**.
- The third independent exact-diff review rejected the parked-handle ownership and
  active-run eviction behavior. Runtime reproduction refined its static diagnosis:
  local no-trace errors already return their intended JSON, and two consecutive
  refusals returned their own records, but the successful third attempt could finish
  the parked second-refusal run instead of a newly allocated retry run. Phase 2 now
  binds its request-local handle before validation and parks a separate handle for
  the next attempt. The active-run store rejects new Act 1 starts and new Act 2–4
  actions when all 24 recent runs are unfinished rather than deleting a live handle;
  an opened Act 1 phase 2 retains its existing handle without taking a new slot.
  Wrong → wrong → correct returns three distinct complete runs, and every one of 24
  delayed PF responses retains its distinct record while the 25th new action returns
  `active_run_limit` without another PF call. Reverting only the request binding and
  capacity guard made the two regressions fail; restoring them passed the focused
  checks. A further 24-active-runs refusal regression found and fixed the same eviction
  risk when parking a replacement: instead it leaves no replacement and admits a future
  retry before PF. The current attempt always retains its 401 record. Route-level
  coverage preserves every local LabError JSON category without fabricated evidence.
  The full server suite was **46/46**, and web remains **1,145 passed / 1 skipped**.
  The production fixture walks passed **200 + 110 = 310 checks** with no page or
  unexpected console errors, including two refusals and successful retry in all four
  themes/viewports. Desktop-light and mobile-dark screenshots were inspected.
- The next independent review correctly identified three error-ownership gaps (its
  broad no-trace POST crash diagnosis was refined by the already-passing route tests
  to an unstored GET). New failing-first routes reproduced: a failing unstored JWKS
  GET returning an HTML 500; an unrelated JWKS failure consuming a parked Act 1 run;
  and 24 local validation errors leaking all active-run slots. The error handler now
  only finishes the request's admitted handle and skips a read-only GET with no store;
  on a trace-less local error it discards only a handle allocated by that request.
  Parked Act 1 handles therefore survive missing passwords and stale flow ids. All
  three tests failed before the fix and pass afterward, alongside every previous
  retry/capacity regression. The full suite is **50/50 server tests**; the final browser
  matrix on this code again passed **200 + 110 = 310 checks** with no unexpected
  errors. Desktop-light and mobile-dark screenshots remain clean and unclipped.
- A further independent review found an overlapping Act 1 race. A delayed flow A
  phase 2 read flow B's later `act1StartTrace`, and A's success unconditionally
  cleared B. A new delayed-credential failing-first test starts B while A waits,
  requires A and B each to retain their own authorize state, and completes B after A.
  Phase 2 captures its own start trace before awaiting PF and commits success/clears
  session state only while its captured flow and handle are still current. A can
  publish only A's honest completed attempt, without discarding B. A second in-flight
  submission for the same flow returns **409 act1_in_progress** before PF, without
  taking its handle or changing its stored credentials; the guard covers refresh too.
  Full server tests are now **51/51**; the final-code browser walks again passed
  **200 + 110 = 310 checks** with no unexpected errors. Fresh desktop-light and
  mobile-dark screenshots were inspected for layout, masking and responsive views.
- The next independent review found two further Act 1 defects: successful evidence
  omitted the actual credential-submission hop, and a non-400 credential rejection
  left a finished handle that was still current. New failing-first regressions require
  all four successful calls (authorize, credentials, code exchange, refresh) in the
  run record and a fresh usable retry after fake-PF HTTP 401. `piFlowSubmit()` now
  returns both credential and code-token steps, while every no-token submission
  replaces only its still-current parked handle. The original assertions failed on
  three hops and an undefined retry `runId`; after the repairs the full **52 server**
  tests, **1,145 web / 1 skip across 47 files**, production build, doctor, waivered
  conformance, attribution, pins, forbidden-string scan and audit-0 pass. Both final
  fake-PF production walks passed **200 + 110 = 310 checks** in desktop/mobile
  light/dark, with only the eight expected intentional 401 resource warnings; fresh
  desktop-light and mobile-dark screenshots were inspected. The exact patch and a
  clean execution-backed independent review remain required before commit or merge.
- The next reviewer rejected wrong-state/incomplete-flow retries and an unknown
  `'working'` Agent status; it did not execute its requested checks. New failing-first
  route coverage reproduced successful retries without `runId` after both outcomes;
  each now parks an unused handle before every no-token throw. The lab-owned prop now
  uses the shared component's supported `'running'` label, without changing the
  vendored AgentColumn. The focused retry suites pass, full **53 server** and
  **1,145 web / 1 skip across 47 files** pass, and all other gates pass. The two
  isolated production-walk matrices again pass **200 + 110 = 310 checks**. A separate
  gated browser check also observes **Running** on a genuinely held request and
  **Ready** after settlement at both desktop and mobile sizes; those dark-mode
  screenshots were inspected. No shared UI source was modified for this correction.
- A further independent review found that unmatched GETs allocated unfinished Act 2–4
  runs, and terminal non-`LabError` failures left their own allocation behind. A new
  failing-first route test reproduced `active_run_limit` after 24 such GETs. Allocation
  now admits only exact executable POST routes, while generic 4xx/500 handling discards
  only that request's allocation; deeper unmatched POST paths and ownership of discarded
  handles have explicit coverage. The regression passes with the fix, as do every
  capacity/retry test, **54 server tests**, and **1,145 web / 1 skip across 47 files**.
  Build, doctor, waivered conformance, pins, attribution and audit-0 pass. Production
  fake-PF walks pass **198 + 120 = 318 checks**, plus six held-request Running/Ready
  checks. Fresh desktop/mobile dark screenshots were inspected; canonical components
  remain unchanged. Exact-patch reconstruction and execution-backed independent review
  remain required before commit or merge.
- The subsequent execution-backed independent review found one Reset race: a first Act 2
  action had no committed browser cookie yet, so Reset created a second session and the
  old response later returned its run and stored the ID-JAG. New failing-first delayed
  Act 2 and Act 4 regressions reproduce both per-session and workspace Reset. Writable
  actions now capture the workspace epoch at admission and check it after their PF calls
  and evidence collection; Reset advances that epoch. The stale response returns only
  **409 session_reset**, with no run, hops or record, and the new session has no restored
  ID-JAG or client secret. All **55 server tests** and **1,145 web tests / 1 skipped across
  47 files**, production build, doctor, approved-waiver conformance, audit-0 and pin checks
  pass on the corrected code. The isolated fake-PF production walks pass **198 + 120 =
  318 checks**, plus six held-request Running/Ready checks, with fresh desktop/mobile
  screenshots inspected. Exact-patch reconstruction and a clean independent execution-backed
  review are required before the owner-requested commit, PR or merge.

## Independent acceptance

The exact 199-file patch SHA-256 `14e3f3125ed699c3efaf875f65d9faa635416dc17f566dd2bf0d4a102e0fb419`
was independently reconstructed from base `99e4b55df70d84a4c18a8def4bf2346f7c77f283`
to tree `eb7036198153c1bf5c383760a3509a41764b33d9` in two clean worktrees. Independent
review `ses_da4a50e6cffechMA149a6PSfq3` returned **ACCEPTABLE** with no execution-backed
defects. It reproduced all **55 server tests**, **1,145 web tests / 1 skipped across 47
files**, production build, doctor, approved-waiver conformance, pin checks, attribution
scan and audit-0 in the reconstructed tree. Its additional delayed Act 1 credential +
Reset reproduction returned only **409 session_reset**, without a run, hops, record or
restored tokens; the subsequent reset-session Act 3 request still reported `no_id_jag`.
The earlier static-only review `ses_da4a92db4ffehzRMMEPZd5vQ3W` could not execute its
gate and was therefore not treated as acceptance. The reviewed conversion was committed
as `fd6cc81`; PR/CI/merge follow, with no deployment.

## Canonical Console re-vendor

The follow-up `fix/console-visible-presets` branch vendors `shared/agent-run` byte-for-byte from AI-DEMO-Standalone merge `0efbfe4f796ae76851f1b2ff834bdab485e97185` (PR #1254, including the supplied-phone fitting and reveal-gating fixes). The copied 63-entry pin is verified for every file in this branch; no local canonical-kit patch is allowed. The lab-owned diagram has five anonymous supplied edges and no invented MCP/tool call. This follow-up has not been deployed and does not change the running lab.

## Console sizing re-vendor

2026-12-10: the follow-up `fix/console-agent-activity-resize` branch re-vendors the
complete `shared/agent-run` directory byte-for-byte from canonical AI-DEMO-Standalone
merged PR #1262 `d2cb72c7a82ce51e255827f5e482645ef9782c7f`. All 65 resulting kit
files directory-compare byte-identical with that merge; no local kit patch exists. Unsaved desktop Chat is 240px beside the unchanged 260px prompt
rail; Agent activity and Active Tokens initially divide the remaining width evenly.
Both existing pointer/keyboard separators, valid saved widths, clamping, collapsed
panels and the stacked-phone layout remain. The canonical phone-fit follow-up arrives
in the same complete kit. No Runner-owned protocol, evidence or graph code changed.

Acceptance: canonical sizing tests failed against the previous kit **7/149**, then the
complete re-vendored Runner passed **55 server tests + 1,214 web tests / 1 skip across
49 files** and a 556-module production build. Doctor, approved-waiver conformance,
canonical stylesheet, attribution, history/tree forbidden-string, Gitleaks and npm
audit checks passed with no findings. Browser checks use only the isolated fake-PF
fixture described below; no successful live Acts 2–4 are claimed.

## Remaining operator checks

The browser walks used only the isolated `127.0.0.1:4781` fake-PF fixture and
synthetic client identifiers. Acts 2–4 have **not** had a successful live-PF
completion; do not describe that fixture as live-PF proof. Administration stays
loopback-only at `https://pf-admin.local.ping-devops.com:29999/pingfederate/app`
and requires the operator's `/etc/hosts` entry. The PF runtime issuer remains
`https://cmuir-pf-acme.ping-devops.com`. No public administration ingress or
credential automation was added.
