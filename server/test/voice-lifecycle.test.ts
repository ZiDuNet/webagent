import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { fixture } from "./helpers.js";
import type { Row } from "../src/types.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((release) => { resolve = release; });
  return { promise, resolve };
}

async function until(predicate: () => unknown, label: string) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`等待超时：${label}`);
}

async function harness(context: TestContext, options: { realtimeAsr?: boolean; delayedAsr?: boolean; delayedTts?: boolean } = {}) {
  const service = await fixture("http://127.0.0.1:1");
  const providerId = service.model!.provider_id;
  const asr = service.store.config.insertModel({ provider_id: providerId, name: "生命周期 STT", model_id: options.realtimeAsr ? "asr-realtime" : "asr-file", model_kind: options.realtimeAsr ? "asr_realtime" : "asr" });
  const tts = service.store.config.insertModel({ provider_id: providerId, name: "生命周期 TTS", model_id: "tts-realtime", model_kind: "tts_realtime" });
  service.store.setSettings({ voice_asr_model_id: asr.id, voice_tts_model_id: tts.id });
  const recognition = deferred<Row>();
  const completion = deferred<void>();
  const ttsOpening = deferred<any>();
  const state = { recognitionCalls: 0, asrOpens: 0, asrCloses: 0, ttsOpens: 0, ttsCloses: 0, ttsFinishes: 0, syntheses: 0, appended: [] as string[], runSignals: [] as AbortSignal[], emit: undefined as undefined | ((name: string, payload: Row) => void) };
  const ttsSession = { append(text: string) { state.appended.push(text); }, finish: async () => { state.ttsFinishes += 1; }, close() { state.ttsCloses += 1; }, sample_rate: 24000 };
  context.mock.method(service.speech, "transcribe", async () => { state.recognitionCalls += 1; return options.delayedAsr ? recognition.promise : { text: "已提交的语音问题" }; });
  context.mock.method(service.speech, "openAsrRealtime", async () => {
    state.asrOpens += 1;
    return { append() {}, finish: async () => { state.recognitionCalls += 1; return String((await recognition.promise).text); }, close() { state.asrCloses += 1; } };
  });
  context.mock.method(service.speech, "openTtsRealtime", async () => { state.ttsOpens += 1; return options.delayedTts ? ttsOpening.promise : ttsSession; });
  context.mock.method(service.speech, "synthesize", async () => { state.syntheses += 1; return { bytes: Buffer.alloc(8), mime_type: "audio/mpeg" }; });
  context.mock.method(service.runtime, "run", async (_credential: string, _input: Row, signal: AbortSignal, emit: (name: string, payload: Row) => void) => {
    state.runSignals.push(signal);
    state.emit = emit;
    await Promise.race([completion.promise, new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))]);
    const answer = "任务完成后保存在后台。";
    emit("text.delta", { delta: answer });
    emit("answer.completed", { answer });
    return { answer, status: signal.aborted ? "cancelled" : "ok" };
  });
  const session = await service.session();
  await service.app.listen({ host: "127.0.0.1", port: 0 });
  const port = (service.app.server.address() as { port: number }).port;
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/agent/voice/stream?session_id=${session.id}`, { headers: { Authorization: `Bearer ${service.credential()}` } });
  const messages: Row[] = [];
  socket.on("message", (data) => messages.push(JSON.parse(data.toString())));
  context.after(async () => {
    recognition.resolve({ text: "清理时完成识别" });
    completion.resolve();
    ttsOpening.resolve(ttsSession);
    socket.terminate();
    await service.close();
  });
  await until(() => messages.some((message) => message.type === "connected"), "语音连接");
  socket.send(JSON.stringify({ type: "start" }));
  await until(() => messages.some((message) => message.type === "ready"), "语音就绪");
  const submit = () => {
    socket.send(JSON.stringify({ type: "audio", audio: Buffer.alloc(640).toString("base64") }));
    socket.send(JSON.stringify({ type: "commit" }));
  };
  const latestRun = () => service.store.one("SELECT * FROM runs WHERE session_id=? ORDER BY started_at DESC LIMIT 1", [session.id]);
  return { service, socket, messages, state, recognition, completion, ttsOpening, ttsSession, submit, latestRun };
}

for (const abrupt of [false, true]) {
  test(`voice ${abrupt ? "network loss" : "hangup or page exit"} releases media without cancelling a submitted run`, async (context) => {
    const current = await harness(context);
    current.submit();
    await until(() => current.state.runSignals.length, "后台运行开始");
    await until(() => current.state.ttsOpens, "TTS 预热");
    current.state.emit!("text.delta", { delta: "断开前的回复。" });
    await until(() => current.state.appended.length, "首句语音");
    if (abrupt) current.socket.terminate();
    else current.socket.close();
    await until(() => current.state.ttsCloses, "媒体资源关闭");
    assert.equal(current.state.runSignals[0].aborted, false);
    assert.equal(current.latestRun()!.status, "running");
    const spoken = current.state.appended.length;
    current.state.emit!("text.delta", { delta: "断开后仍然处理但不再合成。" });
    current.completion.resolve();
    await until(() => current.latestRun()!.status === "completed", "后台运行正常完成");
    assert.equal(current.state.runSignals[0].aborted, false);
    assert.equal(current.state.appended.length, spoken);
    assert.equal(current.state.ttsOpens, 1);
  });
}

test("explicit voice interrupt still cancels the active run", async (context) => {
  const current = await harness(context);
  current.submit();
  await until(() => current.state.runSignals.length, "后台运行开始");
  current.socket.send(JSON.stringify({ type: "interrupt" }));
  await until(() => current.messages.some((message) => message.type === "interrupted"), "中断确认");
  assert.equal(current.state.runSignals[0].aborted, true);
  assert.equal(current.latestRun()!.status, "cancelled");
});

for (const realtimeAsr of [false, true]) {
  test(`submitted ${realtimeAsr ? "realtime" : "file"} ASR completes after hangup without creating TTS`, async (context) => {
    const current = await harness(context, { realtimeAsr, delayedAsr: true });
    current.submit();
    await until(() => current.state.recognitionCalls, "已提交识别");
    current.socket.close();
    await until(() => current.socket.readyState === WebSocket.CLOSED, "客户端关闭");
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (realtimeAsr) assert.equal(current.state.asrCloses, 0);
    current.recognition.resolve({ text: "挂断前已提交的问题" });
    await until(() => current.state.runSignals.length, "识别结果创建后台运行");
    assert.equal(current.state.ttsOpens, 0);
    assert.equal(current.state.syntheses, 0);
    if (realtimeAsr) assert.equal(current.state.asrOpens, 1);
    current.completion.resolve();
    await until(() => current.latestRun()!.status === "completed", "后台运行完成");
    assert.equal(current.state.runSignals[0].aborted, false);
    assert.equal(current.state.ttsOpens, 0);
    assert.equal(current.state.syntheses, 0);
  });
}

test("late TTS connection is closed after hangup and never receives answer text", async (context) => {
  const current = await harness(context, { delayedTts: true });
  current.submit();
  await until(() => current.state.runSignals.length && current.state.ttsOpens, "运行和 TTS 连接中");
  current.state.emit!("text.delta", { delta: "此句仍在等待语音连接。" });
  current.socket.close();
  await until(() => current.socket.readyState === WebSocket.CLOSED, "客户端关闭");
  await new Promise((resolve) => setTimeout(resolve, 20));
  current.ttsOpening.resolve(current.ttsSession);
  await until(() => current.state.ttsCloses, "迟到 TTS 释放");
  current.completion.resolve();
  await until(() => current.latestRun()!.status === "completed", "后台完成");
  assert.equal(current.state.appended.length, 0);
  assert.equal(current.state.ttsFinishes, 0);
  assert.equal(current.state.ttsOpens, 1);
});
