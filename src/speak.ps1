$ErrorActionPreference = 'Stop'
$in = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
$name = $in.ReadLine()
$rate = [int]$in.ReadLine()
$text = $in.ReadToEnd()
Add-Type -AssemblyName System.Speech
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voices = @($speaker.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo.Name })
$voice = $voices | Where-Object { $_.ToLowerInvariant().Contains($name.ToLowerInvariant()) } | Select-Object -First 1
if (-not $voice) {
  [Console]::Error.Write('no installed voice matches it. Installed: ' + ($voices -join ', '))
  exit 3
}
$sound = New-Object System.IO.MemoryStream
$bits = [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen
$mono = [System.Speech.AudioFormat.AudioChannel]::Mono
$speaker.SelectVoice($voice)
$speaker.Rate = $rate
$speaker.SetOutputToAudioStream($sound, (New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(48000, $bits, $mono)))
$speaker.Speak($text)
$speaker.SetOutputToNull()
$out = [Console]::OpenStandardOutput()
$sound.WriteTo($out)
$out.Flush()
