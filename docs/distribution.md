# Distribute signed installers

This repository is private, so customers cannot open its GitHub Releases or workflow artifacts. They need a public download location.

**There is no public download location for Command Center yet.** As of December 2026, blasto.dev has no download page, `downloads.blasto.dev` does not exist, and this repository has no releases. This page describes the recommended setup. Nothing in the build creates it or uploads to it.

| Place | Audience | Purpose |
| --- | --- | --- |
| `https://downloads.blasto.dev/command-center/<version>/` | Public | Where customers download signed installers |
| [blasto.dev](https://blasto.dev/) | Public | Links to the current version and explains how to verify it |
| GitHub Releases in this repository | Internal | Record of the exact files, source commit and signing run |

Never give customers a GitHub link from this repository, and never embed a GitHub token in the app or the website.

## Set up the download location once

blasto.dev already runs on Cloudflare, so use a Cloudflare R2 bucket there.

1. In the Cloudflare account that owns `blasto.dev`, create an R2 bucket named `blasto-downloads`. Use it only for public files.
2. In the bucket's **Settings → Custom Domains**, connect `downloads.blasto.dev`. Leave the `r2.dev` address off.
3. Limit upload access to release operators, with a token scoped to this bucket.

## Publish a version

Each step here is manual and needs a release decision.

1. Raise `version` in `package.json` on `main`. Never reuse a published version.
2. Push the tag `v<version>` from that commit, or run [Desktop packages](https://github.com/blastoinc/command-center-desktop/actions/workflows/packages.yml) on `main`. Release builds always sign. All three signed jobs must pass. See [signing setup](CODE_SIGNING.md).
3. Download `signed-macOS`, `signed-Windows` and `signed-Linux`. Never publish an `unsigned-` artifact. Install and open each one on a clean computer.
4. Create a GitHub Release in this repository for the tag `v<version>`, on the commit that was signed. Attach the files and link the workflow run. This is the internal record. Workflow artifacts expire.
5. Put the same files in one folder and upload them:

```sh
VERSION=1.0.0
for file in *; do
  npx wrangler r2 object put "blasto-downloads/command-center/$VERSION/$file" --file "$file" --remote
done
```

6. In a private browser window, download every file from `https://downloads.blasto.dev/command-center/<version>/`. Spaces in file names become `%20`. Compare the checksums with the internal release.
7. Update the links on blasto.dev through a pull request in `blastoinc/website`. List each platform, the version and the verification steps below. Publish the GPG fingerprint on blasto.dev too, so customers can check the key against a second source.

Keep earlier versions in place so old links work. If a version is faulty, remove its link from blasto.dev and publish a higher version. Do not replace files under an existing version.

The app does not update itself. Customers install new versions from the download page.

## Verify a download

**macOS.** Opening the app checks it automatically. To check by hand after copying it to Applications:

```sh
spctl --assess --type execute --verbose "/Applications/Command Center.app"
```

The result should say `accepted` and `source=Notarized Developer ID`.

**Windows.** Open the installer's **Properties → Digital Signatures**, or run this in PowerShell. The status should be `Valid` and the publisher should match the name on blasto.dev.

```powershell
Get-AuthenticodeSignature ".\Command Center Setup 1.0.0.exe" | Format-List Status, SignerCertificate
```

**Linux.** Download the package, its `.asc` file and `blasto-release-key.asc`.

```sh
gpg --show-keys --with-fingerprint blasto-release-key.asc
gpg --import blasto-release-key.asc
gpg --verify command-center-desktop_1.0.0_amd64.deb.asc command-center-desktop_1.0.0_amd64.deb
gpg --verify SHA256SUMS.asc SHA256SUMS
```

Compare the fingerprint with the one on blasto.dev before importing. The last command should report a good signature. GPG also warns that the key is not certified, which is expected.
