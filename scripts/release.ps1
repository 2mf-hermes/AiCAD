# Build and deliver AiCAD with corresponding sources and license notices.
# Use -PrepareOnly to prepare artifacts without creating a GitHub release.
param(
    [Parameter(Mandatory = $true)][string]$Version,
    [switch]$Draft,
    [switch]$Prerelease,
    [switch]$SkipBuild,
    [switch]$PrepareOnly,
    [string]$SourceCache = "",
    [string]$Notes = "",
    [string]$NotesFile = ""
)
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
$clean = $Version.TrimStart('v', 'V')
if ($clean -notmatch '^\d+\.\d+\.\d+(\.\d+)?$') { throw 'Invalid release version' }
$tag = "v$clean"
if ((Get-Content package.json -Raw | ConvertFrom-Json).version -ne $clean) { throw 'Package version must match release' }
$status = git status --porcelain
if ($LASTEXITCODE -ne 0 -or $status) { throw 'Use a clean committed source checkout' }
$head = git rev-parse HEAD
if ($LASTEXITCODE -ne 0) { throw 'Cannot resolve source commit' }
if (-not $PrepareOnly) {
    if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw 'GitHub CLI is required' }
    $tagCommit = git rev-parse "$tag^{commit}" 2>$null
    if ($LASTEXITCODE -ne 0 -or $tagCommit -ne $head) { throw 'Release tag must point to the checked source commit' }
    $remoteTag = git ls-remote origin "refs/tags/$tag" "refs/tags/$tag^{}"
    if ($LASTEXITCODE -ne 0 -or -not $remoteTag -or -not ($remoteTag -match $head)) { throw 'Push and verify the matching tag before publishing' }
}
if ($NotesFile) {
    $Notes = [IO.File]::ReadAllText((Resolve-Path $NotesFile), [Text.Encoding]::UTF8)
    if (-not $Notes.Trim()) { throw 'Release notes are empty' }
}
# Regeneration must agree with the committed notices, otherwise review and commit.
& node scripts/licenses.mjs
if ($LASTEXITCODE -ne 0) { throw 'License collection failed' }
$noticeChanges = git status --porcelain
if ($LASTEXITCODE -ne 0 -or $noticeChanges) { throw 'Review and commit regenerated notices before release' }
if (-not $SkipBuild) {
    & (Join-Path $PSScriptRoot '..\build.ps1') -Version $clean
    if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
}
$exePath = Join-Path (Get-Location) 'dist-exe\AiCad.exe'
if (-not (Test-Path $exePath)) { throw 'Executable is missing' }
$vi = (Get-Item $exePath).VersionInfo
if ($vi.FileVersion -ne $clean -or $vi.ProductVersion -ne $clean) { throw 'Executable version does not match release' }
if ($SourceCache) { & node scripts/source-kit.mjs $SourceCache }
else { & node scripts/source-kit.mjs }
if ($LASTEXITCODE -ne 0) { throw 'Corresponding source packaging failed' }
$names = @('AiCad.exe', "AiCAD-Geometry-Sources-$clean.zip", 'THIRD-PARTY-NOTICES.txt', 'GEOMETRY-SOURCES.md')
$files = @($names | ForEach-Object { Join-Path (Get-Location) "dist-exe\$_" })
$sums = @($files | ForEach-Object { "$( (Get-FileHash $_ -Algorithm SHA256).Hash.ToLower() )  $(Split-Path $_ -Leaf)" })
$sumPath = Join-Path (Get-Location) 'dist-exe\SHA256SUMS.txt'
[IO.File]::WriteAllLines($sumPath, $sums, [Text.Encoding]::ASCII)
$files += $sumPath
if ($PrepareOnly) {
    Write-Host "Prepared AiCAD $clean from $head. No files uploaded."
    exit 0
}
if (-not $Notes) { $Notes = "AiCAD $clean`n`nEditable 3D modeling and 2D CAD improvements, compatibility fixes, and offline license notices. Corresponding geometry sources and rebuild instructions are attached. AiCAD application source: tag $tag." }
$releaseArgs = @('release', 'create', $tag, '--verify-tag', '--title', "AiCAD $clean", '--notes', $Notes) + $files
if ($Draft) { $releaseArgs += '--draft' }
if ($Prerelease) { $releaseArgs += '--prerelease' }
& gh @releaseArgs
if ($LASTEXITCODE -ne 0) { throw 'Release creation failed' }
Write-Host "Published AiCAD $clean with corresponding sources and notices."
