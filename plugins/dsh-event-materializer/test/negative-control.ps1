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
  },
  @{
    id   = 'M5-MUST1'
    desc = 'comment reuses a card by dedupKey instead of threadKey (breaks MUST-1: comment must reuse the thread card)'
    file = 'src/materialize.js'
    from = 'existing = findThreadCard(env, cards)'
    to   = 'existing = cards.find((card) => cardKeyOf(card) === fingerprint.dedupKey) ?? null'
    tests = @('test/materialize.test.mjs')
  },
  @{
    id   = 'M6-MUST1'
    desc = 'fail-closed guard removed (breaks MUST-1: missing thread card must throw, not create an orphan card)'
    file = 'src/materialize.js'
    from = '    if (!existing) {'
    to   = '    if (false) {'
    tests = @('test/materialize.test.mjs')
  },
  @{
    id   = 'M7-MUST2'
    desc = 'primary key computed on the pre-merge base envelope (breaks MUST-2: env.dedupKey must equal contentHash(env))'
    file = 'src/envelope.js'
    from = 'envelope.dedupKey = contentHash(envelope)'
    to   = 'envelope.dedupKey = contentHash(base)'
    tests = @('test/dedup.test.mjs', 'test/envelope.test.mjs')
  },
  @{
    id   = 'M8-MUST3'
    desc = 'top-level lastErrorCode dropped instead of folded in (breaks MUST-3: one single error-code path)'
    file = 'src/envelope.js'
    from = "const lastErrorCode = firstString(raw.lastErrorCode, raw.payload?.errorCode, raw.payload?.code) ?? ''"
    to   = "const lastErrorCode = firstString(raw.payload?.errorCode, raw.payload?.code) ?? ''"
    tests = @('test/envelope.test.mjs', 'test/dedup.test.mjs')
  },
  @{
    id   = 'M9-MUST4'
    desc = 'planCard looks up the existing card by card.dedupKey only (breaks MUST-4: studio cards carry eventKey)'
    file = 'src/materialize.js'
    from = 'existing = cards.find((card) => cardKeyOf(card) === fingerprint.dedupKey) ?? null'
    to   = 'existing = cards.find((card) => card.dedupKey === fingerprint.dedupKey) ?? null'
    tests = @('test/dedup.test.mjs', 'test/materialize.test.mjs')
  },
  @{
    id   = 'M10-MUST4'
    desc = 'planMerge compares card.dedupKey (breaks MUST-4: merge must accept a studio card carrying eventKey)'
    file = 'src/dedup.js'
    from = 'if (cardKeyOf(card) !== fingerprint.dedupKey) {'
    to   = 'if (card.dedupKey !== fingerprint.dedupKey) {'
    tests = @('test/dedup.test.mjs')
  },
  @{
    id   = 'M11-SHOULD1'
    desc = 'probe severity not capped (breaks SHOULD-1: probe events must stay p3)'
    file = 'src/envelope.js'
    from = "if (isProbeEvent(env)) return 'p3'"
    to   = "if (isProbeEvent(env)) return env?.severity ?? 'p3'"
    tests = @('test/envelope.test.mjs')
  },
  @{
    id   = 'M12-MUST2'
    desc = 'error code loses its payload fallback (breaks MUST-2/MUST-6: one single key path for raw envelopes)'
    file = 'src/dedup.js'
    from = "  if (typeof fromPayload === 'string' && fromPayload) return fromPayload"
    to   = '  // MUT: payload error-code fallback removed'
    tests = @('test/dedup.test.mjs')
  },
  @{
    id   = 'M13-MUST5'
    desc = 'comment overwrites the existing card title (breaks MUST-5: reuse must keep the original card fields)'
    file = 'src/materialize.js'
    from = '      title: reuse ? (existing.title ?? env.title) : env.title,'
    to   = '      title: env.title,'
    tests = @('test/materialize.test.mjs')
  },
  @{
    id   = 'M14-MUST5'
    desc = 'comment refreshes the card body (breaks MUST-5: comment family never rewrites the main body)'
    file = 'src/materialize.js'
    from = '  const contentRefresh = false'
    to   = '  const contentRefresh = true'
    tests = @('test/materialize.test.mjs')
  },
  @{
    id   = 'M15-MUST6'
    desc = 'empty top-level error code no longer falls back to payload (breaks MUST-6: empty string must not shadow the payload)'
    file = 'src/dedup.js'
    from = "  if (typeof top === 'string' && top) return top"
    to   = "  if (typeof top === 'string') return top"
    tests = @('test/dedup.test.mjs')
  },
  @{
    id   = 'M16-MUST6'
    desc = 'empty top-level job key no longer falls back to payload (breaks MUST-6: empty string must not shadow the payload)'
    file = 'src/dedup.js'
    from = "  if (typeof topJob === 'string' && topJob) return topJob"
    to   = "  if (typeof topJob === 'string') return topJob"
    tests = @('test/dedup.test.mjs')
  },
  @{
    id   = 'M17-MUST7'
    desc = 'comment key overwrites the reused card eventKey again (breaks MUST-7: the reused card key must stay untouched)'
    file = 'src/materialize.js'
    from = 'eventKey: reuse ? cardKeyOf(existing) : fingerprint.dedupKey,'
    to   = 'eventKey: reuse ? (cardKeyOf(existing) ?? fingerprint.dedupKey) : fingerprint.dedupKey,'
    tests = @('test/materialize.test.mjs')
  },
  @{
    id   = 'M18-MUST8'
    desc = 'envelope project wins over the reused card project (breaks MUST-8: a comment must not rewrite the card project)'
    file = 'src/materialize.js'
    from = 'project: reuse ? (existing.project ?? null) : (env.project ?? null),'
    to   = 'project: env.project ?? (reuse ? (existing.project ?? null) : null),'
    tests = @('test/materialize.test.mjs')
  },
  @{
    id   = 'M19-MUST8'
    desc = 'thread card branch disabled so the thread index wins (breaks MUST-8: the reused card is the attribution authority)'
    file = 'src/materialize.js'
    from = '  if (threadCard?.requirementId) {'
    to   = '  if (false && threadCard?.requirementId) {'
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
"RESULT PASS (19 mutations red, baseline green)"
exit 0
