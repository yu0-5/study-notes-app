param([ValidateSet('synthesize', 'transcribe', 'probe')] [string]$Operation)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$culture = [System.Globalization.CultureInfo]::GetCultureInfo('zh-CN')
if ($Operation -eq 'probe') {
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  try {
    $voices = $synth.GetInstalledVoices($culture) | Where-Object Enabled
    $recognizers = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() |
      Where-Object { $_.Culture.Name -eq 'zh-CN' }
    if ($voices -and $recognizers) { [Console]::Write('ready') }
  } finally { $synth.Dispose() }
  exit
}

$inputBytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
if ($Operation -eq 'synthesize') {
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $audio = New-Object System.IO.MemoryStream
  try {
    $voice = $synth.GetInstalledVoices($culture) | Where-Object Enabled | Select-Object -First 1
    if (-not $voice) { throw 'Missing zh-CN voice' }
    $synth.SelectVoice($voice.VoiceInfo.Name)
    $synth.SetOutputToWaveStream($audio)
    $synth.Speak([Text.Encoding]::UTF8.GetString($inputBytes))
    $synth.SetOutputToNull()
    [Console]::Write([Convert]::ToBase64String($audio.ToArray()))
  } finally {
    $synth.Dispose()
    $audio.Dispose()
  }
} else {
  $recognizer = [System.Speech.Recognition.SpeechRecognitionEngine]::new($culture)
  $audio = [System.IO.MemoryStream]::new($inputBytes)
  try {
    $recognizer.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
    $recognizer.SetInputToWaveStream($audio)
    # The client sends one utterance per WAV. SAPI may close the input at end of stream.
    $result = $recognizer.Recognize()
    if ($result) {
      [Console]::Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($result.Text)))
    }
  } finally {
    $recognizer.Dispose()
    $audio.Dispose()
  }
}
