import { useEffect, useRef, useState } from "react";
import { Alert, Button, Segmented, Space, Switch, Tag } from "antd";
import { Activity, ArrowDown, ArrowUp, Cpu, Database, Gauge, HardDrive, Pause, Play, Trash2, Wifi } from "lucide-react";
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
  disk: { volumes: { mount: string; total: number; used: number; free: number; percent: number }[] };
  uptime: number;
  process_uptime: number;
  metrics_scope?: { cpu: "container" | "host"; memory: "container" | "host"; network: "container" | "host" };
}

interface LogEntry {
  t: number;
  source: string;
  level: "debug" | "info" | "warn" | "error";
  message: string;
}

const SOURCE_OPTIONS = [
  { label: "全部", value: "all" },
  { label: "错误", value: "error" },
  { label: "管理端", value: "admin" },
  { label: "聊天端", value: "chat" },
  { label: "运行时", value: "runtime" },
  { label: "系统", value: "system" },
];

const SOURCE_LABELS: Record<string, string> = {
  error: "错误",
  admin: "管理端",
  chat: "聊天端",
  runtime: "运行时",
  system: "系统",
};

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

function formatTime(timestamp: number) {
  const date = new Date(timestamp);
  const pad = (value: number, length = 2) => String(value).padStart(length, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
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
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [stats, setStats] = useState<Stats>();
  const [status, setStatus] = useState<"connecting" | "connected" | "error">("connecting");
  const [error, setError] = useState("");
  const [paused, setPaused] = useState(false);
  const [autoscroll, setAutoscroll] = useState(true);
  const [filter, setFilter] = useState("all");
  const logRef = useRef<HTMLDivElement>(null);
  const pausedRef = useRef(paused);
  const hiddenRef = useRef<LogEntry[]>([]);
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
      if (event === "logs" && Array.isArray(payload.entries)) setEntries(payload.entries.slice().reverse());
      else if (event === "entry" && payload.entry && !pausedRef.current) setEntries((current) => [payload.entry, ...current].slice(0, 2000));
      else if (event === "entry" && payload.entry) hiddenRef.current = [payload.entry, ...hiddenRef.current].slice(0, 2000);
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
    if (autoscroll && logRef.current) logRef.current.scrollTop = 0;
  }, [entries, autoscroll, filter]);

  const togglePause = () => {
    if (paused) {
      setEntries((current) => [...hiddenRef.current, ...current].slice(0, 2000));
      hiddenRef.current = [];
      setPaused(false);
    } else {
      setPaused(true);
    }
  };

  const filtered = filter === "all" ? entries : entries.filter((entry) => entry.source === filter);
  const statusTag = status === "connected" ? <Tag color="green" bordered={false}>实时连接</Tag> : status === "error" ? <Tag color="red" bordered={false}>连接中断</Tag> : <Tag color="gold" bordered={false}>连接中…</Tag>;

  return (
    <>
      <PageHeading title="系统监控" description="实时查看后端运行日志与资源占用；日志滚动写入本地文件，进程重启后仍可回放最近记录。最新日志显示在最上方。" />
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
          <header><HardDrive size={16} /> 磁盘</header>
          <div className="sys-value">{stats?.disk ? `${stats.disk.volumes[0]?.percent.toFixed(1) ?? "—"}%` : "—"}</div>
          <div className="sys-sub">数据卷 {stats ? formatBytes(stats.disk.volumes[0]?.used) : "—"} / {stats ? formatBytes(stats.disk.volumes[0]?.total) : "—"}{stats?.disk.volumes[1] ? ` · 系统盘 ${stats.disk.volumes[1].percent.toFixed(0)}%` : ""}</div>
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
            <Segmented size="small" value={filter} onChange={(value) => setFilter(String(value))} options={SOURCE_OPTIONS} />
            <span className="control-muted">自动跟随</span><Switch size="small" checked={autoscroll} onChange={setAutoscroll} />
            <Button size="small" icon={paused ? <Play size={14} /> : <Pause size={14} />} onClick={togglePause}>{paused ? "继续" : "暂停"}</Button>
            <Button size="small" icon={<Trash2 size={14} />} onClick={() => { setEntries([]); hiddenRef.current = []; }}>清屏</Button>
            <Button size="small" icon={<ArrowUp size={14} />} onClick={() => { if (logRef.current) logRef.current.scrollTop = 0; }}>最新</Button>
            <Button size="small" icon={<ArrowDown size={14} />} onClick={() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }}>最早</Button>
          </Space>
        </div>
        <div className="sys-log" ref={logRef}>
          {filtered.length ? filtered.map((entry) => (
            <div className={`sys-log__line sys-log__line--${entry.level}`} key={`${entry.t}-${entry.message.slice(0, 40)}`}>
              <span className="sys-log__time">{formatTime(entry.t)}</span>
              <span className={`sys-log__source sys-log__source--${entry.source}`}>{SOURCE_LABELS[entry.source] || entry.source}</span>
              <span className="sys-log__message">{entry.message}</span>
            </div>
          )) : <div className="sys-log__empty">暂无日志，等待后端推送…</div>}
        </div>
      </section>
    </>
  );
}
