import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Секрет подписи сессий. Если JWT_SECRET не задан, генерируется случайный и сохраняется
 * в файл рядом с вложениями (права 0600), чтобы не работать на общеизвестном значении.
 */
function resolveSecret(env, uploadDir) {
  if (env.JWT_SECRET) return { secret: env.JWT_SECRET, file: '' };
  const file = env.SECRET_FILE || path.join(uploadDir, '.taskflow-secret');
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved.length >= 32) return { secret: saved, file };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const secret = crypto.randomBytes(48).toString('base64url');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, `${secret}\n`, { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') return resolveSecret(env, uploadDir);
    throw error;
  }
  return { secret, file, created: true };
}

/**
 * Все настройки читаются из переменных окружения (см. .env.example).
 * Можно передать overrides — это используется в тестах.
 */
export function loadConfig(overrides = {}) {
  const env = { ...process.env, ...overrides };
  const isProd = env.NODE_ENV === 'production';
  const groq = !env.LLM_BASE_URL && !!env.GROQ_API_KEY;
  const databaseUrl = env.DATABASE_URL || '';
  const uploadDir = env.UPLOAD_DIR || path.resolve('data/uploads');
  const session = resolveSecret(env, uploadDir);
  return {
    isProd,
    port: Number(env.PORT || 3000),
    // Адрес, на котором слушает сервер. За обратным прокси на той же машине — 127.0.0.1.
    host: env.HOST || '',
    jwtSecret: session.secret,
    jwtSecretFile: session.file,
    jwtSecretCreated: !!session.created,
    jwtTtlHours: Number(env.JWT_TTL_HOURS || 12),
    databaseUrl,
    databaseClient: !databaseUrl ? 'better-sqlite3' : /^mssql:\/\//i.test(databaseUrl) ? 'mssql' : 'pg',
    sqliteFile: env.SQLITE_FILE || path.resolve('data/taskflow.sqlite'),
    uploadDir,
    databaseStateFile: env.DATABASE_STATE_FILE || path.join(uploadDir, '.taskflow-database.json'),
    sqliteManagedDir: env.SQLITE_MANAGED_DIR || path.join(uploadDir, '.databases'),
    maxUploadMb: Number(env.MAX_UPLOAD_MB || 25),
    webDist: env.WEB_DIST || path.resolve('../web/dist'),
    adminEmail: env.ADMIN_EMAIL || 'admin@local',
    adminPassword: env.ADMIN_PASSWORD || '',
    // Забытый таймер автоматически закрывается через столько часов.
    maxTimerHours: Number(env.MAX_TIMER_HOURS || 12),
    sweepIntervalMs: Number(env.SWEEP_INTERVAL_MS || 10 * 60 * 1000),
    // ИИ: любой OpenAI-совместимый endpoint (Ollama: http://localhost:11434/v1)
    llm: {
      baseUrl: (env.LLM_BASE_URL || (groq ? 'https://api.groq.com/openai/v1' : '')).replace(/\/$/, ''),
      model: env.LLM_MODEL || (groq ? (env.GROQ_MODEL || 'openai/gpt-oss-120b') : ''),
      apiKey: groq ? env.GROQ_API_KEY : env.LLM_API_KEY || '',
      provider: groq ? 'groq' : '',
      timeoutMs: Number(env.LLM_TIMEOUT_MS || 90000),
    },
    aiAutoReview: env.AI_AUTO_REVIEW === 'true' || (groq && env.AI_AUTO_REVIEW !== 'false'),
    quiet: env.QUIET === '1',
    // Ключ шифрования секретов в БД (пароль служебной учётки AD). По умолчанию выводится из JWT_SECRET.
    settingsKey: env.SETTINGS_KEY || '',
    // Аварийный выключатель: true — вход только по локальным учётным записям, настройки AD игнорируются.
    authForceLocal: env.AUTH_FORCE_LOCAL === 'true',
    adPaged: env.AD_PAGED !== 'false', // постраничная выдача LDAP (для не-AD серверов без поддержки можно выключить)
    adCheckIntervalMs: Number(env.AD_CHECK_INTERVAL_MS || 10 * 60 * 1000),
  };
}
