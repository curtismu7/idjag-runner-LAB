# ID-JAG Runner (`idjag-runner-LAB`) LAB

Tier: Tester
Repo: https://github.com/curtismu7/idjag-runner-LAB

A lab that lets SEs run the PingFederate ID-JAG (Identity Assertion JWT Authorization Grant, cross-app access) demo without Postman. The shared **Mock / Real** switch chooses the protocol peer: Mock drives all four acts against a fully offline, synthetic peer and marks its records simulated; Real uses the configured PingFederate 13.1+ runtime and starts in that mode by default.

Default PF runtime: the owner's demo PingFederate host, built into the lab as its default (idjag-* demo objects pre-created), editable to **any** PingFederate 13.1+ https origin — any host and port are accepted by design (loopback http is allowed for tests only). **SE demo setup:** the idjag-* PF objects (OAuth clients, password-grant token policy, ID-JAG processor policy, resource-AS client) must exist on the target PingFederate before this lab can run a flow. Client secrets are typed per session and are write-only: never returned by any API, never logged, redacted in every trace.

## The flow it drives

- **Act 1** — pi.flow sign-in (`response_mode=pi.flow`, PKCE S256: authorize + the flows API `checkUsernamePassword` step, then the code for tokens — no redirect login, no password grant), then a refresh grant that returns the ID token.
- **Act 2** — RFC 8693 token exchange for an ID-JAG (`requested_token_type=urn:ietf:params:oauth:token-type:id-jag`), three subject variants: ID token, refresh token, access token. The ID-JAG's header (`typ: oauth-id-jag+jwt`) and claims (iss/aud/sub/exp/scope/resource) are decoded and shown.
- **URL:** local run http://127.0.0.1:4780 — also served through the shared lab-proxy at **https://local.ping-devops.com:8443/idjag-runner/** (no new /etc/hosts entries; the proxy route lives in `AI-DEMO-Standalone/shared/lab-proxy/nginx.conf`).
- Access tokens are **JWTs** (RS256, signed by the `idjagsigning` key) so every token decodes in the UI; refresh tokens stay opaque references (PF behavior). **Act 3** — jwt-bearer redeem of the ID-JAG at the resource-AS client, then introspection (`POST /as/introspect.oauth2`, or the runtime's advertised `introspection_endpoint` when discovery includes one) with a third client.
- **Act 4** — refusals: wrong client redeems (`unauthorized_client`), wrong resource (`invalid_target`), forged assertion (`invalid_grant`), scope outside the client allowlist (`invalid_scope` at the grant).
- **Inspector** — the runtime's public JWKS (`GET {runtime}/pf/JWKS`, no auth).

## Run

### On your machine (Docker — no Node needed)

```bash
mkdir -p ~/Development && cd ~/Development
git clone https://github.com/curtismu7/idjag-runner-LAB.git
cd idjag-runner-LAB
bash scripts/check-deploy.sh    # pre-flight: docker, compose, port, network pool, PF reachable
docker compose -f deploy/docker-compose.yml up --build -d
```

`check-deploy.sh` needs only bash, curl and the docker CLI. It verifies Docker is installed
and running, the compose plugin exists, the network address pool has room (the
"all predefined address pools have been fully subnetted" error), the port is free, and the
default PingFederate runtime is reachable — with the exact fix printed for anything that fails.

**You do not need Node on your machine** — the Docker image builds the web UI and runs the
server inside the container. Node 26 is only for the development (host-run) path below.

Then open http://127.0.0.1:4780, sign in as `demouser` (only the password is needed — the demo clients are pre-filled). Another port: `HOST_PORT=4781` in front of the `docker compose` command.

```bash
docker compose -f deploy/docker-compose.yml down   # stop it
```

### Development (host-run, needs Node 26)

```bash
mkdir -p ~/Development && cd ~/Development
git clone https://github.com/curtismu7/idjag-runner-LAB.git
cd idjag-runner-LAB
npm install
npm run build          # builds the web UI (web/dist)
npm test               # node --test (server) + vitest (web)
npm run doctor         # one line per check, exit 1 on failure
npm start              # http://127.0.0.1:4780, loopback-only bind
npm run reset          # clears the workspace's run state on the running lab
```

Docker (OrbStack):

```bash
docker compose -f deploy/docker-compose.yml up --build -d
curl http://127.0.0.1:4780/api/health
docker compose -f deploy/docker-compose.yml down
```

The compose publish is `127.0.0.1:`-only (pinned by a test): this lab talks to a real PingFederate with typed secrets, so it must never be reachable from the network. `HOST_PORT=<other>` moves the port.

## Run from a clone

Prerequisites: Node 26 or newer for the host-run form; Docker (OrbStack) only for the Docker form. Mock needs no external runtime. Real needs a reachable PingFederate 13.1+ runtime with the required idjag-* objects.

```bash
git clone https://github.com/curtismu7/idjag-runner-LAB.git
cd idjag-runner-LAB
npm install
npm run build
npm run doctor
npm start
```

Open http://127.0.0.1:4780/. `GET /api/health` answers `demo-health/1`. Or with Docker: `docker compose -f deploy/docker-compose.yml up --build -d` from the same folder.

## What to do if the port is taken

```
Ports: idjag-runner-LAB listens on 4780. Docker publishes it on 127.0.0.1:4780 only.

If the port is taken:
1. Find what is using it:
   lsof -iTCP:4780 -sTCP:LISTEN -n -P
2. If it is an old copy of this lab (npm start), stop that process: kill <PID>.
   If it is this lab's container: docker compose -f deploy/docker-compose.yml down
3. If it is something else, stop it, or move the Docker form to another port:
   HOST_PORT=4781 docker compose -f deploy/docker-compose.yml up --build -d
4. Then start again: npm start, or docker compose -f deploy/docker-compose.yml up -d.
```

## Scope-check honesty note

This lab is a Tester. Real proves what the configured PingFederate actually does — including refusing things; its default runtime is our own demo host. Mock uses the same protocol UI with deterministic, explicitly simulated evidence and no outbound calls. The Diagram tab is an illustration in both modes. Mock accepts only the displayed synthetic credentials (mock-user / mock-password); no real secret is needed. A browser workspace owns one mode; changing mode or Reset clears its parked sign-in, tokens, traces and run records.

## API

`GET /api/health` (`demo-health/1`) · `GET /api/info` · `POST /api/settings {runtimeUrl}` · `POST /api/flow/act1 {username,password,scope,clientId,clientSecret}` · `POST /api/flow/act2 {subjectKind: id_token|refresh_token|access_token, resource, scope, ...}` · `POST /api/flow/act3/redeem` · `POST /api/flow/act3/introspect` · `POST /api/flow/act4/:case` (4 refusal cases) · `GET /api/jwks` · `POST /api/reset` · `POST /api/workspaces/:workspace/reset`.

Workspaces: `X-Lab-Workspace` header (rule 13). Every hop returns a redacted trace step carrying the W3C `traceparent` that was sent (rule 14). Outbound calls go through a netguard that only allows the configured runtime origin (https; loopback http for tests), never follows cross-origin redirects, and has a self-test.

## CI

`.github/workflows/ci.yml` (GitHub-hosted, Node 26 only): tests, build, doctor, conformance, docker compose build + health, forbidden-strings, gitleaks. The conformance job runs `scripts/conformance-ci.sh`, invoking the vendored gate with `--new --tier=Tester`; the real-only rule-19 waiver no longer applies, so any FAIL fails the job.

The conformance gate is a vendored copy of demo-kit-base's `scripts/conformance.mjs` (demo-kit-base has not shipped it to demo repos yet): `server/test/demo-kit-conformance.mjs`. Refresh it by byte-copying from demo-kit-base main and updating the version-note header — never edit the vendored file in place.
