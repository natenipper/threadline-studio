# Threadline Studio - Statler listen-only bridge
#
# Run this on the Windows computer that is wired to the Statler controller.
# It reads the needle position from the controller and shares it with
# Threadline Studio on other computers (for example a laptop on Wi-Fi), so the
# needle shows live on their screen.
#
# SAFETY: this script only ever sends two kinds of command to the controller,
# both of which only read and cannot move anything:
#   "TP"   Tell Position - reads the motor positions
#   "TI n" Tell Inputs   - reads the on/off input lines (to see the handle button)
# Every request from the app to sew, jog, move or change the needle is refused.
#
# Start it by double-clicking start-statler-listen.bat, or in PowerShell:
#   powershell -ExecutionPolicy Bypass -File statler-listen.ps1
# Stop it with Ctrl+C or by closing the window.

param(
  [string]$Controller = '192.168.0.100',  # controller address on the "Statler" network cable
  [int]$Port = 8787,                       # port Threadline Studio connects to
  [double]$CountsPerInchX = 3540,          # measured: 10" to the right = +35,402 counts
  [double]$CountsPerInchY = 3523,          # measured: 10" toward the quilter = -35,230 counts
  [int]$SignX = 1,                         # count goes up as the head moves right
  [int]$SignY = -1,                        # count goes down as the head moves toward the quilter
  [int]$PollMs = 40,                       # how often to read the position (milliseconds)
  [switch]$NoInputs                        # do not read the input lines (handle button)
)

$ErrorActionPreference = 'Stop'
$ascii = [Text.Encoding]::ASCII
$utf8 = New-Object Text.UTF8Encoding($false)
$inv = [Globalization.CultureInfo]::InvariantCulture
# The only bytes ever written to the controller: read-only queries.
$TP = $ascii.GetBytes("TP`r")
$TI = @{}
foreach ($bank in 0..3) { $TI[$bank] = $ascii.GetBytes("TI $bank`r") }

function Connect-Controller {
  $t = New-Object Net.Sockets.TcpClient
  $t.NoDelay = $true
  $t.Connect($Controller, 23)
  return $t
}

# Send one read-only query and return the answer text (without the final ":").
function Query($tcp, [byte[]]$cmd) {
  $s = $tcp.GetStream()
  while ($s.DataAvailable) { [void]$s.ReadByte() }   # drop anything left over
  $s.Write($cmd, 0, $cmd.Length)
  $text = ''
  $buf = New-Object byte[] 256
  $deadline = [DateTime]::UtcNow.AddMilliseconds(1500)
  while (-not ($text.Contains(':') -or $text.Contains('?'))) {
    if ($s.DataAvailable) {
      $n = $s.Read($buf, 0, $buf.Length)
      $text += $ascii.GetString($buf, 0, $n)
    } elseif ([DateTime]::UtcNow -gt $deadline) {
      throw 'The controller did not answer'
    } else {
      Start-Sleep -Milliseconds 2
    }
  }
  if ($text.Contains('?')) { return $null }
  return $text.Substring(0, $text.IndexOf(':'))
}

function Read-Position($tcp) {
  $text = Query $tcp $TP
  if ($null -eq $text) { throw 'The controller refused the position query' }
  $line = $text -split "[`r`n]+" | Where-Object { $_ -match ',' } | Select-Object -Last 1
  if (-not $line) { throw "Unexpected answer: $($text.Trim())" }
  return ,([double[]]($line.Split(',') | ForEach-Object { [double]::Parse($_.Trim(), $inv) }))
}

# One bank of 8 inputs as a number 0-255, or $null if the controller has no such bank.
function Read-Inputs($tcp, [int]$bank) {
  $text = Query $tcp $TI[$bank]
  if ($null -eq $text) { return $null }
  $line = $text -split "[`r`n]+" | Where-Object { $_ -match '\d' } | Select-Object -Last 1
  if (-not $line) { return $null }
  return [int][double]::Parse($line.Trim(), $inv)
}

# ---------------------------------------------------------------- WebSocket server (no install needed)

function Send-Text($client, [string]$text) {
  $p = $utf8.GetBytes($text)
  $n = $p.Length
  if ($n -lt 126) { $h = [byte[]](0x81, $n) }
  else { $h = [byte[]](0x81, 126, [byte](($n -shr 8) -band 255), [byte]($n -band 255)) }
  $s = $client.Tcp.GetStream()
  $s.Write($h, 0, $h.Length)
  $s.Write($p, 0, $n)
}

function Send-Pong($client, [byte[]]$data) {
  $h = [byte[]](0x8A, $data.Length)
  $s = $client.Tcp.GetStream()
  $s.Write($h, 0, 2)
  if ($data.Length) { $s.Write($data, 0, $data.Length) }
}

function Accept-Client($tcp) {
  $s = $tcp.GetStream()
  $s.ReadTimeout = 2000
  $req = ''
  $buf = New-Object byte[] 4096
  while (-not $req.Contains("`r`n`r`n")) {
    $n = $s.Read($buf, 0, $buf.Length)
    if ($n -le 0) { throw 'closed' }
    $req += $ascii.GetString($buf, 0, $n)
  }
  $m = [regex]::Match($req, 'Sec-WebSocket-Key:\s*(\S+)', 'IgnoreCase')
  if (-not $m.Success) {
    # a plain web browser visit: say hello so people can test the address
    $body = 'Threadline Studio listen-only bridge is running. In Threadline Studio choose Machine > Network bridge.'
    $r = "HTTP/1.1 200 OK`r`nContent-Type: text/plain`r`nContent-Length: $($body.Length)`r`nConnection: close`r`n`r`n$body"
    $b = $ascii.GetBytes($r); $s.Write($b, 0, $b.Length); $tcp.Close()
    return $null
  }
  $sha = [Security.Cryptography.SHA1]::Create()
  $accept = [Convert]::ToBase64String($sha.ComputeHash($ascii.GetBytes($m.Groups[1].Value + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')))
  $r = "HTTP/1.1 101 Switching Protocols`r`nUpgrade: websocket`r`nConnection: Upgrade`r`nSec-WebSocket-Accept: $accept`r`n`r`n"
  $b = $ascii.GetBytes($r); $s.Write($b, 0, $b.Length)
  return [pscustomobject]@{ Tcp = $tcp; Buf = (New-Object 'System.Collections.Generic.List[byte]'); Name = "$($tcp.Client.RemoteEndPoint)" }
}

# Read whatever the app sent; returns $false when the client has gone.
function Read-Client($client) {
  $s = $client.Tcp.GetStream()
  $buf = New-Object byte[] 4096
  while ($s.DataAvailable) {
    $n = $s.Read($buf, 0, $buf.Length)
    if ($n -le 0) { return $false }
    $client.Buf.AddRange([byte[]]$buf[0..($n - 1)])
  }
  $b = $client.Buf
  while ($b.Count -ge 2) {
    $op = $b[0] -band 0x0F
    $masked = ($b[1] -band 0x80) -ne 0
    $len = $b[1] -band 0x7F
    $i = 2
    if ($len -eq 126) { if ($b.Count -lt 4) { break }; $len = ([int]$b[2] -shl 8) + $b[3]; $i = 4 }
    elseif ($len -eq 127) { return $false }   # far bigger than anything the app sends
    $mask = $null
    if ($masked) { if ($b.Count -lt $i + 4) { break }; $mask = $b.GetRange($i, 4).ToArray(); $i += 4 }
    if ($b.Count -lt $i + $len) { break }
    $data = New-Object byte[] $len
    for ($k = 0; $k -lt $len; $k++) { $data[$k] = if ($masked) { $b[$i + $k] -bxor $mask[$k % 4] } else { $b[$i + $k] } }
    $b.RemoveRange(0, $i + $len)
    if ($op -eq 8) { return $false }
    if ($op -eq 9) { Send-Pong $client $data; continue }
    if ($op -eq 1) { Handle-Message $client ($utf8.GetString($data)) }
  }
  return $true
}

function Handle-Message($client, [string]$json) {
  try { $msg = $json | ConvertFrom-Json } catch { return }
  switch ($msg.type) {
    'hello' {
      Send-Text $client '{"type":"welcome","machine":"Gammill Statler (listen-only)","protocol":1,"caps":{"sew":false,"jog":false,"moveTo":false,"needle":false,"handPosition":true,"speedOverride":false}}'
      # current input levels, so the app knows what "not pressed" looks like
      foreach ($k in @($script:levels.Keys)) { Send-Text $client (Input-Json $k $script:levels[$k]) }
      Write-Host "  $($client.Name) connected"
    }
    'run' {
      $id = [string]$msg.job.id
      Send-Text $client '{"type":"error","message":"This bridge is listen-only: it cannot sew. Sew from Creative Studio."}'
      Send-Text $client ('{"type":"done","jobId":"' + ($id -replace '[^\w-]', '') + '","completed":false}')
    }
    { $_ -in 'jog', 'moveTo', 'needle', 'speed', 'pause', 'resume', 'stop' } {
      Send-Text $client '{"type":"log","message":"Ignored: this bridge is listen-only and never moves the machine."}'
    }
  }
}

function Input-Json([int]$n, [bool]$on) {
  return '{"type":"input","number":' + $n + ',"on":' + $(if ($on) { 'true' } else { 'false' }) + '}'
}

# ---------------------------------------------------------------- console safety
# Windows freezes a console program while text in its window is selected
# ("QuickEdit" mode), which would freeze the position updates if someone
# clicks in this window. Turn that off for this window.
try {
  $k = Add-Type -PassThru -Name ConsoleMode -Namespace Threadline -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int h);
[DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr h, out uint m);
[DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr h, uint m);
'@
  $hIn = $k::GetStdHandle(-10)
  $mode = [uint32]0
  if ($k::GetConsoleMode($hIn, [ref]$mode)) { [void]$k::SetConsoleMode($hIn, (($mode -band (-bnot 0x40)) -bor 0x80)) }
} catch { }

# ---------------------------------------------------------------- main loop

$listener = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Any, $Port)
$listener.Start()
$clients = New-Object System.Collections.ArrayList
$ctl = $null
$lastErr = ''
$banks = @()                       # input banks this controller answers
$script:levels = @{}               # input number -> on/off
$nextTitle = [DateTime]::UtcNow

# This computer's own addresses on other networks (Wi-Fi etc.), for the laptop to connect to
$ips = @()
foreach ($nic in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
  if ($nic.OperationalStatus -ne 'Up' -or $nic.NetworkInterfaceType -eq 'Loopback') { continue }
  foreach ($u in $nic.GetIPProperties().UnicastAddresses) {
    $a = $u.Address
    if ($a.AddressFamily -eq 'InterNetwork' -and $a.ToString() -notlike '192.168.0.*' -and $a.ToString() -notlike '169.254.*') { $ips += "$a  ($($nic.Name))" }
  }
}
Write-Host ''
Write-Host 'Threadline Studio listen-only bridge' -ForegroundColor Cyan
Write-Host "Reading the needle position from the Statler controller at $Controller (read-only)."
Write-Host "The controller's address is $Controller - that is NOT the address to type on the laptop."
if (-not $ips) { Write-Host 'Could not find this computer''s Wi-Fi address. Run ipconfig and use the Wi-Fi IPv4 Address.' -ForegroundColor Yellow }
foreach ($ip in $ips) {
  $addr, $nicName = $ip -split '  '
  Write-Host "On the laptop, in Threadline Studio > Machine > Network bridge, type:  ws://$($addr):$Port   $nicName" -ForegroundColor Green
}
Write-Host 'Press Ctrl+C or close this window to stop.'
Write-Host ''

try {
  while ($true) {
    while ($listener.Pending()) {
      $tcp = $listener.AcceptTcpClient()
      try { $c = Accept-Client $tcp; if ($c) { [void]$clients.Add($c) } } catch { $tcp.Close() }
    }

    $status = $null
    $changes = @()
    try {
      if (-not $ctl -or -not $ctl.Connected) {
        $ctl = Connect-Controller
        Write-Host "Connected to the controller at $Controller" -ForegroundColor Green
        $lastErr = ''
        $banks = @()
        if (-not $NoInputs) {
          foreach ($bank in 0..3) { if ($null -ne (Read-Inputs $ctl $bank)) { $banks += $bank } }
          if ($banks) { Write-Host "Watching input lines $(($banks | ForEach-Object { "$($_ * 8 + 1)-$($_ * 8 + 8)" }) -join ', ') for the handle button." }
          else { Write-Host 'This controller did not report any input lines.' -ForegroundColor Yellow }
        }
      }
      $v = Read-Position $ctl
      $changes = @()
      foreach ($bank in $banks) {
        $bits = Read-Inputs $ctl $bank
        if ($null -eq $bits) { continue }
        for ($i = 0; $i -lt 8; $i++) {
          $n = $bank * 8 + $i + 1
          $on = (($bits -shr $i) -band 1) -eq 1
          if (-not $script:levels.ContainsKey($n)) { $script:levels[$n] = $on }
          elseif ($script:levels[$n] -ne $on) {
            $script:levels[$n] = $on
            $changes += (Input-Json $n $on)
            Write-Host ("  input {0} is now {1}" -f $n, $(if ($on) { 'on' } else { 'off' })) -ForegroundColor DarkCyan
          }
        }
      }
      $x = $SignX * $v[0] / $CountsPerInchX
      $y = $SignY * $v[1] / $CountsPerInchY
      if ([DateTime]::UtcNow -gt $nextTitle) {
        # live readout in the window title, handy for checking the helper is working
        $Host.UI.RawUI.WindowTitle = [string]::Format($inv, 'Statler listen-only  X {0:0.00}"  Y {1:0.00}"  ({2} connected)', $x, $y, $clients.Count)
        $nextTitle = [DateTime]::UtcNow.AddMilliseconds(300)
      }
      $status = [string]::Format($inv, '{{"type":"status","state":"idle","x":{0:0.####},"y":{1:0.####},"needleDown":false,"stitching":false,"message":"Listen-only: live needle position"}}', $x, $y)
    } catch {
      $err = $_.Exception.Message
      if ($err -ne $lastErr) { Write-Host "Controller: $err (retrying)" -ForegroundColor Yellow; $lastErr = $err }
      if ($ctl) { $ctl.Close() }
      $ctl = $null
      $safe = $err -replace '["\\]', "'"
      $status = '{"type":"status","state":"error","x":0,"y":0,"message":"Cannot read the controller: ' + $safe + '"}'
      Start-Sleep -Milliseconds 1000
    }

    foreach ($c in @($clients)) {
      $ok = $false
      try {
        $ok = (Read-Client $c)
        if ($ok) { Send-Text $c $status; foreach ($m in $changes) { Send-Text $c $m } }
      } catch { $ok = $false }
      if (-not $ok) { Write-Host "  $($c.Name) disconnected"; $c.Tcp.Close(); $clients.Remove($c) }
    }
    Start-Sleep -Milliseconds $PollMs
  }
} finally {
  foreach ($c in $clients) { $c.Tcp.Close() }
  if ($ctl) { $ctl.Close() }
  $listener.Stop()
  Write-Host 'Bridge stopped.'
}
