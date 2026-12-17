export type SecretCategory = 'env' | 'api_key' | 'database' | 'certificate' | 'other';

export interface SecretFinding {
  filePath: string;
  ruleId: string;
  label: string;
  category: SecretCategory;
  severity: 'high' | 'critical';
  line: number;
  keyName: string | null;
  maskedPreview: string;
  matchedText: string;
  startIndex: number;
  endIndex: number;
}

const SAFE_ENV_FILENAMES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.schema',
  'env.example',
]);

const SENSITIVE_BASENAMES = new Set([
  '.env',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.htpasswd',
  '.dockercfg',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'wp-config.php',
  'secrets.json',
  'secrets.yaml',
  'secrets.yml',
  'secrets.toml',
  'credentials.json',
  'service-account.json',
]);

const SENSITIVE_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.ppk'];

export function isSensitiveSecretFilePath(rawPath: string): boolean {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim().toLowerCase();
  if (!normalized) return false;
  const parts = normalized.split('/');
  const baseName = parts[parts.length - 1] || '';

  if (SAFE_ENV_FILENAMES.has(baseName)) return false;

  if (
    parts.includes('.git') ||
    parts.includes('.ssh') ||
    parts.includes('.aws')
  ) {
    return true;
  }

  if (SENSITIVE_BASENAMES.has(baseName)) return true;

  if (baseName.startsWith('.env.') && !SAFE_ENV_FILENAMES.has(baseName)) {
    return true;
  }

  if (SENSITIVE_EXTENSIONS.some((ext) => baseName.endsWith(ext))) {
    return true;
  }

  if (
    /firebase[-_]?adminsdk.*\.json$/i.test(baseName) ||
    /service[-_]?account.*\.json$/i.test(baseName) ||
    /\.secrets\.(json|ya?ml|toml|js|ts)$/i.test(baseName)
  ) {
    return true;
  }

  return false;
}

export function maskSecretValue(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '••••••••';
  if (trimmed === '[HIDDEN_SECRET]') return '[HIDDEN_SECRET]';
  if (trimmed.length <= 8) return '••••••••';
  if (trimmed.length <= 14) {
    return `${trimmed.slice(0, 2)}••••••${trimmed.slice(-2)}`;
  }
  return `${trimmed.slice(0, 4)}••••••${trimmed.slice(-4)}`;
}

function isPlaceholderValue(raw: string): boolean {
  const v = raw.trim().replace(/^['"]|['"]$/g, '');
  if (!v || v.length < 6) return true;
  if (v === '[HIDDEN_SECRET]') return true;
  if (/^\*+$|^•+$|^x+$/i.test(v)) return true;
  if (/^\$\{[A-Za-z0-9_.-]+\}$/.test(v)) return true;
  if (/^(process\.env\.|import\.meta\.env\.|env\.)/i.test(v)) return true;
  if (/^<(your|replace|insert|secret|token|key|password)/i.test(v)) return true;
  if (/^(your[_-]|replace[_-]|change[_-]?me|example|sample|placeholder|dummy|test_only)/i.test(v)) {
    return true;
  }
  return false;
}

function computeLineNumber(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < content.length; i++) {
    if (content.charCodeAt(i) === 10) line++;
  }
  return line;
}

interface PatternDef {
  ruleId: string;
  label: string;
  category: SecretCategory;
  severity: 'high' | 'critical';
  regex: RegExp;
  captureGroup?: number;
  deriveKeyName?: (match: RegExpExecArray) => string | null;
}

const SECRET_PATTERNS: PatternDef[] = [
  {
    ruleId: 'pem_private_key',
    label: 'Private Key Block',
    category: 'certificate',
    severity: 'critical',
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{16,}?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    deriveKeyName: () => 'PRIVATE_KEY_PEM',
  },
  {
    ruleId: 'aws_access_key',
    label: 'AWS Access Key ID',
    category: 'api_key',
    severity: 'critical',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    deriveKeyName: () => 'AWS_ACCESS_KEY_ID',
  },
  {
    ruleId: 'github_token',
    label: 'GitHub Access Token',
    category: 'api_key',
    severity: 'critical',
    regex: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,}|ghu_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,}|ghr_[A-Za-z0-9]{20,})\b/g,
    deriveKeyName: () => 'GITHUB_TOKEN',
  },
  {
    ruleId: 'stripe_secret_key',
    label: 'Stripe Secret / Webhook Key',
    category: 'api_key',
    severity: 'critical',
    regex: /\b(?:sk_live_|sk_test_|rk_live_|rk_test_|whsec_)[A-Za-z0-9]{16,}\b/g,
    deriveKeyName: (m) => (m[0].startsWith('whsec_') ? 'STRIPE_WEBHOOK_SECRET' : 'STRIPE_SECRET_KEY'),
  },
  {
    ruleId: 'openai_api_key',
    label: 'OpenAI / Provider Secret Key',
    category: 'api_key',
    severity: 'critical',
    regex: /\b(?:sk-proj-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,})\b/g,
    deriveKeyName: () => 'API_SECRET_KEY',
  },
  {
    ruleId: 'slack_token',
    label: 'Slack API Token',
    category: 'api_key',
    severity: 'critical',
    regex: /\bxox[baprs]-[A-Za-z0-9-]{12,}\b/g,
    deriveKeyName: () => 'SLACK_TOKEN',
  },
  {
    ruleId: 'sendgrid_key',
    label: 'SendGrid API Key',
    category: 'api_key',
    severity: 'critical',
    regex: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g,
    deriveKeyName: () => 'SENDGRID_API_KEY',
  },
  {
    ruleId: 'resend_key',
    label: 'Resend API Key',
    category: 'api_key',
    severity: 'critical',
    regex: /\bre_[A-Za-z0-9_]{20,}\b/g,
    deriveKeyName: () => 'RESEND_API_KEY',
  },
  {
    ruleId: 'google_api_key',
    label: 'Google / Cloud API Key',
    category: 'api_key',
    severity: 'high',
    regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
    deriveKeyName: () => 'GOOGLE_API_KEY',
  },
  {
    ruleId: 'database_connection_url',
    label: 'Database Credentials URI',
    category: 'database',
    severity: 'critical',
    regex: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis(?:s)?):\/\/[^:\s"'`<>]+:[^@\s"'`<>]+@[^\s"'`<>]+/gi,
    deriveKeyName: () => 'DATABASE_URL',
  },
  {
    ruleId: 'bearer_jwt',
    label: 'Hardcoded Bearer JWT',
    category: 'api_key',
    severity: 'high',
    regex: /Bearer\s+(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g,
    captureGroup: 1,
    deriveKeyName: () => 'BEARER_TOKEN',
  },
];

const SENSITIVE_KEY_ASSIGNMENT_REGEX =
  /^(\s*(?:export\s+)?['"]?([A-Za-z_][A-Za-z0-9_]*(?:SECRET|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY|AUTH_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|CLIENT_SECRET|WEBHOOK_SECRET|ENCRYPTION_KEY|SIGNING_KEY|DATABASE_URL|DB_PASS|DB_PASSWORD|SMTP_PASS|JWT_SECRET)[A-Za-z0-9_]*)['"]?\s*[:=]\s*)(['"]?)([^\r\n'"}`,;]+)\3/gm;

const JSON_SENSITIVE_KEY_REGEX =
  /("([A-Za-z0-9_]*(?:secret|password|private_key|privateKey|api_key|apiKey|access_token|accessToken|client_secret|clientSecret|webhook_secret|webhookSecret|encryption_key|database_url|databaseUrl|token)[A-Za-z0-9_]*)"\s*:\s*")([^"\\]{6,})(")/gi;

export function scanTextForSecrets(content: string, filePath = ''): SecretFinding[] {
  if (!content || content.startsWith('data:')) {
    return [];
  }
  const findings: SecretFinding[] = [];
  const occupiedRanges: Array<{ start: number; end: number }> = [];

  const overlaps = (start: number, end: number) =>
    occupiedRanges.some((r) => Math.max(r.start, start) < Math.min(r.end, end));

  for (const def of SECRET_PATTERNS) {
    def.regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = def.regex.exec(content)) !== null) {
      const full = match[0];
      const targetValue = def.captureGroup ? match[def.captureGroup] : full;
      if (!targetValue || isPlaceholderValue(targetValue)) continue;

      const offsetInFull = def.captureGroup ? full.indexOf(targetValue) : 0;
      const startIndex = match.index + Math.max(0, offsetInFull);
      const endIndex = startIndex + targetValue.length;
      if (overlaps(startIndex, endIndex)) continue;

      occupiedRanges.push({ start: startIndex, end: endIndex });
      findings.push({
        filePath,
        ruleId: def.ruleId,
        label: def.label,
        category: def.category,
        severity: def.severity,
        line: computeLineNumber(content, startIndex),
        keyName: def.deriveKeyName ? def.deriveKeyName(match) : null,
        maskedPreview: maskSecretValue(targetValue),
        matchedText: targetValue,
        startIndex,
        endIndex,
      });
    }
  }

  SENSITIVE_KEY_ASSIGNMENT_REGEX.lastIndex = 0;
  let assignMatch: RegExpExecArray | null;
  while ((assignMatch = SENSITIVE_KEY_ASSIGNMENT_REGEX.exec(content)) !== null) {
    const prefix = assignMatch[1];
    const keyName = assignMatch[2];
    const quote = assignMatch[3] || '';
    const value = assignMatch[4];
    if (!value || isPlaceholderValue(value)) continue;

    const startIndex = assignMatch.index + prefix.length + quote.length;
    const endIndex = startIndex + value.length;
    if (overlaps(startIndex, endIndex)) continue;

    occupiedRanges.push({ start: startIndex, end: endIndex });
    findings.push({
      filePath,
      ruleId: 'sensitive_assignment',
      label: `Credential assignment (${keyName})`,
      category: /DATABASE_URL|DB_/i.test(keyName) ? 'database' : /PRIVATE_KEY/i.test(keyName) ? 'certificate' : 'env',
      severity: 'high',
      line: computeLineNumber(content, startIndex),
      keyName: keyName.toUpperCase(),
      maskedPreview: maskSecretValue(value),
      matchedText: value,
      startIndex,
      endIndex,
    });
  }

  JSON_SENSITIVE_KEY_REGEX.lastIndex = 0;
  let jsonMatch: RegExpExecArray | null;
  while ((jsonMatch = JSON_SENSITIVE_KEY_REGEX.exec(content)) !== null) {
    const prefix = jsonMatch[1];
    const keyName = jsonMatch[2];
    const value = jsonMatch[3];
    if (!value || isPlaceholderValue(value)) continue;

    const startIndex = jsonMatch.index + prefix.length;
    const endIndex = startIndex + value.length;
    if (overlaps(startIndex, endIndex)) continue;

    occupiedRanges.push({ start: startIndex, end: endIndex });
    findings.push({
      filePath,
      ruleId: 'json_secret_field',
      label: `JSON secret field (${keyName})`,
      category: /private/i.test(keyName) ? 'certificate' : 'api_key',
      severity: 'high',
      line: computeLineNumber(content, startIndex),
      keyName: keyName.toUpperCase(),
      maskedPreview: maskSecretValue(value),
      matchedText: value,
      startIndex,
      endIndex,
    });
  }

  return findings.sort((a, b) => a.startIndex - b.startIndex);
}

export function redactSecretsInText(
  content: string,
  filePath = ''
): { redactedContent: string; redactedCount: number; findings: SecretFinding[] } {
  if (!content || content.startsWith('data:')) {
    return { redactedContent: content, redactedCount: 0, findings: [] };
  }

  const findings = scanTextForSecrets(content, filePath);
  if (findings.length === 0) {
    if (isSensitiveSecretFilePath(filePath)) {
      return {
        redactedContent: `# Protected file (${filePath}) hidden by WebManager Pro Secret Protection\n`,
        redactedCount: 1,
        findings: [],
      };
    }
    return { redactedContent: content, redactedCount: 0, findings: [] };
  }

  let cursor = 0;
  let out = '';
  for (const f of findings) {
    if (f.startIndex < cursor) continue;
    out += content.slice(cursor, f.startIndex);
    out += '[HIDDEN_SECRET]';
    cursor = f.endIndex;
  }
  out += content.slice(cursor);

  return {
    redactedContent: out,
    redactedCount: findings.length,
    findings,
  };
}

export interface ParsedEnvEntry {
  keyName: string;
  value: string;
  category: SecretCategory;
}

export function parseEnvEntries(content: string): ParsedEnvEntry[] {
  const results: ParsedEnvEntry[] = [];
  const seen = new Set<string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIdx = cleaned.indexOf('=');
    if (eqIdx <= 0) continue;
    const keyName = cleaned.slice(0, eqIdx).trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{1,120}$/.test(keyName)) continue;
    let value = cleaned.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!value || isPlaceholderValue(value) || seen.has(keyName)) continue;
    seen.add(keyName);
    const category: SecretCategory = /DATABASE|POSTGRES|MYSQL|MONGO|REDIS/i.test(keyName)
      ? 'database'
      : /PRIVATE_KEY|CERT|PEM/i.test(keyName)
      ? 'certificate'
      : /API_KEY|TOKEN|SECRET|RESEND|STRIPE|GITHUB|OPENAI/i.test(keyName)
      ? 'api_key'
      : 'env';
    results.push({ keyName, value, category });
  }
  return results;
}
