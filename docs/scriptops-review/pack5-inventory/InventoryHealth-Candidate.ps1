<#
Pack 5: Inventory & Health Monitoring, hardened candidate (not approved).
Adapted from shotgunsensei/AutomationPacks, pinned source described in README.md.
Modified to minimize collection and avoid writes or external contact.
SPDX-License-Identifier: Apache-2.0
#>
[CmdletBinding()]
param()

$os = [ordered]@{ status = 'unavailable'; version = $null; build = $null; memoryAvailablePercent = $null }
$disk = [ordered]@{ status = 'unavailable'; volumeCount = $null; measuredCount = $null; under10PercentFreeCount = $null }
try {
    $record = Get-CimInstance -ClassName Win32_OperatingSystem -Property Version,BuildNumber,FreePhysicalMemory,TotalVisibleMemorySize -ErrorAction Stop
    if ($record -and $null -ne $record.FreePhysicalMemory -and $record.Version -match '^\d+(\.\d+){1,3}$' -and $record.BuildNumber -match '^\d+$' -and $record.TotalVisibleMemorySize -gt 0 -and $record.FreePhysicalMemory -ge 0 -and $record.FreePhysicalMemory -le $record.TotalVisibleMemorySize) {
        $os.status = 'measured'
        $os.version = [string]$record.Version
        $os.build = [string]$record.BuildNumber
        $os.memoryAvailablePercent = [math]::Round(100.0 * $record.FreePhysicalMemory / $record.TotalVisibleMemorySize, 1)
    }
} catch { $os.status = 'unavailable' }
try {
    $volumes = @(Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType=3' -Property Size,FreeSpace -ErrorAction Stop)
    $measured = 0
    $low = 0
    foreach ($volume in $volumes) {
        if ($null -ne $volume.FreeSpace -and $volume.Size -gt 0 -and $volume.FreeSpace -ge 0 -and $volume.FreeSpace -le $volume.Size) {
            $measured += 1
            if ((100.0 * $volume.FreeSpace / $volume.Size) -lt 10) { $low += 1 }
        }
    }
    $disk.volumeCount = $volumes.Count
    $disk.measuredCount = $measured
    $disk.under10PercentFreeCount = $low
    $disk.status = if ($measured -eq 0) { 'unavailable' } elseif ($measured -lt $volumes.Count) { 'partial' } else { 'measured' }
} catch { $disk.status = 'unavailable' }
[ordered]@{ schemaVersion = 1; os = $os; fixedVolumes = $disk } | ConvertTo-Json -Depth 4 -Compress
