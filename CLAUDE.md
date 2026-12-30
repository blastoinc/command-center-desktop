# Command Center

Follow [AGENTS.md](AGENTS.md) and the [review commands](README.md#development) for this Electron client on macOS, Windows, and Linux. Run dependency-free checks with Node 22. GitHub Actions installs dependencies and runs syntax checks and tests.

The main process calls the Worker in `blastoinc/command-center` through the [v1 contract](contracts/api-v1.json). Keep the session private to that process. Keep deterministic actions independent of Astra. Preserve the BlastoSpec v5 files [spec/service.blastospec](spec/service.blastospec) and [spec/i18n.blastospec](spec/i18n.blastospec), literal product names, formal Spanish, and frozen English and Spanish help.

Distribute compiled output only. Packages contain the minified `dist-app/` bundle and approved runtime assets, never raw source, source maps, tests or specs. Keep `scripts/verify-compiled.mjs` passing in CI and before every artifact upload.

For Core sign-in, follow the `sso` block in the service spec and contract. Keep [src/core-sso.js](src/core-sso.js) in the main process with PKCE S256, the system browser and the `http://127.0.0.1:<port>/auth/callback` loopback. Hold tokens in main-process memory, encrypt them in the shared account store, sign out through `end_session_endpoint` and keep the launch sessions working. Ask for one self-hosted Blasto URL and never default to a hosted address. Keep QR login on the Core `v=1` protocol and keep Sign in with Blasto Core opening that self-hosted URL in the system browser.

For approvals and emergency stop, follow the optional Core link block in the service spec and contract. Open only the configured HTTPS Core origin. Localize Worker error codes. Never expose a bearer token over IPC.

Command Center is free: add no license key, plan, limit or billing check, and call no host that Blasto runs. Downloads come only from GitHub Releases, and the app does not update itself. Show every app that the Worker lists, except the retired Blasto Admin.
