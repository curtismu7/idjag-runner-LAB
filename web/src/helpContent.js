// What the Help dialog says. Plain, and as hedged as the rest of the lab (rule 2): what was measured, what is simulated, what is UNVERIFIED.
export const HELP_SECTIONS = [
  {
    heading: "What this lab is",
    body: "Tarun ID-JAG Runner drives the PingFederate ID-JAG demo (Identity Assertion JWT Authorization Grant, cross-app access) without Postman. Real PingFederate only — there is no mock mode here, and the lab refuses to start a flow until a PingFederate 13.1+ runtime is configured. Every response you see is the server's real answer: if PingFederate refuses, you see the refusal. Every call and token is real; only the Diagram tab (and the diagram in the Flow tab) is an illustration that animates a fixed drawing and calls nothing. Client secrets are typed per session and are write-only: never returned by any API, never logged, redacted in every trace."
  },
  {
    heading: "Measured vs UNVERIFIED",
    body: [
      "MEASURED: every token, verdict and refusal on the Flow and Trace tabs is the configured PingFederate's actual response, carried back with a redacted trace and a W3C traceparent.",
      "UNVERIFIED: nothing. This lab makes no product claims of its own — it proves what a real PingFederate does, including refusing things. What it cannot prove is anything about your tenant: the result depends entirely on which runtime is configured and which idjag-* objects exist on it."
    ]
  },
  {
    heading: "How to use the page",
    body: [
      "Tabs across the top: Flow, Trace, JWKS / Inspector, Diagram, About, Talk track.",
      "Flow runs the demo in acts: Act 1 is the pi.flow sign-in (PKCE), Act 2 is the RFC 8693 token exchange that mints the ID-JAG, Act 3 redeems and introspects it, Act 4 runs the four refusal cases (wrong client, wrong resource, forged assertion, out-of-scope).",
      "JWKS / Inspector fetches the runtime's public JWKS (no auth) so every JWT can be decoded. Trace shows every hop. The top-right menu holds theme, font size, Present (P), Talk track, Help, version and Reset.",
      "Press P anywhere (outside a form field) for presenter mode; Escape leaves it."
    ]
  },
  {
    heading: "Real mode honesty (there is only one mode)",
    body: "Unlike most labs in the family, this one ships no Mock/Real toggle: real PingFederate is the whole point (owner-approved exception). The default runtime is our own demo host with the idjag-* objects pre-created, and the runtime origin is editable to any PingFederate 13.1+ https origin. Before a first run, the idjag-* objects (OAuth clients, password-grant token policy, ID-JAG processor policy, resource-AS client) must exist on the target PingFederate — the built SE guide page (idjag-se-guide.html) and its Postman setup collection build them through the admin API."
  },
  {
    heading: "Secrets and safety",
    body: [
      "The compose publish is 127.0.0.1-only, pinned by a test: with typed secrets in play this lab must never be reachable from the network. Outbound calls go through a netguard that only allows the configured runtime origin and never follows cross-origin redirects.",
      "Secrets live only in component state; a page unload clears the password and client-secret fields."
    ]
  }
];
