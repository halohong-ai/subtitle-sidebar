import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { summarizeCues, translateCues } from '../core/ai';
import type { ImportResult } from '../core/importer';
import { aiChat, aiMessage } from '../content/ai-client';
import { notesToMarkdown } from '../core/markdown';
import { applyChineseCues, mergeCues } from '../core/normalize';
import { buildPrompt, fileTag, type PromptMode } from '../core/prompt';
import type { Cue, Note, SummaryItem, Transcript, VideoData } from '../core/types';
import { NoCaptionsError, type SiteAdapter } from '../sites/types';
import {
  DEFAULT_SETTINGS,
  loadSettings,
  loadVideoData,
  rememberPromptTag,
  saveSettings,
  saveVideoData,
  type Settings,
} from '../storage';
import { copyText, downloadText, safeFilename } from './files';
import { ImportDialog } from './ImportDialog';
import { Menu, type AiMode } from './Menu';
import { NotesTab } from './NotesTab';
import { SummaryTab } from './SummaryTab';
import { FontSize, Toolbar } from './Toolbar';
import { TranscriptTab } from './TranscriptTab';

const MIN_WIDTH = 300;
const MAX_WIDTH = 640;
const MIN_FONT = 11;
const MAX_FONT = 22;

type Status =
  | { kind: 'hidden' }
  | { kind: 'loading' }
  | { kind: 'ready'; transcript: Transcript }
  | { kind: 'empty' }
  | { kind: 'error'; message: string };

type Tab = 'transcript' | 'summary' | 'notes';

const TABS: Array<[Tab, string]> = [
  ['transcript', '字幕'],
  ['summary', '摘要'],
  ['notes', '笔记'],
];

const LANG_NAMES: Record<string, string> = {
  en: '英文', ja: '日文', ko: '韩文', fr: '法文', de: '德文', es: '西班牙文', ru: '俄文', ar: '阿拉伯文',
};

const cache = new Map<string, Transcript>();

export function Panel({ adapter }: { adapter: SiteAdapter }) {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [status, setStatus] = useState<Status>({ kind: 'hidden' });
  const [videoKey, setVideoKey] = useState<string | null>(() => adapter.videoKey());
  const [reloadTick, setReloadTick] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [dark, setDark] = useState(() => adapter.isDark());
  const [tab, setTab] = useState<Tab>('transcript');
  const [importing, setImporting] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  /** AI 任务的进度或出错信息；busy 时显示「停止」 */
  const [aiStatus, setAiStatus] = useState<{ text: string; busy?: boolean } | null>(null);
  const aiCtrl = useRef<AbortController | null>(null);

  useEffect(() => {
    loadSettings().then(setSettings);
  }, []);

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((s) => {
      const next = { ...s, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  // 站内跳转
  useEffect(() => adapter.onNavigate(() => setVideoKey(adapter.videoKey())), [adapter]);

  // 读取网站字幕
  useEffect(() => {
    if (!videoKey) {
      setStatus({ kind: 'hidden' });
      return;
    }
    const cached = cache.get(videoKey);
    if (cached) {
      setStatus({ kind: 'ready', transcript: cached });
      return;
    }
    const ctrl = new AbortController();
    setStatus({ kind: 'loading' });
    adapter.load(videoKey, ctrl.signal).then(
      (t) => {
        if (ctrl.signal.aborted) return;
        cache.set(videoKey, t);
        setStatus({ kind: 'ready', transcript: t });
      },
      (err: unknown) => {
        if (ctrl.signal.aborted) return;
        if (err instanceof NoCaptionsError) setStatus({ kind: 'empty' });
        else setStatus({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
      },
    );
    return () => ctrl.abort();
  }, [adapter, videoKey, reloadTick]);

  /** 不用缓存，重新向网站读一次字幕（译文没取到时用）。 */
  const reloadSite = () => {
    if (videoKey) cache.delete(videoKey);
    setReloadTick((n) => n + 1);
  };

  const { data, updateData } = useVideoData(videoKey);

  // 换视频时停掉进行中的 AI 任务（已完成的部分已保存）
  useEffect(() => () => aiCtrl.current?.abort(), [videoKey]);

  // 全屏时隐藏；跟随网站的深色模式
  useEffect(() => {
    const onFs = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    const obs = new MutationObserver(() => setDark(adapter.isDark()));
    const opts = { attributes: true, attributeFilter: ['dark', 'class', 'style'] };
    obs.observe(document.documentElement, opts);
    if (document.body) obs.observe(document.body, opts);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      obs.disconnect();
    };
  }, [adapter]);

  // 提示条几秒后自动消失
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(t);
  }, [toast]);

  const getVideo = useCallback(() => adapter.video(), [adapter]);
  const resize = useResize(settings.width, (w) => update({ width: w }));

  // 导入的字幕优先于网站字幕
  const siteTranscript = status.kind === 'ready' ? status.transcript : null;
  const transcript = data?.transcript ?? siteTranscript;
  const notes = data?.notes ?? [];

  /** 收藏 / 取消收藏一条字幕或摘要 */
  const toggleNote = useCallback(
    (source: 'cue' | 'summary', fields: Pick<Note, 'start' | 'text' | 'trans' | 'title'>) =>
      updateData((d) => {
        const same = (n: Note) => (n.source ?? 'cue') === source && n.start === fields.start;
        const next: Note[] = d.notes.some(same)
          ? d.notes.filter((n) => !same(n))
          : [
              ...d.notes,
              {
                id: `n_${source}_${fields.start}_${Date.now().toString(36)}`,
                source,
                ...fields,
                kind: 'idea',
                comment: '',
                createdAt: Date.now(),
              },
            ];
        return { ...d, notes: next };
      }),
    [updateData],
  );
  const onToggleNote = useCallback(
    (cue: Cue) => toggleNote('cue', { start: cue.start, text: cue.text, trans: cue.trans }),
    [toggleNote],
  );
  const onToggleSummaryNote = useCallback(
    (item: SummaryItem) =>
      toggleNote('summary', { start: item.start, title: item.title, text: item.summary }),
    [toggleNote],
  );

  if (status.kind === 'hidden' || fullscreen || !videoKey) return null;

  const theme = dark ? 'dark' : 'light';

  if (settings.collapsed) {
    return (
      <button
        type="button"
        class="launcher"
        data-theme={theme}
        title="展开字幕浮窗"
        onClick={() => update({ collapsed: false })}
      >
        字幕
      </button>
    );
  }

  const filename = safeFilename(adapter.title());
  // 在最新的字号上累加（连续快速点击也不会丢）
  const stepFont = (delta: number) =>
    setSettings((s) => {
      const next = { ...s, fontSize: clamp(s.fontSize + delta, MIN_FONT, MAX_FONT) };
      saveSettings(next);
      return next;
    });

  const actions = {
    copyPrompt: async (mode: PromptMode) => {
      if (!transcript) return;
      const tag = fileTag();
      rememberPromptTag(tag, videoKey);
      const prompt = buildPrompt({
        title: adapter.title(),
        url: adapter.timeUrl(videoKey, 0),
        cues: transcript.cues,
        lang: transcript.lang,
        tag,
        mode,
      });
      try {
        await copyText(prompt);
        setToast('复制成功！请粘贴至AI会话窗口');
      } catch {
        setToast('复制失败，请再点一次');
      }
    },
    /** AI 一键翻译 / 摘要：用后台代发的请求，翻好一块就显示一块；中途停止可接着续翻。 */
    runAi: async (mode: AiMode) => {
      if (!transcript || aiCtrl.current) return;
      try {
        const st = await aiMessage({ type: 'status' });
        if (!st.configured) {
          setAiStatus({ text: '还没有设置 AI：已为你打开设置页，填入 API Key 并保存后，再回来点一次。' });
          aiMessage({ type: 'openOptions' }).catch(() => {});
          return;
        }
      } catch (e) {
        setAiStatus({ text: (e as Error).message });
        return;
      }
      const ctrl = new AbortController();
      aiCtrl.current = ctrl;
      const signal = ctrl.signal;
      // 后台 Service Worker 空闲 30 秒会被回收，任务进行中定时发消息保活
      const ping = setInterval(() => aiMessage({ type: 'ping' }).catch(() => {}), 20_000);
      const title = adapter.title();
      const durationMs = (getVideo()?.duration || 0) * 1000;
      let src: Transcript = transcript;
      const done: string[] = [];
      try {
        if (mode !== 'summary') {
          const resume = src.source === 'ai' && !!src.aiPending;
          const lang = (src.lang || 'en').toLowerCase();
          const origIsZh = lang.startsWith('zh');
          const target = origIsZh ? 'en' : 'zh';
          // 重新翻译时丢掉旧译文（如 YouTube 机翻）；续翻时保留已翻好的
          let cues: Cue[] = resume ? src.cues : src.cues.map(({ trans: _t, ...c }) => c);
          let cur: Transcript = {
            ...src,
            videoKey,
            source: 'ai',
            aiPending: true,
            transLang: target,
            label: origIsZh ? '中文 + 英文（AI 翻译）' : `${LANG_NAMES[lang.split('-')[0]] ?? '原文'} + 中文（AI 翻译）`,
            cues,
          };
          // 第一块译好再替换显示：一开始就出错时，保留原来的字幕
          let shown = false;
          const r = await translateCues({
            cues,
            target,
            title,
            chat: aiChat,
            signal,
            onChunk: (m) => {
              cues = cues.map((c, i) => (m.has(i) ? { ...c, trans: m.get(i) } : c));
              cur = { ...cur, cues };
              const snap = cur;
              updateData((d) => ({ ...d, transcript: snap }));
              if (!shown) {
                shown = true;
                setTab('transcript');
              }
            },
            onProgress: (a, n) =>
              setAiStatus({ busy: true, text: `AI 翻译中：${a}/${n} 块${resume ? '（接着上次继续）' : ''}` }),
          });
          if (r.missed) {
            src = cur;
          } else {
            const { aiPending: _p, ...fin } = cur;
            src = fin;
            if (shown || resume) updateData((d) => ({ ...d, transcript: fin }));
          }
          done.push(
            r.missed
              ? `字幕 ${r.total - r.missed}/${r.total} 句（${r.missed} 句没译出，再点一次可补齐）`
              : `字幕 ${r.total} 句`,
          );
        }
        if (mode !== 'trans') {
          setAiStatus({ busy: true, text: 'AI 生成摘要中…' });
          const items = await summarizeCues({
            cues: src.cues,
            title,
            durationMs,
            chat: aiChat,
            signal,
            onProgress: (i, n) => {
              if (n > 1) setAiStatus({ busy: true, text: `AI 生成摘要中：${i + 1}/${n} 段…` });
            },
          });
          signal.throwIfAborted();
          updateData((d) => ({ ...d, summary: items }));
          setTab('summary');
          done.push(`摘要 ${items.length} 项`);
        }
        setAiStatus(null);
        setToast(`AI 完成：${done.join('，')}`);
      } catch (e) {
        if (signal.aborted) {
          setAiStatus(null);
          setToast('已停止，已完成的部分已保存');
        } else {
          const msg = e instanceof Error ? e.message : String(e);
          setAiStatus({ text: `AI 出错：${msg}${done.length ? `（已完成：${done.join('，')}）` : ''}` });
        }
      } finally {
        clearInterval(ping);
        if (aiCtrl.current === ctrl) aiCtrl.current = null;
      }
    },
    restoreSite: () => {
      updateData((d) => ({ ...d, transcript: undefined }));
      setToast('已恢复为网站字幕');
    },
  };

  const applyImport = (result: ImportResult): string => {
    const parts: string[] = [];
    // 只有中文的字幕（「摘要+中字校准」的结果）：合到现有字幕上
    // 以前误识别导入的字幕原文是空的，不能当底稿，改用网站字幕
    const base = transcript && transcript.cues.some((c) => c.text) ? transcript : siteTranscript;
    const chineseOnly = !!result.srt?.origIsCjk && !result.srt.hasTrans && !!base;
    updateData((d) => {
      const next = { ...d };
      if (result.srt && base && chineseOnly) {
        const origIsZh = base.lang.toLowerCase().startsWith('zh');
        next.transcript = {
          ...base,
          videoKey,
          source: 'import',
          transLang: origIsZh ? base.transLang : 'zh',
          label: origIsZh ? '中文（AI 校对）' : `${LANG_NAMES[base.lang.split('-')[0]] ?? '原文'} + 中文（AI 校准）`,
          cues: applyChineseCues(base.cues, result.srt.cues, origIsZh),
        };
      } else if (result.srt) {
        const zh = result.srt.origIsCjk;
        next.transcript = {
          videoKey,
          source: 'import',
          lang: zh ? 'zh' : 'en',
          transLang: result.srt.hasTrans ? (zh ? 'en' : 'zh') : undefined,
          label: '导入的字幕',
          cues: mergeCues(result.srt.cues),
        };
      }
      if (result.summary) next.summary = result.summary;
      return next;
    });
    if (result.srt) parts.push(`${chineseOnly ? '中文字幕' : '字幕'} ${result.srt.cues.length} 句`);
    if (result.summary) parts.push(`摘要 ${result.summary.length} 项`);
    if (result.summary) setTab('summary');
    else if (result.srt) setTab('transcript');
    return parts.length ? `已导入：${parts.join('、')}` : '';
  };

  return (
    <aside
      class="panel"
      data-theme={theme}
      style={{ width: `${resize.width}px`, '--fs': `${settings.fontSize}px` }}
      onKeyDown={stopIfTyping}
      onKeyUp={stopIfTyping}
      onKeyPress={stopIfTyping}
    >
      <div class="resize" onPointerDown={resize.onPointerDown} title="拖动调整宽度" />
      <header>
        <nav class="tabs" role="tablist">
          {TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              class={tab === id ? 'on' : ''}
              onClick={() => setTab(id)}
            >
              {label}
              {id === 'notes' && notes.length > 0 && <span class="badge">{notes.length}</span>}
            </button>
          ))}
        </nav>
        <FontSize onStep={stepFont} />
        <Menu
          aiBusy={!!aiStatus?.busy}
          onAi={actions.runAi}
          onAiStop={() => aiCtrl.current?.abort()}
          onAiSettings={() => aiMessage({ type: 'openOptions' }).catch((e) => setAiStatus({ text: e.message }))}
          hasTranscript={!!transcript}
          imported={!!data?.transcript}
          onImport={() => setImporting(true)}
          onCopySummary={() => actions.copyPrompt('summary')}
          onCopyCalibrate={() => actions.copyPrompt('calibrate')}
          onRestoreSite={actions.restoreSite}
        />
        <button
          type="button"
          class="icon"
          title="收起"
          aria-label="收起字幕浮窗"
          onClick={() => update({ collapsed: true })}
        >
          ⟩
        </button>
      </header>

      {transcript && tab === 'transcript' && (
        <div class="source">
          <span class="source-label" title={transcript.label}>
            {transcript.label}
          </span>
          {transcript.source === 'site' && (
            <button type="button" class="reload" title="重新载入字幕" aria-label="重新载入字幕" onClick={reloadSite}>
              ↻
            </button>
          )}
        </div>
      )}

      {toast && (
        <div class="toast" role="status">
          {toast}
        </div>
      )}

      {aiStatus && (
        <div class="ai-status" role="status">
          <span>{aiStatus.text}</span>
          <button
            type="button"
            title={aiStatus.busy ? '停止 AI 任务' : '关闭'}
            aria-label={aiStatus.busy ? '停止 AI 任务' : '关闭'}
            onClick={() => (aiStatus.busy ? aiCtrl.current?.abort() : setAiStatus(null))}
          >
            {aiStatus.busy ? '停止' : '×'}
          </button>
        </div>
      )}

      {tab === 'transcript' && (
        <>
          {transcript && (
            <Toolbar
              lang={transcript.lang}
              transLang={transcript.transLang}
              mode={settings.langMode}
              onMode={(m) => update({ langMode: m })}
            />
          )}
          {!transcript && status.kind === 'loading' && <p class="state">正在读取字幕…</p>}
          {!transcript && status.kind === 'empty' && (
            <p class="state">这个视频没有字幕。可以点 ⋯ → 导入，导入 SRT 字幕文件。</p>
          )}
          {!transcript && status.kind === 'error' && (
            <div class="state">
              <p>{status.message}</p>
              <button type="button" class="retry" onClick={reloadSite}>
                重试
              </button>
            </div>
          )}
          {transcript && (
            <TranscriptTab
              key={`${transcript.videoKey}:${transcript.source}`}
              cues={transcript.cues}
              mode={settings.langMode}
              getVideo={getVideo}
              notedStarts={startsOf(notes, 'cue')}
              onToggleNote={onToggleNote}
            />
          )}
        </>
      )}

      {tab === 'summary' && (
        <SummaryTab
          key={videoKey}
          items={data?.summary}
          getVideo={getVideo}
          notedStarts={startsOf(notes, 'summary')}
          onToggleNote={onToggleSummaryNote}
        />
      )}

      {tab === 'notes' && (
        <NotesTab
          notes={notes}
          getVideo={getVideo}
          onChange={(next) => updateData((d) => ({ ...d, notes: next }))}
          onExport={() =>
            downloadText(
              `${filename}_notes.md`,
              notesToMarkdown(adapter.title(), adapter.timeUrl(videoKey, 0), notes, (ms) =>
                adapter.timeUrl(videoKey, ms),
              ),
              'text/markdown',
            )
          }
        />
      )}

      {importing && (
        <ImportDialog
          videoKey={videoKey}
          durationMs={(getVideo()?.duration || 0) * 1000}
          onApply={applyImport}
          onClose={() => setImporting(false)}
        />
      )}
    </aside>
  );
}

/**
 * 当前视频的导入数据和笔记：切换视频时读取，修改后稍等片刻再保存（连续打字只存一次）。
 * 离开页面或切换视频时，立刻保存还没存的修改，避免丢失。
 */
function useVideoData(videoKey: string | null) {
  const [data, setData] = useState<VideoData | null>(null);
  const pending = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; data: VideoData }>());

  const flush = useCallback((key?: string) => {
    for (const [k, p] of pending.current) {
      if (key && k !== key) continue;
      clearTimeout(p.timer);
      pending.current.delete(k);
      saveVideoData(k, p.data);
    }
  }, []);

  useEffect(() => {
    const onHide = () => flush();
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, [flush]);

  useEffect(() => {
    setData(null);
    if (!videoKey) return;
    let live = true;
    loadVideoData(videoKey).then((d) => live && setData(d));
    return () => {
      live = false;
      flush(videoKey);
    };
  }, [videoKey, flush]);

  const updateData = useCallback(
    (fn: (d: VideoData) => VideoData) => {
      if (!videoKey) return;
      setData((prev) => {
        const next = fn(prev ?? { notes: [] });
        clearTimeout(pending.current.get(videoKey)?.timer);
        pending.current.set(videoKey, {
          data: next,
          timer: setTimeout(() => flush(videoKey), 300),
        });
        return next;
      });
    },
    [videoKey, flush],
  );

  return { data, updateData };
}

function startsOf(notes: Note[], source: 'cue' | 'summary'): Set<number> {
  return new Set(notes.filter((n) => (n.source ?? 'cue') === source).map((n) => n.start));
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/** 在输入框里打字时，不让按键冒泡到网站的快捷键（空格暂停、F 全屏等）。 */
function stopIfTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) e.stopPropagation();
}

/** 拖动浮窗左边缘调整宽度，松手时保存。 */
function useResize(saved: number, onDone: (w: number) => void) {
  // 以前保存的宽度可能小于现在的最小宽度
  const [width, setWidth] = useState(clamp(saved, MIN_WIDTH, MAX_WIDTH));
  const dragging = useRef(false);
  useEffect(() => {
    if (!dragging.current) setWidth(clamp(saved, MIN_WIDTH, MAX_WIDTH));
  }, [saved]);

  const onPointerDown = (e: PointerEvent) => {
    e.preventDefault();
    dragging.current = true;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    let w = width;
    const move = (ev: PointerEvent) => {
      w = clamp(window.innerWidth - ev.clientX - 12, MIN_WIDTH, MAX_WIDTH);
      setWidth(w);
    };
    const up = () => {
      dragging.current = false;
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      onDone(w);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };

  return { width, onPointerDown };
}
