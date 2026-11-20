<#
.SYNOPSIS
  Deploy (or update) the always-on UCL Study Connector runtime on Google Cloud Run.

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

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File deploy\cloud-run\deploy.ps1 -ProjectId my-ucl-study
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ProjectId,
  [string]$Region = "europe-west1",
  [string]$Service = "ucl-study-runtime",
  [string]$EnvFile = ".env",
  [string]$BillingAccount = "",
  [switch]$SkipRelay
)

$ErrorActionPreference = "Stop"
# A freshly installed Cloud SDK may not be on PATH in an already-open shell.
$sdkBin = Join-Path $env:LOCALAPPDATA "Google\Cloud SDK\google-cloud-sdk\bin"
if (-not (Get-Command gcloud -ErrorAction SilentlyContinue) -and (Test-Path $sdkBin)) { $env:PATH = "$sdkBin;$env:PATH" }
$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
Set-Location $repoRoot

function Invoke-Gcloud {
  & gcloud @args
  if ($LASTEXITCODE -ne 0) { throw "gcloud $($args -join ' ') failed with exit code $LASTEXITCODE" }
}
function Test-Gcloud {
  & gcloud @args *> $null
  return $LASTEXITCODE -eq 0
}

$repo = "ucl-study"
$bucket = "$ProjectId-ucl-study-state"
$serviceAccount = "$Service@$ProjectId.iam.gserviceaccount.com"
$secret = "ucl-runtime-token"
$image = "$Region-docker.pkg.dev/$ProjectId/$repo/runtime:latest"
$relayOrigin = "https://your-relay.your-account.workers.dev"

Write-Host "Project $ProjectId, region $Region"
Invoke-Gcloud config set project $ProjectId --quiet

Write-Host "Enabling APIs..."
Invoke-Gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com `
  storage.googleapis.com secretmanager.googleapis.com iam.googleapis.com --quiet

if (-not (Test-Gcloud artifacts repositories describe $repo --location $Region)) {
  Write-Host "Creating Artifact Registry repository $repo..."
  Invoke-Gcloud artifacts repositories create $repo --repository-format docker --location $Region `
    --description "UCL Study Connector runtime image"
}
# Keep only the newest image so storage stays inside the 0.5 GB free tier.
$policy = Join-Path ([System.IO.Path]::GetTempPath()) "ucl-ar-cleanup.json"
@'
[
  {"name": "keep-newest", "action": {"type": "Keep"}, "mostRecentVersions": {"keepCount": 1}},
  {"name": "delete-rest", "action": {"type": "Delete"}, "condition": {"tagState": "any"}}
]
'@ | Set-Content -Encoding utf8 $policy
Invoke-Gcloud artifacts repositories set-cleanup-policies $repo --location $Region --policy $policy --no-dry-run --quiet
Remove-Item $policy -Force

if (-not (Test-Gcloud storage buckets describe "gs://$bucket")) {
  Write-Host "Creating private state bucket..."
  Invoke-Gcloud storage buckets create "gs://$bucket" --location $Region --uniform-bucket-level-access --public-access-prevention
}

if (-not (Test-Gcloud iam service-accounts describe $serviceAccount)) {
  Write-Host "Creating runtime service account..."
  Invoke-Gcloud iam service-accounts create $Service --display-name "UCL Study Connector runtime"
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

Write-Host "Building image with Cloud Build (takes a few minutes)..."
Invoke-Gcloud builds submit --config deploy/cloud-run/cloudbuild.yaml --substitutions "_IMAGE=$image" --region $Region .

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
  --set-secrets "UCL_RUNTIME_TOKEN=${secret}:latest" `
  --set-env-vars "UCL_HOSTED_STATE_BUCKET=$bucket,UCL_PUBLIC_RELAY_ORIGIN=$relayOrigin" `
  --quiet

$url = (& gcloud run services describe $Service --region $Region --format "value(status.url)").Trim()
if (-not $url.StartsWith("https://")) { throw "Could not read the Cloud Run URL." }
Write-Host "Runtime URL: $url"
$health = Invoke-RestMethod -Uri "$url/healthz" -TimeoutSec 120
Write-Host "Runtime health: ok=$($health.ok)"

# Local helper settings (gitignored .env). Token read from Secret Manager, not echoed.
$token = (& gcloud secrets versions access latest --secret $secret).Trim()
$lines = @()
if (Test-Path $EnvFile) { $lines = Get-Content $EnvFile | Where-Object { $_ -notmatch '^(UCL_RUNTIME_URL|UCL_RUNTIME_TOKEN)=' } }
$lines += "UCL_RUNTIME_URL=$url"
$lines += "UCL_RUNTIME_TOKEN=$token"
Set-Content -Path $EnvFile -Value $lines -Encoding utf8
Write-Host "Wrote UCL_RUNTIME_URL/UCL_RUNTIME_TOKEN to $EnvFile (gitignored)."

if (-not $SkipRelay) {
  Write-Host "Pointing the Cloudflare relay at the runtime..."
  Push-Location relay-worker
  try {
    $url | npx wrangler secret put RUNTIME_URL
    if ($LASTEXITCODE -ne 0) { throw "wrangler secret put RUNTIME_URL failed" }
    $token | npx wrangler secret put RUNTIME_TOKEN
    if ($LASTEXITCODE -ne 0) { throw "wrangler secret put RUNTIME_TOKEN failed" }
    # Deploy the relay code that knows how to forward to Cloud Run and serve /signin.
    npx wrangler deploy
    if ($LASTEXITCODE -ne 0) { throw "wrangler deploy failed" }
  } finally {
    Pop-Location
  }
}
$token = $null

if ($BillingAccount) {
  Write-Host "Creating a 1 GBP/USD budget alert so any accidental spend is visible..."
  Invoke-Gcloud billing budgets create --billing-account $BillingAccount --display-name "UCL Study Connector guard" `
    --budget-amount 1 --threshold-rule percent=0.01 --threshold-rule percent=1.0 --filter-projects "projects/$ProjectId"
}

Write-Host ""
Write-Host "Done. Next: npm run hosted:push-state   (seed the cloud sign-in state from this laptop)"
