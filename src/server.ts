import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";

const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

async function main(): Promise<void> {
  const config = loadConfig();
  const app = await buildApp(config);

  const sweep = setInterval(() => {
    const removed = app.repo.sweepIdleInboxes(config.inboxIdleTtlSeconds);
    if (removed > 0) app.log.info({ removed }, "swept idle inboxes");
  }, SWEEP_INTERVAL_MS);
  sweep.unref();

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "shutting down");
    clearInterval(sweep);
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ host: config.host, port: config.port });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
