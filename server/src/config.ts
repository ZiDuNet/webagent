import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";

export const rootDir = fileURLToPath(new URL("../../", import.meta.url));
export const envFlag = (name: string, fallback = false) => process.env[name] === undefined ? fallback : /^(1|true|yes)$/i.test(process.env[name]!);

// 生产环境（镜像内 NODE_ENV=production）使用随镜像打包的 runtime.config.json
// 覆盖 K8s 注入的历史 env；本地开发仍走 .env / 环境变量，互不影响。
function applyRuntimeConfig() {
  if (process.env.NODE_ENV !== "production") return;
  const file = path.join(rootDir, "server", "runtime.config.json");
  if (!fs.existsSync(file)) return;
  let parsed: unknown;
  try { parsed = JSON.parse(fs.readFileSync(file, "utf8")); } catch { console.warn("[config] runtime.config.json 解析失败，已忽略"); return; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === "string") process.env[key] = value;
    else if (typeof value === "number" || typeof value === "boolean") process.env[key] = String(value);
  }
}
applyRuntimeConfig();

export const config = {
  host: process.env.WEBAGENT_BIND_HOST || "127.0.0.1",
  port: Number(process.env.WEBAGENT_PORT || process.env.WEBAGENT_BUSINESS_PORT || 8000),
  dataDir: path.resolve(rootDir, process.env.WEBAGENT_DATA_DIR || process.env.WEBAGENT_PI_DATA_DIR || "data"),
  legacyDir: path.resolve(rootDir, process.env.WEBAGENT_LEGACY_DIR || "legacy"),
  secret: process.env.WEBAGENT_SECRET_KEY || process.env.WEBAGENT_INTERNAL_SECRET || "webagent-demo-internal-secret-change-me",
  adminPassword: process.env.WEBAGENT_CONTROL_PASSWORD || "admin123",
  resetAdminPassword: envFlag("WEBAGENT_RESET_CONTROL_PASSWORD"),
  cookieSecure: envFlag("WEBAGENT_COOKIE_SECURE"),
  sessionHours: Number(process.env.WEBAGENT_SESSION_HOURS || 24),
  localTools: (process.env.WEBAGENT_LOCAL_TOOLS || "off").trim().toLowerCase() === "admin" ? "admin" as const : "off" as const,
};
