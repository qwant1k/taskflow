import path from 'node:path';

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
  if (isProd && !env.JWT_SECRET) {
    throw new Error('В production необходимо задать JWT_SECRET');
  }
  return {
    isProd,
    port: Number(env.PORT || 3000),
    jwtSecret: env.JWT_SECRET || 'dev-only-secret-change-me',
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
