# Installs the Kokoro voices (about 500 MB) for `videogen narrate`. Needs Python 3.10 to 3.13.
param([string]$Folder = (Join-Path $HOME '.videogen\kokoro'))
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$source = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0'
$files = @{
  'kokoro-v1.0.onnx' = '7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5'
  'voices-v1.0.bin'  = 'bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d'
}
$model = Join-Path $Folder 'model'
New-Item -ItemType Directory -Force $model | Out-Null
foreach ($name in $files.Keys) {
  $file = Join-Path $model $name
  if (-not (Test-Path $file)) {
    "Downloading $name"
    Invoke-WebRequest -UseBasicParsing "$source/$name" -OutFile "$file.part"
    Move-Item "$file.part" $file
  }
  if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $files[$name]) {
    throw "$file isn't the expected file. Delete it and run this again."
  }
}
$python = Join-Path $Folder 'venv\Scripts\python.exe'
if (-not (Test-Path $python)) {
  python -m venv (Join-Path $Folder 'venv')
  if ($LASTEXITCODE) { throw 'Python 3.10 to 3.13 is needed' }
}
& $python -m pip install --quiet --disable-pip-version-check --only-binary :all: 'kokoro-onnx==0.6.1'
if ($LASTEXITCODE) { throw "The Python packages couldn't be installed" }
"Kokoro is ready in $Folder"
