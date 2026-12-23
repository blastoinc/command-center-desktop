# Code signing setup

Signing is an option in the build. It is off by default.

| Build | Unsigned | Signed |
| --- | --- | --- |
| GitHub Actions | Pull requests that change packaging, or **Run workflow** with **sign** unchecked | **Run workflow** on `main` with **sign** checked |
| macOS or Linux computer | `npm run build` | `npm run build -- --sign` with the settings below in the environment |
| Windows computer | `npm run build` | Not available. Azure signs inside GitHub Actions |

Open [Actions → Desktop packages](https://github.com/blastoinc/command-center-desktop/actions/workflows/packages.yml) to run it. A signed run fails before building if a setting is missing, and names the missing settings. It never falls back to unsigned packages. Each platform is a separate job, so one can fail while the others finish. Use a run only when all three signed jobs pass.

The run uploads `signed-macOS`, `signed-Linux` and `signed-Windows` as workflow artifacts. It does not publish anything. See [distribution](distribution.md) for the next step.

## Where the settings go

Add everything under **Settings → Secrets and variables → Actions** in [this repository](https://github.com/blastoinc/command-center-desktop/settings/secrets/actions). You need admin access. The commands below use the [GitHub CLI](https://cli.github.com/) and prompt for each value, so nothing lands in your shell history.

| Platform | Secrets | Variables |
| --- | --- | --- |
| macOS | `MAC_CERTIFICATE`, `MAC_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | None |
| Linux | `LINUX_GPG_PRIVATE_KEY`, `LINUX_GPG_PASSPHRASE` | `LINUX_GPG_FINGERPRINT` |
| Windows | `AZURE_SIGNER_NAME` | `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_CERTIFICATE_PROFILE`, `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` |

Use repository settings. The organization is on the GitHub Free plan, where private repositories cannot use environments or organization secrets. Settings saved in another repository, including the `blasto-windows-signing` environment in `blastoinc/blasto`, are not visible here.

**Anyone with write access to this repository can read its secrets** by changing a workflow on a branch. Limit write access to people you trust with the signing keys. If the plan changes to Team or higher, move these settings into an environment restricted to `main`.

## macOS: Developer ID and notarization

You need a paid [Apple Developer Program](https://developer.apple.com/programs/) membership. Only the Account Holder can create a Developer ID certificate.

1. On a Mac, open **Keychain Access → Certificate Assistant → Request a Certificate From a Certificate Authority**. Enter your email address, choose **Saved to disk** and save the request.
2. In [Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources/certificates/list), add a certificate. Choose **Developer ID Application**, not Developer ID Installer or Apple Distribution. Upload the request, then download and open the certificate.
3. In Keychain Access, under **login → My Certificates**, find **Developer ID Application: your name (team ID)**. Expand it to confirm that it has a private key. Export it as a `.p12` file with a strong password.
4. Sign in to [account.apple.com](https://account.apple.com/) with the Apple Account that will notarize. Under **Sign-In and Security → App-Specific Passwords**, create one for notarization. The account must belong to the developer team.
5. Copy the 10-character Team ID from [Membership details](https://developer.apple.com/account#MembershipDetailsCard).
6. Save the five secrets:

```sh
R=blastoinc/command-center-desktop
base64 -i DeveloperID.p12 | gh secret set MAC_CERTIFICATE -R $R
gh secret set MAC_PASSWORD -R $R
gh secret set APPLE_ID -R $R
gh secret set APPLE_APP_SPECIFIC_PASSWORD -R $R
gh secret set APPLE_TEAM_ID -R $R
```

7. Keep a backup of the `.p12` and its password in your password manager. Delete the loose copy.

The build signs with the hardened runtime and the [entitlements](../packaging/entitlements.mac.plist), sends the app to Apple, and staples the notarization ticket. It then checks the signature, the Team ID, the ticket and Gatekeeper. The DMG and ZIP contain the stapled app. The DMG container is not signed separately.

The job builds for the runner's architecture, which is Apple silicon.

## Linux: GPG

Use a key that only signs packages. Do not reuse a personal key.

1. Create the key on a trusted computer. GPG asks for a passphrase, which is required.

```sh
gpg --quick-generate-key "Blasto Inc. <support@blasto.dev>" rsa4096 sign 2y
gpg --list-secret-keys --keyid-format long support@blasto.dev
```

2. Copy the 40-character fingerprint of the primary key and save the settings. If `support@blasto.dev` already has another key, use the fingerprint in every command.

```sh
R=blastoinc/command-center-desktop
FPR=PASTE_THE_FINGERPRINT
gpg --armor --export-secret-keys "$FPR" | gh secret set LINUX_GPG_PRIVATE_KEY -R $R
gh secret set LINUX_GPG_PASSPHRASE -R $R
gh variable set LINUX_GPG_FINGERPRINT -R $R --body "$FPR"
```

3. Back up the private key, the passphrase and the revocation certificate offline. GPG stores the certificate in `~/.gnupg/openpgp-revocs.d/`.
4. Extend the expiry with `gpg --quick-set-expire "$FPR" 2y` before it runs out. Then update `LINUX_GPG_PRIVATE_KEY` and publish the public key again.

The build writes a detached signature next to each package, such as `command-center-desktop_1.0.0_amd64.deb.asc`. It also writes `SHA256SUMS`, `SHA256SUMS.asc` and the public key, `command-center-signing-key.asc`. It checks each signature against the fingerprint.

AppImage and `dpkg` do not check these signatures on their own. Customers verify them with the commands in [distribution](distribution.md#verify-a-download).

## Windows: Azure Artifact Signing

This follows the pattern in [blastoinc/blasto](https://github.com/blastoinc/blasto/blob/main/packaging/windows/SIGNING.md). GitHub gets short-lived access through OIDC, so there is no PFX file or client secret.

**Customers see the certificate's publisher name.** If the profile uses an individual identity, that person's name and location appear in every signed file.

1. In the [Azure portal](https://portal.azure.com/), open **Artifact Signing Accounts → your account → Certificate profiles**. Reuse the active **Public Trust** profile. If there is none, follow the [account and identity setup](https://github.com/blastoinc/blasto/blob/main/packaging/windows/SIGNING.md#set-up-azure-artifact-signing) first.
2. In **Microsoft Entra ID → App registrations**, create a single-tenant app named `Command Center Windows signing`. A separate app lets you revoke this repository without affecting others.
3. In that app, open **Certificates & secrets → Federated credentials → Add credential → Other issuer**. Enter these exact values:

| Field | Value |
| --- | --- |
| Issuer | `https://token.actions.githubusercontent.com` |
| Subject | `repo:blastoinc@372207722/command-center-desktop@1507644184:ref:refs/heads/main` |
| Audience | `api://AzureADTokenExchange` |

The subject limits signing to workflows on `main`. The numbers are the permanent GitHub IDs for the organization and this repository.

4. Open the certificate profile. In **Access control (IAM) → Add role assignment**, give the app the **Artifact Signing Certificate Profile Signer** role. Assign it on this profile only.
5. Save the six variables and the secret:

| Kind | Name | Value |
| --- | --- | --- |
| Variable | `AZURE_CLIENT_ID` | App registration → Application (client) ID |
| Variable | `AZURE_TENANT_ID` | App registration → Directory (tenant) ID |
| Variable | `AZURE_SUBSCRIPTION_ID` | Signing account → Subscription ID |
| Variable | `AZURE_SIGNING_ENDPOINT` | Signing account → Account URI, such as `https://eus.codesigning.azure.net` |
| Variable | `AZURE_SIGNING_ACCOUNT` | Signing account name |
| Variable | `AZURE_CERTIFICATE_PROFILE` | Certificate profile name |
| Secret | `AZURE_SIGNER_NAME` | Common name on the certificate, without `CN=`. Case matters |

```sh
R=blastoinc/command-center-desktop
for name in CLIENT_ID TENANT_ID SUBSCRIPTION_ID SIGNING_ENDPOINT SIGNING_ACCOUNT CERTIFICATE_PROFILE; do
  gh variable set "AZURE_$name" -R $R
done
gh secret set AZURE_SIGNER_NAME -R $R
```

The job signs the app, its uninstaller and the elevation helper, builds the installer from them, then signs the installer. It checks that all four are trusted, timestamped and signed by `AZURE_SIGNER_NAME`.

| Error | Check |
| --- | --- |
| `AADSTS70025` or `AADSTS700213` | The federated credential is missing, or its subject differs from the value above |
| `No subscriptions found` | The app has no role on the profile, or the subscription ID is wrong |
| 403 while signing | The signer role is on another profile, or has not taken effect yet. Allow ten minutes |
| Unexpected publisher | `AZURE_SIGNER_NAME` differs from the certificate's common name |
