param([string]$RuntimeRoot = 'D:\web06-runtime')
$ErrorActionPreference = 'Stop'
$runtimePath = [IO.Path]::GetFullPath($RuntimeRoot)
if ($runtimePath.StartsWith('C:', [StringComparison]::OrdinalIgnoreCase)) { throw '下载和运行目录请放在C盘以外' }
New-Item -ItemType Directory -Force -Path "$runtimePath\downloads","$runtimePath\npm-cache" | Out-Null
$archivePath = Join-Path $runtimePath 'downloads\postgresql.zip'
$archiveUrl = 'https://get.enterprisedb.com/postgresql/postgresql-16.16-4-windows-x64-binaries.zip'
$expectedHash = '0e826c1a89861d42ebd2cbbb39a98a6ee500e5a4777851b28649351813a9dd96'
if (!(Test-Path -LiteralPath $archivePath)) {
    curl.exe --fail --location --silent --show-error $archiveUrl --output $archivePath
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL下载失败' }
}
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $archivePath).Hash.ToLowerInvariant() -ne $expectedHash) { throw 'PostgreSQL校验值与发布方记录有差异' }
if (!(Test-Path -LiteralPath "$runtimePath\pgsql\bin\postgres.exe")) {
    tar.exe -xf $archivePath -C $runtimePath pgsql/bin pgsql/lib pgsql/share
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL解压失败' }
}
$backendPath = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$modulePath = Join-Path $backendPath 'node_modules'
$dependencyPath = Join-Path $runtimePath 'dependencies'
$moduleTarget = Join-Path $dependencyPath 'node_modules'
New-Item -ItemType Directory -Force -Path $dependencyPath | Out-Null
if (!(Test-Path -LiteralPath $modulePath)) {
    New-Item -ItemType Directory -Force -Path $moduleTarget | Out-Null
    New-Item -ItemType Junction -Path $modulePath -Target $moduleTarget | Out-Null
}
$moduleItem = Get-Item -LiteralPath $modulePath
if ($moduleItem.LinkType -ne 'Junction' -or [IO.Path]::GetFullPath($moduleItem.Target[0]) -ne $moduleTarget) { throw '请先将现有node_modules迁至指定运行目录，再建立目录联接' }
Push-Location $backendPath
try {
    Copy-Item -LiteralPath (Join-Path $backendPath 'package.json'),(Join-Path $backendPath 'package-lock.json') -Destination $dependencyPath -Force
    npm --prefix $dependencyPath --cache "$runtimePath\npm-cache" ci
    if ($LASTEXITCODE -ne 0) { throw '依赖安装失败' }
    node scripts/setup-local.js $runtimePath
    if ($LASTEXITCODE -ne 0) { throw '本机数据库初始化失败' }
} finally { Pop-Location }
