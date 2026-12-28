param([Parameter(Mandatory)][string]$Directory)
$ErrorActionPreference = 'Stop'
$path = Join-Path $env:LOCALAPPDATA 'dsh-overall-mcp-signing/release-v1.dpapi'
if ($env:OVERALL_SIGNING_KEY) { throw '已设置 OVERALL_SIGNING_KEY，请直接使用 sign-release.mjs' }
try {
    $sealed = [IO.File]::ReadAllBytes($path)
    $env:OVERALL_SIGNING_KEY = [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($sealed,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))
    node (Join-Path $PSScriptRoot 'sign-release.mjs') $Directory
    if ($LASTEXITCODE) { throw '发布清单签名失败' }
} finally {
    [Environment]::SetEnvironmentVariable('OVERALL_SIGNING_KEY',$null,'Process')
}
