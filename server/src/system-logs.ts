import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { config } from "./config.js";

const MAX_ENTRIES = 1500;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const RECENT_LINES = 1000;

export interface LogEntry {
  t: number;
  source: string;
  level: "debug" | "info" | "warn" | "error";
  message: string;
}

function safeString(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack || value.message;
  try { return JSON.stringify(value); } catch { return String(value); }
}

function parseProcStat(): { idle: number; total: number } | null {
  try {
    const line = fs.readFileSync("/proc/stat", "utf8").split("\n").find((item) => item.startsWith("cpu "));
    if (!line) return null;
    const parts = line.trim().split(/\s+/).slice(1).map(Number);
    const idle = (parts[3] || 0) + (parts[4] || 0);
    const total = parts.reduce((sum, value) => sum + value, 0);
    return { idle, total };
  } catch { return null; }
}

function parseProcNetDev(): { rx: number; tx: number; interfaces: number } | null {
  try {
    const lines = fs.readFileSync("/proc/net/dev", "utf8").split("\n").slice(2);
    let rx = 0; let tx = 0; let interfaces = 0;
    for (const line of lines) {
      const index = line.indexOf(":");
      if (index < 0) continue;
      const name = line.slice(0, index).trim();
      if (!name || name === "lo") continue;
      const fields = line.slice(index + 1).trim().split(/\s+/).map(Number);
      if (fields.length < 9) continue;
      rx += fields[0] || 0;
      tx += fields[8] || 0;
      interfaces += 1;
    }
    return { rx, tx, interfaces };
  } catch { return null; }
}

function readText(path: string) {
  try { return fs.readFileSync(path, "utf8").trim(); } catch { return null; }
}

function readFirst(paths: string[]) {
  for (const path of paths) {
    const value = readText(path);
    if (value !== null) return value;
  }
  return null;
}

function cgroupV2Cpu(): { usage_usec: number; quota_usec: number | null; period_usec: number } | null {
  const cpuStat = readText("/sys/fs/cgroup/cpu.stat");
  const usageLine = cpuStat?.split("\n").find((line) => line.startsWith("usage_usec "));
  if (!usageLine) return null;
  const usageUsec = Number(usageLine.slice("usage_usec ".length).trim());
  if (!Number.isFinite(usageUsec)) return null;
  const cpuMax = readText("/sys/fs/cgroup/cpu.max");
  let quotaUsec: number | null = null;
  let periodUsec = 100000;
  if (cpuMax) {
    const parts = cpuMax.trim().split(/\s+/);
    if (parts[0] && parts[0] !== "max") {
      const quota = Number(parts[0]);
      if (Number.isFinite(quota) && quota > 0) quotaUsec = quota;
    }
    const period = Number(parts[1] || 100000);
    if (Number.isFinite(period) && period > 0) periodUsec = period;
  }
  return { usage_usec: usageUsec, quota_usec: quotaUsec, period_usec: periodUsec };
}

function cgroupV1Cpu(): { usage_usec: number; quota_usec: number | null; period_usec: number } | null {
  const usageNs = readFirst([
    "/sys/fs/cgroup/cpuacct/cpuacct.usage",
    "/sys/fs/cgroup/cpu,cpuacct/cpuacct.usage",
    "/sys/fs/cgroup/cpu/cpuacct.usage",
  ]);
  if (usageNs === null) return null;
  const usageUsec = Number(usageNs) / 1000;
  if (!Number.isFinite(usageUsec)) return null;
  const quotaText = readFirst([
    "/sys/fs/cgroup/cpu/cpu.cfs_quota_us",
    "/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_quota_us",
  ]);
  const periodText = readFirst([
    "/sys/fs/cgroup/cpu/cpu.cfs_period_us",
    "/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_period_us",
  ]);
  const quota = Number(quotaText ?? "");
  const period = Number(periodText ?? "");
  return {
    usage_usec: usageUsec,
    quota_usec: Number.isFinite(quota) && quota > 0 ? quota : null,
    period_usec: Number.isFinite(period) && period > 0 ? period : 100000,
  };
}

function cgroupMemory(): { current: number; limit: number | null } | null {
  const v2Current = readText("/sys/fs/cgroup/memory.current");
  if (v2Current !== null) {
    const current = Number(v2Current);
    if (!Number.isFinite(current)) return null;
    const maxText = readText("/sys/fs/cgroup/memory.max");
    const limit = maxText === "max" || maxText === null ? null : Number(maxText);
    return { current, limit: limit !== null && Number.isFinite(limit) && limit > 0 ? limit : null };
  }
  const v1Usage = readFirst(["/sys/fs/cgroup/memory/memory.usage_in_bytes"]);
  if (v1Usage === null) return null;
  const current = Number(v1Usage);
  if (!Number.isFinite(current)) return null;
  const v1Limit = readFirst(["/sys/fs/cgroup/memory/memory.limit_in_bytes"]);
  const limit = Number(v1Limit ?? "");
  return { current, limit: Number.isFinite(limit) && limit > 0 ? limit : null };
}

function round(value: number, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function diskUsage(mount: string) {
  try {
    const stat = fs.statfsSync(mount);
    const total = stat.blocks * stat.bsize;
    const free = stat.bavail * stat.bsize;
    const used = Math.max(0, total - free);
    return { mount, total, used, free, percent: total > 0 ? round((used / total) * 100) : 0 };
  } catch { return null; }
}

function readFileLines(file: string) {
  try { return fs.readFileSync(file, "utf8").split(/\r?\n/).filter((line) => line.trim()); } catch { return []; }
}

function parseEntry(line: string): LogEntry {
  try {
    const value = JSON.parse(line) as LogEntry;
    if (value && typeof value.t === "number" && typeof value.message === "string") return value;
  } catch {}
  return { t: Date.now(), source: "runtime", level: "info", message: line };
}

function pinoMessage(value: any) {
  const message = String(value.msg || "");
  const error = value.err || value.error;
  if (error && typeof error === "object") return `${message}${message ? " :: " : ""}${error.stack || error.message || JSON.stringify(error)}`;
  if (value.message) return `${message}${message ? ": " : ""}${String(value.message)}`;
  return message || JSON.stringify(value);
}

function pinoClassify(value: any): { source: string; level: LogEntry["level"] } {
  const level = Number(value.level);
  if (level >= 50) return { source: "error", level: "error" };
  if (level >= 40) return { source: "error", level: "warn" };
  if (level >= 30) return { source: "runtime", level: "info" };
  return { source: "runtime", level: "debug" };
}

class LogFile {
  private stream: fs.WriteStream;
  private bytes: number;
  constructor(private dir: string, private filename = "runtime.log") {
    fs.mkdirSync(dir, { recursive: true });
    this.bytes = fs.existsSync(this.path()) ? fs.statSync(this.path()).size : 0;
    this.stream = fs.createWriteStream(this.path(), { flags: "a" });
  }
  private path() { return path.join(this.dir, this.filename); }
  private previousPath() { return path.join(this.dir, `${this.filename}.1`); }
  write(line: string) {
    const data = `${line}\n`;
    const size = Buffer.byteLength(data);
    if (this.bytes + size > MAX_FILE_BYTES && this.bytes > 0) {
      this.stream.end();
      try { fs.renameSync(this.path(), this.previousPath()); }
      catch { try { fs.rmSync(this.previousPath(), { force: true }); fs.renameSync(this.path(), this.previousPath()); } catch {} }
      this.bytes = 0;
      this.stream = fs.createWriteStream(this.path(), { flags: "a" });
    }
    this.stream.write(data);
    this.bytes += size;
  }
  recent(limit = RECENT_LINES) {
    const previous = readFileLines(this.previousPath()).map(parseEntry);
    const current = readFileLines(this.path()).map(parseEntry);
    return [...previous, ...current].slice(-limit);
  }
}

function requestSource(url: string) {
  if (url.startsWith("/api/control")) return "admin";
  if (url.startsWith("/api/agent") || url.startsWith("/api/chat") || url.startsWith("/api/voice") || url.startsWith("/api/integrations")) return "chat";
  if (url === "/health" || url.startsWith("/api/health")) return "system";
  return "runtime";
}

export class SystemLogs extends EventEmitter {
  private entries: LogEntry[] = [];
  private file: LogFile;
  private suppressStdio = false;
  private previousCpu: { idle: number; total: number } | null = null;
  private previousCgroupCpu: { usageUsec: number; at: number } | null = null;
  private previousProcessCpu = process.cpuUsage();
  private previousProcessCpuAt = Date.now();
  private previousNet: { rx: number; tx: number; at: number } | null = null;

  constructor() {
    super();
    this.file = new LogFile(path.join(config.dataDir, "logs"));
    this.entries = this.file.recent(RECENT_LINES).slice(-MAX_ENTRIES);
    if (this.entries.length) this.record("system", "info", `已回放最近 ${this.entries.length} 条磁盘日志`);
  }

  record(source: string, level: LogEntry["level"], message: string) {
    const entry: LogEntry = { t: Date.now(), source, level, message };
    this.entries.push(entry);
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
    this.file.write(JSON.stringify(entry));
    this.emit("entry", entry);
  }

  captureStream() {
    return new Writable({
      write: (chunk: Buffer | string, _encoding: string, callback: (error?: Error | null) => void) => {
        const text = chunk.toString();
        this.suppressStdio = true;
        try { process.stdout.write(text); } finally { this.suppressStdio = false; }
        for (const line of text.split(/\r?\n/)) {
          const value = line.trim();
          if (!value) continue;
          this.captureRawLine(value);
        }
        callback();
      },
    });
  }

  captureStdio() {
    const stdoutWrite = process.stdout.write.bind(process.stdout);
    const stderrWrite = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: any, encoding?: any, callback?: any) => {
      const result = stdoutWrite(chunk, encoding, callback);
      if (!this.suppressStdio) this.captureText(chunk);
      return result;
    }) as any;
    process.stderr.write = ((chunk: any, encoding?: any, callback?: any) => {
      const result = stderrWrite(chunk, encoding, callback);
      if (!this.suppressStdio) this.captureText(chunk);
      return result;
    }) as any;
  }

  private captureText(chunk: unknown) {
    const text = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) || chunk instanceof Uint8Array ? Buffer.from(chunk).toString() : String(chunk);
    for (const line of text.split(/\r?\n/)) {
      if (line.trim()) this.captureRawLine(line.trim());
    }
  }

  private captureRawLine(value: string) {
    let parsed: any;
    try { parsed = JSON.parse(value); } catch { parsed = null; }
    if (parsed && typeof parsed.level === "number") {
      const classified = pinoClassify(parsed);
      this.record(classified.source, classified.level, pinoMessage(parsed));
    } else {
      const level: LogEntry["level"] = /\b(error|fatal|unhandled|exception|failed)\b/i.test(value) ? "error" : "info";
      this.record("runtime", level, value);
    }
  }

  captureConsole() {
    const methods = ["log", "info", "warn", "error"] as const;
    for (const method of methods) {
      const original = console[method].bind(console);
      console[method] = (...args: unknown[]) => {
        this.suppressStdio = true;
        try { original(...args); } finally { this.suppressStdio = false; }
        const message = args.map(safeString).join(" ");
        if (method === "error") this.record("error", "error", message);
        else if (method === "warn") this.record("runtime", "warn", message);
        else this.record(/^WebAgent PI\b/.test(message) ? "system" : "runtime", "info", message);
      };
    }
  }

  request(method: string, url: string, statusCode: number, elapsedMs: number) {
    const source = statusCode >= 500 ? "error" : requestSource(url);
    const level: LogEntry["level"] = statusCode >= 500 ? "error" : statusCode >= 400 ? "warn" : "info";
    this.record(source, level, `${method} ${url} -> ${statusCode} · ${Math.round(elapsedMs)}ms`);
  }

  snapshot() {
    return [...this.entries];
  }

  stats() {
    const hostTotalMemory = os.totalmem();
    const hostFreeMemory = os.freemem();
    const processMemory = process.memoryUsage();

    let cpuPercent = 0;
    let cpuScope: "container" | "host" = "host";
    const cgroupCpu = cgroupV2Cpu() || cgroupV1Cpu();
    if (cgroupCpu) {
      cpuScope = "container";
      const at = Date.now();
      if (this.previousCgroupCpu) {
        const usageDeltaUsec = Math.max(0, cgroupCpu.usage_usec - this.previousCgroupCpu.usageUsec);
        const wallDeltaUsec = Math.max(0, (at - this.previousCgroupCpu.at) * 1000);
        if (wallDeltaUsec > 0) {
          const allocatedCores = cgroupCpu.quota_usec ? cgroupCpu.quota_usec / cgroupCpu.period_usec : os.cpus().length;
          if (allocatedCores > 0) cpuPercent = round(Math.min(100, (usageDeltaUsec / wallDeltaUsec / allocatedCores) * 100));
        }
      }
      this.previousCgroupCpu = { usageUsec: cgroupCpu.usage_usec, at };
    } else {
      const cpu = parseProcStat();
      if (cpu && this.previousCpu) {
        const idleDelta = cpu.idle - this.previousCpu.idle;
        const totalDelta = cpu.total - this.previousCpu.total;
        if (totalDelta > 0) cpuPercent = round(((totalDelta - idleDelta) / totalDelta) * 100);
      }
      if (cpu) this.previousCpu = cpu;
    }

    let totalMemory = hostTotalMemory;
    let usedMemory = hostTotalMemory - hostFreeMemory;
    let freeMemory = hostFreeMemory;
    let memoryScope: "container" | "host" = "host";
    const cgroupMem = cgroupMemory();
    if (cgroupMem) {
      memoryScope = "container";
      const normalizedLimit = cgroupMem.limit !== null && cgroupMem.limit < hostTotalMemory * 2 ? Math.min(cgroupMem.limit, hostTotalMemory) : hostTotalMemory;
      usedMemory = Math.min(cgroupMem.current, normalizedLimit);
      totalMemory = normalizedLimit;
      freeMemory = Math.max(0, totalMemory - usedMemory);
    }

    const processCpu = process.cpuUsage(this.previousProcessCpu);
    const processCpuElapsed = Date.now() - this.previousProcessCpuAt;
    const processCpuPercent = processCpuElapsed > 0 ? round((((processCpu.user + processCpu.system) / 1000) / processCpuElapsed) * 100) : 0;
    this.previousProcessCpu = process.cpuUsage();
    this.previousProcessCpuAt = Date.now();

    let rxSec = 0; let txSec = 0; let rxTotal = 0; let txTotal = 0; let interfaces = 0;
    const net = parseProcNetDev();
    if (net) {
      rxTotal = net.rx; txTotal = net.tx; interfaces = net.interfaces;
      const at = Date.now();
      if (this.previousNet) {
        const elapsed = (at - this.previousNet.at) / 1000;
        if (elapsed > 0) {
          rxSec = round(Math.max(0, (net.rx - this.previousNet.rx) / elapsed));
          txSec = round(Math.max(0, (net.tx - this.previousNet.tx) / elapsed));
        }
      }
      this.previousNet = { rx: net.rx, tx: net.tx, at };
    }

    const dataVolume = diskUsage(config.dataDir);
    const rootVolume = diskUsage("/");
    const sameVolume = dataVolume && rootVolume && dataVolume.total === rootVolume.total && dataVolume.free === rootVolume.free;
    const volumes = [dataVolume, ...(sameVolume || !rootVolume ? [] : [rootVolume])].filter(Boolean);

    return {
      at: Date.now(),
      node: process.versions.node,
      cpu: {
        percent: cpuPercent,
        cores: os.cpus().length,
        load1: round(os.loadavg()[0], 2),
        load5: round(os.loadavg()[1], 2),
        load15: round(os.loadavg()[2], 2),
      },
      process_cpu_percent: processCpuPercent,
      memory: {
        total: totalMemory,
        used: usedMemory,
        free: freeMemory,
        percent: totalMemory > 0 ? round((usedMemory / totalMemory) * 100) : 0,
        rss: processMemory.rss,
        heap_used: processMemory.heapUsed,
        heap_total: processMemory.heapTotal,
      },
      network: { rx_sec: rxSec, tx_sec: txSec, rx_total: rxTotal, tx_total: txTotal, interfaces },
      disk: { volumes },
      uptime: Math.round(os.uptime()),
      process_uptime: Math.round(process.uptime()),
      metrics_scope: { cpu: cpuScope, memory: memoryScope, network: "container" },
    };
  }
}
