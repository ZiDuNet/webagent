import { useEffect, useRef, useState } from "react";
import { Alert, Button, Space, Switch, Tag } from "antd";
import { Activity, ArrowDown, Cpu, Database, Gauge, Pause, Play, Trash2, Wifi } from "lucide-react";
import { controlBase, controlToken } from "../api/pagepilot";
import { PageHeading } from "./shared";
import "./SystemLogsPage.css";

interface Stats {
  at: number;
  node: string;
  cpu: { percent: number; cores: number; load1: number; load5: number; load15: number };
  process_cpu_percent: number;
  memory: { total: number; used: number; free: number; percent: number; rss: number; heap_used: number; heap_total: number };
  network: { rx_sec: number; tx_sec: number; rx_total: number; tx_total: number; interfaces: number };
  uptime: number;
  process_uptime: number;
}

function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  const amount = value / 1024 ** index;
  return `${amount >= 100 ? amount.toFixed(0) : amount.toFixed(1)} ${units[index]}`;
}

function formatDuration(seconds: number) {
  const total = Math.max(0, Math.round(seconds));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days) return `${days}天${hours}小时`;
  if (hours) return `${hours}小时${minutes}分`;
  return `${minutes}分`;
}

function parseSseEvent(block: string): { event: string; data: string } {
  let event = "message";
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trim());
  }
  return { event, data: data.join("\n") };
}

export default function SystemLogsPage() {
  const [lines, setLines] = useState<string[]>([]);
  const [stats, setStats] = useState<Stats>();
  const [status, setStatus] = useState<"connecting" | "connected" | "error">("connecting");
  const [error, setError] = useState("");
  const [paused, setPaused] = useState(false);
  const [autoscroll, setAutoscroll] = useState(true);
  const logRef = useRef<HTMLDivElement>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const decoder = new TextDecoder();
    const base = controlBase();
    const token = controlToken();
    const headers: Record<string, string> = { Accept: "text/event-stream" };
    if (token) headers.Authorization = `Bearer ${token}`;
    let buffer = "";
    setStatus("connecting");
    setError("");

    const handleEvent = (event: string, data: string) => {
      if (!data) return;
      let payload: any;
      try { payload = JSON.parse(data); } catch { return; }
      if (event === "logs" && Array.isArray(payload.lines)) setLines(payload.lines);
      else if (event === "line" && payload.line && !pausedRef.current) setLines((current) => [...current.slice(-1999), payload.line]);
      else if (event === "stats") setStats(payload);
    };

    void (async () => {
      try {
        const response = await fetch(`${base}/system/stream`, { headers, credentials: token ? "omit" : "same-origin", signal: controller.signal });
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
        setStatus("connected");
        const reader = response.body.getReader();
        while (active) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split("\n\n");
          buffer = blocks.pop() || "";
          for (const block of blocks) {
            if (!block.trim() || block.trim().startsWith(":")) continue;
            const parsed = parseSseEvent(block);
            handleEvent(parsed.event, parsed.data);
          }
        }
      } catch (failure) {
        if (!active) return;
        setStatus("error");
        setError(failure instanceof Error ? failure.message : "连接失败");
      }
    })();

    return () => { active = false; controller.abort(); };
  }, []);

  useEffect(() => {
    if (autoscroll && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [lines, autoscroll]);

  const statusTag = status === "connected" ? <Tag color="green" bordered={false}>实时连接</Tag> : status === "error" ? <Tag color="red" bordered={false}>连接中断</Tag> : <Tag color="gold" bordered={false}>连接中…</Tag>;

  return (
    <>
      <PageHeading title="系统监控" description="实时查看后端运行日志，以及进程的 CPU、内存和网络占用。日志只保留在内存中，打开页面期间实时滚动，不落盘、不写入数据库。" />
      {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} action={<Button size="small" onClick={() => location.reload()}>重连</Button>} />}
      <div className="sys-grid">
        <section className="control-card sys-card">
          <header><Cpu size={16} /> CPU</header>
          <div className="sys-value">{stats ? `${stats.cpu.percent.toFixed(1)}%` : "—"}</div>
          <div className="sys-sub">整机 {stats?.cpu.cores ?? "—"} 核 · 进程 {stats ? `${stats.process_cpu_percent.toFixed(1)}%` : "—"} · 负载 {stats?.cpu.load1 ?? "—"}</div>
        </section>
        <section className="control-card sys-card">
          <header><Database size={16} /> 内存</header>
          <div className="sys-value">{stats ? `${stats.memory.percent.toFixed(1)}%` : "—"}</div>
          <div className="sys-sub">已用 {stats ? formatBytes(stats.memory.used) : "—"} / {stats ? formatBytes(stats.memory.total) : "—"} · RSS {stats ? formatBytes(stats.memory.rss) : "—"}</div>
        </section>
        <section className="control-card sys-card">
          <header><Wifi size={16} /> 网络</header>
          <div className="sys-value">{stats ? formatBytes(stats.network.rx_sec) : "—"}<small>/s</small></div>
          <div className="sys-sub">↓ 接收 · ↑ {stats ? formatBytes(stats.network.tx_sec) : "—"}/s · {stats?.network.interfaces ?? "—"} 网卡</div>
        </section>
        <section className="control-card sys-card">
          <header><Gauge size={16} /> 运行时长</header>
          <div className="sys-value">{stats ? formatDuration(stats.uptime) : "—"}</div>
          <div className="sys-sub">进程 {stats ? formatDuration(stats.process_uptime) : "—"} · Node {stats?.node ?? "—"}</div>
        </section>
      </div>

      <section className="control-card sys-log-card">
        <div className="sys-log-head">
          <h2><Activity size={16} /> 运行日志 {statusTag}</h2>
          <Space wrap>
            <span className="control-muted">自动滚动</span><Switch size="small" checked={autoscroll} onChange={setAutoscroll} />
            <Button size="small" icon={paused ? <Play size={14} /> : <Pause size={14} />} onClick={() => setPaused((value) => !value)}>{paused ? "继续" : "暂停"}</Button>
            <Button size="small" icon={<Trash2 size={14} />} onClick={() => setLines([])}>清屏</Button>
            <Button size="small" icon={<ArrowDown size={14} />} onClick={() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }}>到底部</Button>
          </Space>
        </div>
        <div className="sys-log" ref={logRef}>
          {lines.length ? lines.map((line, index) => <div className="sys-log__line" key={`${index}-${line.slice(0, 40)}`}>{line}</div>) : <div className="sys-log__empty">暂无日志，等待后端推送…</div>}
        </div>
      </section>
    </>
  );
}
