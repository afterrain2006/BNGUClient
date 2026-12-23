param(
    [string]$FfmpegSdk = $env:BNGU_FFMPEG_SDK,
    [string]$PortableOutput,
    [switch]$Release
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $FfmpegSdk) { $FfmpegSdk = Join-Path $projectRoot 'src-tauri/vendor/ffmpeg' }
if (-not (Test-Path -LiteralPath $FfmpegSdk -PathType Container)) {
    throw 'Windows GPU builds require an x64 shared FFmpeg SDK. Set BNGU_FFMPEG_SDK or use src-tauri/vendor/ffmpeg. For compatibility only run npm.cmd run build:desktop:compat.'
}
$sdkRoot = (Resolve-Path -LiteralPath $FfmpegSdk).Path
foreach ($required in @('include/libavcodec/avcodec.h', 'include/libavutil/hwcontext_d3d11va.h',
        'lib/avcodec.lib', 'lib/avutil.lib', 'bin/ffmpeg.exe', 'LICENSE.txt')) {
    if (-not (Test-Path -LiteralPath (Join-Path $sdkRoot $required))) {
        throw "Missing FFmpeg SDK file: $required. Use a Windows x64 shared build with include/, lib/, and bin/."
    }
}
$bin = Join-Path $sdkRoot 'bin'
foreach ($lib in 'avcodec', 'avutil', 'avformat', 'avfilter', 'avdevice', 'swresample', 'swscale') {
    if (-not (Get-ChildItem -LiteralPath $bin -File -Filter "$lib-*.dll")) {
        throw "Missing FFmpeg runtime library: $lib"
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
    $cargoArguments = @('build', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--bin', 'BNGUClient', '--features', 'native-video,tauri/custom-protocol')
    $buildProfile = 'debug'
    if ($Release) { $cargoArguments += '--release'; $buildProfile = 'release' }
    & cargo @cargoArguments
    if ($LASTEXITCODE -ne 0) { throw 'Native client build failed' }
    $targetRoot = $env:CARGO_TARGET_DIR
    if (-not $targetRoot) { $targetRoot = Join-Path $projectRoot 'src-tauri/target' }
    $cargoOutput = Join-Path $targetRoot $buildProfile
    if (-not $PortableOutput) {
        $PortableOutput = Join-Path $projectRoot 'build-lite/native-video'
        if (-not $Release) { $PortableOutput += '-debug' }
    }
    New-Item -ItemType Directory -Path $portableOutput -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $cargoOutput 'BNGUClient.exe') -Destination $portableOutput
    # Both the in-process decoder and the compatibility FFmpeg executable use
    # these DLLs. Keep them beside both executables, without a system install.
    $runtime = @(Get-ChildItem -LiteralPath $bin -Filter '*.dll' -File)
    $runtime += Get-Item -LiteralPath (Join-Path $bin 'ffmpeg.exe')
    $runtime | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination $cargoOutput
        Copy-Item -LiteralPath $_.FullName -Destination $portableOutput
    }
    $version = & (Join-Path $portableOutput 'ffmpeg.exe') -version
    if ($LASTEXITCODE -ne 0) { throw 'Bundled FFmpeg failed to start' }
    $source = @('FFmpeg source: https://github.com/FFmpeg/FFmpeg')
    if ($version[0] -match '-g([a-f0-9]{7,40})') {
        $source += "Source revision: https://github.com/FFmpeg/FFmpeg/tree/$($Matches[1])"
    }
    ($source + $version) | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $portableOutput 'FFmpeg-SOURCE.txt')
    Copy-Item -LiteralPath (Join-Path $sdkRoot 'LICENSE.txt') -Destination (Join-Path $portableOutput 'FFmpeg-LICENSE.txt')
    Copy-Item -LiteralPath (Join-Path $projectRoot 'LICENSE') -Destination $portableOutput
    Copy-Item -LiteralPath (Join-Path $projectRoot 'scripts/field-check.cmd') -Destination $portableOutput
    Get-Content -LiteralPath (Join-Path $projectRoot 'docs/field-test.md') -Encoding UTF8 |
        Set-Content -LiteralPath (Join-Path $portableOutput '现场排障.txt') -Encoding UTF8
    Copy-Item -LiteralPath (Join-Path $projectRoot 'resources') -Destination $portableOutput -Recurse -Force
    Write-Host "Ready: $(Join-Path $portableOutput 'BNGUClient.exe')"
    Write-Host 'Keep the EXE, DLLs and resources folder together.'
} finally {
    $env:BNGU_FFMPEG_SDK = $previousSdk
    $env:CARGO_INCREMENTAL = $previousIncremental
    Pop-Location
}
