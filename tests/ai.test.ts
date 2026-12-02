import { describe, expect, it } from 'vitest';
import { cleanSummary, parseAiJson, summarizeCues, translateCues, type ChatFn } from '../src/core/ai';
import type { Cue } from '../src/core/types';

const cues: Cue[] = Array.from({ length: 130 }, (_, i) => ({ id: i + 1, start: i * 1000, end: i * 1000 + 900, text: `line ${i}` }));
const signal = new AbortController().signal;

describe('parseAiJson', () => {
  it('容忍代码块和前后文字', () => {
    expect(parseAiJson('```json\n{"1":"a"}\n```')).toEqual({ '1': 'a' });
    expect(parseAiJson('好的：{"items":[]} 完')).toEqual({ items: [] });
    expect(() => parseAiJson('没有 JSON')).toThrow('有效 JSON');
  });
});

describe('translateCues', () => {
  it('分块翻译，漏掉的句子会补问一次', async () => {
    let calls = 0;
    const chat: ChatFn = async (messages) => {
      calls++;
      const { lines } = JSON.parse(messages[1].content) as { lines: Record<string, string> };
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(lines)) if (!(calls === 1 && k === '3')) out[k] = `译:${v}`;
      return JSON.stringify(out);
    };
    const got = new Map<number, string>();
    const r = await translateCues({
      cues, target: 'zh', title: 't', chat, signal,
      onChunk: (m) => m.forEach((v, k) => got.set(k, v)),
      onProgress: () => {},
    });
    expect(r).toEqual({ total: 130, missed: 0 });
    expect(got.get(2)).toBe('译:line 2');
    expect(got.size).toBe(130);
    expect(calls).toBe(4); // 3 块 + 1 次补问
  });

  it('跳过已有译文的句子（续翻）', async () => {
    const half = cues.map((c, i) => (i < 100 ? { ...c, trans: 'x' } : c));
    const chat: ChatFn = async (m) => {
      const { lines } = JSON.parse(m[1].content) as { lines: Record<string, string> };
      return JSON.stringify(Object.fromEntries(Object.keys(lines).map((k) => [k, 'y'])));
    };
    const r = await translateCues({ cues: half, target: 'zh', title: 't', chat, signal, onChunk: () => {}, onProgress: () => {} });
    expect(r.total).toBe(30);
  });

  it('配置错误不重试，直接报错', async () => {
    let calls = 0;
    const chat: ChatFn = async () => {
      calls++;
      throw new Error('API Key 无效或已过期（401）');
    };
    await expect(
      translateCues({ cues, target: 'zh', title: 't', chat, signal, onChunk: () => {}, onProgress: () => {} }),
    ).rejects.toThrow('401');
    expect(calls).toBeLessThanOrEqual(3);
  });
});

describe('摘要', () => {
  it('排序、去掉越界和重复时间', () => {
    const items = cleanSummary(
      [
        { start: '00:00:05,000', title: '二', summary: 'b' },
        { start: '00:00:00,000', title: '一', summary: 'a' },
        { start: '00:00:05,000', title: '重复', summary: '' },
        { start: '99:00:00,000', title: '越界', summary: '' },
        { start: '00:00:07,000', title: '', summary: '无标题' },
      ],
      200_000,
    );
    expect(items.map((i) => i.title)).toEqual(['一', '二']);
    expect(items[1].start).toBe(5000);
  });

  it('summarizeCues 调用 AI 并校验', async () => {
    const chat: ChatFn = async () => JSON.stringify({ items: [{ start: '00:00:00,000', title: '开场', summary: 's' }] });
    const items = await summarizeCues({ cues, title: 't', durationMs: 200_000, chat, signal, onProgress: () => {} });
    expect(items).toEqual([{ start: 0, title: '开场', summary: 's' }]);
  });
});
