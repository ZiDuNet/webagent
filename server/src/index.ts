import fs from "node:fs";
import path from "node:path";
import { createWebAgent } from "./app.js";
import { config } from "./config.js";

const crashLogFile = () => path.join(config.dataDir, "logs", "crash.log");
const crashLog = (message: string) => {
  try {
    fs.mkdirSync(path.dirname(crashLogFile()), { recursive: true });
    fs.appendFileSync(crashLogFile(), `${new Date().toISOString()} ${message}\n`);
  } catch { /* 崩溃落盘失败时不要掩盖原始错误 */ }
};
process.on("uncaughtException", (error) => {
  crashLog(`uncaughtException: ${error?.stack || error}`);
  console.error("[webagent] uncaught exception:", error);
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  const detail = reason instanceof Error ? reason.stack || reason.message : String(reason);
  crashLog(`unhandledRejection: ${detail}`);
  console.error("[webagent] unhandled rejection:", reason);
});

const { app } = process.env.WEBAGENT_PC4D_ENABLED === "1"
  ? await (await import("./integrations/pc4d/index.js")).createPc4dAgent()
  : await createWebAgent();
for (const event of ["SIGINT", "SIGTERM"] as const) process.once(event, async () => { await app.close(); process.exit(0); });
await app.listen({ host: config.host, port: config.port });
console.log(`WebAgent PI · 管理端 http://${config.host}:${config.port}/admin/ · Chat http://${config.host}:${config.port}/chat/`);
