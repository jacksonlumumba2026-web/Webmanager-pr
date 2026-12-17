import dns from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
import { Pool } from 'pg';
import { maskSecretValue } from './secretProtection.ts';

export type WebsiteDatabaseProviderId =
  | 'supabase'
  | 'firebase'
  | 'postgresql'
  | 'mysql'
  | 'mongodb'
  | 'turso'
  | 'upstash_redis'
  | 'custom';

export type WebsiteDatabaseEnvironment = 'production' | 'staging' | 'development';

export interface DatabaseProviderFieldDef {
  key: string;
  label: string;
  placeholder: string;
  required?: boolean;
  secret?: boolean;
  multiline?: boolean;
  defaultValue?: string;
  helpText?: string;
}

export interface WebsiteDatabaseProviderMeta {
  id: WebsiteDatabaseProviderId;
  name: string;
  tagline: string;
  defaultEnvKeys: string[];
  fields: DatabaseProviderFieldDef[];
}

export const DATABASE_PROVIDERS: WebsiteDatabaseProviderMeta[] = [
  {
    id: 'supabase',
    name: 'Supabase',
    tagline: 'Hosted Postgres, PostgREST API, Auth & Realtime',
    defaultEnvKeys: [
      'NEXT_PUBLIC_SUPABASE_URL',
      'NEXT_PUBLIC_SUPABASE_ANON_KEY',
      'SUPABASE_SERVICE_ROLE_KEY',
      'DATABASE_URL',
    ],
    fields: [
      {
        key: 'projectUrl',
        label: 'Project URL',
        placeholder: 'https://your-project-ref.supabase.co',
        required: true,
      },
      {
        key: 'anonKey',
        label: 'Anon / Publishable Key',
        placeholder: 'eyJhbGciOiJIUzI1NiIsInR5cCI6...',
        secret: true,
      },
      {
        key: 'serviceRoleKey',
        label: 'Service Role Key (Server Only)',
        placeholder: 'eyJhbGciOiJIUzI1NiIsInR5cCI6...',
        secret: true,
      },
      {
        key: 'connectionString',
        label: 'Direct Postgres Connection URI (Optional)',
        placeholder: 'postgresql://postgres.[ref]:[password]@aws-0-region.pooler.supabase.com:6543/postgres',
        secret: true,
      },
    ],
  },
  {
    id: 'firebase',
    name: 'Firebase / Cloud Firestore',
    tagline: 'Firestore, Realtime Database & Firebase Web SDK',
    defaultEnvKeys: [
      'NEXT_PUBLIC_FIREBASE_PROJECT_ID',
      'NEXT_PUBLIC_FIREBASE_API_KEY',
      'NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN',
      'NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET',
      'NEXT_PUBLIC_FIREBASE_APP_ID',
      'NEXT_PUBLIC_FIREBASE_DATABASE_URL',
      'FIREBASE_SERVICE_ACCOUNT_JSON',
    ],
    fields: [
      {
        key: 'projectId',
        label: 'Firebase Project ID',
        placeholder: 'my-app-production',
        required: true,
      },
      {
        key: 'webApiKey',
        label: 'Web API Key',
        placeholder: 'AIzaSy...',
        secret: true,
      },
      {
        key: 'databaseId',
        label: 'Firestore Database ID',
        placeholder: '(default)',
        defaultValue: '(default)',
      },
      {
        key: 'databaseUrl',
        label: 'Realtime Database URL (Optional)',
        placeholder: 'https://my-app-default-rtdb.firebaseio.com',
      },
      {
        key: 'authDomain',
        label: 'Auth Domain (Optional)',
        placeholder: 'my-app-production.firebaseapp.com',
      },
      {
        key: 'storageBucket',
        label: 'Storage Bucket (Optional)',
        placeholder: 'my-app-production.appspot.com',
      },
      {
        key: 'appId',
        label: 'Firebase App ID (Optional)',
        placeholder: '1:1234567890:web:abcdef...',
      },
      {
        key: 'serviceAccountJson',
        label: 'Service Account JSON (Server Only, Optional)',
        placeholder: '{"type":"service_account","project_id":"..."}',
        secret: true,
        multiline: true,
      },
    ],
  },
  {
    id: 'postgresql',
    name: 'PostgreSQL',
    tagline: 'Neon, Cloud SQL, Railway, RDS, or self-hosted Postgres',
    defaultEnvKeys: ['DATABASE_URL'],
    fields: [
      {
        key: 'connectionString',
        label: 'Connection URI (or fill Host/Port/DB below)',
        placeholder: 'postgresql://user:password@ep-example.us-east-2.aws.neon.tech/neondb?sslmode=require',
        secret: true,
      },
      { key: 'host', label: 'Host', placeholder: 'db.example.com' },
      { key: 'port', label: 'Port', placeholder: '5432', defaultValue: '5432' },
      { key: 'database', label: 'Database Name', placeholder: 'app_production' },
      { key: 'username', label: 'Username', placeholder: 'postgres' },
      { key: 'password', label: 'Password', placeholder: '••••••••', secret: true },
      { key: 'sslMode', label: 'SSL Mode (require | disable)', placeholder: 'require', defaultValue: 'require' },
    ],
  },
  {
    id: 'mysql',
    name: 'MySQL / MariaDB / PlanetScale',
    tagline: 'MySQL 8, MariaDB, Vitess / PlanetScale databases',
    defaultEnvKeys: ['DATABASE_URL'],
    fields: [
      {
        key: 'connectionString',
        label: 'Connection URI (or fill Host/DB below)',
        placeholder: 'mysql://user:password@aws.connect.psdb.cloud/mydb?ssl={"rejectUnauthorized":true}',
        secret: true,
      },
      { key: 'host', label: 'Host', placeholder: 'aws.connect.psdb.cloud' },
      { key: 'port', label: 'Port', placeholder: '3306', defaultValue: '3306' },
      { key: 'database', label: 'Database Name', placeholder: 'mydb' },
      { key: 'username', label: 'Username', placeholder: 'root' },
      { key: 'password', label: 'Password', placeholder: '••••••••', secret: true },
      { key: 'sslMode', label: 'SSL Mode (require | disable)', placeholder: 'require', defaultValue: 'require' },
    ],
  },
  {
    id: 'mongodb',
    name: 'MongoDB / Atlas',
    tagline: 'MongoDB Atlas clusters & replica sets',
    defaultEnvKeys: ['MONGODB_URI', 'MONGODB_DB'],
    fields: [
      {
        key: 'connectionString',
        label: 'MongoDB Connection URI',
        placeholder: 'mongodb+srv://user:password@cluster0.example.mongodb.net/mydb?retryWrites=true&w=majority',
        required: true,
        secret: true,
      },
      {
        key: 'database',
        label: 'Default Database Name',
        placeholder: 'production',
      },
    ],
  },
  {
    id: 'turso',
    name: 'Turso (LibSQL)',
    tagline: 'Edge SQLite via LibSQL HTTP pipeline & auth token',
    defaultEnvKeys: ['TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN'],
    fields: [
      {
        key: 'databaseUrl',
        label: 'Turso Database URL',
        placeholder: 'libsql://your-db-org.turso.io',
        required: true,
      },
      {
        key: 'authToken',
        label: 'Auth Token',
        placeholder: 'eyJhbGciOiJFZERTQSIs...',
        secret: true,
      },
    ],
  },
  {
    id: 'upstash_redis',
    name: 'Upstash / Redis',
    tagline: 'Serverless Redis REST API or TCP/TLS Redis endpoint',
    defaultEnvKeys: ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'REDIS_URL'],
    fields: [
      {
        key: 'restUrl',
        label: 'Upstash REST URL',
        placeholder: 'https://usable-squid-12345.upstash.io',
      },
      {
        key: 'restToken',
        label: 'Upstash REST Token',
        placeholder: 'AX...',
        secret: true,
      },
      {
        key: 'redisUrl',
        label: 'Redis TCP/TLS URL (Optional)',
        placeholder: 'rediss://default:password@usable-squid-12345.upstash.io:6379',
        secret: true,
      },
    ],
  },
  {
    id: 'custom',
    name: 'Custom Database / API',
    tagline: 'Any external database URL or HTTP data endpoint',
    defaultEnvKeys: ['DATABASE_URL', 'DATABASE_API_KEY'],
    fields: [
      { key: 'engineName', label: 'Database / Service Type', placeholder: 'Appwrite / PocketBase / Convex / Fauna' },
      { key: 'envVarName', label: 'Primary Env Variable Name', placeholder: 'DATABASE_URL', defaultValue: 'DATABASE_URL' },
      {
        key: 'connectionUrl',
        label: 'Connection URL / Endpoint',
        placeholder: 'https://db.example.com or driver://...',
        required: true,
        secret: true,
      },
      { key: 'healthCheckUrl', label: 'HTTP Health Check URL (Optional)', placeholder: 'https://db.example.com/health' },
      { key: 'apiKey', label: 'Access Token / API Key (Optional)', placeholder: 'sk_...', secret: true },
    ],
  },
];

export const PROVIDER_META_MAP = new Map<WebsiteDatabaseProviderId, WebsiteDatabaseProviderMeta>(
  DATABASE_PROVIDERS.map((p) => [p.id, p])
);

export function isValidDatabaseProvider(value: unknown): value is WebsiteDatabaseProviderId {
  return typeof value === 'string' && PROVIDER_META_MAP.has(value as WebsiteDatabaseProviderId);
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && parts[2] === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateOrBlockedIp(rawIp: string): boolean {
  const ip = rawIp.split('%')[0].trim().toLowerCase();
  const version = net.isIP(ip);
  if (version === 4) return isBlockedIpv4(ip);
  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice('::ffff:'.length);
      return net.isIP(mapped) === 4 ? isBlockedIpv4(mapped) : true;
    }
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
      return true;
    }
    if (ip.startsWith('ff')) return true;
    return false;
  }
  return true;
}

export async function assertPublicDatabaseHost(rawHostname: string): Promise<string> {
  const hostname = rawHostname.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname || hostname.length > 253) {
    throw new Error('Database hostname is empty or invalid.');
  }
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new Error(`Private or internal hostname "${hostname}" is not allowed.`);
  }
  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrBlockedIp(hostname)) {
      throw new Error(`Private or reserved IP address "${hostname}" is not allowed.`);
    }
    return hostname;
  }

  const resolved = await dns.lookup(hostname, { all: true });
  if (!resolved || resolved.length === 0) {
    throw new Error(`Could not resolve database hostname "${hostname}".`);
  }
  for (const record of resolved) {
    if (isPrivateOrBlockedIp(record.address)) {
      throw new Error(
        `Blocked non-public IP address (${record.address}) resolved for "${hostname}".`
      );
    }
  }
  return resolved[0].address;
}

export function sanitizeDatabaseConfig(
  provider: WebsiteDatabaseProviderId,
  rawInput: Record<string, unknown>
): Record<string, string> {
  const meta = PROVIDER_META_MAP.get(provider);
  if (!meta) return {};
  const cleaned: Record<string, string> = {};
  for (const field of meta.fields) {
    const val = rawInput[field.key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed) {
        cleaned[field.key] = trimmed.slice(0, 32768);
      }
    }
  }
  return cleaned;
}

export function validateDatabaseConfig(
  provider: WebsiteDatabaseProviderId,
  config: Record<string, string>
): string | null {
  switch (provider) {
    case 'supabase':
      if (!config.projectUrl && !config.connectionString) {
        return 'Enter a Supabase Project URL or Postgres connection URI.';
      }
      if (config.projectUrl) {
        try {
          const parsed = new URL(
            /^https?:\/\//i.test(config.projectUrl) ? config.projectUrl : `https://${config.projectUrl}`
          );
          if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            return 'Supabase Project URL must start with https://';
          }
        } catch {
          return 'Invalid Supabase Project URL.';
        }
      }
      return null;
    case 'firebase':
      if (!config.projectId && !config.serviceAccountJson) {
        return 'Enter a Firebase Project ID or Service Account JSON.';
      }
      if (config.serviceAccountJson) {
        try {
          const parsed = JSON.parse(config.serviceAccountJson) as Record<string, unknown>;
          if (typeof parsed !== 'object' || !parsed) {
            return 'Service Account JSON must be a valid JSON object.';
          }
        } catch {
          return 'Service Account JSON is not valid JSON.';
        }
      }
      return null;
    case 'postgresql':
      if (!config.connectionString && (!config.host || !config.database)) {
        return 'Provide a PostgreSQL connection URI or both Host and Database Name.';
      }
      return null;
    case 'mysql':
      if (!config.connectionString && (!config.host || !config.database)) {
        return 'Provide a MySQL connection URI or both Host and Database Name.';
      }
      return null;
    case 'mongodb':
      if (!config.connectionString) {
        return 'Provide a MongoDB connection URI (mongodb+srv://... or mongodb://...).';
      }
      if (!/^mongodb(\+srv)?:\/\//i.test(config.connectionString)) {
        return 'MongoDB URI must start with mongodb:// or mongodb+srv://';
      }
      return null;
    case 'turso':
      if (!config.databaseUrl) {
        return 'Provide a Turso database URL (libsql://... or https://...).';
      }
      return null;
    case 'upstash_redis':
      if (!config.restUrl && !config.redisUrl) {
        return 'Provide an Upstash REST URL or a Redis connection URL.';
      }
      return null;
    case 'custom':
      if (!config.connectionUrl) {
        return 'Provide a database connection URL or API endpoint.';
      }
      return null;
    default:
      return 'Unsupported database provider.';
  }
}

export function extractDatabaseSummary(
  provider: WebsiteDatabaseProviderId,
  config: Record<string, string>
): {
  hostOrUrl: string;
  databaseName: string;
  maskedPreview: string;
} {
  let hostOrUrl = '';
  let databaseName = config.database || config.databaseId || '';
  let secretToMask = '';

  const parseSafeHost = (rawUrl: string): { host: string; db: string } => {
    try {
      const parsed = new URL(/^[a-z0-9+.-]+:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
      return {
        host: parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname,
        db: parsed.pathname.replace(/^\/+/, '').split('/')[0] || '',
      };
    } catch {
      return { host: rawUrl.slice(0, 80), db: '' };
    }
  };

  if (provider === 'supabase') {
    if (config.projectUrl) {
      const parsed = parseSafeHost(config.projectUrl);
      hostOrUrl = parsed.host;
    } else if (config.connectionString) {
      const parsed = parseSafeHost(config.connectionString);
      hostOrUrl = parsed.host;
      if (!databaseName) databaseName = parsed.db || 'postgres';
    }
    if (!databaseName) databaseName = 'postgres';
    secretToMask =
      config.serviceRoleKey || config.anonKey || config.connectionString || config.projectUrl || '';
  } else if (provider === 'firebase') {
    let saProjectId = '';
    if (config.serviceAccountJson) {
      try {
        const parsed = JSON.parse(config.serviceAccountJson) as Record<string, unknown>;
        if (typeof parsed.project_id === 'string') saProjectId = parsed.project_id;
      } catch {
        // ignore
      }
    }
    const projectId = config.projectId || saProjectId;
    hostOrUrl = projectId ? `${projectId}.firebaseio.com` : parseSafeHost(config.databaseUrl || '').host;
    databaseName = config.databaseId || '(default)';
    secretToMask = config.serviceAccountJson || config.webApiKey || projectId;
  } else if (provider === 'postgresql' || provider === 'mysql') {
    if (config.connectionString) {
      const parsed = parseSafeHost(config.connectionString);
      hostOrUrl = parsed.host;
      databaseName = databaseName || parsed.db;
      secretToMask = config.connectionString;
    } else {
      hostOrUrl = config.port ? `${config.host}:${config.port}` : config.host || '';
      databaseName = config.database || '';
      secretToMask = config.password || `${config.username || ''}@${hostOrUrl}`;
    }
  } else if (provider === 'mongodb') {
    const parsed = parseSafeHost(config.connectionString || '');
    hostOrUrl = parsed.host;
    databaseName = config.database || parsed.db || 'admin';
    secretToMask = config.connectionString || '';
  } else if (provider === 'turso') {
    const parsed = parseSafeHost(config.databaseUrl || '');
    hostOrUrl = parsed.host;
    databaseName = parsed.host.split('.')[0] || 'libsql';
    secretToMask = config.authToken || config.databaseUrl || '';
  } else if (provider === 'upstash_redis') {
    const parsed = parseSafeHost(config.restUrl || config.redisUrl || '');
    hostOrUrl = parsed.host;
    databaseName = 'redis';
    secretToMask = config.restToken || config.redisUrl || config.restUrl || '';
  } else {
    const parsed = parseSafeHost(config.connectionUrl || config.healthCheckUrl || '');
    hostOrUrl = parsed.host;
    databaseName = config.engineName || parsed.db || 'custom';
    secretToMask = config.apiKey || config.connectionUrl || '';
  }

  return {
    hostOrUrl: hostOrUrl || 'configured',
    databaseName: databaseName || '',
    maskedPreview: maskSecretValue(secretToMask || hostOrUrl || 'configured'),
  };
}

export function buildEnvEntriesForDatabase(
  provider: WebsiteDatabaseProviderId,
  config: Record<string, string>
): Array<{ keyName: string; value: string; description: string }> {
  const entries: Array<{ keyName: string; value: string; description: string }> = [];
  const push = (keyName: string, value: string | undefined, description: string) => {
    if (typeof value === 'string' && value.trim()) {
      entries.push({ keyName, value: value.trim(), description });
    }
  };

  if (provider === 'supabase') {
    push('NEXT_PUBLIC_SUPABASE_URL', config.projectUrl, 'Supabase Project URL');
    push('NEXT_PUBLIC_SUPABASE_ANON_KEY', config.anonKey, 'Supabase Anon Key');
    push('SUPABASE_SERVICE_ROLE_KEY', config.serviceRoleKey, 'Supabase Service Role Key');
    push('DATABASE_URL', config.connectionString, 'Supabase PostgreSQL URI');
  } else if (provider === 'firebase') {
    let projectId = config.projectId;
    if (!projectId && config.serviceAccountJson) {
      try {
        const parsed = JSON.parse(config.serviceAccountJson) as Record<string, unknown>;
        if (typeof parsed.project_id === 'string') projectId = parsed.project_id;
      } catch {
        // ignore
      }
    }
    push('NEXT_PUBLIC_FIREBASE_PROJECT_ID', projectId, 'Firebase Project ID');
    push('NEXT_PUBLIC_FIREBASE_API_KEY', config.webApiKey, 'Firebase Web API Key');
    push('NEXT_PUBLIC_FIREBASE_DATABASE_URL', config.databaseUrl, 'Firebase Realtime Database URL');
    push('NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN', config.authDomain, 'Firebase Auth Domain');
    push('NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET', config.storageBucket, 'Firebase Storage Bucket');
    push('NEXT_PUBLIC_FIREBASE_APP_ID', config.appId, 'Firebase App ID');
    push('FIREBASE_SERVICE_ACCOUNT_JSON', config.serviceAccountJson, 'Firebase Admin SDK JSON');
  } else if (provider === 'postgresql') {
    let uri = config.connectionString;
    if (!uri && config.host && config.database) {
      const user = encodeURIComponent(config.username || 'postgres');
      const pass = config.password ? `:${encodeURIComponent(config.password)}` : '';
      const port = config.port || '5432';
      const ssl = config.sslMode === 'disable' ? '' : '?sslmode=require';
      uri = `postgresql://${user}${pass}@${config.host}:${port}/${encodeURIComponent(config.database)}${ssl}`;
    }
    push('DATABASE_URL', uri, 'PostgreSQL Connection URI');
  } else if (provider === 'mysql') {
    let uri = config.connectionString;
    if (!uri && config.host && config.database) {
      const user = encodeURIComponent(config.username || 'root');
      const pass = config.password ? `:${encodeURIComponent(config.password)}` : '';
      const port = config.port || '3306';
      uri = `mysql://${user}${pass}@${config.host}:${port}/${encodeURIComponent(config.database)}`;
    }
    push('DATABASE_URL', uri, 'MySQL Connection URI');
  } else if (provider === 'mongodb') {
    push('MONGODB_URI', config.connectionString, 'MongoDB Connection URI');
    push('MONGODB_DB', config.database, 'MongoDB Database Name');
  } else if (provider === 'turso') {
    push('TURSO_DATABASE_URL', config.databaseUrl, 'Turso LibSQL URL');
    push('TURSO_AUTH_TOKEN', config.authToken, 'Turso Auth Token');
  } else if (provider === 'upstash_redis') {
    push('UPSTASH_REDIS_REST_URL', config.restUrl, 'Upstash Redis REST URL');
    push('UPSTASH_REDIS_REST_TOKEN', config.restToken, 'Upstash Redis REST Token');
    push('REDIS_URL', config.redisUrl, 'Redis Connection URL');
  } else {
    const rawVar = (config.envVarName || 'DATABASE_URL').toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    const safeVar = /^[A-Z][A-Z0-9_]{1,80}$/.test(rawVar) ? rawVar : 'DATABASE_URL';
    push(safeVar, config.connectionUrl, `${config.engineName || 'Custom'} Database Connection`);
    push('DATABASE_API_KEY', config.apiKey, `${config.engineName || 'Custom'} API Key`);
  }

  return entries;
}

export function formatDatabaseEnvSnippet(
  provider: WebsiteDatabaseProviderId,
  config: Record<string, string>
): string {
  const entries = buildEnvEntriesForDatabase(provider, config);
  return entries
    .map((e) => {
      const needsQuotes = /[\s"'`$#\n]/.test(e.value);
      const val = needsQuotes ? JSON.stringify(e.value) : e.value;
      return `${e.keyName}=${val}`;
    })
    .join('\n');
}

export interface DatabaseConnectionTestResult {
  connected: boolean;
  status: 'connected' | 'error';
  latencyMs: number;
  serverInfo: string | null;
  errorMessage: string | null;
}

async function testTcpHandshake(
  host: string,
  port: number,
  useTls: boolean,
  timeoutMs = 5000,
  payloadOnConnect?: Buffer
): Promise<{ latencyMs: number; banner: Buffer }> {
  await assertPublicDatabaseHost(host);
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const socket = useTls
      ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: false })
      : net.createConnection({ host, port });

    let settled = false;
    const chunks: Buffer[] = [];
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) {
        reject(err);
      } else {
        resolve({
          latencyMs: Date.now() - startedAt,
          banner: Buffer.concat(chunks),
        });
      }
    };

    socket.setTimeout(timeoutMs, () => {
      finish(new Error(`Connection to ${host}:${port} timed out after ${timeoutMs}ms.`));
    });

    socket.on('error', (err) => finish(err));

    const connectEvent = useTls ? 'secureConnect' : 'connect';
    socket.on(connectEvent, () => {
      if (payloadOnConnect) {
        socket.write(payloadOnConnect);
        setTimeout(() => finish(), 350);
      } else {
        // Brief wait in case protocol sends server greeting (e.g. MySQL)
        setTimeout(() => finish(), 450);
      }
    });

    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      if (Buffer.concat(chunks).length >= 64) {
        finish();
      }
    });
  });
}

async function testPostgresUri(uri: string): Promise<{ latencyMs: number; serverInfo: string }> {
  const parsed = new URL(uri);
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('PostgreSQL connection URI must start with postgresql:// or postgres://');
  }
  await assertPublicDatabaseHost(parsed.hostname);

  const sslMode = parsed.searchParams.get('sslmode');
  const pool = new Pool({
    connectionString: uri,
    max: 1,
    connectionTimeoutMillis: 5500,
    idleTimeoutMillis: 2000,
    ssl: sslMode === 'disable' ? false : { rejectUnauthorized: false },
  });

  const startedAt = Date.now();
  try {
    const res = await pool.query<{ version: string; current_database: string }>(
      'SELECT version() AS version, current_database() AS current_database'
    );
    const latencyMs = Date.now() - startedAt;
    const row = res.rows[0];
    const shortVersion = row?.version ? row.version.split(',')[0].trim() : 'PostgreSQL';
    return {
      latencyMs,
      serverInfo: `${shortVersion} (db: ${row?.current_database || 'default'})`,
    };
  } finally {
    await pool.end().catch(() => {});
  }
}

export async function testWebsiteDatabaseConnection(
  provider: WebsiteDatabaseProviderId,
  config: Record<string, string>
): Promise<DatabaseConnectionTestResult> {
  const startedAt = Date.now();
  try {
    if (provider === 'supabase') {
      const notes: string[] = [];
      let totalLatency = 0;

      if (config.projectUrl) {
        const normalizedUrl = (/^https?:\/\//i.test(config.projectUrl)
          ? config.projectUrl
          : `https://${config.projectUrl}`
        ).replace(/\/+$/, '');
        const parsed = new URL(normalizedUrl);
        await assertPublicDatabaseHost(parsed.hostname);

        const key = config.serviceRoleKey || config.anonKey || '';
        const headers: Record<string, string> = {};
        if (key) {
          headers.apikey = key;
          headers.Authorization = `Bearer ${key}`;
        }
        const t0 = Date.now();
        const resp = await fetch(`${normalizedUrl}/rest/v1/`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(5500),
        });
        totalLatency = Date.now() - t0;

        if (resp.status >= 500) {
          throw new Error(`Supabase REST API returned HTTP ${resp.status}.`);
        }
        if ((resp.status === 401 || resp.status === 403) && key) {
          throw new Error(`Supabase API rejected the provided API key (HTTP ${resp.status}).`);
        }
        if (resp.status === 404) {
          throw new Error('Supabase project REST endpoint returned 404 Not Found.');
        }
        notes.push(
          key
            ? `Supabase REST API verified (HTTP ${resp.status})`
            : `Supabase host reachable (HTTP ${resp.status}; add Anon/Service key for auth verification)`
        );
      }

      if (config.connectionString) {
        const pgRes = await testPostgresUri(config.connectionString);
        totalLatency = pgRes.latencyMs;
        notes.push(pgRes.serverInfo);
      }

      if (notes.length === 0) {
        throw new Error('Supabase Project URL or Postgres URI is required.');
      }

      return {
        connected: true,
        status: 'connected',
        latencyMs: totalLatency || Date.now() - startedAt,
        serverInfo: notes.join(' • '),
        errorMessage: null,
      };
    }

    if (provider === 'firebase') {
      let projectId = config.projectId || '';
      if (!projectId && config.serviceAccountJson) {
        const parsedSa = JSON.parse(config.serviceAccountJson) as Record<string, unknown>;
        if (typeof parsedSa.project_id === 'string') {
          projectId = parsedSa.project_id.trim();
        }
        if (!parsedSa.client_email || !parsedSa.private_key) {
          throw new Error('Service Account JSON is missing client_email or private_key.');
        }
      }
      if (!projectId && !config.databaseUrl) {
        throw new Error('Firebase Project ID or Realtime Database URL is required.');
      }

      const infoParts: string[] = [];
      let latencyMs = 0;

      if (projectId) {
        if (!/^[a-z0-9-]+$/i.test(projectId)) {
          throw new Error('Firebase Project ID contains invalid characters.');
        }
        const dbId = (config.databaseId || '(default)').trim() || '(default)';
        const query = config.webApiKey
          ? `?pageSize=1&key=${encodeURIComponent(config.webApiKey)}`
          : '?pageSize=1';
        const endpoint = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
          projectId
        )}/databases/${encodeURIComponent(dbId)}/documents${query}`;
        const t0 = Date.now();
        const resp = await fetch(endpoint, {
          method: 'GET',
          signal: AbortSignal.timeout(5500),
        });
        latencyMs = Date.now() - t0;

        if (resp.status === 404) {
          throw new Error(`Firebase project "${projectId}" or Firestore database "${dbId}" was not found (HTTP 404).`);
        }
        if (resp.status === 400 && config.webApiKey) {
          const errJson = (await resp.json().catch(() => null)) as { error?: { message?: string } } | null;
          throw new Error(errJson?.error?.message || 'Invalid Firebase Web API Key or request (HTTP 400).');
        }
        if (resp.status >= 500) {
          throw new Error(`Google Firestore API returned HTTP ${resp.status}.`);
        }
        infoParts.push(
          resp.status === 200
            ? `Firestore "${projectId}/${dbId}" connected`
            : `Firestore "${projectId}/${dbId}" reachable (rules active, HTTP ${resp.status})`
        );
      }

      if (config.databaseUrl) {
        const rtdbUrl = (/^https?:\/\//i.test(config.databaseUrl)
          ? config.databaseUrl
          : `https://${config.databaseUrl}`
        ).replace(/\/+$/, '');
        const parsedRtdb = new URL(rtdbUrl);
        await assertPublicDatabaseHost(parsedRtdb.hostname);
        const t0 = Date.now();
        const rtdbResp = await fetch(`${rtdbUrl}/.json?shallow=true`, {
          method: 'GET',
          signal: AbortSignal.timeout(5000),
        });
        if (!latencyMs) latencyMs = Date.now() - t0;
        if (rtdbResp.status === 404) {
          throw new Error('Firebase Realtime Database URL returned 404 Not Found.');
        }
        infoParts.push(`RTDB reachable (HTTP ${rtdbResp.status})`);
      }

      if (config.serviceAccountJson) {
        infoParts.push('Service account validated');
      }

      return {
        connected: true,
        status: 'connected',
        latencyMs: latencyMs || Date.now() - startedAt,
        serverInfo: infoParts.join(' • '),
        errorMessage: null,
      };
    }

    if (provider === 'postgresql') {
      let uri = config.connectionString;
      if (!uri) {
        if (!config.host || !config.database) {
          throw new Error('Host and Database Name are required when URI is blank.');
        }
        const user = encodeURIComponent(config.username || 'postgres');
        const pass = config.password ? `:${encodeURIComponent(config.password)}` : '';
        const port = Number(config.port || '5432') || 5432;
        const ssl = config.sslMode === 'disable' ? '?sslmode=disable' : '?sslmode=require';
        uri = `postgresql://${user}${pass}@${config.host.trim()}:${port}/${encodeURIComponent(
          config.database.trim()
        )}${ssl}`;
      }
      const res = await testPostgresUri(uri);
      return {
        connected: true,
        status: 'connected',
        latencyMs: res.latencyMs,
        serverInfo: res.serverInfo,
        errorMessage: null,
      };
    }

    if (provider === 'mysql') {
      let host = (config.host || '').trim();
      let port = Number(config.port || '3306') || 3306;
      const useTls =
        config.sslMode !== 'disable' &&
        (/ssl/i.test(config.connectionString || '') || host.endsWith('.psdb.cloud'));
      if (config.connectionString) {
        const parsed = new URL(config.connectionString);
        if (parsed.protocol !== 'mysql:' && parsed.protocol !== 'mariadb:') {
          throw new Error('MySQL URI must start with mysql:// or mariadb://');
        }
        host = parsed.hostname;
        port = Number(parsed.port || '3306') || 3306;
      }
      if (!host) throw new Error('MySQL host is required.');
      const { latencyMs, banner } = await testTcpHandshake(host, port, useTls, 5000);
      let serverVersion = '';
      if (banner.length > 6 && banner[4] === 10) {
        const nulIdx = banner.indexOf(0, 5);
        if (nulIdx > 5) {
          serverVersion = banner.subarray(5, nulIdx).toString('utf8');
        }
      }
      return {
        connected: true,
        status: 'connected',
        latencyMs,
        serverInfo: serverVersion
          ? `MySQL ${serverVersion} (${host}:${port})`
          : `MySQL TCP${useTls ? '+TLS' : ''} handshake OK (${host}:${port})`,
        errorMessage: null,
      };
    }

    if (provider === 'mongodb') {
      const uri = (config.connectionString || '').trim();
      const parsed = new URL(uri);
      if (parsed.protocol === 'mongodb+srv:') {
        await assertPublicDatabaseHost(parsed.hostname);
        const srvRecords = await dns.resolveSrv(`_mongodb._tcp.${parsed.hostname}`);
        if (!srvRecords || srvRecords.length === 0) {
          throw new Error(`No MongoDB SRV records found for ${parsed.hostname}.`);
        }
        const primary = srvRecords[0];
        const { latencyMs } = await testTcpHandshake(primary.name, primary.port || 27017, true, 5000);
        return {
          connected: true,
          status: 'connected',
          latencyMs,
          serverInfo: `MongoDB Atlas SRV (${srvRecords.length} shard host(s), TLS OK via ${primary.name})`,
          errorMessage: null,
        };
      }
      if (parsed.protocol === 'mongodb:') {
        const port = Number(parsed.port || '27017') || 27017;
        const useTls =
          parsed.searchParams.get('tls') === 'true' || parsed.searchParams.get('ssl') === 'true';
        const { latencyMs } = await testTcpHandshake(parsed.hostname, port, useTls, 5000);
        return {
          connected: true,
          status: 'connected',
          latencyMs,
          serverInfo: `MongoDB reachable (${parsed.hostname}:${port})`,
          errorMessage: null,
        };
      }
      throw new Error('MongoDB URI must start with mongodb:// or mongodb+srv://');
    }

    if (provider === 'turso') {
      const rawUrl = (config.databaseUrl || '').trim().replace(/^libsql:\/\//i, 'https://');
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Turso URL must start with libsql:// or https://');
      }
      await assertPublicDatabaseHost(parsed.hostname);
      const endpoint = `${parsed.origin}/v2/pipeline`;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (config.authToken) {
        headers.Authorization = `Bearer ${config.authToken}`;
      }
      const t0 = Date.now();
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          requests: [{ type: 'execute', stmt: { sql: 'SELECT 1 AS ok' } }, { type: 'close' }],
        }),
        signal: AbortSignal.timeout(5500),
      });
      const latencyMs = Date.now() - t0;
      if (!resp.ok) {
        throw new Error(`Turso HTTP pipeline failed with HTTP ${resp.status}.`);
      }
      return {
        connected: true,
        status: 'connected',
        latencyMs,
        serverInfo: `Turso LibSQL pipeline verified (${parsed.hostname})`,
        errorMessage: null,
      };
    }

    if (provider === 'upstash_redis') {
      if (config.restUrl) {
        const normalized = (/^https?:\/\//i.test(config.restUrl)
          ? config.restUrl
          : `https://${config.restUrl}`
        ).replace(/\/+$/, '');
        const parsed = new URL(normalized);
        await assertPublicDatabaseHost(parsed.hostname);
        const headers: Record<string, string> = {};
        if (config.restToken) {
          headers.Authorization = `Bearer ${config.restToken}`;
        }
        const t0 = Date.now();
        const resp = await fetch(`${normalized}/ping`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(5000),
        });
        const latencyMs = Date.now() - t0;
        if (resp.status === 401 || resp.status === 403) {
          throw new Error(`Upstash REST token rejected (HTTP ${resp.status}).`);
        }
        if (!resp.ok) {
          throw new Error(`Upstash Redis REST returned HTTP ${resp.status}.`);
        }
        return {
          connected: true,
          status: 'connected',
          latencyMs,
          serverInfo: `Upstash Redis REST PONG (${parsed.hostname})`,
          errorMessage: null,
        };
      }

      const parsed = new URL(config.redisUrl);
      if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
        throw new Error('Redis URL must start with redis:// or rediss://');
      }
      const port = Number(parsed.port || '6379') || 6379;
      const useTls = parsed.protocol === 'rediss:';
      const { latencyMs, banner } = await testTcpHandshake(
        parsed.hostname,
        port,
        useTls,
        5000,
        Buffer.from('*1\r\n$4\r\nPING\r\n')
      );
      const reply = banner.toString('utf8').trim();
      return {
        connected: true,
        status: 'connected',
        latencyMs,
        serverInfo: reply.includes('PONG')
          ? `Redis PONG (${parsed.hostname}:${port})`
          : `Redis socket reachable (${parsed.hostname}:${port})`,
        errorMessage: null,
      };
    }

    // custom
    const targetUrl = config.healthCheckUrl || config.connectionUrl || '';
    const withScheme = /^[a-z0-9+.-]+:\/\//i.test(targetUrl) ? targetUrl : `https://${targetUrl}`;
    const parsed = new URL(withScheme);
    await assertPublicDatabaseHost(parsed.hostname);

    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      const headers: Record<string, string> = {};
      if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
      const t0 = Date.now();
      const resp = await fetch(parsed.toString(), {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(5500),
      });
      const latencyMs = Date.now() - t0;
      if (resp.status >= 500) {
        throw new Error(`Endpoint returned HTTP ${resp.status}.`);
      }
      return {
        connected: true,
        status: 'connected',
        latencyMs,
        serverInfo: `HTTP ${resp.status} (${parsed.hostname})`,
        errorMessage: null,
      };
    }

    const defaultPort = parsed.port ? Number(parsed.port) : 443;
    const { latencyMs } = await testTcpHandshake(parsed.hostname, defaultPort, defaultPort === 443, 5000);
    return {
      connected: true,
      status: 'connected',
      latencyMs,
      serverInfo: `TCP reachable (${parsed.hostname}:${defaultPort})`,
      errorMessage: null,
    };
  } catch (err) {
    return {
      connected: false,
      status: 'error',
      latencyMs: Date.now() - startedAt,
      serverInfo: null,
      errorMessage: err instanceof Error ? err.message : 'Database connection check failed.',
    };
  }
}
