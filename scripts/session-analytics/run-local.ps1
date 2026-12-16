# Daily local job: collects aggregate Claude Code session analytics and pushes profile/session-analytics.json.
# Runs from Task Scheduler ("Profile session analytics"). Uses its own clone so it never touches a working copy.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File run-local.ps1
#
# The clone lives in ~/.claude/tools/session-analyzers/profile-clone; the log in ~/.claude/tools/session-analyzers/run.log.
# Only the JSON file is committed; the session-analytics workflow renders the README on push.
#
# The task starts at 22:00 and repeats every 30 minutes for 2 hours with -SkipIfDone, so a failed or interrupted run
# is tried again and the repeats after a success do nothing.
param([switch]$SkipIfDone)
$ErrorActionPreference = "Stop"
$base = Join-Path $env:USERPROFILE ".claude\tools\session-analyzers"
$clone = Join-Path $base "profile-clone"
$log = Join-Path $base "run.log"

function Write-Log($message) { "$(Get-Date -Format s) $message" | Add-Content -Path $log }

try {
  if ($SkipIfDone -and (Test-Path $log)) {
    $done = Select-String -Path $log -Pattern "^(\S+) (pushed|no change)$" | Select-Object -Last 1
    if ($done -and [datetime]$done.Matches[0].Groups[1].Value -gt (Get-Date).AddHours(-3)) { exit 0 }
  }
  if (-not (Test-Path (Join-Path $clone ".git"))) {
    git clone --quiet https://github.com/axxess-triaxis/axxess-triaxis.git $clone
    if ($LASTEXITCODE) { throw "clone failed" }
  }
  git -C $clone checkout --quiet main
  git -C $clone pull --quiet --rebase
  if ($LASTEXITCODE) { throw "pull failed" }

  # Task Scheduler runs without the Store app alias for python, so pass the interpreter's real path.
  $python = (& py -3 -c "import sys; print(sys.executable)" 2>$null)
  if (-not $python) { $python = (& python -c "import sys; print(sys.executable)" 2>$null) }
  if (-not $python) { throw "python not found" }
  $output = node (Join-Path $clone "scripts\session-analytics\collect.mjs") --out (Join-Path $clone "profile\session-analytics.json") --python $python 2>&1
  $output | ForEach-Object { Write-Log "collect: $_" }
  if ($LASTEXITCODE) { throw "collect failed" }

  git -C $clone add profile/session-analytics.json
  git -C $clone diff --cached --quiet
  if ($LASTEXITCODE -eq 0) { Write-Log "no change"; exit 0 }
  git -C $clone commit --quiet -m "Update session analytics data"
  git -C $clone push --quiet
  if ($LASTEXITCODE) {
    git -C $clone pull --quiet --rebase
    git -C $clone push --quiet
    if ($LASTEXITCODE) { throw "push failed" }
  }
  Write-Log "pushed"
} catch {
  Write-Log "failed: $_"
  exit 1
}
