# Installs the VoxCPM2 voices (about 3.6 GB) for `videogen narrate`. Run setup-kokoro.ps1 first.
# Needs a graphics card with about 5 GB of free memory.
param([string]$Folder = (Join-Path $HOME '.videogen\voxcpm2'))
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$weights = 'https://huggingface.co/ggml-org/VoxCPM2-GGUF/resolve/main'
$files = @(
  @{ to = 'model\VoxCPM2-Q8_0.gguf'; from = "$weights/VoxCPM2-Q8_0.gguf"
     hash = 'b09cd3afab454f23922632fd474aa0d5d667e128e8bf36e81e77ec7e71fac64b' }
  @{ to = 'model\mmproj-VoxCPM2-BF16.gguf'; from = "$weights/mmproj-VoxCPM2-BF16.gguf"
     hash = '2d0be367461d11e12a8544487491936a8f1d61d70d5313bb25dd50a4693be2ee' }
)
$program = @{
  from = 'https://github.com/ggml-org/llama.cpp/releases/download/b13648/llama-b13648-bin-win-vulkan-x64.zip'
  hash = '8d78e8d9f352b2a8b0899708bc61d3d44d77652357522029ce97d579ecbc84ed'
}
function Save-Checked($from, $file, $hash) {
  if (-not (Test-Path $file)) {
    "Downloading $(Split-Path $file -Leaf)"
    # curl can continue a large download that was interrupted.
    curl.exe -sSL --fail --retry 5 -C - -o "$file.part" $from
    if ($LASTEXITCODE) { throw "Couldn't download $from. Run this again to continue" }
    Move-Item "$file.part" $file
  }
  if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $hash) {
    throw "$file isn't the expected file. Delete it and run this again."
  }
}
New-Item -ItemType Directory -Force (Join-Path $Folder 'model') | Out-Null
foreach ($file in $files) { Save-Checked $file.from (Join-Path $Folder $file.to) $file.hash }
$bin = Join-Path $Folder 'bin'
if (-not (Test-Path (Join-Path $bin 'llama-server.exe'))) {
  $zip = Join-Path $Folder 'llama.zip'
  Save-Checked $program.from $zip $program.hash
  Expand-Archive -LiteralPath $zip -DestinationPath $bin -Force
  Remove-Item $zip
}
"VoxCPM2 is ready in $Folder"
