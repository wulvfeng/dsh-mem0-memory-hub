# Apply the mem0 profile blocks to the DSH desktop patch: an empty mcp-manager
# servers map (memory tools come from the plugin, not an MCP server) and the
# autosave Stop hook.
#
# The plugin itself is installed as a bundle (Plugins page, or plugin_manager install_bundle);
# this script only writes the profile's cordis.patch.yml blocks that the plugin cannot set itself.
# Run in a normal PowerShell window (the DSH tool sandbox cannot write ~/.dsh).
param(
    [string]$ProfilePath = "",
    [switch]$SkipMcp,
    [switch]$SkipHook
)
$ErrorActionPreference = 'Stop'
$root = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
if (-not $ProfilePath) {
    $dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
    $ProfilePath = Join-Path $dshHome 'profiles\desktop\cordis.patch.yml'
}
$blocks = @()
if (-not $SkipMcp)  { $blocks += Join-Path $root 'patch-block.yml' }
if (-not $SkipHook) { $blocks += Join-Path $root 'patch-hook.yml' }

if (-not (Test-Path $ProfilePath)) { throw "profile patch not found: $ProfilePath" }

$orig = [System.IO.File]::ReadAllText($ProfilePath, [System.Text.Encoding]::UTF8)
$append = @()
foreach ($b in $blocks) {
    $text = [System.IO.File]::ReadAllText($b, [System.Text.Encoding]::UTF8)
    $marker = ($text -split "`n" | Where-Object { $_ -match '^# mem0' } | Select-Object -First 1)
    if ($marker -and $orig.Contains($marker)) {
        Write-Host "skip (already present): $marker"
        continue
    }
    $append += $text.TrimEnd()
}

if ($append.Count -eq 0) { Write-Host 'nothing to do.'; exit 0 }

$bak = "$ProfilePath.bak-mem0-" + (Get-Date -Format 'yyyyMMdd-HHmmss')
Copy-Item $ProfilePath $bak -Force
Write-Host "backup: $bak"

$nl = [string][char]10 + [char]10
$enc = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($ProfilePath, $orig.TrimEnd() + $nl + ($append -join $nl) + [char]10, $enc)
Write-Host "updated: $ProfilePath"
Write-Host ''
Write-Host 'Restart DeepSeek Harness, then:'
Write-Host '  - MCP: tools memory_add / memory_search / memory_list / memory_delete appear in new sessions'
Write-Host '  - Autosave: every finished turn runs the Stop hook; check mem0-dsh\data\autosave\autosave.log'