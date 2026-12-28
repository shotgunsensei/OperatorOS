import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inspectDeploymentScope } from '../verify-deployment-scope.mjs';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const outputPath = join(repositoryRoot, 'build', 'phase39', 'security-scan.json');
const textExtensions = new Set(['.cjs', '.env', '.example', '.js', '.json', '.jsx', '.md', '.mjs', '.ps1', '.sh', '.ts', '.tsx', '.yaml', '.yml']);
const runtimePrefixes = ['apps/api/src/', 'apps/web/src/', 'apps/runner-gateway/src/', 'apps/torqueshed-native/src/', 'packages/'];

const secretRules = [
  { id: 'private-key', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { id: 'stripe-live-secret', pattern: /\bsk_live_[A-Za-z0-9]{20,}\b/g },
  { id: 'stripe-webhook-secret', pattern: /\bwhsec_[A-Za-z0-9]{24,}\b/g },
  { id: 'github-token', pattern: /\b(?:ghp|github_pat)_[A-Za-z0-9_]{30,}\b/g },
  { id: 'slack-token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/g },
  { id: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
];

const sastRules = [
  { id: 'dynamic-eval', pattern: /\beval\s*\(/g },
  { id: 'dynamic-function', pattern: /\bnew\s+Function\s*\(/g },
  { id: 'tls-verification-disabled', pattern: /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0/g },
  // Literal migration DDL and finite enum-selected column fragments are
  // reviewed uses of sql.raw. Interpolation inside raw SQL is the dangerous
  // boundary and is rejected here.
  { id: 'interpolated-raw-sql', pattern: /\bsql\.raw\s*\(\s*`[^`]*\$\{/gs },
];

function isPlaceholder(value) {
  return /placeholder|example|dummy|test[-_]|do-not-print/i.test(value);
}

export function scanText(file, content, runtime = false) {
  const findings = [];
  for (const rule of secretRules) {
    rule.pattern.lastIndex = 0;
    for (const match of content.matchAll(rule.pattern)) {
      if (isPlaceholder(match[0])) continue;
      findings.push({ severity: 'high', category: 'secret', rule: rule.id, file, line: content.slice(0, match.index).split('\n').length });
    }
  }
  if (runtime) {
    for (const rule of sastRules) {
      rule.pattern.lastIndex = 0;
      for (const match of content.matchAll(rule.pattern)) {
        findings.push({ severity: 'high', category: 'sast', rule: rule.id, file, line: content.slice(0, match.index).split('\n').length });
      }
    }
    if (file.startsWith('apps/api/src/') && /from\s+['"](?:node:)?child_process['"]|require\(['"](?:node:)?child_process['"]\)/.test(content)) {
      findings.push({ severity: 'high', category: 'boundary', rule: 'api-child-process', file, line: 1 });
    }
  }
  return findings;
}

function repositoryFiles() {
  const result = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: repositoryRoot,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(result.stderr || 'git ls-files failed');
  return result.stdout.split('\0').filter(Boolean).map(file => file.replaceAll('\\', '/'));
}

export function isCompleteDependencyAudit(report) {
  const counts = report?.metadata?.vulnerabilities;
  return !!counts
    && Number.isInteger(report?.metadata?.dependencies)
    && report.metadata.dependencies > 0
    && ['info', 'low', 'moderate', 'high', 'critical'].every(key => Number.isInteger(counts[key]) && counts[key] >= 0)
    && report.advisories !== null && typeof report.advisories === 'object' && !Array.isArray(report.advisories);
}

export function passesDependencyPolicy(report, commandExitCode, exceptionIntegrity) {
  return isCompleteDependencyAudit(report)
    && commandExitCode === 0
    && exceptionIntegrity === true
    && report.metadata.vulnerabilities.high === 0
    && report.metadata.vulnerabilities.critical === 0
    && Object.keys(report.advisories).length === 0;
}

// Preserve the remediation coordinates without logging raw registry responses,
// vulnerability descriptions, arbitrary URLs, dependency paths, or commands.
export function summarizeDependencyAdvisories(advisories) {
  if (!advisories || typeof advisories !== 'object' || Array.isArray(advisories)) return [];
  const safe = (value, pattern, max) =>
    typeof value === 'string' && value.length <= max && pattern.test(value) ? value : null;
  return Object.entries(advisories).slice(0, 100).map(([id, entry]) => ({
    id: safe(id, /^(?:[0-9]{1,16}|GHSA-[a-z0-9-]{14})$/, 20),
    package: safe(entry?.module_name, /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i, 214),
    severity: safe(entry?.severity, /^(?:info|low|moderate|high|critical)$/, 10),
    affected: safe(entry?.vulnerable_versions, /^[a-z0-9<>=~^*.| +_-]+$/i, 160),
    patched: safe(entry?.patched_versions, /^[a-z0-9<>=~^*.| +_-]+$/i, 160),
    ghsa: typeof entry?.github_advisory_id === 'string'
      ? safe(entry.github_advisory_id, /^GHSA-[a-z0-9]{4}(?:-[a-z0-9]{4}){2}$/i, 19)
      : typeof entry?.url === 'string'
        ? (/^https:\/\/github\.com\/advisories\/(GHSA-[a-z0-9]{4}(?:-[a-z0-9]{4}){2})$/i.exec(entry.url)?.[1] ?? null)
        : null,
  }));
}

function auditDependencies() {
  const executable = process.platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : 'corepack';
  const args = process.platform === 'win32'
    ? ['/d', '/s', '/c', 'corepack', 'pnpm', 'audit', '--audit-level', 'high', '--json']
    : ['pnpm', 'audit', '--audit-level', 'high', '--json'];
  const result = spawnSync(executable, args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  let report;
  try { report = JSON.parse(result.stdout || '{}'); } catch { report = { parseError: true }; }
  const ignoredGhsas = ['GHSA-vfj7-8cjw-p6xm'];
  const workspace = readFileSync(join(repositoryRoot, 'pnpm-workspace.yaml'), 'utf8');
  const forgePatch = readFileSync(join(repositoryRoot, 'patches', 'node-forge@1.5.0.patch'), 'utf8');
  const bracesPatch = readFileSync(join(repositoryRoot, 'patches', 'braces@3.0.3.patch'), 'utf8');
  const exceptionIntegrity = ignoredGhsas.every(id => workspace.includes(id))
    && workspace.includes('node-forge: "1.5.0"')
    && workspace.includes('patches/node-forge@1.5.0.patch')
    && workspace.includes('patches/braces@3.0.3.patch')
    && forgePatch.includes('obj.value[0].value.length > 2')
    && bracesPatch.includes('stack.length >= 128');
  const disclosedHigh = Number(report?.metadata?.vulnerabilities?.high ?? 0);
  const disclosedCritical = Number(report?.metadata?.vulnerabilities?.critical ?? 0);
  const unresolvedAdvisories = Object.keys(report?.advisories ?? {});
  const completeReport = isCompleteDependencyAudit(report);
  return {
    commandExitCode: result.status,
    dependencies: Number(report?.metadata?.dependencies ?? 0),
    disclosedHigh,
    disclosedCritical,
    ignoredGhsas,
    exceptionIntegrity,
    unresolvedAdvisories,
    advisoryDetails: summarizeDependencyAdvisories(report?.advisories),
    completeReport,
    pass: passesDependencyPolicy(report, result.status, exceptionIntegrity),
  };
}

export function runSecurityScan() {
  const findings = [];
  let scannedFiles = 0;
  let archivedFilesScanned = 0;
  for (const file of repositoryFiles()) {
    const extension = extname(file).toLowerCase();
    if (!textExtensions.has(extension) && !file.endsWith('.env.example')) continue;
    if (file.startsWith('docs/parity/generated/')) continue;
    const absolute = join(repositoryRoot, file);
    let content;
    try { content = readFileSync(absolute, 'utf8'); } catch { continue; }
    scannedFiles += 1;
    // Migration snapshots stay read-only and are never runtime/dependency
    // targets, but committed credentials would still be an exposure.
    if (file.startsWith('apps/modules/')) archivedFilesScanned += 1;
    findings.push(...scanText(file, content, runtimePrefixes.some(prefix => file.startsWith(prefix))));
  }
  const dependencyAudit = auditDependencies();
  const deploymentScope = inspectDeploymentScope(repositoryRoot);
  const result = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    scannerVersion: createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex').slice(0, 16),
    scannedFiles,
    archivedFilesScanned,
    findings,
    dependencyAudit,
    deploymentScope,
    passed: findings.length === 0 && dependencyAudit.pass && deploymentScope.pass,
  };
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = runSecurityScan();
  process.stdout.write(`${JSON.stringify({ passed: result.passed, scannedFiles: result.scannedFiles, findings: result.findings.length, dependencyAudit: result.dependencyAudit, deploymentScope: result.deploymentScope, artifact: 'build/phase39/security-scan.json' }, null, 2)}\n`);
  if (!result.passed) process.exitCode = 1;
}
