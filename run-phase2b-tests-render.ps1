<#
============================================================================
Executor Fase 2B — PostgreSQL real isolado (Render/test-only)

Requer no ambiente (nunca commitar/na saída):
  TEST_DATABASE_URL       connection string do banco exclusivo de testes
  TEST_DB_MARKER_TOKEN    token do marker public.phase2b_test_marker
  TEST_PG_HOST            host esperado da instância de teste
  TEST_PG_USER            usuário esperado do banco de teste
Opcional:
  TEST_PG_PORT            padrão 5432
  TEST_PG_ALLOW_SUPERUSER=true apenas com limitação documentada

Este script NÃO provisiona banco/role local, NÃO lê DATABASE_URL de
produção e NÃO inicia a aplicação. Ele roda a suíte de 12 testes reais
com fail-closed e exige 12/12 aprovados, 0 ignorados, antes dos unitários.
============================================================================
#>

$ErrorActionPreference = 'Stop'

$ProjectDir = 'C:\Users\edval\vertical_ai'
$JestJs     = Join-Path $ProjectDir 'node_modules\jest\bin\jest.js'

$required = @('TEST_DATABASE_URL', 'TEST_DB_MARKER_TOKEN', 'TEST_PG_HOST', 'TEST_PG_USER')
$missing  = @()
foreach ($name in $required) {
    if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name))) {
        $missing += $name
    }
}
if ($missing.Count -gt 0) {
    Write-Host "[BLOCO] Configuração obrigatória ausente: $($missing -join ', ')" -ForegroundColor Red
    Write-Host "Nenhum teste foi executado. Configure localmente os valores acima (sem exibir connection strings)." -ForegroundColor Yellow
    exit 2
}

if (-not (Test-Path -LiteralPath $JestJs)) {
    Write-Host "[BLOCO] Jest não encontrado em $JestJs. Nenhum teste foi executado." -ForegroundColor Red
    exit 2
}

$integrationJson = Join-Path $env:TEMP ("phase2b-integration-{0}.json" -f [guid]::NewGuid())
$unitJson        = Join-Path $env:TEMP ("phase2b-unit-{0}.json" -f [guid]::NewGuid())

# Remove qualquer DATABASE_URL/USE_POSTGRES herdado antes de children.
Remove-Item Env:DATABASE_URL, Env:USE_POSTGRES -ErrorAction SilentlyContinue
$env:NODE_ENV = 'test'

function Get-JestReport {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    try {
        return (Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json)
    } catch {
        return $null
    }
}

function Assert-NoSkips {
    param($Report, [string]$Label)
    if ($null -eq $Report) { throw "${Label}: relatório Jest não encontrado/inválido." }
    if (-not $Report.success) { throw "${Label}: Jest retornou sucesso=false." }
    if ([int]$Report.numTotalTests -le 0) { throw "${Label}: nenhum teste executado (possível skip/configuração)." }
    if ([int]$Report.numPendingTests -ne 0) { throw "${Label}: há testes ignorados ($($Report.numPendingTests)). Skip não é aprovação." }
    if ([int]$Report.numFailedTests -ne 0) { throw "${Label}: há testes falhados ($($Report.numFailedTests))." }
    if ([int]$Report.numPassedTests -ne [int]$Report.numTotalTests) {
        throw "${Label}: aprovados ($($Report.numPassedTests)) != executados ($($Report.numTotalTests))."
    }
}

try {
    Write-Host "[1/2] Executando 12 testes de integração PostgreSQL real (fail-closed)..." -ForegroundColor Cyan
    Remove-Item Env:DATABASE_URL, Env:USE_POSTGRES -ErrorAction SilentlyContinue
    & node.exe $JestJs tests/integration/phase-2b-postgres.test.js `
        --runInBand --no-coverage --verbose --json --outputFile="$integrationJson"
    $integrationExit = if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } else { 1 }

    $integration = Get-JestReport -Path $integrationJson
    if ($integrationExit -ne 0 -or $null -eq $integration) {
        Write-Host "❌ Integração falhou (exit=$integrationExit). Unitários NÃO serão executados." -ForegroundColor Red
        exit 1
    }
    Assert-NoSkips -Report $integration -Label 'Integração PostgreSQL'

    Write-Host ("✅ Integração: {0}/{1} aprovados, {2} ignorados, {3} falhados." -f `
        $integration.numPassedTests, $integration.numTotalTests, `
        $integration.numPendingTests, $integration.numFailedTests) -ForegroundColor Green

    Write-Host "[2/2] Executando testes unitários da Fase 2B (sem DATABASE_URL/USE_POSTGRES)..." -ForegroundColor Cyan
    Remove-Item Env:TEST_DATABASE_URL, Env:DATABASE_URL, Env:USE_POSTGRES -ErrorAction SilentlyContinue
    & node.exe $JestJs tests/unit/phase-2b-scheduling.test.js `
        --runInBand --no-coverage --verbose --json --outputFile="$unitJson"
    $unitExit = if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } else { 1 }

    $unit = Get-JestReport -Path $unitJson
    if ($unitExit -ne 0 -or $null -eq $unit) {
        Write-Host "❌ Unitários falharam (exit=$unitExit)." -ForegroundColor Red
        exit 1
    }
    Assert-NoSkips -Report $unit -Label 'Unitários Fase 2B'

    Write-Host ("✅ Unitários: {0}/{1} aprovados, {2} ignorados, {3} falhados." -f `
        $unit.numPassedTests, $unit.numTotalTests, `
        $unit.numPendingTests, $unit.numFailedTests) -ForegroundColor Green

    Write-Host ""
    Write-Host "═══ RESUMO FASE 2B (POSTGRESQL REAL ISOLADO) ═══" -ForegroundColor Cyan
    Write-Host "  Integração: APROVADO (12/12, 0 ignorados)" -ForegroundColor Green
    Write-Host "  Unitários:  APROVADO ($($unit.numPassedTests)/$($unit.numTotalTests), 0 ignorados)" -ForegroundColor Green
    Write-Host "  Destino:    instância de teste Render; banco de teste; marker/TLS/identidade validados pelo teste." -ForegroundColor Green
    Write-Host "  Credenciais/connection strings: NÃO exibidas." -ForegroundColor Green
    Write-Host ""
    exit 0
}
catch {
    Write-Host "❌ ERRO: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
finally {
    Remove-Item Env:TEST_DATABASE_URL, Env:DATABASE_URL, Env:USE_POSTGRES -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $integrationJson, $unitJson -Force -ErrorAction SilentlyContinue
    Write-Host "[LIMPEZA] Variáveis de ambiente de teste/connection strings removidas." -ForegroundColor DarkGray
}