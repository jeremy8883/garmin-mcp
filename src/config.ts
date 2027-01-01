import { z } from 'zod';

const int = (def: number, min = 0) => z.coerce.number().int().min(min).default(def);

const schema = z.object({
  /** Externally visible origin, e.g. https://garmin.example.com. Used for OAuth discovery. */
  PUBLIC_URL: z
    .string()
    .url('PUBLIC_URL must be a URL like https://garmin.example.com')
    .transform((v) => new URL(v))
    .refine((u) => u.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(u.hostname), 'PUBLIC_URL must use https')
    .refine((u) => u.pathname === '/' && !u.search && !u.hash, 'PUBLIC_URL must be just the origin, e.g. https://garmin.example.com'),
  /** Password typed on the OAuth sign-in page when connecting an agent. */
  OAUTH_PASSWORD: z.string().min(12, 'OAUTH_PASSWORD must be at least 12 characters'),
  /** Personal API key from https://connect.garmin.com/app/settings/personalApiToken */
  GARMIN_API_KEY: z.string().trim().min(1, 'GARMIN_API_KEY must not be empty'),
  /** Accounts registered on connect.garmin.cn use https://personal.connectapi.garmin.cn */
  GARMIN_BASE_URL: z.string().url().default('https://personal.connectapi.garmin.com'),

  HOST: z.string().default('0.0.0.0'),
  PORT: int(8080, 1),
  DATA_DIR: z.string().default('/data'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  RATE_LIMIT_PER_MINUTE: int(60, 1),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (parsed.success) return parsed.data;
  // Only report which variables are wrong and why, never their values.
  const problems = parsed.error.issues
    .map((i) => {
      const name = i.path.join('.');
      const missing = env[name] === undefined || env[name] === '';
      return missing
        ? `  ${name} is required. Set it in .env, or as ${name.toLowerCase()} in the Home Assistant add-on's Configuration tab.`
        : `  ${name}: ${i.message}`;
    })
    .join('\n');
  throw new Error(`Invalid configuration:\n${problems}`);
}
