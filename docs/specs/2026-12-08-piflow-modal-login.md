# Modal pi.flow login spec

**Status:** agreed (owner request, 2026-12-08)  **Owner:** Curtis Muir

## Goal
Move ID-JAG Runner's Act 1 sign-in out of the page and into a keyboard-accessible modal. Keep PingFederate `response_mode=pi.flow` with authorization-code + PKCE; do not introduce redirect login, an iframe, or an embedded Ping login widget.

## Acceptance criteria (each one a runnable check)
1. Before sign-in, the page has no username or password inputs. A "Start pi.flow sign-in" button opens a dialog identifying PingFederate and the `pi.flow` method.
2. The initial Act 1 request includes client ID, client secret, and scope; the submit request includes the returned flow ID, username, and password. `response_mode=pi.flow` and PKCE remain in the server request and no password is sent in the start request.
3. Successful start advances the same dialog to "Submit credentials"; successful submit closes it, clears the password, and shows the existing tokens and trace in Act 1.
4. A start or credential error appears in the still-open dialog, with no duplicate page-level error; retry and Cancel work and subsequent flow calls still use the stored client secret.
5. Focus starts on the first relevant field, Tab/Shift+Tab stay inside, Escape closes the dialog, and closing returns focus to the opener.
6. The dialog is usable at desktop and 375px widths in light and dark themes, with no page overflow. Browser requests are fulfilled by a local stub PF; no live tenant call is made.

## Unhappy paths
- Missing client secret: dialog submit is disabled until provided; opening the dialog does not erase any signed-in result.
- PingFederate refuses start or credentials: show the fixed server error in the dialog and keep inputs available for correction.
- Cancel during an opened flow: close the dialog and allow a fresh start; no second start can race the current request.
- Expired or mismatched flow: show the same server refusal, allow Cancel and a new start.
- Double-click or repeated keyboard submit: one request per transition while busy.
- Credentials and tokens must not enter localStorage, sessionStorage, request traces, or page markup outside their intended inputs.

## Out of scope
Changing token exchange, refresh, Act 2–4, client-secret defaults, PF objects, or adding a Mock/Real switch. No redesign of the surrounding application or edits to pinned shared components.

## Protected / must not break
The existing `piFlowStart`/`piFlowSubmit` calls, PKCE S256, state/nonce validation, write-only secrets, Act 2–4 session behavior, and real-PF-only startup.

## Verification plan
Add a failing-first component test for modal-only credentials and the two-step request sequence; run the existing server/web tests, build, doctor, conformance, and UI checks on Node 26. Use a worktree server with a stubbed PingFederate for real Chromium screenshots and keyboard/error/mobile checks. The Air was unreachable; local fallback is required. Obtain an independent exact-diff review. Do not merge, restart, or deploy the owner's running instance without explicit approval in this conversation.
