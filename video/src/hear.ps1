$ErrorActionPreference = 'Stop'
$in = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
$wav = $in.ReadLine()
Add-Type -AssemblyName System.Speech
$info = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() |
  Where-Object { $_.Culture.TwoLetterISOLanguageName -eq 'en' } | Select-Object -First 1
if (-not $info) { exit 6 }
$ear = New-Object System.Speech.Recognition.SpeechRecognitionEngine($info)
$i = 0
while ($null -ne ($sentence = $in.ReadLine())) {
  $grammar = New-Object System.Speech.Recognition.Grammar((New-Object System.Speech.Recognition.GrammarBuilder($sentence)))
  $grammar.Name = "$i"
  $ear.LoadGrammar($grammar)
  $i++
}
$ear.SetInputToWaveFile($wav)
$ear.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(180)
$ear.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromMilliseconds(300)
$ear.BabbleTimeout = [TimeSpan]::Zero
$ear.InitialSilenceTimeout = [TimeSpan]::Zero
$global:done = $false
$global:found = New-Object System.Collections.ArrayList
Register-ObjectEvent $ear SpeechRecognized -Action {
  $r = $EventArgs.Result
  $from = $r.Audio.AudioPosition.TotalSeconds
  $middle = $from + $r.Audio.Duration.TotalSeconds / 2
  $line = [string]::Format([Globalization.CultureInfo]::InvariantCulture, '{0}|{1:f2}|{2:f2}', $r.Grammar.Name, $middle, $r.Confidence)
  [void]$global:found.Add($line)
} | Out-Null
Register-ObjectEvent $ear RecognizeCompleted -Action { $global:done = $true } | Out-Null
$ear.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
$end = (Get-Date).AddSeconds(120)
while (-not $global:done -and (Get-Date) -lt $end) { Start-Sleep -Milliseconds 100 }
$global:found
