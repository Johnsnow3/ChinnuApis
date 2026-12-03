import fs from "fs";
import path from "path";
import { createApp } from "./app";

function resolveVersion(rootDir: string): string {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(rootDir, "package.json"), "utf8"),
    );
    return typeof pkg.version === "string" ? pkg.version : "1.0.0";
  } catch {
    return "1.0.0";
  }
}

function startServer() {
  const rootDir = process.cwd();
  const version = resolveVersion(rootDir);
  const { app, config, logger, kvStore, registry, executor } = createApp({
    rootDir,
    version,
  });

  const server = app.listen(config.port, "0.0.0.0", () => {
    const counts = registry.counts();
    logger.info("ChinnuApis started", {
      name: "ChinnuApis",
      tagline: "Powering Your Cinema. Your Universe.",
      version,
      host: "0.0.0.0",
      port: config.port,
      environment: config.nodeEnv,
      kvBackend: kvStore.backend,
      kvPersistent: kvStore.persistent,
      authEnabled: config.apiAuthEnabled,
      providers: counts,
      docsUrl: "/docs",
      healthUrl: "/health",
    });

    if (process.env.NETMIRROR_WARMUP !== "false") {
      executor.netMirrorCoordinator.warmUp();
    }
  });

  server.requestTimeout = Math.max(config.requestTimeoutMs + 5000, 70000);
  server.headersTimeout = 15000;
  server.keepAliveTimeout = 5000;

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("Received shutdown signal; closing ChinnuApis gracefully", {
      signal,
    });
    executor.netMirrorCoordinator.stop();

    const forceTimer = setTimeout(() => {
      logger.warn("Graceful shutdown timed out; forcing exit");
      process.exit(1);
    }, 10000);
    forceTimer.unref();

    server.close((err) => {
      clearTimeout(forceTimer);
      if (err) {
        logger.error("Error while closing HTTP server", { error: err.message });
        process.exit(1);
      }
      logger.info("ChinnuApis HTTP server closed cleanly");
      process.exit(0);
    });
    server.closeIdleConnections?.();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

if (require.main === module) {
  startServer();
}

export { startServer };
