# Command Center

Follow [AGENTS.md](AGENTS.md) and the [review commands](README.md#development) for this Electron client on macOS, Windows, and Linux. Run dependency-free checks with Node 22. GitHub Actions installs dependencies and runs syntax checks and tests.

The main process calls the Worker in `blastoinc/command-center` through the [v1 contract](contracts/api-v1.json). Keep the session private to that process. Keep deterministic actions independent of Astra and the local preview independent of any other checkout. Preserve the BlastoSpec v5 files [spec/service.blastospec](spec/service.blastospec) and [spec/i18n.blastospec](spec/i18n.blastospec), the per-module specs under `spec/`, literal product names, formal Spanish, and frozen English and Spanish help.

Distribute compiled output only. Packages contain the minified `dist-app/` bundle and approved runtime assets, never raw source, source maps, tests or specs. Keep `scripts/verify-compiled.mjs` passing in CI and before every artifact upload.

For Core sign-in, follow the `sso` block in the service spec and contract. Keep [src/core-sso.js](src/core-sso.js) in the main process with PKCE S256, the system browser and the `http://127.0.0.1:<port>/auth/callback` loopback. Hold tokens in memory, sign out through `end_session_endpoint` and keep the launch sessions working.

For Trust & Guardrails, follow the optional Core v1 block in the service spec and contract. Keep discovery separate from Worker availability, use the desktop surface, localize error codes and preserve one-time confirmations. Simulations must never dispatch, reserve usage or retry writes. Never expose a bearer or lease token over IPC.
