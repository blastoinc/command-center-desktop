# Command Center

Command Center is the Electron app for macOS, Windows, and Linux. It shows a workspace's bots, standards, and pending approvals. The desktop client uses the same Worker API as Command Center Mobile and Command Center Web.

## Connected mode

The launching environment supplies a trusted HTTPS origin in `COMMAND_CENTER_URL` and a workspace session in `COMMAND_CENTER_SESSION`. The Electron main process uses the [v1 contract](contracts/api-v1.json) to call the Worker in [blastoinc/command-center](https://github.com/blastoinc/command-center). It sends a bearer token, `X-Surface: desktop`, and the selected language. The Worker binds the surface to the authenticated session. The header is advisory and cannot override that binding. Redirects are disabled. The sandboxed renderer receives results through the preload bridge and never receives the session.

The Worker authorizes each action. Review the scope and impact of a sensitive action before confirming it. The main process listens for refresh signals at `/api/sync/stream` and reconnects after interruptions. The renderer requests a fresh view on each signal and every 30 seconds.

## Blasto Core sign-in

When the Worker reports `sso_enabled`, the header shows **Sign in with Blasto Core**. Core opens in the system browser, so one login works across Blasto apps. The app fills in the Core URL from the Worker's sign-in redirect or `CORE_URL`, and it can be edited. Sign-in uses an authorization code with PKCE S256 and returns to `http://127.0.0.1:<port>/auth/callback`.

`COMMAND_CENTER_URL` is still required. `COMMAND_CENTER_SESSION` is optional with Core sign-in. After a Core sign-in, the Core token replaces both launch sessions until the app restarts. Tokens stay in main-process memory and are renewed before they expire.

**Sign out of all Blasto apps** clears the local tokens, ends the Core session and opens the Core sign-out page to clear the browser session. A sign-out in another app takes effect here when Core refuses the next token renewal, or sooner if the Worker rejects the token.

Core needs a public client named `command-center-desktop` for the `command_center` app, with the redirect URI `http://127.0.0.1:*/auth/callback`. The Worker must accept that client ID in `SSO_CLIENT_ID`. Set `BLASTO_CORE_CLIENT_ID` in the launching environment to use another ID.

## Trust & Guardrails

Command Center checks `capabilities.trust_guardrails` at `GET /api/capabilities` on the configured origin. Each control requires its Core v1 flag. Core enforces `fleet:manage`, MFA and owner checks. Preview and older installations keep their existing controls.

For a separate Core installation, set both `CORE_URL` (the HTTPS origin) and `BLASTO_CORE_SESSION` (a Core bearer for the same user and workspace). Command Center falls back to `BLASTO_CORE_URL` when `CORE_URL` is unset or empty. Providing only the URL or only the session disables the integration. After a Core sign-in, the Core token is used instead of `BLASTO_CORE_SESSION`.

Open **Trust & Guardrails** to review approvals, set UTC daily and monthly limits, inspect or export audit records, manage task leases and review circuit breakers. Usage and breakers refresh while their views are open. Lease verification uses tokens kept in memory for this session until expiry or revocation. A known lease ID can also be revoked directly.

Use **Emergency stop** to pause the selected scope. Reset all open breakers for a bot before resuming its stop with a reason. Resume leaves cancelled work inactive.

On a standard with drift, **Dry run** sends the planned remediation method, path and target as a `standards.remediate` simulation. Core determines its risk. Applying the standard remains a separate Worker operation with its existing confirmation checks.

## Language, theme, local preview and help

Command Center uses Spanish when the OS locale starts with `es` and English otherwise. Selecting a language saves your preference and overrides the OS default.

Appearance uses `theme_preference`: `system` (default, follows the operating system), `light` (06 Iridescent Horizon) or `dark` (03 Dusk Atelier). Open **Settings** for the System / Light / Dark control. The choice is cached on this device so the window does not flash the wrong theme at launch. After a signed-in session, Command Center reads and writes the same preference on the Blasto Core profile through the Worker. If Core does not confirm the write, the device cache keeps the choice.

An unpackaged app launched with `COMMAND_CENTER_PREVIEW=1` uses the bundled [preview control plane](preview/control-plane.js). The sample workspace stays in memory and offers a role switcher. The assistant reports that it is unavailable without a provider. You can still inspect the queue and use the deterministic controls.

Press Command or Control with Shift and Space to focus the Chief of Staff. Press Alt+A to review a pending approval. The frozen help pages are available in [English](docs/en.md) and [Spanish](docs/es.md).

## Development

Use Node 22 from the repository root. These checks run without installing dependencies.

```sh
node scripts/validate-repo.mjs
node --test test/*.test.js
find src preview test scripts -type f \( -name '*.js' -o -name '*.mjs' \) -exec node --check {} \;
```

GitHub Actions checks the specs, installs dependencies, runs the syntax checks, and runs the tests on pushes and pull requests. CI does not deploy or release the app.

The [service spec](spec/service.blastospec) records the desktop identity, upstream routes, roles, and standards. The [localization spec](spec/i18n.blastospec) points to the [English and Spanish catalogs](preview/locales). Update the contract and service routes together when adopting an API change.

### Packages and signing

After `npm install`, `npm run build` minifies the app into `dist-app/` and packages it for the current platform in `dist/`. Packages never contain raw source, source maps, tests or specs, and the workflow checks this before uploading them. The packages are unsigned unless signing is requested. The [Desktop packages](.github/workflows/packages.yml) workflow does the same on macOS, Windows, and Linux. Pull requests that change packaging build unsigned packages and do not need signing secrets. A `v*` tag, or a manual run from `main`, always signs. It fails if a required secret or variable is missing and never ships an unsigned release artifact.

See [code signing setup](docs/CODE_SIGNING.md) for the credentials on each platform and [distribution](docs/distribution.md) for the public download path.
