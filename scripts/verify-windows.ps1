$ErrorActionPreference = 'Stop'
# The installer, the main executable, the uninstaller and the elevation helper.
$files = @(Get-Item -Path 'dist/*.exe', 'dist/win-unpacked/Command Center.exe', 'dist/signing/*.exe')
if ($files.Count -ne 4) { throw "Expected 4 signed executables, found $($files.Count)." }
if ([string]::IsNullOrWhiteSpace($env:PUBLISHER)) { throw 'Check the AZURE_SIGNER_NAME secret.' }
foreach ($file in $files) {
    $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
    if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate) {
        throw "$($file.Name) needs a trusted, timestamped Authenticode signature."
    }
    $name = $signature.SignerCertificate.GetNameInfo(
        [System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
    if ($name -cne $env:PUBLISHER) { throw "$($file.Name) was signed by an unexpected publisher." }
    Write-Output "Verified $($file.Name)"
}
