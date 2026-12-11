// What the Help dialog says. Plain, and as hedged as the rest of the lab (rule 2): what was measured, what is simulated, what is UNVERIFIED.
export const HELP_SECTIONS = [
  {
    heading: "What this lab is",
    body: "ID-JAG Runner drives the PingFederate ID-JAG demo (Identity Assertion JWT Authorization Grant, cross-app access) without Postman. The shared Mock / Real switch chooses the protocol peer. Real drives a configured PingFederate 13.1+ runtime: every response is its actual answer. Mock drives the same Acts against an in-process synthetic peer: its tokens, traces and run records are clearly simulated and it makes no outbound calls. The Diagram tab and Flow-tab drawing are illustrations in both modes. Real client secrets are typed per session and are write-only; Mock uses only the displayed synthetic credentials."
  },
  {
    heading: "Measured vs UNVERIFIED",
    body: [
      "MEASURED: in Real, every token, verdict and refusal on the Flow and Trace tabs is the configured PingFederate's actual response, carried back with a redacted trace and a W3C traceparent. In Mock, those views contain explicitly simulated responses instead.",
      "UNVERIFIED: Mock makes no claim about what PingFederate would do. Real makes no claim about your tenant's configuration: results depend on which runtime is configured and which idjag-* objects exist on it."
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
    heading: "Mock and Real honesty",
    body: "Real starts as the default. Its runtime origin is editable to any PingFederate 13.1+ https origin; the idjag-* objects (OAuth clients, password-grant token policy, ID-JAG processor policy, resource-AS client) must exist there. The built SE guide and its Postman setup collection describe that setup. Mock is self-contained, uses mock-user / mock-password and synthetic mock-* clients, and never accepts real credentials as evidence. Switching mode clears this browser workspace's parked sign-in, tokens, traces and run records; separate workspaces remain isolated."
  },
  {
    heading: "Secrets and safety",
    body: [
      "The compose publish is 127.0.0.1-only, pinned by a test: with typed secrets in play this lab must never be reachable from the network. Outbound calls go through a netguard that only allows the configured runtime origin and never follows cross-origin redirects.",
      "Secrets live only in component state; a page unload clears the password and client-secret fields."
    ]
  }
];
