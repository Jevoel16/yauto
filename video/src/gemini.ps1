$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$in = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
$url = $in.ReadLine()
$model = $in.ReadLine()
$voice = $in.ReadLine()
# Lines are separated by character 30, and a direction from its text by character 31.
$lines = $in.ReadToEnd().Split([char]30)
$key = $env:GEMINI_API_KEY
# A key saved after this program's parent started is only in the user's settings.
if (-not $key) { $key = [Environment]::GetEnvironmentVariable('GEMINI_API_KEY', 'User') }
if (-not $key) { exit 4 }
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$content = foreach ($line in $lines) {
  $style, $text = $line.Split([char]31)
  $part = @{ type = 'text'; text = $text }
  if ($style) { $part.annotations = @(@{ type = 'speech_metadata'; style = $style }) }
  $part
}
$body = @{
  model = $model
  input = @(@{ type = 'user_input'; content = @($content) })
  response_format = @{ type = 'audio' }
  generation_config = @{ speech_config = @(@{ voice = $voice }) }
} | ConvertTo-Json -Depth 10 -Compress
try {
  $reply = Invoke-WebRequest -UseBasicParsing -Method Post -Uri $url -TimeoutSec 180 `
    -Headers @{ 'x-goog-api-key' = $key } -ContentType 'application/json; charset=utf-8' `
    -Body ([Text.Encoding]::UTF8.GetBytes($body))
} catch {
  $status = 0
  $detail = $_.Exception.Message
  if ($_.Exception.Response) {
    $status = [int]$_.Exception.Response.StatusCode
    $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
    $sent = $reader.ReadToEnd()
    if ($sent -match '"message"\s*:\s*"((?:[^"\\]|\\.)*)"') { $detail = $Matches[1] }
  }
  [Console]::Error.Write("$status $detail")
  exit 5
}
Add-Type -AssemblyName System.Web.Extensions
$json = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$json.MaxJsonLength = [int]::MaxValue
$audio = $null
foreach ($step in $json.DeserializeObject($reply.Content)['steps']) {
  if ($step['type'] -ne 'model_output') { continue }
  foreach ($part in $step['content']) { if ($part['type'] -eq 'audio') { $audio = $part['data'] } }
}
if (-not $audio) { [Console]::Error.Write('0 the reply holds no audio'); exit 5 }
$bytes = [Convert]::FromBase64String($audio)
$out = [Console]::OpenStandardOutput()
$out.Write($bytes, 0, $bytes.Length)
$out.Flush()
