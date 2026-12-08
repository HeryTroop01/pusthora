$ErrorActionPreference = "Stop"

$Project = "C:\Dev\multipdf-viewer"

Write-Host "`n======================================" -ForegroundColor Cyan
Write-Host "       PUSTHORA GITHUB PREPARATION"
Write-Host "======================================`n" -ForegroundColor Cyan

Set-Location $Project

# 1. Verify Git installation
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    throw "Git is not installed. Install Git before continuing."
}

Write-Host "[1/6] Checking project structure..." -ForegroundColor Yellow

$RequiredFolders = @(
    "src",
    "server",
    "storage",
    "data"
)

foreach ($folder in $RequiredFolders) {
    if (Test-Path $folder) {
        Write-Host "  OK: $folder"
    }
    else {
        Write-Host "  Missing: $folder" -ForegroundColor Yellow
    }
}

# 2. Create or update .gitignore
Write-Host "`n[2/6] Preparing .gitignore..." -ForegroundColor Yellow

$IgnoreRules = @(
    ".env",
    ".env.*",
    "!.env.example",
    "node_modules/",
    "dist/",
    "storage/",
    "data/",
    "backups/",
    "*.log",
    "*.sqlite",
    "*.sqlite3",
    "*.db",
    "*.db-shm",
    "*.db-wal",
    ".DS_Store",
    "Thumbs.db"
)

$IgnoreFile = Join-Path $Project ".gitignore"

if (-not (Test-Path $IgnoreFile)) {
    New-Item -ItemType File -Path $IgnoreFile | Out-Null
}

$ExistingRules = Get-Content $IgnoreFile

foreach ($rule in $IgnoreRules) {
    if ($ExistingRules -notcontains $rule) {
        Add-Content -Path $IgnoreFile -Value $rule
    }
}

Write-Host "  .gitignore updated."

# 3. Create safe environment template
Write-Host "`n[3/6] Preparing .env.example..." -ForegroundColor Yellow

$EnvExample = @'
PORT=3000

ADMIN_USERNAME=admin
ADMIN_PASSWORD=REPLACE_WITH_A_STRONG_PASSWORD

SESSION_SECRET=REPLACE_WITH_A_LONG_RANDOM_SECRET
PDF_SIGNATURE_SECRET=REPLACE_WITH_ANOTHER_LONG_RANDOM_SECRET

PDF_SIGNATURE_EXPIRY=60

VITE_BASE_PATH=/pusthora/
VITE_ALLOWED_HOSTS=your-tailnet-hostname
APP_BASE_PATH=/pusthora
'@

$EnvExamplePath = Join-Path $Project ".env.example"

if (-not (Test-Path $EnvExamplePath)) {
    Set-Content -Path $EnvExamplePath -Value $EnvExample
    Write-Host "  Created .env.example."
}
else {
    Write-Host "  Existing .env.example preserved."
}

# 4. Initialize Git if needed
Write-Host "`n[4/6] Checking Git repository..." -ForegroundColor Yellow

if (-not (Test-Path ".git")) {
    git init
    git branch -M main
}

# Remove sensitive/generated paths from Git tracking.
# This does NOT delete the actual local files.
git rm -r --cached --ignore-unmatch .env storage data backups node_modules dist

# 5. Stage project files
Write-Host "`n[5/6] Staging safe project files..." -ForegroundColor Yellow

git add -A

# Check staged additions and modifications for sensitive paths
$StagedFiles = @(git diff --cached --name-only --diff-filter=ACMRT)

$BlockedPatterns = @(
    '^\.env$',
    '^\.env\.(?!example$)',
    '^storage/',
    '^data/',
    '^backups/',
    '^node_modules/',
    '^dist/'
)

$UnsafeFiles = @(
    $StagedFiles | Where-Object {
        $file = $_
        foreach ($pattern in $BlockedPatterns) {
            if ($file -match $pattern) {
                return $true
            }
        }
        return $false
    }
)

if ($UnsafeFiles.Count -gt 0) {
    Write-Host "`nWARNING: Sensitive files detected!" -ForegroundColor Red
    $UnsafeFiles | ForEach-Object {
        Write-Host "  $_" -ForegroundColor Red
    }

    throw "Git preparation stopped. Review the files above."
}

# 6. Display results
Write-Host "`n[6/6] Preparation complete!" -ForegroundColor Green

Write-Host "`nFiles prepared for GitHub:" -ForegroundColor Cyan

git status --short

Write-Host "`nSensitive directories remain on your computer." -ForegroundColor Green
Write-Host "No PDFs, database files, or actual .env file should be uploaded."

Write-Host "`nIMPORTANT: Review the staged files before committing." -ForegroundColor Yellow

Write-Host "`nNext command:"
Write-Host "git diff --cached --stat" -ForegroundColor Cyan