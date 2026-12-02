// 设置页：选择 AI 服务商、填写接口地址、模型名和 API Key。

import { AI_NS, type AiConfig, type AiResponse } from '../background/protocol';

interface Preset {
  name: string;
  baseUrl: string;
  model: string;
  keyUrl: string;
}

// 预置的接口地址都已写进 manifest 的 host_permissions；「其他」在保存时再申请权限。
const PRESETS: Record<string, Preset> = {
  deepseek: { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', keyUrl: 'https://platform.deepseek.com/api_keys' },
  qwen: { name: '通义千问（阿里云百炼）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', keyUrl: 'https://bailian.console.aliyun.com/' },
  kimi: { name: 'Kimi（月之暗面）', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-32k', keyUrl: 'https://platform.moonshot.cn/console/api-keys' },
  zhipu: { name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys' },
  openai: { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', keyUrl: 'https://platform.openai.com/api-keys' },
  custom: { name: '其他（OpenAI 兼容接口）', baseUrl: '', model: '', keyUrl: '' },
};

const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const provider = $<HTMLSelectElement>('provider');
const msg = (text: string, cls = '') => {
  const el = $('msg');
  el.textContent = text;
  el.className = cls;
};

for (const [id, p] of Object.entries(PRESETS)) {
  const o = document.createElement('option');
  o.value = id;
  o.textContent = p.name;
  provider.append(o);
}

function showHints() {
  const p = PRESETS[provider.value];
  const keyHint = $('keyHint');
  keyHint.textContent = '';
  if (p.keyUrl) {
    const a = document.createElement('a');
    a.href = p.keyUrl;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = `${p.name} 控制台`;
    keyHint.append('到 ', a, ' 创建 API Key，复制后粘贴到这里。');
  } else {
    keyHint.textContent = '填写服务商给你的 API Key。';
  }
  $('modelHint').textContent = p.model ? `默认 ${p.model}；服务商更新了模型名时，直接改这里即可。` : '';
}

provider.addEventListener('change', () => {
  const p = PRESETS[provider.value];
  if (p.baseUrl) $('baseUrl').value = p.baseUrl;
  if (p.model) $('model').value = p.model;
  showHints();
});

$('toggleKey').addEventListener('click', () => {
  const k = $('apiKey');
  const show = k.type === 'password';
  k.type = show ? 'text' : 'password';
  $('toggleKey').textContent = show ? '隐藏' : '显示';
});

function read(): AiConfig {
  return {
    provider: provider.value,
    baseUrl: $('baseUrl').value.trim(),
    model: $('model').value.trim(),
    apiKey: $('apiKey').value.trim(),
  };
}

/** 检查填写并申请接口地址的访问权限。必须在点击事件里同步调用 request（不能先 await 别的）。 */
async function validate(cfg: AiConfig): Promise<void> {
  if (!cfg.baseUrl || !cfg.model || !cfg.apiKey) throw new Error('接口地址、模型名、API Key 都要填');
  let origin: string;
  try {
    origin = new URL(cfg.baseUrl).origin + '/*';
  } catch {
    throw new Error('接口地址格式不对');
  }
  // 已授权（含 manifest 里预置的地址）时立即返回 true，不弹窗
  const ok = await chrome.permissions.request({ origins: [origin] });
  if (!ok) throw new Error('没有获得访问该接口地址的权限');
}

$('save').addEventListener('click', async () => {
  const cfg = read();
  try {
    await validate(cfg);
  } catch (e) {
    msg((e as Error).message, 'err');
    return;
  }
  await chrome.storage.local.set({ ai: cfg });
  msg('已保存。回到视频页即可使用（无需刷新）。', 'ok');
});

$('test').addEventListener('click', async () => {
  const cfg = read();
  try {
    await validate(cfg);
  } catch (e) {
    msg((e as Error).message, 'err');
    return;
  }
  const btn = $<HTMLButtonElement>('test');
  btn.disabled = true;
  msg('测试中…');
  chrome.runtime.sendMessage(
    { ns: AI_NS, type: 'chat', cfg, json: false, messages: [{ role: 'user', content: '请只回复两个字：连通' }] },
    (r: AiResponse | undefined) => {
      btn.disabled = false;
      if (chrome.runtime.lastError) return msg(chrome.runtime.lastError.message ?? '失败', 'err');
      if (r?.ok) msg(`连接成功，模型回复：${String(r.content).slice(0, 20)}（记得点保存）`, 'ok');
      else msg(r?.error || '失败', 'err');
    },
  );
});

chrome.storage.local.get('ai').then(({ ai }) => {
  const c = (ai as Partial<AiConfig> | undefined) ?? {};
  provider.value = c.provider && PRESETS[c.provider] ? c.provider : 'deepseek';
  const p = PRESETS[provider.value];
  $('baseUrl').value = c.baseUrl ?? p.baseUrl;
  $('model').value = c.model ?? p.model;
  $('apiKey').value = c.apiKey ?? '';
  showHints();
});
