import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import { Writable } from "node:stream";

const MAX_LINES = 1500;

function nowIso() {
  return new Date().toISOString().replace("T", " ").replace("Z", "");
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

function round(value: number, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export class SystemLogs extends EventEmitter {
  private lines: string[] = [];
  private previousCpu: { idle: number; total: number } | null = null;
  private previousProcessCpu = process.cpuUsage();
  private previousProcessCpuAt = Date.now();
  private previousNet: { rx: number; tx: number; at: number } | null = null;

  captureStream() {
    return new Writable({
      write: (chunk: Buffer | string, _encoding: string, callback: (error?: Error | null) => void) => {
        const text = chunk.toString();
        process.stdout.write(text);
        for (const line of text.split(/\r?\n/)) {
          if (line.trim()) this.pushLine(line.trim());
        }
        callback();
      },
    });
  }

  captureConsole() {
    const methods = ["log", "info", "warn", "error"] as const;
    for (const method of methods) {
      const original = console[method].bind(console);
      console[method] = (...args: unknown[]) => {
        original(...args);
        this.pushLine(args.map(safeString).join(" "));
      };
    }
  }

  request(method: string, url: string, statusCode: number, elapsedMs: number) {
    this.pushLine(`${method} ${url} -> ${statusCode} · ${Math.round(elapsedMs)}ms`);
  }

  pushLine(line: string) {
    const value = `[${nowIso()}] ${line}`;
    this.lines.push(value);
    if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES);
    this.emit("line", value);
  }

  snapshot() {
    return [...this.lines];
  }

  stats() {
    const totalMemory = os.totalmem();
    const freeMemory = os.freemem();
    const usedMemory = totalMemory - freeMemory;
    const processMemory = process.memoryUsage();

    let cpuPercent = 0;
    const cpu = parseProcStat();
    if (cpu && this.previousCpu) {
      const idleDelta = cpu.idle - this.previousCpu.idle;
      const totalDelta = cpu.total - this.previousCpu.total;
      if (totalDelta > 0) cpuPercent = round(((totalDelta - idleDelta) / totalDelta) * 100);
    }
    if (cpu) this.previousCpu = cpu;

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
      uptime: Math.round(os.uptime()),
      process_uptime: Math.round(process.uptime()),
    };
  }
}
