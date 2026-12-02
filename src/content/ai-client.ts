// 内容脚本和后台之间的 AI 消息。内容脚本受网页跨域限制，AI 请求交给后台代发。

import type { ChatFn } from '../core/ai';
import { AI_NS, type AiRequest, type AiResponse } from '../background/protocol';

const RELOADED = '扩展刚更新过，请刷新页面后再试';

export function aiMessage(req: AiRequest): Promise<AiResponse> {
  return new Promise((resolve, reject) => {
    try {
      if (!chrome?.runtime?.id) return reject(new Error(RELOADED));
      chrome.runtime.sendMessage({ ns: AI_NS, ...req }, (res: AiResponse | undefined) => {
        const err = chrome.runtime.lastError;
        if (err) {
          const msg = err.message ?? '';
          return reject(new Error(/invalidated|Receiving end/.test(msg) ? RELOADED : msg));
        }
        if (res?.ok) resolve(res);
        else reject(new Error(res?.error || '后台没有响应'));
      });
    } catch {
      reject(new Error(RELOADED));
    }
  });
}

export const aiChat: ChatFn = async (messages) => {
  const res = await aiMessage({ type: 'chat', messages, json: true });
  return res.content ?? '';
};
