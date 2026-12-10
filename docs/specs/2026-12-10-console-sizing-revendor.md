# Console Agent/Chat sizing — Runner re-vendor

Date: 2026-12-10. Tier: 2; existing ID-JAG protocol tester. The acceptance contract is canonical AI-DEMO-Standalone `docs/specs/2026-12-10-console-agent-activity-sizing.md`; only merged `shared/agent-run` bytes from PR #1262 `d2cb72c7a82ce51e255827f5e482645ef9782c7f` are consumed here.

## What and for whom

Give operators a narrow default Agent/Chat column and evenly divided Agent Activity / Active Tokens evidence panels while retaining both existing independent horizontal resizers. Re-vendor the complete canonical `shared/agent-run` directory rather than patching this lab.

## Acceptance criteria

- Every vendored `agent-run` file, including tests and hashes, is byte-identical to the named canonical merge; no lab-owned kit edits.
- With no saved width, the prompt rail remains 260px, Chat defaults to 240px, and the evidence panels split the remaining space. Both splitters work by pointer and keyboard and preserve valid saved sizes.
- The existing Act 1–4 handlers, five supplied graph edges, passports, reveal gating, refusal precedence, Console/Details state and floating Details agent are unchanged.
- Existing Runner regressions, production build, doctor, approved-waiver conformance, pins and security checks pass. The new canonical sizing tests fail against the previous kit and pass after re-vendoring.
- Fixture-only production Chromium checks cover desktop/phone and light/dark, initial/run/refusal states, and pointer/keyboard resizing without a real sign-in or live tenant request.
- An independent reviewer examines the exact staged diff before publication and the exact committed diff before merge.

## Unhappy paths

Valid saved choices survive; invalid choices retain the canonical fallback and clamps. Stacked-phone content does not overflow or offer enabled column splitters. Collapsed evidence retains its separate state and controls. Missing protocol prerequisites still return only existing local guidance.

## Out of scope

No PingFederate/tenant/credential changes, live Acts 2–4, protocol/evidence changes, unrelated labs, deployment or container restart. The meta-repository submodule pin and deployment require separate owner authorization after merge.
