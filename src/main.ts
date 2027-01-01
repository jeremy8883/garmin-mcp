import { loadConfig } from './config.ts';
import { applyHaOptions } from './haOptions.ts';
import { log, setLogLevel } from './log.ts';
import { buildRuntime } from './runtime.ts';

function main() {
  let config;
  try {
    applyHaOptions();
    config = loadConfig();
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
  setLogLevel(config.LOG_LEVEL);

  const rt = buildRuntime(config);
  log.info({ mcpUrl: new URL('/mcp', config.PUBLIC_URL).href }, 'OAuth enabled; connect agents to this URL');
  const server = rt.app.listen(config.PORT, config.HOST, () => {
    log.info({ host: config.HOST, port: config.PORT }, 'listening');
  });

  const shutdown = (signal: string) => {
    log.info({ signal }, 'shutting down');
    server.close();
    rt.close();
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main();
