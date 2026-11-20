import { useMemo, useState } from "react";
import { Alert, Button, Form, Input, Modal, Popconfirm, Select, Space, Switch, Table, Tabs, Tag, Tooltip } from "antd";
import { FlaskConical, LockKeyhole, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { apiErrorMessage, controlRequest } from "../api/pagepilot";
import { PageHeading, PageState, ResourceActions, useResource, type Row } from "./shared";
import McpImportDialog from "./McpImportDialog";

const policyOptions = [
  { value: "optional", label: "用户可见 · 可选" },
  { value: "fixed", label: "用户可见 · 固定启用" },
  { value: "hidden", label: "用户不可见 · 默认启用" },
  { value: "disabled", label: "用户不可见 · 不启用" },
];
const sourceOptions = [
  { value: "all", label: "全部来源" },
  { value: "builtin", label: "框架内置" },
  { value: "pi", label: "PI 官方" },
  { value: "native", label: "业务原生 Tool" },
  { value: "http", label: "HTTP API" },
  { value: "mcp", label: "MCP" },
];
const sourceLabel = (source: string) => sourceOptions.find((item) => item.value === source)?.label || source;
const policy = (row: Row) => !row.visible ? row.default_selected ? "hidden" : "disabled" : row.selectable ? "optional" : "fixed";
const policyValue = (value: string) => value === "optional" ? { visible: true, selectable: true, default_selected: true } : value === "fixed" ? { visible: true, selectable: false, default_selected: true } : value === "hidden" ? { visible: false, selectable: false, default_selected: true } : { visible: false, selectable: false, default_selected: false };
type McpPolicy = { mode: "off" | "public" | "permission"; permission: string; risk: "read" | "write" | "delete" };
const fromToolPolicies = (raw: Row = {}): Record<string, McpPolicy> => Object.fromEntries(Object.entries(raw).map(([name, value]: [string, Row]) => [name, {
  mode: value.public ? "public" : value.permission ? "permission" : "off",
  permission: typeof value.permission === "string" ? value.permission : "",
  risk: value.risk === "write" || value.risk === "delete" ? value.risk : "read",
}]));
const toToolPolicies = (map: Record<string, McpPolicy>) => Object.fromEntries(Object.entries(map)
  .filter(([, value]) => value.mode !== "off")
  .map(([name, value]) => [name, {
    ...(value.mode === "public" ? { public: true } : {}),
    ...(value.mode === "permission" ? { permission: value.permission } : {}),
    risk: value.risk,
  }]));

export default function ToolsPage() {
  const resource = useResource<{ items: Row[] }>("/admin/tools");
  const dynamic = useResource<{ items: Row[] }>("/admin/dynamic-tools");
  const mcp = useResource<{ items: Row[] }>("/admin/mcp-servers");
  const [tab, setTab] = useState("catalog");
  const [draft, setDraft] = useState<{ type: "http" | "mcp"; row: Row } | null>(null);
  const [json, setJson] = useState<Row | null>(null);
  const [form] = Form.useForm();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [optimistic, setOptimistic] = useState<Row | null>(null);
  const [updating, setUpdating] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("all");
  const [tagFilter, setTagFilter] = useState("全部");
  const [tagDraft, setTagDraft] = useState<Row | null>(null);
  const [tagValues, setTagValues] = useState<string[]>([]);
  const [metaDraft, setMetaDraft] = useState<Row | null>(null);
  const [metaForm] = Form.useForm();
  const [mcpTools, setMcpTools] = useState<Row[]>([]);
  const [policies, setPolicies] = useState<Record<string, McpPolicy>>({});
  const [autoTest, setAutoTest] = useState(true);
  const [testing, setTesting] = useState(false);
  const transport = Form.useWatch("transport", form);
  const allTools = useMemo(() => resource.data?.items || [], [resource.data]);
  const allTags = useMemo(() => [...new Set(allTools.flatMap((item) => Array.isArray(item.tags) ? item.tags : []).filter(Boolean))].sort((left, right) => left.localeCompare(right, "zh-CN")), [allTools]);
  const items = useMemo(() => allTools
    .map((item) => optimistic && item.name === optimistic.name ? { ...item, ...optimistic } : item)
    .filter((item) => (source === "all" || item.source === source) && (tagFilter === "全部" || (item.tags || []).includes(tagFilter)) && `${item.title} ${item.name} ${item.description} ${(item.tags || []).join(" ")}`.toLowerCase().includes(query.trim().toLowerCase())), [allTools, source, tagFilter, query, optimistic]);

  const refresh = async () => { await Promise.all([resource.refresh(), dynamic.refresh(), mcp.refresh()]); };
  const act = async (action: () => Promise<unknown>) => {
    setError("");
    try { await action(); } catch (failure) { setError(apiErrorMessage(failure)); }
  };
  const updatePolicy = async (row: Row, values: Row) => {
    setOptimistic({ ...row, ...values });
    setUpdating((previous) => [...previous, row.name]);
    try {
      await controlRequest(`/admin/tools/${encodeURIComponent(row.name)}`, values, "PUT");
    } catch (failure) {
      setError(apiErrorMessage(failure));
    } finally {
      setOptimistic(null);
      setUpdating((previous) => previous.filter((name) => name !== row.name));
      await resource.refresh({ silent: true });
    }
  };
  const edit = (type: "http" | "mcp", row: Row = {}) => {
    setDraft({ type, row }); setError(""); form.resetFields();
    if (type === "http") {
      setMcpTools([]); setPolicies({});
      form.setFieldsValue({ enabled: row.enabled ?? false, risk: "read", method: "GET", ...row, headers_json: JSON.stringify(row.headers || {}, null, 2), schema_json: JSON.stringify(row.input_schema || { type: "object", properties: {} }, null, 2) });
    } else {
      const cached = Array.isArray(row.config?.cached_tools) ? row.config.cached_tools : [];
      setMcpTools(cached);
      setPolicies(fromToolPolicies(row.config?.tool_policies || {}));
      form.setFieldsValue({ enabled: row.enabled ?? false, transport: "http", ...row, ...row.config, headers_json: "", env_json: "", args_json: JSON.stringify(row.config?.args || []), credential_names: (row.config?.credential_names || []).join(", ") });
    }
  };
  const save = async (values: Row) => {
    if (!draft) return;
    setSaving(true); setError("");
    try {
      const httpInput = { ...values, headers: JSON.parse(values.headers_json || "{}"), input_schema: JSON.parse(values.schema_json || "{}") };
      const mcpInput = { name: values.name, enabled: values.enabled, transport: values.transport, config: { url: values.url, command: values.command, args: JSON.parse(values.args_json || "[]"), headers: values.headers_json?.trim() ? JSON.parse(values.headers_json) : {}, env: values.env_json?.trim() ? JSON.parse(values.env_json) : {}, forward_user_token: values.forward_user_token || false, tool_policies: toToolPolicies(policies) } };
      if (draft.type === "mcp" && !draft.row.id && autoTest) {
        const created = await controlRequest<Row>(`/admin/mcp-servers`, mcpInput);
        setDraft({ type: "mcp", row: created });
        await refresh();
        setNotice("连接器已保存，正在拉取工具目录…");
        try {
          const result = await controlRequest<Row>(`/admin/mcp-servers/${created.id}/test`, {});
          const tools = Array.isArray(result.tools) ? result.tools : [];
          setMcpTools(tools);
          setPolicies(Object.fromEntries(tools.map((tool: Row) => [tool.name, { mode: "off" as const, permission: "", risk: "read" as const }])));
          setNotice(`连接器已保存，拉取到 ${tools.length} 个工具；完成权限映射后再次保存即可。`);
        } catch (failure) {
          setError(`连接器已保存，但拉取工具失败：${apiErrorMessage(failure)}`);
        }
      } else {
        await controlRequest(`/admin/${draft.type === "http" ? "dynamic-tools" : "mcp-servers"}${draft.row.id ? `/${draft.row.id}` : ""}`, draft.type === "http" ? httpInput : mcpInput, draft.row.id ? "PUT" : "POST");
        setDraft(null); await refresh();
      }
    } catch (failure) { setError(apiErrorMessage(failure)); } finally { setSaving(false); }
  };
  const setPolicyForTool = (name: string, patch: Partial<McpPolicy>) => setPolicies((previous) => {
    const current = previous[name] || { mode: "off" as const, permission: "", risk: "read" as const };
    return { ...previous, [name]: { ...current, ...patch } };
  });
  const testDraftMcp = async () => {
    if (!draft || draft.type !== "mcp" || !draft.row.id) return;
    setTesting(true); setError("");
    try {
      const result = await controlRequest<Row>(`/admin/mcp-servers/${draft.row.id}/test`, {});
      const tools = Array.isArray(result.tools) ? result.tools : [];
      setMcpTools(tools);
      setPolicies((previous) => Object.fromEntries(tools.map((tool: Row) => [tool.name, previous[tool.name] || { mode: "off" as const, permission: "", risk: "read" as const }])));
      setNotice(result.message || `已拉取 ${tools.length} 个工具；未映射的工具不会开放。`);
      await mcp.refresh();
    } catch (failure) { setError(apiErrorMessage(failure)); } finally { setTesting(false); }
  };
  const renderMcpTools = (row: Row) => {
    const tools: Row[] = Array.isArray(row.config?.cached_tools) ? row.config.cached_tools : [];
    const policiesRaw: Row = row.config?.tool_policies || {};
    if (!tools.length) return <div className="control-muted">尚未同步工具目录，点击「测试 / 同步」拉取。</div>;
    return <Table<Row> rowKey="name" size="small" pagination={false} dataSource={tools} columns={[
      { title: "工具", dataIndex: "name", width: 220, render: (value, item: Row) => <div><strong>{item.title || value}</strong><div className="control-muted">{value}</div></div> },
      { title: "描述", dataIndex: "description", ellipsis: true, render: (value) => <span className="control-muted">{value || "—"}</span> },
      { title: "映射", width: 160, render: (_, item: Row) => { const p = policiesRaw[item.name]; return p?.public ? <Tag color="green">公开</Tag> : p?.permission ? <Tag color="blue">权限码：{p.permission}</Tag> : <Tag>未映射</Tag>; } },
    ]} />;
  };
  const saveTags = async () => {
    if (!tagDraft) return;
    setSaving(true); setError("");
    try {
      await controlRequest(`/admin/tools/${encodeURIComponent(tagDraft.name)}/tags`, { tags: tagValues }, "PUT");
      setTagDraft(null); await resource.refresh();
    } catch (failure) { setError(apiErrorMessage(failure)); } finally { setSaving(false); }
  };
  const editMetadata = (row: Row) => {
    setMetaDraft(row);
    setError("");
    metaForm.setFieldsValue({ title: row.title || row.name || "", description: row.description || "" });
  };
  const saveMetadata = async (values: Row) => {
    if (!metaDraft) return;
    setSaving(true); setError("");
    try {
      await controlRequest(`/admin/tools/${encodeURIComponent(metaDraft.name)}/metadata`, { title: values.title || "", description: values.description || "" }, "PATCH");
      setMetaDraft(null);
      await resource.refresh();
    } catch (failure) { setError(apiErrorMessage(failure)); } finally { setSaving(false); }
  };
  const localLocked = allTools.some((item) => item.source === "pi" && item.locked);

  return <>
    <PageHeading title="工具与连接器" description="内置、PI 原生与业务连接器；开放不代表扩大业务权限。" actions={<ResourceActions refresh={refresh} />} />
    {notice && <Alert title={notice} type="success" showIcon closable onClose={() => setNotice("")} style={{ marginBottom: 16 }} />}
    {error && draft === null && metaDraft === null && <Alert title={error} type="error" showIcon style={{ marginBottom: 16 }} />}
    <Tabs activeKey={tab} onChange={setTab} items={[
      { key: "catalog", label: `工具目录 · ${resource.data?.items.length || 0}`, children: <PageState {...resource}>
        <div className="control-actions" style={{ marginBottom: 18, flexWrap: "wrap" }}>
          <Input prefix={<Search size={15} />} aria-label="搜索工具" placeholder="搜索名称、标识或说明" value={query} onChange={(event) => setQuery(event.target.value)} allowClear style={{ width: 290, maxWidth: "100%" }} />
          <Select aria-label="工具来源" value={source} onChange={setSource} options={sourceOptions} style={{ width: 170 }} />
          <span className="control-muted">未配置的内置工具仍列出，启用策略与实际可用状态分开显示。</span>
        </div>
        <div className="control-actions" style={{ margin: "-6px 0 18px", flexWrap: "wrap" }}>
          <span className="control-muted">标签</span>
          <Tag.CheckableTag checked={tagFilter === "全部"} onChange={() => setTagFilter("全部")}>全部</Tag.CheckableTag>
          {allTags.map((tag) => <Tag.CheckableTag key={tag} checked={tagFilter === tag} onChange={() => setTagFilter(tag)}>{tag}</Tag.CheckableTag>)}
        </div>
        <Table rowKey="name" dataSource={items} tableLayout="fixed" pagination={{ pageSize: 20, showSizeChanger: true }} scroll={{ x: 1090 }} columns={[
          { title: "工具", dataIndex: "title", width: 260, render: (value, row) => <div><strong>{value || row.name}</strong><div className="control-muted">{row.name}</div><Tooltip title={row.description}><div className="control-muted" style={{ maxWidth: 265, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{row.description}</div></Tooltip><div style={{ marginTop: 5 }}>{(row.tags || []).map((tag: string) => <Tag key={tag} bordered={false}>{tag}</Tag>)}</div></div> },
          { title: "来源", dataIndex: "source", width: 120, render: (value, row) => <div><Tag color={value === "pi" ? "purple" : value === "mcp" ? "blue" : value === "http" ? "gold" : "green"}>{sourceLabel(value)}</Tag><div className="control-muted">{row.category}</div></div> },
          { title: "风险 / 权限", width: 140, render: (_, row) => <div><Tag color={row.risk === "read" ? "default" : "orange"}>{row.risk === "read" ? "只读" : row.risk === "delete" ? "删除" : "写入"}</Tag><div className="control-muted">{row.permission || "基础能力"}</div></div> },
          { title: "状态", width: 105, render: (_, row) => <Tooltip title={row.blocked_reason}><span>{row.locked ? <Tag icon={<LockKeyhole size={11} />}>部署禁用</Tag> : row.configured === false ? <Tag color="gold">待配置</Tag> : <Tag color={row.enabled ? "green" : "default"}>{row.enabled ? "已启用" : "已停用"}</Tag>}</span></Tooltip> },
          { title: "启用", dataIndex: "enabled", width: 80, render: (value, row) => <Tooltip title={row.locked ? row.blocked_reason : row.name === "tool_search" ? "与运行设置的 BM25 开关同步" : "停用后不再提供给模型，每次执行前也会重新检查"}><Switch aria-label={`启用 ${row.name}`} checked={Boolean(value)} disabled={row.locked} loading={updating.includes(row.name)} onChange={(enabled) => void updatePolicy(row, { enabled })} /></Tooltip> },
          { title: "用户使用策略", width: 205, render: (_, row) => row.policy_editable ? <Select aria-label={`${row.name} 用户策略`} style={{ width: 205 }} value={policy(row)} disabled={updating.includes(row.name)} options={policyOptions} onChange={(value) => void updatePolicy(row, policyValue(value))} /> : <span className="control-muted">{row.locked ? "不可开放" : "运行时内部能力"}</span> },
          { title: "操作", width: 168, render: (_, row) => <Space size={0}><Button size="small" type="text" onClick={() => editMetadata(row)}>编辑</Button><Button size="small" type="text" onClick={() => { setTagDraft(row); setTagValues(row.tags || []); }}>标签</Button><Button size="small" type="text" onClick={() => setJson({ name: row.name, source: row.source, input_schema: row.input_schema, description: row.description, blocked_reason: row.blocked_reason })}>定义</Button></Space> },
        ]} />
      </PageState> },
      { key: "http", label: "HTTP API", children: <>
        <div className="control-actions" style={{ marginBottom: 18 }}><Button type="primary" icon={<Plus size={15} />} onClick={() => edit("http")}>新增 HTTP 工具</Button><span className="control-muted">原生函数由开发者通过 SDK 注册，不能在后台上传可执行代码。</span></div>
        <PageState {...dynamic}><Table rowKey="id" dataSource={dynamic.data?.items} scroll={{ x: 700 }} columns={[
          { title: "名称", dataIndex: "display_name", render: (value, row) => value || row.name },
          { title: "方法", dataIndex: "method", render: (value) => <Tag>{value}</Tag> },
          { title: "业务接口", dataIndex: "url_template", ellipsis: true },
          { title: "状态", dataIndex: "enabled", render: (enabled) => <Tag color={enabled ? "green" : "default"}>{enabled ? "连接器启用" : "连接器停用"}</Tag> },
          { title: "操作", render: (_, row) => <Space><Button type="text" icon={<Pencil size={15} />} aria-label="编辑 HTTP 工具" onClick={() => edit("http", row)} /><Popconfirm title="删除 HTTP 工具？" onConfirm={() => act(async () => { await controlRequest(`/admin/dynamic-tools/${row.id}`, undefined, "DELETE"); await refresh(); })}><Button type="text" danger icon={<Trash2 size={15} />} aria-label="删除 HTTP 工具" /></Popconfirm></Space> },
        ]} /></PageState>
      </> },
      { key: "mcp", label: "MCP 连接器", children: <>
        <div className="control-actions" style={{ marginBottom: 18 }}><Button type="primary" icon={<Plus size={15} />} onClick={() => edit("mcp")}>新增 MCP</Button><Button onClick={() => setImporting(true)}>导入 JSON</Button><span className="control-muted">推荐远端 HTTP / SSE；stdio 默认禁止启动本机进程。</span></div>
        <p className="control-muted">先测试并同步目录，再为工具映射 permission 或 public；未映射的工具不会开放。</p>
        <PageState {...mcp}><Table rowKey="id" dataSource={mcp.data?.items} scroll={{ x: 700 }} expandable={{ expandedRowRender: renderMcpTools }} columns={[
          { title: "连接器", dataIndex: "name" },
          { title: "协议", dataIndex: "transport", render: (value) => <Tag>{value}</Tag> },
          { title: "已发现工具", render: (_, row) => <span>{(row.config.cached_tools?.length || 0)}（点击行展开查看）</span> },
          { title: "凭据", render: (_, row) => row.config.has_secrets ? <Tag color="green">已加密保存</Tag> : "未配置" },
          { title: "操作", render: (_, row) => <Space><Button size="small" icon={<FlaskConical size={14} />} onClick={() => void act(async () => { const result = await controlRequest<Row>(`/admin/mcp-servers/${row.id}/test`, {}); setNotice(result.message); await refresh(); })}>测试 / 同步</Button><Button type="text" icon={<Pencil size={15} />} aria-label="编辑 MCP" onClick={() => edit("mcp", row)} /><Popconfirm title="删除 MCP 连接器？" onConfirm={() => act(async () => { await controlRequest(`/admin/mcp-servers/${row.id}`, undefined, "DELETE"); await refresh(); })}><Button type="text" danger icon={<Trash2 size={15} />} aria-label="删除 MCP" /></Popconfirm></Space> },
        ]} /></PageState>
        {importing && <McpImportDialog onClose={() => setImporting(false)} onSaved={refresh} />}
      </> },
    ]} />
    <Modal open={draft !== null} title={`${draft?.row.id ? "编辑" : "新增"}${draft?.type === "http" ? " HTTP 工具" : " MCP 连接器"}`} width={820} onCancel={() => setDraft(null)} onOk={() => form.submit()} confirmLoading={saving} okText="保存" cancelText="取消">
      {error && <Alert title={error} type="error" showIcon style={{ marginBottom: 18 }} />}
      {notice && !error && draft?.type === "mcp" && <Alert type="success" showIcon message={notice} closable onClose={() => setNotice("")} style={{ marginBottom: 18 }} />}
      <Form form={form} layout="vertical" onFinish={save}>
        <Form.Item name="name" label={draft?.type === "http" ? "工具标识（英文）" : "连接器名称"} rules={[{ required: true }]}><Input /></Form.Item>
        {draft?.type === "http" ? <>
          <Form.Item name="display_name" label="显示名称"><Input /></Form.Item>
          <Form.Item name="description" label="工具描述" rules={[{ required: true }]}><Input.TextArea rows={3} /></Form.Item>
          <div className="control-grid"><Form.Item name="method" label="HTTP 方法"><Select options={["GET", "POST", "PUT", "PATCH", "DELETE"].map((value) => ({ value }))} /></Form.Item><Form.Item name="risk" label="风险等级"><Select options={[{ value: "read", label: "只读" }, { value: "write", label: "写入（需确认）" }, { value: "delete", label: "删除（需确认）" }]} /></Form.Item></div>
          <Form.Item name="permission" label="业务权限码" extra="权限码由业务身份适配器返回；写入仍由目标 API 最终授权。"><Input placeholder="record:read" /></Form.Item>
          <Form.Item name="url_template" label="接口 URL 模板" rules={[{ required: true }]} extra="路径变量：{record_id}；当前用户 Bearer Token 由后端注入。"><Input placeholder="https://business.example/api/records/{record_id}" /></Form.Item>
          <Form.Item name="schema_json" label="输入 JSON Schema"><Input.TextArea rows={5} spellCheck={false} /></Form.Item>
        </> : <>
          <Form.Item name="transport" label="传输方式"><Select options={[{ value: "http", label: "Streamable HTTP" }, { value: "sse", label: "SSE（兼容旧服务）" }, { value: "stdio", label: "stdio（默认禁止，需部署者允许）" }]} /></Form.Item>
          {transport === "stdio" ? <><Form.Item name="command" label="可执行命令" rules={[{ required: true }]}><Input /></Form.Item><Form.Item name="args_json" label="参数数组 JSON"><Input.TextArea rows={2} /></Form.Item><Form.Item name="env_json" label="环境变量 JSON（加密保存）"><Input.TextArea rows={3} /></Form.Item></> : <Form.Item name="url" label="MCP 地址" rules={[{ required: true }]}><Input placeholder="https://example.com/mcp" /></Form.Item>}
          <Form.Item name="forward_user_token" label="转发当前业务 Token" valuePropName="checked" extra="仅向受信任的业务 MCP 开启，第三方 MCP 通常使用自己的服务密钥。"><Switch /></Form.Item>
          <Form.Item label="工具权限映射">
            <div className="control-actions" style={{ marginBottom: 8 }}>
              <Button size="small" icon={<FlaskConical size={14} />} loading={testing} disabled={!draft?.row.id} onClick={() => void testDraftMcp()}>测试 / 同步工具</Button>
              <label className="control-muted" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>保存后自动拉取 <Switch size="small" checked={autoTest} onChange={setAutoTest} /></label>
            </div>
            {mcpTools.length ? (
              <Table rowKey="name" size="small" pagination={false} dataSource={mcpTools} columns={[
                { title: "工具", dataIndex: "name", width: 200, render: (value, item) => <div><strong>{item.title || value}</strong><div className="control-muted">{value}</div><Tooltip title={item.description}><div className="control-muted" style={{ maxWidth: 195, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{item.description}</div></Tooltip></div> },
                { title: "开放方式", width: 130, render: (_, item) => <Select size="small" style={{ width: 120 }} value={policies[item.name]?.mode || "off"} onChange={(value) => setPolicyForTool(item.name, { mode: value as McpPolicy["mode"] })} options={[{ value: "off", label: "不开放" }, { value: "public", label: "公开" }, { value: "permission", label: "权限码" }]} /> },
                { title: "权限码", width: 170, render: (_, item) => <Input size="small" disabled={(policies[item.name]?.mode || "off") !== "permission"} value={policies[item.name]?.permission || ""} onChange={(event) => setPolicyForTool(item.name, { permission: event.target.value })} placeholder="record:read" /> },
                { title: "风险", width: 130, render: (_, item) => <Select size="small" style={{ width: 120 }} value={policies[item.name]?.risk || "read"} onChange={(value) => setPolicyForTool(item.name, { risk: value as McpPolicy["risk"] })} options={[{ value: "read", label: "只读" }, { value: "write", label: "写入" }, { value: "delete", label: "删除" }]} /> },
              ]} />
            ) : (
              <Alert type="info" showIcon message={draft?.row.id ? "尚未同步工具目录，点击上方「测试 / 同步工具」拉取。" : "新连接器保存后会自动拉取工具目录，再逐条配置开放方式。"} />
            )}
            <div className="control-muted" style={{ marginTop: 6 }}>未开放的工具不会进入模型上下文；「公开」对所有端可用，「权限码」只对具备该码的业务身份可用。</div>
          </Form.Item>
        </>}
          <Form.Item name="headers_json" label={draft?.type === "mcp" ? "请求头 JSON（加密保存，留空保留已存密钥）" : "附加请求头 JSON"} extra={draft?.type === "http" ? "支持 ${user.id}、${session.id}；不允许覆盖 Authorization。" : "填写后会与已存密钥合并覆盖；留空保留已存密钥。例如 Authorization: Bearer …"}><Input.TextArea rows={3} spellCheck={false} /></Form.Item>
        <Form.Item name="enabled" label="启用连接器" valuePropName="checked"><Switch /></Form.Item>
      </Form>
    </Modal>
    <Modal open={json !== null} title="工具定义" footer={<Button onClick={() => setJson(null)}>关闭</Button>} onCancel={() => setJson(null)} width={800}><pre className="control-json">{JSON.stringify(json, null, 2)}</pre></Modal>
    <Modal open={tagDraft !== null} title={`编辑标签 · ${tagDraft?.title || tagDraft?.name || ""}`} onCancel={() => setTagDraft(null)} onOk={() => void saveTags()} confirmLoading={saving} okText="保存标签" cancelText="取消">
      <p className="control-muted">标签用于后台平铺筛选；不会改变工具权限，也不会自动注入模型上下文。来源标签会始终保留。</p>
      <Select mode="tags" value={tagValues} onChange={setTagValues} tokenSeparators={[",", "，"]} placeholder="输入标签后回车" options={allTags.map((tag) => ({ value: tag, label: tag }))} style={{ width: "100%" }} maxTagCount={12} />
    </Modal>
    <Modal open={metaDraft !== null} title={`编辑工具展示 · ${metaDraft?.name || ""}`} onCancel={() => setMetaDraft(null)} onOk={() => metaForm.submit()} confirmLoading={saving} okText="保存" cancelText="取消">
      {error && <Alert title={error} type="error" showIcon style={{ marginBottom: 16 }} />}
      <Form form={metaForm} layout="vertical" onFinish={saveMetadata}>
        <Form.Item name="title" label="名称" tooltip="显示在管理端与模型工具列表中；工具 name 不变。留空恢复默认名称。">
          <Input maxLength={80} showCount placeholder="留空恢复默认名称" />
        </Form.Item>
        <Form.Item name="description" label="描述" tooltip="管理端列表和模型看到的工具说明都会使用覆盖值。留空恢复默认描述。">
          <Input.TextArea rows={5} maxLength={500} showCount placeholder="留空恢复默认描述" />
        </Form.Item>
      </Form>
    </Modal>
  </>;
}
