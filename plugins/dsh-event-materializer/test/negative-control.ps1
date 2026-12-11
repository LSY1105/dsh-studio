# Negative control via mutation: break the implementation on purpose -> tests MUST go red.
# ASCII-only on purpose: Windows PowerShell 5.1 parses UTF-8-without-BOM scripts as ANSI.
# Run: powershell -NoProfile -File test/negative-control.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$mutations = @(
  @{
    id   = 'M1-U1'
    desc = 'bucket mixed into primary key (breaks ruling 2: bucket must not split cards)'
    file = 'src/dedup.js'
    from = 'errorCodeOf(env), jobKeyOf(env))'
    to   = 'errorCodeOf(env), jobKeyOf(env), windowBucketFor(env))'
    tests = @('test/dedup.test.mjs')
  },
  @{
    id   = 'M2-U2'
    desc = 'content always refreshed (breaks U2: same digest -> only count accumulates)'
    file = 'src/dedup.js'
    from = 'const contentRefresh = card.payloadDigest !== fingerprint.payloadDigest'
    to   = 'const contentRefresh = true'
    tests = @('test/dedup.test.mjs')
  },
  @{
    id   = 'M3-U3'
    desc = 'cause column hardcoded to clarify (breaks U3: cause decides the column)'
    file = 'src/materialize.js'
    from = "column: COLUMN_BY_CAUSE[cause] ?? 'clarify',"
    to   = "column: 'clarify',"
    tests = @('test/materialize.test.mjs')
  },
  @{
    id   = 'M4-U4'
    desc = 'unresolved requirement is guessed (breaks P-1: never guess a requirement)'
    file = 'src/materialize.js'
    from = "    requirementId: null,`r`n    pointId: null,"
    to   = "    requirementId: 'req-guessed',`r`n    pointId: null,"
    altFrom = "    requirementId: null,`n    pointId: null,"
    altTo   = "    requirementId: 'req-guessed',`n    pointId: null,"
    tests = @('test/materialize.test.mjs')
  }
)

$failedMutations = 0
foreach ($m in $mutations) {
  $path = Join-Path $root $m.file
  $backup = "$path.mutbak"
  $orig = [System.IO.File]::ReadAllText($path)
  [System.IO.File]::WriteAllText($backup, $orig)

  $from = $m.from; $to = $m.to
  if ($m.ContainsKey('altFrom') -and -not $orig.Contains($from)) { $from = $m.altFrom; $to = $m.altTo }
  $hits = ([regex]::Matches($orig, [regex]::Escape($from))).Count
  if ($hits -ne 1) {
    [System.IO.File]::WriteAllText($path, $orig)
    Remove-Item $backup -Force
    "MUT $($m.id) | PATTERN-HIT=$hits (skipped) | $($m.desc)"
    $failedMutations += 1
    continue
  }
  [System.IO.File]::WriteAllText($path, $orig.Replace($from, $to))

  $out = & node --test @($m.tests) 2>&1 | Out-String
  $code = $LASTEXITCODE
  $passLine = ([regex]::Match($out, '(?m)^# pass (\d+)\s*$')).Groups[1].Value
  $failLine = ([regex]::Match($out, '(?m)^# fail (\d+)\s*$')).Groups[1].Value

  [System.IO.File]::WriteAllText($path, $orig)
  $restored = ([System.IO.File]::ReadAllText($path) -eq $orig)
  Remove-Item $backup -Force

  $verdict = if ($code -ne 0 -and ([int]$failLine) -gt 0) { 'RED-OK' } else { 'GREEN-BAD(negative control ineffective)' }
  if ($verdict -ne 'RED-OK' -or -not $restored) { $failedMutations += 1 }
  "MUT $($m.id) | file=$($m.file) | exit=$code | pass=$passLine | fail=$failLine | restored=$restored | verdict=$verdict | $($m.desc)"
}

$out = & node --test test/dedup.test.mjs test/envelope.test.mjs test/materialize.test.mjs test/mapping.test.mjs 2>&1 | Out-String
$baseCode = $LASTEXITCODE
$basePass = ([regex]::Match($out, '(?m)^# pass (\d+)\s*$')).Groups[1].Value
$baseFail = ([regex]::Match($out, '(?m)^# fail (\d+)\s*$')).Groups[1].Value
"RESTORE-BASELINE exit=$baseCode pass=$basePass fail=$baseFail"
if ($baseCode -ne 0 -or [int]$baseFail -ne 0) { $failedMutations += 1 }

if ($failedMutations -gt 0) { "RESULT FAIL ($failedMutations)"; exit 1 }
"RESULT PASS (4 mutations red, baseline green)"
exit 0
