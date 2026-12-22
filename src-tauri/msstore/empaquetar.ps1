# Arma el paquete .msix de Terminal Morph para Microsoft Store.
# Antes: npx tauri build --no-bundle
#   -Virtualizado  sin la capacidad unvirtualizedResources (plan B si Microsoft no la aprueba)
#   -Exe           otro ejecutable (lo usa probar.ps1 para correr las pruebas dentro del paquete)
param(
  [string]$Exe,
  [string]$Salida,
  [switch]$Virtualizado
)
$ErrorActionPreference = 'Stop'
$raiz = Split-Path $PSScriptRoot
if (-not $Exe) { $Exe = Join-Path $raiz 'target\release\terminal-morph.exe' }
if (-not (Test-Path $Exe)) { throw "No existe $Exe. Corre antes: npx tauri build --no-bundle" }

$bin = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.*\x64\makeappx.exe" -ErrorAction SilentlyContinue |
  Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1
if (-not $bin) { throw 'Falta el SDK de Windows (makeappx.exe).' }
$sdk = $bin.DirectoryName

$id = Get-Content (Join-Path $PSScriptRoot 'identidad.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$app = (Get-Content (Join-Path $raiz 'tauri.conf.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
# La tienda no acepta versiones que empiecen con 0 y reserva el cuarto número:
# la 0.4.4 de la app es la 1.4.4.0 del paquete (y la 1.0.0 será la 2.0.0.0).
$v = [version]$app
$version = "$($v.Major + 1).$($v.Minor).$($v.Build).0"

$trabajo = Join-Path $raiz 'target\msix'
$capa = Join-Path $trabajo 'capa'
if (Test-Path $capa) { Remove-Item $capa -Recurse -Force }
New-Item $capa -ItemType Directory -Force | Out-Null
Copy-Item $Exe (Join-Path $capa 'terminal-morph.exe')
Copy-Item (Join-Path $PSScriptRoot 'Assets') $capa -Recurse

$xml = Get-Content (Join-Path $PSScriptRoot 'AppxManifest.xml') -Raw -Encoding UTF8
if ($Virtualizado) { $xml = [regex]::Replace($xml, '(?s)<!--directo-->.*?<!--/directo-->', '') }
$campos = @{ name = $id.name; publisher = $id.publisher; publisherDisplayName = $id.publisherDisplayName; version = $version }
foreach ($k in $campos.Keys) { $xml = $xml.Replace("{{$k}}", [Security.SecurityElement]::Escape($campos[$k])) }
$manifiesto = Join-Path $capa 'AppxManifest.xml'
[IO.File]::WriteAllText($manifiesto, $xml, (New-Object Text.UTF8Encoding $false))

# Índice de recursos: con él Windows elige el icono del tamaño y fondo correctos.
$cfg = Join-Path $trabajo 'priconfig.xml'
& "$sdk\makepri.exe" createconfig /cf $cfg /dq es-MX /o | Out-Null
if ($LASTEXITCODE) { throw 'makepri createconfig falló' }
$pri = [xml](Get-Content $cfg -Raw)
$sep = $pri.SelectSingleNode('/resources/packaging')
if ($sep) { [void]$sep.ParentNode.RemoveChild($sep); $pri.Save($cfg) }
& "$sdk\makepri.exe" new /pr $capa /cf $cfg /mn $manifiesto /of (Join-Path $capa 'resources.pri') /o | Out-Null
if ($LASTEXITCODE) { throw 'makepri new falló' }

if (-not $Salida) {
  $sufijo = if ($Virtualizado) { '_virtualizado' } else { '' }
  $Salida = Join-Path $trabajo "TerminalMorph_${version}_x64$sufijo.msix"
}
& "$sdk\makeappx.exe" pack /d $capa /p $Salida /o | Out-Host
if ($LASTEXITCODE) { throw 'makeappx falló' }
if ($id.name -eq 'TerminalMorph.Pruebas') {
  Write-Warning 'identidad.json tiene datos de prueba: este paquete no se puede subir a la tienda. Copia los de Partner Center > Identidad del producto.'
}
Write-Output $Salida
