<#
.SYNOPSIS
  Store the local Moodle app token in Secret Manager and attach it to the Cloud Run runtime.

.DESCRIPTION
  Reads the token written by `npm run auth:moodle-app` (UCL_MOODLE_APP_TOKEN_FILE,
  default .local/moodle-app-token.json), adds it as a new version of the secret
  ucl-moodle-token (or ucl-moodle-token-<AccountId>), grants the runtime's service
  account access, and updates the service so UCL_MOODLE_TOKEN comes from it.
  The token goes to gcloud through a temporary file that is deleted at once; it is
  never printed. Run it again after signing in again when the token expires.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File deploy\cloud-run\set-moodle-token.ps1 -ProjectId my-ucl-study
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ProjectId,
  [string]$Region = "europe-west1",
  [string]$AccountId = "",
  [string]$TokenFile = ""
)
$ErrorActionPreference = "Stop"

function Invoke-Gcloud {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { & gcloud @args 2>&1 | ForEach-Object { "$_" } } finally { $ErrorActionPreference = $previous }
  if ($LASTEXITCODE -ne 0) { throw "gcloud $($args[0]) $($args[1]) failed with exit code $LASTEXITCODE" }
}
function Test-Gcloud {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { & gcloud @args *> $null } finally { $ErrorActionPreference = $previous }
  return $LASTEXITCODE -eq 0
}

if ($AccountId -and $AccountId -notmatch '^[a-z][a-z0-9-]{2,15}$') { throw "AccountId must match ^[a-z][a-z0-9-]{2,15}$." }
$service = if ($AccountId) { "ucl-rt-$AccountId" } else { "ucl-study-runtime" }
$secret = if ($AccountId) { "ucl-moodle-token-$AccountId" } else { "ucl-moodle-token" }
$serviceAccount = "$service@$ProjectId.iam.gserviceaccount.com"
if (-not $TokenFile) { $TokenFile = if ($env:UCL_MOODLE_APP_TOKEN_FILE) { $env:UCL_MOODLE_APP_TOKEN_FILE } else { ".local/moodle-app-token.json" } }
if (-not (Test-Path $TokenFile)) { throw "No token file at $TokenFile. Run: npm run auth:moodle-app" }
$saved = Get-Content $TokenFile -Raw | ConvertFrom-Json
if ($saved.token -notmatch '^[A-Za-z0-9]+$') { throw "$TokenFile does not hold a valid Moodle app token." }

Invoke-Gcloud config set project $ProjectId --quiet | Out-Null
$tmp = New-TemporaryFile
try {
  [System.IO.File]::WriteAllText($tmp.FullName, $saved.token, (New-Object System.Text.UTF8Encoding($false)))
  if (Test-Gcloud secrets describe $secret) {
    Invoke-Gcloud secrets versions add $secret --data-file $tmp.FullName | Out-Null
  } else {
    Invoke-Gcloud secrets create $secret --replication-policy automatic --data-file $tmp.FullName | Out-Null
  }
} finally {
  Remove-Item $tmp.FullName -Force
}
Invoke-Gcloud secrets add-iam-policy-binding $secret --member "serviceAccount:$serviceAccount" --role roles/secretmanager.secretAccessor --quiet | Out-Null
Invoke-Gcloud run services update $service --region $Region --update-secrets "UCL_MOODLE_TOKEN=${secret}:latest" --quiet | Out-Null
Write-Host "Moodle app token stored in $secret and attached to $service."
