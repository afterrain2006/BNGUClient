param(
    [Parameter(Mandatory = $true)][string]$FfmpegSdk,
    [switch]$Release
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$sdkRoot = (Resolve-Path -LiteralPath $FfmpegSdk).Path
foreach ($required in @('include/libavcodec/avcodec.h', 'lib/avcodec.lib', 'bin/ffmpeg.exe')) {
    if (-not (Test-Path -LiteralPath (Join-Path $sdkRoot $required))) {
        throw "Missing FFmpeg SDK file: $required. Use a Windows x64 shared build with include/, lib/, and bin/."
    }
}
$previousSdk = $env:BNGU_FFMPEG_SDK
$previousIncremental = $env:CARGO_INCREMENTAL
Push-Location $projectRoot
try {
    $env:BNGU_FFMPEG_SDK = $sdkRoot
    $env:CARGO_INCREMENTAL = '0'
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed' }
    $cargoArguments = @('build', '--manifest-path', 'src-tauri/Cargo.toml', '--features', 'native-video,tauri/custom-protocol')
    $buildProfile = 'debug'
    if ($Release) { $cargoArguments += '--release'; $buildProfile = 'release' }
    & cargo @cargoArguments
    if ($LASTEXITCODE -ne 0) { throw 'Native client build failed' }
    $cargoOutput = Join-Path $projectRoot "src-tauri/target/$buildProfile"
    $portableOutput = Join-Path $projectRoot 'build-lite/native-video'
    New-Item -ItemType Directory -Path $portableOutput -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $cargoOutput 'BNGUClient.exe') -Destination $portableOutput
    # Both the in-process decoder and the compatibility FFmpeg executable use
    # these DLLs. Keep them beside both executables, without a system install.
    Get-ChildItem -LiteralPath (Join-Path $sdkRoot 'bin') -Filter '*.dll' | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination $cargoOutput
        Copy-Item -LiteralPath $_.FullName -Destination $portableOutput
    }
    Copy-Item -LiteralPath (Join-Path $sdkRoot 'bin/ffmpeg.exe') -Destination $portableOutput
    Copy-Item -LiteralPath (Join-Path $sdkRoot 'LICENSE.txt') -Destination (Join-Path $portableOutput 'FFmpeg-LICENSE.txt')
    Copy-Item -LiteralPath (Join-Path $projectRoot 'LICENSE') -Destination (Join-Path $portableOutput 'LICENSE.txt')
    Copy-Item -LiteralPath (Join-Path $projectRoot 'resources') -Destination $portableOutput -Recurse -Force
    Write-Host "Ready: $(Join-Path $portableOutput 'BNGUClient.exe')"
    Write-Host 'Keep the EXE, DLLs and resources folder together.'
} finally {
    $env:BNGU_FFMPEG_SDK = $previousSdk
    $env:CARGO_INCREMENTAL = $previousIncremental
    Pop-Location
}
