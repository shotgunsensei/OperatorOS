# Synthetic-only test: never queries the actual machine. Run in a fresh no-profile shell.
$ErrorActionPreference = 'Stop'
$path = Join-Path $PSScriptRoot 'InventoryHealth-Candidate.ps1'
# Pin the exact LF source bytes before the test invokes anything.
$source = [IO.File]::ReadAllText($path).Replace("`r`n", "`n")
$sha = [Security.Cryptography.SHA256]::Create()
try { $digest = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($source))).Replace('-', '').ToLowerInvariant() } finally { $sha.Dispose() }
if ($digest -ne '0469cc20a14f2390b8ab550905067517ad2c48d38c7dfbdb61e8d8e2846033c0') { throw 'Unreviewed test source changed; refusing invocation' }
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$errors)
if ($errors.Count -ne 0) { throw 'Candidate syntax invalid' }
$commands = @($ast.FindAll({param($n) $n -is [System.Management.Automation.Language.CommandAst]}, $true))
if ($commands.Count -ne 3 -or @($commands | Where-Object {$_.GetCommandName() -notin @('Get-CimInstance','ConvertTo-Json')}).Count -ne 0) { throw 'Unexpected command in candidate; test refuses to invoke it' }
if (@($commands | Where-Object {$_.Redirections.Count -gt 0}).Count -ne 0) { throw 'Unexpected output redirection' }
$fixtureState = [pscustomobject]@{ scenario = 'normal'; queryCount = 0 }
function Get-CimInstance {
    [CmdletBinding()]
    param([string]$ClassName,[string[]]$Property,[string]$Filter)
    $fixtureState.queryCount += 1
    if ($fixtureState.scenario -eq 'failure') { throw 'Synthetic private path: must not escape' }
    if ($ClassName -eq 'Win32_OperatingSystem' -and -not $Filter -and ($Property -join ',') -eq 'Version,BuildNumber,FreePhysicalMemory,TotalVisibleMemorySize') {
        return [pscustomobject]@{Version='10.0.19045';BuildNumber='19045';FreePhysicalMemory=25;TotalVisibleMemorySize=100;Secret='must not escape'}
    }
    if ($ClassName -eq 'Win32_LogicalDisk' -and $Filter -eq 'DriveType=3' -and ($Property -join ',') -eq 'Size,FreeSpace') {
        if ($fixtureState.scenario -eq 'empty') { return }
        [pscustomobject]@{Size=100;FreeSpace=9;SerialNumber='must not escape'}
        [pscustomobject]@{Size=100;FreeSpace=10;Label='must not escape'}
        [pscustomobject]@{Size=100;FreeSpace=$null}
        return
    }
    throw 'Unexpected synthetic query arguments'
}
$normal = & $path
if ($normal -match 'must not escape') { throw 'Private data escaped projection' }
$data = $normal | ConvertFrom-Json
if ($data.os.status -ne 'measured' -or $data.os.memoryAvailablePercent -ne 25 -or $data.fixedVolumes.status -ne 'partial' -or $data.fixedVolumes.volumeCount -ne 3 -or $data.fixedVolumes.measuredCount -ne 2 -or $data.fixedVolumes.under10PercentFreeCount -ne 1) { throw 'Incorrect synthetic measurement' }
$fixtureState.scenario = 'empty'
$data = (& $path) | ConvertFrom-Json
if ($data.fixedVolumes.status -ne 'unavailable' -or $data.fixedVolumes.volumeCount -ne 0) { throw 'Empty volume set treated as measured' }
$fixtureState.scenario = 'failure'
$json = & $path
if ($json -match 'must not escape|private path') { throw 'Raw error escaped projection' }
$data = $json | ConvertFrom-Json
if ($data.os.status -ne 'unavailable' -or $data.fixedVolumes.status -ne 'unavailable' -or $null -ne $data.os.memoryAvailablePercent -or $null -ne $data.fixedVolumes.measuredCount -or $fixtureState.queryCount -ne 6) { throw 'Failure fabricated measurement or query count incorrect' }
Write-Output 'PASS: syntax + command allowlist; 3 synthetic scenarios, 6 explicitly mocked local queries; no real CIM or external contact.'
