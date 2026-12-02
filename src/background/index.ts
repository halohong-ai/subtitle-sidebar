// 后台 Service Worker：代内容脚本和设置页调用用户自填的 AI 接口（扩展后台不受网页跨域限制）。
// API Key 只存在 chrome.storage.local，只发往用户填写的接口地址。

import { AI_NS, type AiConfig, type AiRequest, type AiResponse } from './protocol';
import type { ChatMessage } from '../core/ai';

async function getConfig(): Promise<Partial<AiConfig>> {
  const { ai } = await chrome.storage.local.get('ai');
  return (ai as Partial<AiConfig> | undefined) ?? {};
}

function errorText(status: number, body: string): string {
  let msg = '';
  try {
    const j = JSON.parse(body);
    msg = j?.error?.message || j?.message || j?.msg || '';
  } catch {
    msg = body || '';
  }
  msg = String(msg).slice(0, 160);
  const hint =
    {
      400: '请求被拒绝，多半是模型名不对',
      401: 'API Key 无效或已过期',
      402: '账户余额不足',
      403: '没有权限使用这个模型',
      404: '接口地址或模型名不对',
      429: '请求太频繁或额度用完',
    }[status] ?? (status >= 500 ? '服务商暂时出错' : '请求失败');
  return `${hint}（${status}）${msg ? '：' + msg : ''}`;
}

function post(url: string, key: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(240_000),
  });
}

async function chat(messages: ChatMessage[], json: boolean, override?: AiConfig): Promise<string> {
  const cfg = override ?? (await getConfig());
  if (!cfg.apiKey) throw new Error('还没有填写 API Key');
  if (!cfg.baseUrl || !cfg.model) throw new Error('还没有填写接口地址或模型名');
  const url = cfg.baseUrl.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '') + '/chat/completions';
  const key = cfg.apiKey.trim();
  const body: Record<string, unknown> = { model: cfg.model.trim(), messages, temperature: 0.3, stream: false };
  if (json) body.response_format = { type: 'json_object' };
  let res: Response;
  try {
    res = await post(url, key, body);
    if (!res.ok && json && res.status === 400) {
      // 个别服务商不支持 response_format，去掉再试一次
      delete body.response_format;
      res = await post(url, key, body);
    }
  } catch (e) {
    if ((e as Error)?.name === 'TimeoutError') throw new Error('AI 响应超时');
    throw new Error('连不上接口地址，请检查网络或地址：' + ((e as Error)?.message ?? e));
  }
  if (!res.ok) throw new Error(errorText(res.status, await res.text()));
  const data = await res.json();
  const choice = data?.choices?.[0];
  if (choice?.finish_reason === 'length') throw new Error('输出被截断');
  const content = choice?.message?.content;
  if (!content) throw new Error('AI 没有返回内容');
  return content;
}

chrome.runtime.onMessage.addListener((msg: AiRequest & { ns?: string }, _sender, send: (r: AiResponse) => void) => {
  if (msg?.ns !== AI_NS) return;
  switch (msg.type) {
    case 'ping':
      send({ ok: true });
      return;
    case 'status':
      getConfig().then((c) => send({ ok: true, configured: !!(c.apiKey && c.baseUrl && c.model), model: c.model ?? '' }));
      return true;
    case 'openOptions':
      chrome.runtime.openOptionsPage();
      send({ ok: true });
      return;
    case 'chat':
      chat(msg.messages, msg.json, msg.cfg).then(
        (content) => send({ ok: true, content }),
        (e) => send({ ok: false, error: String((e as Error)?.message ?? e) }),
      );
      return true;
  }
});
