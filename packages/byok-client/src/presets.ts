export interface ByokProviderPreset {
  id: string;
  label: string;
  provider: string;
  endpointUrl: string;
  defaultModel: string;
  isLocal: boolean;
  apiKeyOptional: boolean;
  estInputCnyPer1kTokens: number;
  estOutputCnyPer1kTokens: number;
  note: string;
}

export const BYOK_PRESETS: ByokProviderPreset[] = [
  {
    id: "deepseek",
    label: "DeepSeek 官方",
    provider: "DeepSeek",
    endpointUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    isLocal: false,
    apiKeyOptional: false,
    estInputCnyPer1kTokens: 0.002,
    estOutputCnyPer1kTokens: 0.008,
    note: "性价比高，需自有 DeepSeek API Key",
  },
  {
    id: "openai",
    label: "OpenAI",
    provider: "OpenAI",
    endpointUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    isLocal: false,
    apiKeyOptional: false,
    estInputCnyPer1kTokens: 0.0011,
    estOutputCnyPer1kTokens: 0.0044,
    note: "标准 OpenAI 接口，需自有 API Key",
  },
  {
    id: "moonshot",
    label: "Moonshot Kimi",
    provider: "Moonshot",
    endpointUrl: "https://api.moonshot.cn/v1",
    defaultModel: "moonshot-v1-8k",
    isLocal: false,
    apiKeyOptional: false,
    estInputCnyPer1kTokens: 0.012,
    estOutputCnyPer1kTokens: 0.012,
    note: "中文长文友好，需自有 Kimi API Key",
  },
  {
    id: "siliconflow",
    label: "硅基流动 SiliconFlow",
    provider: "SiliconFlow",
    endpointUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "Qwen/Qwen2.5-7B-Instruct",
    isLocal: false,
    apiKeyOptional: false,
    estInputCnyPer1kTokens: 0.0005,
    estOutputCnyPer1kTokens: 0.001,
    note: "聚合开源模型，需自有 API Key",
  },
  {
    id: "ollama",
    label: "本机 Ollama（离线零费）",
    provider: "Ollama (Local)",
    endpointUrl: "http://127.0.0.1:11434/v1",
    defaultModel: "qwen2.5:7b",
    isLocal: true,
    apiKeyOptional: true,
    estInputCnyPer1kTokens: 0,
    estOutputCnyPer1kTokens: 0,
    note: "仅调用本机 127.0.0.1:11434，数据不出本机、无需 API Key",
  },
  {
    id: "lmstudio",
    label: "本机 LM Studio（离线零费）",
    provider: "LM Studio (Local)",
    endpointUrl: "http://127.0.0.1:1234/v1",
    defaultModel: "local-model",
    isLocal: true,
    apiKeyOptional: true,
    estInputCnyPer1kTokens: 0,
    estOutputCnyPer1kTokens: 0,
    note: "仅调用本机 127.0.0.1:1234，数据不出本机、无需 API Key",
  },
  {
    id: "custom",
    label: "自定义 OpenAI-Compatible",
    provider: "OpenAI-Compatible",
    endpointUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    isLocal: false,
    apiKeyOptional: false,
    estInputCnyPer1kTokens: 0.002,
    estOutputCnyPer1kTokens: 0.006,
    note: "仅允许 https:// 或显式本机 127.0.0.1 / localhost",
  },
];
