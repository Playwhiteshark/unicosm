<#
.SYNOPSIS
  Deploy (or update) the always-on Unicosm runtime on Google Cloud Run.

.DESCRIPTION
  Idempotent. Creates, if missing: required APIs, an Artifact Registry repo that
  keeps only the newest image, a private Cloud Storage bucket for the sign-in
  state, a dedicated service account with access to only that bucket and the
  runtime token secret, and the runtime token itself (random, never printed).
  Then builds the image with Cloud Build, deploys Cloud Run with scale-to-zero
  (max 1 instance), points the Cloudflare relay at it, and writes
  UCL_RUNTIME_URL / UCL_RUNTIME_TOKEN into the local gitignored .env so
  `npm run hosted:push-state` works.

  Requires: gcloud (authenticated: gcloud auth login), a project with billing
  linked, and wrangler logged in for the relay step.

  With -AccountId, deploys an ADDITIONAL student's isolated runtime instead:
  its own Cloud Run service, private state bucket, service account and token
  secret (each derived from the account ID and refused if they would equal the
  owner's), reusing the existing image. It never writes .env or the owner's
  relay secrets; it registers the runtime, disabled, in the gitignored
  .local/relay-accounts.json for tools/relay-accounts.ts to invite/enable/push.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File deploy\cloud-run\deploy.ps1 -ProjectId my-ucl-study

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File deploy\cloud-run\deploy.ps1 -ProjectId my-ucl-study -AccountId second-student
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ProjectId,
  [string]$Region = "europe-west1",
  [string]$Service = "ucl-study-runtime",
  [string]$EnvFile = ".env",
  [string]$BillingAccount = "",
  [switch]$SkipRelay,
  # Additional-account mode (see DESCRIPTION). Lowercase, 3-16 chars.
  [string]$AccountId = "",
  # Public https origin of your Cloudflare relay. Defaults to UCL_PUBLIC_RELAY_ORIGIN from the environment or -EnvFile.
  [string]$RelayOrigin = "",
  # Additional-account mode: rebuild the image instead of reusing runtime:latest.
  [switch]$Build
)

$ErrorActionPreference = "Stop"
# A freshly installed Cloud SDK may not be on PATH in an already-open shell.
$sdkBin = Join-Path $env:LOCALAPPDATA "Google\Cloud SDK\google-cloud-sdk\bin"
if (-not (Get-Command gcloud -ErrorAction SilentlyContinue) -and (Test-Path $sdkBin)) { $env:PATH = "$sdkBin;$env:PATH" }
$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
Set-Location $repoRoot

# Windows PowerShell 5.1 turns native stderr (gcloud's progress and expected
# "not found" output) into terminating errors under "Stop", so native calls
# run under "Continue" and are judged by their exit code alone.
function Invoke-Gcloud {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { & gcloud @args 2>&1 | ForEach-Object { "$_" } } finally { $ErrorActionPreference = $previous }
  if ($LASTEXITCODE -ne 0) { throw "gcloud $($args -join ' ') failed with exit code $LASTEXITCODE" }
}
function Test-Gcloud {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { & gcloud @args *> $null } finally { $ErrorActionPreference = $previous }
  return $LASTEXITCODE -eq 0
}
function Get-GcloudValue {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { $value = & gcloud @args 2>$null } finally { $ErrorActionPreference = $previous }
  if ($LASTEXITCODE -ne 0) { throw "gcloud $($args[0]) $($args[1]) failed with exit code $LASTEXITCODE" }
  return ("$value").Trim()
}
function Invoke-Wrangler {
  param([string]$InputText, [string[]]$Arguments)
  $previous = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    # Your own relay settings (written by `unicosm setup relay`) win over the template.
    if (Test-Path "wrangler.local.jsonc") { $Arguments = @($Arguments + @("--config", "wrangler.local.jsonc")) }
    if ($InputText) { $InputText | & npx wrangler @Arguments 2>&1 | ForEach-Object { "$_" } }
    else { & npx wrangler @Arguments 2>&1 | ForEach-Object { "$_" } }
  } finally { $ErrorActionPreference = $previous }
  if ($LASTEXITCODE -ne 0) { throw "wrangler $($Arguments -join ' ') failed with exit code $LASTEXITCODE" }
}

$repo = "ucl-study"
$ownerService = "ucl-study-runtime"
$ownerBucket = "$ProjectId-ucl-study-state"
$ownerSecret = "ucl-runtime-token"
$bucket = $ownerBucket
$secret = $ownerSecret
$image = "$Region-docker.pkg.dev/$ProjectId/$repo/runtime:latest"
$relayOrigin = $RelayOrigin
if (-not $relayOrigin) { $relayOrigin = $env:UCL_PUBLIC_RELAY_ORIGIN }
if (-not $relayOrigin -and (Test-Path $EnvFile)) {
  $line = Get-Content $EnvFile | Where-Object { $_ -match '^UCL_PUBLIC_RELAY_ORIGIN=' } | Select-Object -First 1
  if ($line) { $relayOrigin = ($line -replace '^UCL_PUBLIC_RELAY_ORIGIN=', '').Trim() }
}
if ($relayOrigin -notmatch '^https://[^/]+$') {
  throw "Set the relay origin: -RelayOrigin https://<your-relay-host>, or UCL_PUBLIC_RELAY_ORIGIN in the environment or $EnvFile."
}
$accountMode = [bool]$AccountId
if ($accountMode) {
  if ($AccountId -notmatch '^[a-z][a-z0-9-]{2,15}$') { throw "AccountId must match ^[a-z][a-z0-9-]{2,15}$." }
  # The service (and so its service account) is always derived from the
  # account ID; an override could name the owner's service, whatever it is.
  if ($PSBoundParameters.ContainsKey('Service')) { throw "-Service cannot be combined with -AccountId." }
  $Service = "ucl-rt-$AccountId"
  $bucket = "$ProjectId-ucl-state-$AccountId"
  $secret = "ucl-runtime-token-$AccountId"
  # Fail closed: an additional account must never share the owner's state,
  # credential or identity.
  if ($Service -eq $ownerService -or $bucket -eq $ownerBucket -or $secret -eq $ownerSecret) {
    throw "Refusing: additional account would reuse the owner's service, bucket or secret."
  }
  if ($Service.Length -gt 30) { throw "Service name must be 30 characters or fewer (service account limit)." }
}
$serviceAccount = "$Service@$ProjectId.iam.gserviceaccount.com"

Write-Host "Project $ProjectId, region $Region"
Invoke-Gcloud config set project $ProjectId --quiet

if ($accountMode -and (Test-Gcloud run services describe $Service --region $Region)) {
  # Only ever update a service that already belongs to this account.
  $existingAccount = Get-GcloudValue run services describe $Service --region $Region `
    --format "value(spec.template.spec.containers[0].env.filter(name=UCL_ACCOUNT_ID).extract(value).flatten())"
  if ($existingAccount -and $existingAccount -ne $AccountId) { throw "Refusing: $Service belongs to another account." }
  $existingBucket = Get-GcloudValue run services describe $Service --region $Region `
    --format "value(spec.template.spec.containers[0].env.filter(name=UCL_HOSTED_STATE_BUCKET).extract(value).flatten())"
  if ($existingBucket -and $existingBucket -ne $bucket) { throw "Refusing: $Service uses a different state bucket." }
}

Write-Host "Enabling APIs..."
Invoke-Gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com `
  storage.googleapis.com secretmanager.googleapis.com iam.googleapis.com --quiet

if (-not (Test-Gcloud artifacts repositories describe $repo --location $Region)) {
  Write-Host "Creating Artifact Registry repository $repo..."
  Invoke-Gcloud artifacts repositories create $repo --repository-format docker --location $Region `
    --description "Unicosm runtime image"
}
# Keep only the newest image so storage stays inside the 0.5 GB free tier.
$policy = Join-Path ([System.IO.Path]::GetTempPath()) "ucl-ar-cleanup.json"
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)  # gcloud and dotenv reject a BOM
$policyJson = @'
[
  {"name": "keep-newest", "action": {"type": "Keep"}, "mostRecentVersions": {"keepCount": 1}},
  {"name": "delete-rest", "action": {"type": "Delete"}, "condition": {"tagState": "any"}}
]
'@
[System.IO.File]::WriteAllText($policy, $policyJson, $utf8NoBom)
Invoke-Gcloud artifacts repositories set-cleanup-policies $repo --location $Region --policy $policy --no-dry-run --quiet
Remove-Item $policy -Force

if (-not (Test-Gcloud storage buckets describe "gs://$bucket")) {
  Write-Host "Creating private state bucket..."
  Invoke-Gcloud storage buckets create "gs://$bucket" --location $Region --uniform-bucket-level-access --public-access-prevention
}

if (-not (Test-Gcloud iam service-accounts describe $serviceAccount)) {
  Write-Host "Creating runtime service account..."
  Invoke-Gcloud iam service-accounts create $Service --display-name "Unicosm runtime"
}
Invoke-Gcloud storage buckets add-iam-policy-binding "gs://$bucket" --member "serviceAccount:$serviceAccount" --role roles/storage.objectAdmin --quiet | Out-Null

if (-not (Test-Gcloud secrets describe $secret)) {
  Write-Host "Creating runtime token secret (value is generated locally and never printed)..."
  $bytes = New-Object byte[] 48
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $token = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
  $tokenFile = Join-Path ([System.IO.Path]::GetTempPath()) ("ucl-token-" + [guid]::NewGuid() + ".txt")
  [System.IO.File]::WriteAllText($tokenFile, $token)
  try {
    Invoke-Gcloud secrets create $secret --replication-policy automatic --data-file $tokenFile
  } finally {
    Remove-Item $tokenFile -Force
    $token = $null
  }
}
Invoke-Gcloud secrets add-iam-policy-binding $secret --member "serviceAccount:$serviceAccount" --role roles/secretmanager.secretAccessor --quiet | Out-Null

if (-not $accountMode -or $Build) {
  Write-Host "Building image with Cloud Build (takes a few minutes)..."
  Invoke-Gcloud builds submit --config deploy/cloud-run/cloudbuild.yaml --substitutions "_IMAGE=$image" --region $Region .
} else {
  Write-Host "Reusing the existing runtime image (pass -Build to rebuild)."
}
if ($accountMode) {
  # Pin the exact digest so the additional runtime runs the same reviewed build.
  $digest = Get-GcloudValue artifacts docker images describe $image --format "value(image_summary.digest)"
  if ($digest -match '^sha256:') { $image = ($image -replace ':latest$', '') + "@$digest" }
}

# Optional Moodle app token (set with deploy\cloud-run\set-moodle-token.ps1). When
# present, Moodle tools call Moodle's app API directly instead of the hosted browser.
$moodleSecret = if ($accountMode) { "ucl-moodle-token-$AccountId" } else { "ucl-moodle-token" }
$secretsArg = "UCL_RUNTIME_TOKEN=${secret}:latest"
if (Test-Gcloud secrets describe $moodleSecret) {
  Invoke-Gcloud secrets add-iam-policy-binding $moodleSecret --member "serviceAccount:$serviceAccount" --role roles/secretmanager.secretAccessor --quiet | Out-Null
  $secretsArg += ",UCL_MOODLE_TOKEN=${moodleSecret}:latest"
  Write-Host "Moodle app token secret $moodleSecret found; Moodle tools will use the Moodle app API."
}

Write-Host "Deploying Cloud Run service..."
Invoke-Gcloud run deploy $Service `
  --image $image `
  --region $Region `
  --service-account $serviceAccount `
  --execution-environment gen2 `
  --cpu 1 --memory 2Gi `
  --min-instances 0 --max-instances 1 --concurrency 8 `
  --timeout 900 `
  --allow-unauthenticated `
  --set-secrets $secretsArg `
  --set-env-vars "UCL_HOSTED_STATE_BUCKET=$bucket,UCL_PUBLIC_RELAY_ORIGIN=$relayOrigin,UCL_EGRESS_URL=$($relayOrigin -replace '^https:','wss:')/egress/client" `
  --quiet

if ($accountMode) {
  # Register (disabled) in the local registry, then give the runtime its
  # account binding and opaque sign-in path. The token goes over stdin only.
  $url = Get-GcloudValue run services describe $Service --region $Region --format "value(status.url)"
  if (-not $url.StartsWith("https://")) { throw "Could not read the Cloud Run URL." }
  $token = Get-GcloudValue secrets versions access latest --secret $secret
  $previous = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { $token | & npx tsx tools/relay-accounts.ts register $AccountId $url 2>&1 | ForEach-Object { "$_" } } finally { $ErrorActionPreference = $previous }
  if ($LASTEXITCODE -ne 0) { throw "Registering $AccountId failed." }
  $token = $null
  $signinPath = (& npx tsx tools/relay-accounts.ts signin-path $AccountId).Trim()
  if ($signinPath -notmatch '^/signin/a/[A-Za-z0-9_-]{22,64}$') { throw "Could not read the sign-in path." }
  Invoke-Gcloud run services update $Service --region $Region --update-env-vars "UCL_ACCOUNT_ID=$AccountId,UCL_SIGNIN_PATH=$signinPath" --quiet
}

$url = Get-GcloudValue run services describe $Service --region $Region --format "value(status.url)"
if (-not $url.StartsWith("https://")) { throw "Could not read the Cloud Run URL." }
Write-Host "Runtime URL: $url"
$health = Invoke-RestMethod -Uri "$url/health" -TimeoutSec 120
Write-Host "Runtime health: ok=$($health.ok)"

if ($accountMode) {
  if ($BillingAccount) {
    Invoke-Gcloud billing budgets create --billing-account $BillingAccount --display-name "Unicosm $AccountId guard" `
      --budget-amount 1 --threshold-rule percent=0.01 --threshold-rule percent=1.0 --filter-projects "projects/$ProjectId"
  }
  Write-Host ""
  Write-Host "Done. $AccountId is registered DISABLED in .local/relay-accounts.json. Next:"
  Write-Host "  npx tsx tools/relay-accounts.ts invite $AccountId 7   (prints a one-time code)"
  Write-Host "  npx tsx tools/relay-accounts.ts enable $AccountId"
  Write-Host "  npx tsx tools/relay-accounts.ts push"
  return
}

# Local helper settings (gitignored .env). Token read from Secret Manager, not echoed.
$token = Get-GcloudValue secrets versions access latest --secret $secret
$lines = @()
if (Test-Path $EnvFile) { $lines = @(Get-Content $EnvFile | Where-Object { $_ -notmatch '^(UCL_RUNTIME_URL|UCL_RUNTIME_TOKEN)=' }) }
$lines += "UCL_RUNTIME_URL=$url"
$lines += "UCL_RUNTIME_TOKEN=$token"
[System.IO.File]::WriteAllText((Join-Path $repoRoot $EnvFile), (($lines -join "`n") + "`n"), $utf8NoBom)
Write-Host "Wrote UCL_RUNTIME_URL/UCL_RUNTIME_TOKEN to $EnvFile (gitignored)."

if (-not $SkipRelay) {
  Write-Host "Pointing the Cloudflare relay at the runtime..."
  Push-Location relay-worker
  try {
    Invoke-Wrangler -InputText $url -Arguments @("secret", "put", "RUNTIME_URL")
    Invoke-Wrangler -InputText $token -Arguments @("secret", "put", "RUNTIME_TOKEN")
    # Deploy the relay code that knows how to forward to Cloud Run and serve /signin.
    Invoke-Wrangler -Arguments @("deploy")
  } finally {
    Pop-Location
  }
}
$token = $null

if ($BillingAccount) {
  Write-Host "Creating a 1 GBP/USD budget alert so any accidental spend is visible..."
  Invoke-Gcloud billing budgets create --billing-account $BillingAccount --display-name "Unicosm guard" `
    --budget-amount 1 --threshold-rule percent=0.01 --threshold-rule percent=1.0 --filter-projects "projects/$ProjectId"
}

Write-Host ""
Write-Host "Done. Next: npm run hosted:push-state   (seed the cloud sign-in state from this laptop)"
