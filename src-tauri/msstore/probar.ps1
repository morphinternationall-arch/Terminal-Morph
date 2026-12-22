# Prueba el paquete como lo instalaría la tienda: lo firma con un certificado
# desechable, lo instala y corre los shells reales DENTRO del paquete.
# Necesita administrador; pensado para las máquinas de GitHub (se borran al
# terminar), no para tu computadora.
$ErrorActionPreference = 'Stop'
$raiz = Split-Path $PSScriptRoot
$id = Get-Content (Join-Path $PSScriptRoot 'identidad.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$sdk = (Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.*\x64\signtool.exe" |
  Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1).DirectoryName
$alias = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\terminal-morph.exe'

$cert = New-SelfSignedCertificate -Type Custom -Subject $id.publisher -KeyUsage DigitalSignature -CertStoreLocation Cert:\CurrentUser\My `
  -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
$cer = Join-Path $env:TEMP 'morph-pruebas.cer'
Export-Certificate -Cert $cert -FilePath $cer | Out-Null
Import-Certificate -FilePath $cer -CertStoreLocation Cert:\LocalMachine\TrustedPeople | Out-Null

function Instalar($exe, $nombre) {
  $p = Join-Path $raiz "target\msix\$nombre.msix"
  & (Join-Path $PSScriptRoot 'empaquetar.ps1') -Exe $exe -Salida $p -WarningAction SilentlyContinue | Out-Null
  & "$sdk\signtool.exe" sign /fd SHA256 /sha1 $cert.Thumbprint $p | Out-Host
  if ($LASTEXITCODE) { throw 'signtool falló' }
  Get-AppxPackage $id.name | Remove-AppxPackage
  Add-AppxPackage $p
  Get-AppxPackage $id.name
}

$fallas = @()
try {
  # 1. Las pruebas de shells, corriendo como si fueran la app empaquetada.
  $lineas = cargo test --release --lib --no-run --message-format=json --manifest-path (Join-Path $raiz 'Cargo.toml')
  if ($LASTEXITCODE) { throw 'No compilaron las pruebas' }
  $pruebas = $lineas | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.executable -and $_.profile.test } | Select-Object -Last 1 -ExpandProperty executable
  Instalar $pruebas 'pruebas' | Out-Host
  $sondas = @("$env:APPDATA\MorphSonda", "$env:LOCALAPPDATA\MorphSonda", "$env:APPDATA\MorphSondaApp", 'HKCU:\Software\MorphSonda')
  $sondas | Where-Object { Test-Path $_ } | Remove-Item -Recurse -Force
  & $alias windows_reales --nocapture --test-threads=1 | Out-Host
  if ($LASTEXITCODE) { $fallas += 'shells dentro del paquete' }
  & $alias servidores_reales --ignored --nocapture | Out-Host
  if ($LASTEXITCODE) { $fallas += 'motores de sugerencias dentro del paquete' }
  $sonda = & $alias sonda_appdata --ignored --nocapture --test-threads=1
  $sonda | Out-Host
  if (-not ($sonda -match 'SONDA paquete=true')) { $fallas += 'la app no detecta que está empaquetada' }
  foreach ($r in "$env:APPDATA\MorphSonda\cmd.txt", "$env:LOCALAPPDATA\MorphSonda\nieto.txt", 'HKCU:\Software\MorphSonda') {
    $ok = Test-Path $r
    Write-Host "RESULTADO escritura real ${r}: $ok"
    if (-not $ok) { $fallas += "escritura desviada: $r" }
  }

  # Control: lo de la propia app sí se desvía (Windows aísla el paquete); lo de
  # los shells no, porque corren fuera. Si esto cambia, npm -g o pip dejarían de
  # verse desde el resto de Windows.
  $real = Test-Path "$env:APPDATA\MorphSondaApp\app.txt"
  $privada = Test-Path "$env:LOCALAPPDATA\Packages\$((Get-AppxPackage $id.name).PackageFamilyName)\LocalCache\Roaming\MorphSondaApp\app.txt"
  Write-Host "RESULTADO control: real=$real privada=$privada"
  if ($real -or -not $privada) { $fallas += 'el control no salió como se esperaba' }

  # 2. La app de verdad: abre, crea su ventana y sigue viva.
  $pkg = Instalar (Join-Path $raiz 'target\release\terminal-morph.exe') 'app'
  Start-Process explorer.exe "shell:AppsFolder\$($pkg.PackageFamilyName)!TerminalMorph"
  Start-Sleep 20
  $p = Get-Process terminal-morph -ErrorAction SilentlyContinue
  $hijos = if ($p) { Get-CimInstance Win32_Process -Filter "ParentProcessId=$($p[0].Id)" | Select-Object -ExpandProperty Name }
  Write-Host "RESULTADO app: viva=$([bool]$p) ventana='$($p.MainWindowTitle)' hijos=$($hijos -join ',')"
  if (-not $p) { $fallas += 'la app no abre' }
  elseif ($hijos -notcontains 'powershell.exe') { $fallas += 'la app abre pero no arranca el shell' }
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  $img = New-Object Drawing.Bitmap $b.Width, $b.Height
  [Drawing.Graphics]::FromImage($img).CopyFromScreen(0, 0, 0, 0, $img.Size)
  $img.Save((Join-Path $raiz 'target\msix\captura.png'))
  $p | Stop-Process -Force
} finally {
  Get-AppxPackage $id.name | Remove-AppxPackage
}
if ($fallas) { throw "Fallas: $($fallas -join '; ')" }
Write-Host 'RESULTADO todo bien'
