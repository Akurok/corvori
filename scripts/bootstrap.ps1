#!/usr/bin/env pwsh

param(
  [Parameter(Mandatory = $true)][ValidateSet('dev', 'start')][string]$Mode,
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$RunnerArgs
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# Windows PowerShell 5.1 still negotiates TLS 1.0 by default, which GitHub drops
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root

function Get-BunVersion([string]$Path) {
  try {
    $version = (& $Path --version 2>$null | Select-Object -First 1)
    return "$version".Trim()
  } catch {
    return ''
  }
}

function Test-VersionAtLeast([string]$Version, [string]$Minimum) {
  $left = [regex]::Match($Version, '^\d+(\.\d+)*')
  $right = [regex]::Match($Minimum, '^\d+(\.\d+)*')
  if (-not $left.Success -or -not $right.Success) { return $false }

  return [version]$left.Value -ge [version]$right.Value
}

function Get-Sha256Hash([string]$Path) {
  $sha256 = [System.Security.Cryptography.SHA256]::Create()
  $stream = $null
  try {
    $stream = [System.IO.File]::OpenRead($Path)
    $hash = $sha256.ComputeHash($stream)
    return [System.BitConverter]::ToString($hash).Replace('-', '')
  } finally {
    if ($stream) { $stream.Dispose() }
    $sha256.Dispose()
  }
}

# Downloads the pinned Bun into bin/.
function Install-Bun([string]$Version, [string]$Destination, [string]$Suffix = '') {
  $asset = "bun-windows-x64$Suffix"
  $archive = "$asset.zip"
  $base = "https://github.com/oven-sh/bun/releases/download/bun-v$Version"
  $tmp = Join-Path $root "build\tmp\bun-$PID"

  Write-Host "Downloading Bun $Version ($asset)..."
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Path $tmp -Force | Out-Null

  $archivePath = Join-Path $tmp $archive
  $sumsPath = Join-Path $tmp 'SHASUMS256.txt'

  Invoke-WebRequest -Uri "$base/$archive" -OutFile $archivePath -UseBasicParsing
  Invoke-WebRequest -Uri "$base/SHASUMS256.txt" -OutFile $sumsPath -UseBasicParsing

  $line = Get-Content -LiteralPath $sumsPath |
    Where-Object { ((($_ -split '\s+', 2)[1]).Trim() -replace '^\*', '') -eq $archive } |
    Select-Object -First 1
  if (-not $line) { throw "Bun $Version publishes no checksum for $archive." }
  $expected = ($line -split '\s+')[0]

  $actual = Get-Sha256Hash $archivePath
  if ($actual -ne $expected.ToUpperInvariant()) { throw "Checksum mismatch for $archive." }

  Expand-Archive -LiteralPath $archivePath -DestinationPath $tmp -Force
  $extracted = Get-ChildItem -LiteralPath $tmp -Recurse -Filter 'bun.exe' | Select-Object -First 1
  if (-not $extracted) { throw 'The Bun download did not contain bun.exe.' }

  New-Item -ItemType Directory -Path (Split-Path -Parent $Destination) -Force | Out-Null
  Copy-Item -LiteralPath $extracted.FullName -Destination $Destination -Force
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue

  if (-not (Get-BunVersion $Destination) -and -not $Suffix) {
    Write-Host 'That build does not run on this CPU; retrying with the baseline build...'
    Install-Bun $Version $Destination '-baseline'
    return
  }

  Write-Host "Saved Bun to $Destination"
}

# Returns the Bun to run, installing the pinned one if nothing usable is around.
function Resolve-Bun {
  if ($env:BUN_BINARY) { return $env:BUN_BINARY }

  $pins = Get-Content -LiteralPath (Join-Path $root 'versions.json') -Raw | ConvertFrom-Json
  if (-not $pins.bun -or -not $pins.bunMinimum) {
    throw 'versions.json is missing the Bun pins.'
  }

  $bundled = Join-Path $root 'bin\bun.exe'
  $system = (Get-Command bun -CommandType Application -ErrorAction SilentlyContinue |
      Select-Object -First 1)

  if ($system -and (Test-VersionAtLeast (Get-BunVersion $system.Source) $pins.bunMinimum)) {
    return $system.Source
  }

  if (-not (Test-Path -LiteralPath $bundled) -or (Get-BunVersion $bundled) -ne $pins.bun) {
    if ($system) {
      Write-Host "Bun $(Get-BunVersion $system.Source) is older than the required $($pins.bunMinimum)."
    }
    Install-Bun $pins.bun $bundled
  }

  return $bundled
}

# Waits for a keypress. Skipped when stdin is redirected (CI, pipes) or NO_PAUSE is set.
function Wait-BeforeExit([int]$Status) {
  if ($env:NO_PAUSE -or [Console]::IsInputRedirected) { return }

  Write-Host ''
  if ($Status -eq 0) {
    Write-Host 'Finished. Press Enter to close.'
  } elseif ($Status -eq 130 -or $Status -eq 143) {
    Write-Host 'Stopped. Press Enter to close.'
  } else {
    Write-Host "Exited with status $Status. Press Enter to close."
  }
  Read-Host | Out-Null
}

$status = 0
try {
  $bun = Resolve-Bun
  & $bun --no-env-file scripts/runner.ts $Mode @RunnerArgs
  $status = $LASTEXITCODE
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  $status = 1
} finally {
  Wait-BeforeExit $status
}

exit $status
