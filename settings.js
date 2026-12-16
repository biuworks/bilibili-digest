/** 共享的非机密配置：默认值、厂商预设与校验逻辑。密钥由 options.js 写入存储。 */
var BILI_SETTINGS = (() => {
  const STORAGE_KEY = "bili_digest_settings";

  // 只做两种协议：「OpenAI 兼容」是事实标准，Anthropic 是唯一值得单独适配的例外。
  const PROTOCOLS = Object.freeze({
    OPENAI: "openai",
    ANTHROPIC: "anthropic",
  });

  // 只预置 protocol 和 baseUrl；model 故意留空——模型名换代很快，
  // 写死等于埋一个过期默认值，设置页有「拉取模型列表」兜底。
  const PRESETS = Object.freeze([
    {
      id: "deepseek",
      label: "DeepSeek",
      protocol: PROTOCOLS.OPENAI,
      baseUrl: "https://api.deepseek.com",
      // 唯一预置模型：本项目已实测验证过。
      model: "deepseek-v4-flash",
      docsUrl: "https://platform.deepseek.com/api_keys",
    },
    {
      id: "openai",
      label: "OpenAI",
      protocol: PROTOCOLS.OPENAI,
      baseUrl: "https://api.openai.com/v1",
      model: "",
      docsUrl: "https://platform.openai.com/api-keys",
    },
    {
      id: "anthropic",
      label: "Anthropic Claude",
      protocol: PROTOCOLS.ANTHROPIC,
      baseUrl: "https://api.anthropic.com",
      model: "",
      docsUrl: "https://console.anthropic.com/settings/keys",
    },
    {
      id: "gemini",
      label: "Google Gemini（OpenAI 兼容端点）",
      protocol: PROTOCOLS.OPENAI,
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "",
      docsUrl: "https://aistudio.google.com/apikey",
    },
    {
      id: "moonshot",
      label: "月之暗面 Kimi",
      protocol: PROTOCOLS.OPENAI,
      baseUrl: "https://api.moonshot.cn/v1",
      model: "",
      docsUrl: "https://platform.moonshot.cn/console/api-keys",
    },
    {
      id: "zhipu",
      label: "智谱 GLM",
      protocol: PROTOCOLS.OPENAI,
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      model: "",
      docsUrl: "https://open.bigmodel.cn/usercenter/apikeys",
    },
    {
      id: "dashscope",
      label: "阿里云百炼（通义千问）",
      protocol: PROTOCOLS.OPENAI,
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "",
      docsUrl: "https://bailian.console.aliyun.com/",
    },
    {
      id: "siliconflow",
      label: "硅基流动 SiliconFlow",
      protocol: PROTOCOLS.OPENAI,
      baseUrl: "https://api.siliconflow.cn/v1",
      model: "",
      docsUrl: "https://cloud.siliconflow.cn/account/ak",
    },
    {
      id: "openrouter",
      label: "OpenRouter",
      protocol: PROTOCOLS.OPENAI,
      baseUrl: "https://openrouter.ai/api/v1",
      model: "",
      docsUrl: "https://openrouter.ai/keys",
    },
    {
      id: "ollama",
      label: "本地 Ollama",
      protocol: PROTOCOLS.OPENAI,
      baseUrl: "http://localhost:11434/v1",
      model: "",
      docsUrl: "https://ollama.com/",
    },
    {
      id: "custom",
      label: "自定义",
      protocol: PROTOCOLS.OPENAI,
      baseUrl: "",
      model: "",
      docsUrl: "",
    },
  ]);

  const DEFAULT_PRESET = PRESETS[0];
  const CUSTOM_PRESET_ID = "custom";

  // 并发上限压在 8：再高容易撞限流；超时上限 10 分钟是为了照顾本地推理。
  const LIMITS = Object.freeze({
    concurrency: Object.freeze({ min: 1, max: 8, default: 3 }),
    timeoutSeconds: Object.freeze({ min: 30, max: 600, default: 120 }),
    analysisOverlapChars: Object.freeze({ min: 0, max: 2000, default: 400 }),
    uiFontScale: Object.freeze({ min: 80, max: 160, default: 100 }),
  });

  const ANALYSIS_CHUNK_MODES = Object.freeze({
    auto: Object.freeze({ maxChars: 6000, singleChars: 8000 }),
    short: Object.freeze({ maxChars: 3500, singleChars: 3500 }),
    long: Object.freeze({ maxChars: 12000, singleChars: 14000 }),
  });

  // 外观预设。高饱和色直接拿来当文字对比度不达标，所以每套色板在
  // theme.css 里拆成「填充色」和「文字安全色」两档、按明暗模式各配一套，
  // 这里不存那两组色值，避免两处失同步。swatch 是浅色填充档，底色固定为
  // 浅色的场景（设置页色板圆点、播放页按钮）从这取值。
  const ACCENT_THEMES = Object.freeze({
    pink: Object.freeze({ label: "B站粉", swatch: "#fb7299" }),
    indigo: Object.freeze({ label: "靛蓝", swatch: "#4c6ef5" }),
    teal: Object.freeze({ label: "松石绿", swatch: "#12b886" }),
    amber: Object.freeze({ label: "琥珀", swatch: "#f76707" }),
    violet: Object.freeze({ label: "雾紫", swatch: "#845ef7" }),
  });

  const THEME_MODES = Object.freeze({
    SYSTEM: "system",
    LIGHT: "light",
    DARK: "dark",
  });

  // 文字浓度只调「阅读正文」（概览摘要、金句、字幕译文等）：
  // soft 是改动前的柔和灰，clear 让正文回到全对比度（默认），
  // high 面向低视力用户，在 clear 之上再加一档字重。
  const TEXT_DENSITIES = Object.freeze({
    SOFT: "soft",
    CLEAR: "clear",
    HIGH: "high",
  });

  // 推理强度按能力设：同一档位喂给「顺句」和「问答」是两种代价。
  // off 等于今天的请求形状；存 off 等于没自定义，不落盘。
  // 档位怎么落到请求体，见 lib/ai-provider.js 的 buildChatRequest。
  const REASONING_EFFORTS = Object.freeze({
    OFF: "off",
    LOW: "low",
    MEDIUM: "medium",
    HIGH: "high",
  });

  const REASONING_EFFORT_VALUES = Object.freeze(Object.values(REASONING_EFFORTS));

  const DEFAULTS = Object.freeze({
    presetId: DEFAULT_PRESET.id,
    protocol: DEFAULT_PRESET.protocol,
    aiApiKey: "",
    aiBaseUrl: DEFAULT_PRESET.baseUrl,
    aiModel: DEFAULT_PRESET.model,
    aiConcurrency: LIMITS.concurrency.default,
    aiTimeoutSeconds: LIMITS.timeoutSeconds.default,
    analysisChunkMode: "auto",
    analysisOverlapChars: LIMITS.analysisOverlapChars.default,
    uiFontScale: LIMITS.uiFontScale.default,
    accentTheme: "pink",
    themeMode: THEME_MODES.SYSTEM,
    textDensity: TEXT_DENSITIES.CLEAR,
    // 各能力自定义系统提示词：{ "analysis.md": "..." }；缺 key / 空串 = 未自定义。
    // 缺省切勿把内置全文写入存储。
    customSystemPrompts: Object.freeze({}),
    // 各能力推理强度：{ "qa.md": "high" }；缺 key 或 off = 维持今天的请求形状。
    customReasoningEffort: Object.freeze({}),
    // 字幕轨优先级：人工中文 > 人工英文 > AI（见 lib/bili-api.js）。
    // 有人工轨时选轨会先丢掉 AI，所以机翻中文不会压过人工外文。
    subtitleLangPreference: Object.freeze([
      "zh-Hans",
      "zh-Hant",
      "zh",
      "zh-CN",
      "en",
      "en-US",
      "ai-zh",
      "ai-en",
    ]),
  });

  const LANG_CODE_PATTERN = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{2,8})*$/;

  const LEGACY_UI_FONT_SCALES = Object.freeze({
    default: 100,
    large: 115,
    xlarge: 125,
  });

  function normalizeUiFontScale(source) {
    if (source && typeof source === "object") {
      if (source.uiFontScale != null && source.uiFontScale !== "") {
        return clampNumber(source.uiFontScale, LIMITS.uiFontScale);
      }
      if (Object.hasOwn(LEGACY_UI_FONT_SCALES, source.uiFontSize)) {
        return LEGACY_UI_FONT_SCALES[source.uiFontSize];
      }
      return LIMITS.uiFontScale.default;
    }
    return clampNumber(source, LIMITS.uiFontScale);
  }

  function applyUiFontScale(
    scale,
    root = typeof document !== "undefined" ? document.documentElement : null,
  ) {
    const value = normalizeUiFontScale(scale);
    if (root?.style?.setProperty) {
      root.style.setProperty("--ui-font-zoom", String(value / 100));
    }
    return value;
  }

  // 「跟随系统」在这里解析成具体明暗：CSS 里暗色变量挂两套选择器——
  // 一套给 media query（JS 生效前的首屏兜底），一套给这里写下的
  // data-theme-mode。resolveThemeMode 没有浏览器环境时按浅色处理。
  function resolveThemeMode(mode = DEFAULTS.themeMode) {
    if (mode === THEME_MODES.LIGHT) return "light";
    if (mode === THEME_MODES.DARK) return "dark";
    const prefersDark =
      typeof matchMedia === "function" &&
      matchMedia("(prefers-color-scheme: dark)").matches;
    return prefersDark ? "dark" : "light";
  }

  // 外观三项都落在 html 的 data 属性上，由 theme.css 按属性切换变量。
  function applyAppearance(
    settings,
    root = typeof document !== "undefined" ? document.documentElement : null,
  ) {
    const normalized = normalize(settings);
    if (root?.dataset) {
      root.dataset.accentTheme = normalized.accentTheme;
      root.dataset.themeMode = resolveThemeMode(normalized.themeMode);
      root.dataset.textDensity = normalized.textDensity;
    }
    return normalized;
  }

  function clampNumber(value, { min, max, default: fallback }) {
    // 空值不能交给 Number()——它把 null 和 "" 都算作 0，「没配过」会被夹成下界。
    if (value === null || value === undefined || value === "") return fallback;

    const number = Math.floor(Number(value));
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
  }

  function normalizeLangPreference(input) {
    if (!Array.isArray(input)) return [...DEFAULTS.subtitleLangPreference];
    const cleaned = input
      .map((lang) => (typeof lang === "string" ? lang.trim() : ""))
      .filter((lang) => LANG_CODE_PATTERN.test(lang))
      .slice(0, 20);
    return cleaned.length ? cleaned : [...DEFAULTS.subtitleLangPreference];
  }

  const SYSTEM_PROMPT_MAX = 50000;
  // reasoningAdvice 只给界面一句取向提示，不参与任何判断：
  // 理解类抬档有收益（仍默认关），改写类抬档只是多等一会儿。
  const SYSTEM_PROMPT_CAPABILITIES = Object.freeze([
    Object.freeze({
      id: "analysis",
      file: "analysis.md",
      label: "概览",
      reasoningAdvice: "raise",
    }),
    Object.freeze({
      id: "translation",
      file: "translation.md",
      label: "翻译",
      reasoningAdvice: "keep-off",
    }),
    Object.freeze({
      id: "punctuate",
      file: "punctuate.md",
      label: "顺句",
      reasoningAdvice: "keep-off",
    }),
    Object.freeze({
      id: "explain",
      file: "explain.md",
      label: "划词解释",
      reasoningAdvice: "raise",
    }),
    Object.freeze({
      id: "note-cleanup",
      file: "note-cleanup.md",
      label: "笔记整理",
      reasoningAdvice: "keep-off",
    }),
    Object.freeze({
      id: "note-refine",
      file: "note-refine.md",
      label: "笔记优化",
      reasoningAdvice: "keep-off",
    }),
    Object.freeze({
      id: "qa",
      file: "qa.md",
      label: "问答",
      reasoningAdvice: "raise",
    }),
  ]);
  const SYSTEM_PROMPT_FILES = Object.freeze(
    SYSTEM_PROMPT_CAPABILITIES.map((item) => item.file),
  );

  function normalizeOneSystemPrompt(input) {
    if (typeof input !== "string") return "";
    const trimmed = input.trim();
    if (!trimmed) return "";
    return trimmed.slice(0, SYSTEM_PROMPT_MAX);
  }

  // 兼容旧字段 analysisSystemPrompt → 并入 analysis.md。
  function normalizeCustomSystemPrompts(source = {}) {
    const out = {};
    // 先取值再判空：typeof null 也是 "object"，存储被写坏时不能让整条读取路径抛异常。
    const raw = source ? source.customSystemPrompts : undefined;
    const rawMap = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    for (const file of SYSTEM_PROMPT_FILES) {
      const value = normalizeOneSystemPrompt(rawMap[file]);
      if (value) out[file] = value;
    }
    if (!out["analysis.md"]) {
      const legacy = normalizeOneSystemPrompt(source ? source.analysisSystemPrompt : undefined);
      if (legacy) out["analysis.md"] = legacy;
    }
    return out;
  }

  function getCustomSystemPrompt(settings, fileName) {
    const map = normalize(settings).customSystemPrompts;
    return normalizeOneSystemPrompt(map?.[fileName]);
  }

  function hasCustomSystemPrompt(settings, fileName) {
    return Boolean(getCustomSystemPrompt(settings, fileName));
  }

  function normalizeOneReasoningEffort(input) {
    if (typeof input !== "string") return "";
    const value = input.trim().toLowerCase();
    return REASONING_EFFORT_VALUES.includes(value) ? value : "";
  }

  // 与 customSystemPrompts 同构：只认已知能力文件，未知档位落回内置行为。
  function normalizeCustomReasoningEffort(source = {}) {
    const out = {};
    // 先取值再判空：typeof null 也是 "object"，直接下标会抛。
    const raw = source && source.customReasoningEffort;
    const rawMap =
      raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    for (const file of SYSTEM_PROMPT_FILES) {
      const value = normalizeOneReasoningEffort(rawMap[file]);
      // off 就是内置行为，没必要占用存储位。
      if (value && value !== REASONING_EFFORTS.OFF) out[file] = value;
    }
    return out;
  }

  function getReasoningEffort(settings, fileName) {
    const map = normalize(settings).customReasoningEffort;
    return normalizeOneReasoningEffort(map?.[fileName]) || REASONING_EFFORTS.OFF;
  }

  // 备份合并：缺字段或空字符串都不覆盖本机已有自定义。
  function mergeCustomSystemPrompts(existing, incoming) {
    const base = normalizeCustomSystemPrompts({ customSystemPrompts: existing || {} });
    if (incoming == null) return base;
    if (typeof incoming === "string") {
      // 旧备份单字段
      const legacy = normalizeOneSystemPrompt(incoming);
      if (legacy) base["analysis.md"] = legacy;
      return base;
    }
    if (typeof incoming !== "object" || Array.isArray(incoming)) return base;
    for (const file of SYSTEM_PROMPT_FILES) {
      if (!Object.prototype.hasOwnProperty.call(incoming, file)) continue;
      const next = normalizeOneSystemPrompt(incoming[file]);
      if (!next) continue; // 空不冲掉
      base[file] = next;
    }
    return base;
  }

  // 旧 API 兼容（测试/调用方）
  function normalizeAnalysisSystemPrompt(input) {
    return normalizeOneSystemPrompt(input);
  }
  function hasCustomAnalysisSystemPrompt(settings = {}) {
    return hasCustomSystemPrompt(settings, "analysis.md");
  }
  function mergeAnalysisSystemPrompt(existing, incoming) {
    if (incoming == null) return normalizeOneSystemPrompt(existing);
    if (typeof incoming !== "string") return normalizeOneSystemPrompt(existing);
    const next = incoming.trim();
    if (!next) return normalizeOneSystemPrompt(existing);
    return next.slice(0, SYSTEM_PROMPT_MAX);
  }

  const presetById = (id) => PRESETS.find((preset) => preset.id === id) || null;

  // Chrome 的 match pattern 不支持 IPv6 字面量，这类地址在权限系统里
  // 申请不到授权——放行只会让用户在「申请权限失败」上走进死胡同（Ollama 在
  // IPv6 机器上的横幅就打印 [::1]）。回环一律引导走 localhost / 127.0.0.1。
  const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

  // 密钥会随请求发到这个地址。明文 http 不再拦截（内网/远端推理服务可能
  // 只有 http），改为返回 warning 交由设置页提示风险；保留硬性拒绝的只有
  // IPv6 字面量与 0.0.0.0——前者 Chrome 平台申请不到权限，后者是监听地址
  // 不是访问地址，拦下来给出引导反而是更清楚的报错。
  function validateBaseUrl(input, protocol = PROTOCOLS.OPENAI) {
    const text = String(input || "").trim();
    if (!text) return { ok: false, error: "请填写 API 地址。" };

    let parsed;
    try {
      parsed = new URL(text);
    } catch (error) {
      return { ok: false, error: "API 地址不是合法的 URL。" };
    }

    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { ok: false, error: "API 地址必须以 http:// 或 https:// 开头。" };
    }
    if (parsed.hostname.includes(":")) {
      return {
        ok: false,
        error: "Chrome 的权限系统不支持 IPv6 字面量地址，请改用 localhost 或 127.0.0.1。",
      };
    }
    if (parsed.hostname === "0.0.0.0") {
      return {
        ok: false,
        error: "0.0.0.0 是监听地址，不是访问地址；本机服务请改用 localhost 或 127.0.0.1。",
      };
    }
    const warning =
      parsed.protocol === "http:" && !LOCAL_HOSTS.has(parsed.hostname)
        ? "该地址使用明文 http，API 密钥将不经加密传输，有被窃取的风险。"
        : null;

    // 用户常常直接把文档里的完整端点粘进来。与其报错，不如把它还原成 base。
    let pathname = parsed.pathname.replace(/\/+$/, "");
    for (const suffix of ["/chat/completions", "/v1/messages", "/messages"]) {
      if (pathname.endsWith(suffix)) {
        pathname = pathname.slice(0, -suffix.length);
        break;
      }
    }
    // Anthropic 的端点自带 /v1，base 里再留一个会拼成 /v1/v1/messages。
    if (protocol === PROTOCOLS.ANTHROPIC && pathname.endsWith("/v1")) {
      pathname = pathname.slice(0, -3);
    }

    const url = `${parsed.origin}${pathname}`;
    return warning
      ? { ok: true, url, origin: `${parsed.origin}/`, warning }
      : { ok: true, url, origin: `${parsed.origin}/` };
  }

  // 申请 host 权限时用的来源，形如 https://api.deepseek.com/。
  function originOf(baseUrl) {
    const result = validateBaseUrl(baseUrl);
    return result.ok ? result.origin : null;
  }

  function chatCompletionsUrl(settings) {
    const { aiBaseUrl, protocol } = normalize(settings);
    const base = validateBaseUrl(aiBaseUrl, protocol);
    if (!base.ok) return null;
    return protocol === PROTOCOLS.ANTHROPIC
      ? `${base.url}/v1/messages`
      : `${base.url}/chat/completions`;
  }

  function modelsUrl(settings) {
    const { aiBaseUrl, protocol } = normalize(settings);
    const base = validateBaseUrl(aiBaseUrl, protocol);
    if (!base.ok) return null;
    return protocol === PROTOCOLS.ANTHROPIC
      ? `${base.url}/v1/models`
      : `${base.url}/models`;
  }

  function normalize(input = {}) {
    const source = input && typeof input === "object" ? input : {};

    const preset = presetById(source.presetId) || DEFAULT_PRESET;
    const isCustom = preset.id === CUSTOM_PRESET_ID;

    // 选了具体厂商时，协议和地址完全由预设说了算——厂商换域名时老用户跟着
    // 升级走，而不是被存储里的旧值钉死。
    const protocol = !isCustom
      ? preset.protocol
      : Object.values(PROTOCOLS).includes(source.protocol)
        ? source.protocol
        : preset.protocol;

    const rawBaseUrl = !isCustom
      ? preset.baseUrl
      : typeof source.aiBaseUrl === "string" && source.aiBaseUrl.trim()
        ? source.aiBaseUrl.trim()
        : preset.baseUrl;
    const rawModel =
      typeof source.aiModel === "string" && source.aiModel.trim()
        ? source.aiModel.trim()
        : preset.model;
    // 整理不通过就原样保留，让设置页把错误指出来，而不是悄悄改回默认值。
    const checked = validateBaseUrl(rawBaseUrl, protocol);

    return {
      presetId: preset.id,
      protocol,
      aiApiKey: typeof source.aiApiKey === "string" ? source.aiApiKey.trim() : "",
      aiBaseUrl: checked.ok ? checked.url : rawBaseUrl,
      aiModel: rawModel.slice(0, 200),
      aiConcurrency: clampNumber(source.aiConcurrency, LIMITS.concurrency),
      aiTimeoutSeconds: clampNumber(source.aiTimeoutSeconds, LIMITS.timeoutSeconds),
      analysisChunkMode: Object.hasOwn(ANALYSIS_CHUNK_MODES, source.analysisChunkMode)
        ? source.analysisChunkMode
        : DEFAULTS.analysisChunkMode,
      analysisOverlapChars: clampNumber(
        source.analysisOverlapChars,
        LIMITS.analysisOverlapChars,
      ),
      uiFontScale: normalizeUiFontScale(source),
      accentTheme: Object.hasOwn(ACCENT_THEMES, source.accentTheme)
        ? source.accentTheme
        : DEFAULTS.accentTheme,
      themeMode: Object.values(THEME_MODES).includes(source.themeMode)
        ? source.themeMode
        : DEFAULTS.themeMode,
      textDensity: Object.values(TEXT_DENSITIES).includes(source.textDensity)
        ? source.textDensity
        : DEFAULTS.textDensity,
      customSystemPrompts: normalizeCustomSystemPrompts(source),
      customReasoningEffort: normalizeCustomReasoningEffort(source),
      subtitleLangPreference: normalizeLangPreference(source.subtitleLangPreference),
    };
  }

  function analysisChunkOptions(settings = {}) {
    const normalized = normalize(settings);
    return {
      ...ANALYSIS_CHUNK_MODES[normalized.analysisChunkMode],
      overlapChars: normalized.analysisOverlapChars,
    };
  }

  // 配置是否足以发起一次请求。设置页和 background 共用同一套判断。
  function validate(settings) {
    const normalized = normalize(settings);
    const errors = [];
    const warnings = [];
    if (!normalized.aiApiKey && !isLocalBaseUrl(normalized.aiBaseUrl)) {
      errors.push("请填写 API 密钥。");
    }
    const base = validateBaseUrl(normalized.aiBaseUrl, normalized.protocol);
    if (!base.ok) errors.push(base.error);
    else if (base.warning) warnings.push(base.warning);
    if (!normalized.aiModel) errors.push("请填写模型名称，或点击「拉取模型列表」进行选择。");
    return { ok: errors.length === 0, errors, warnings, settings: normalized };
  }

  // 本地推理服务通常不校验密钥，不该因为密钥为空就拦下来。
  function isLocalBaseUrl(baseUrl) {
    try {
      return LOCAL_HOSTS.has(new URL(String(baseUrl)).hostname);
    } catch (error) {
      return false;
    }
  }

  // Ollama 默认拒绝 chrome-extension:// 来源，返回空的 403。密钥改不了这件事。
  function isOllamaOriginBlock(baseUrl, presetId) {
    return presetId === "ollama" || isLocalBaseUrl(baseUrl);
  }

  function ollamaOriginNote() {
    return "本地 Ollama 会拒绝浏览器扩展的来源。请设置 OLLAMA_ORIGINS=chrome-extension://*，然后完全退出并重新启动 Ollama。这与 API 密钥无关。";
  }

  function ollamaOriginHint() {
    return [
      ollamaOriginNote(),
      "macOS：在终端执行 launchctl setenv OLLAMA_ORIGINS \"chrome-extension://*\"，再从菜单栏退出 Ollama 并重新打开。",
      "Windows：在系统环境变量中新增 OLLAMA_ORIGINS，值为 chrome-extension://*，然后从托盘退出 Ollama 再打开。",
      "Linux：启动前 export OLLAMA_ORIGINS=chrome-extension://*，或在 systemd 服务中加入 Environment=OLLAMA_ORIGINS=chrome-extension://* 后重启。",
    ].join("");
  }

  // Chrome 对有 host 权限的扩展，简单 GET（模型列表）不带 Origin，POST 对话会带。
  // Ollama 只拒绝带了未放行 Origin 的请求，所以列表能成功、测试连接仍 403。
  function ollamaModelsListCaveat() {
    return "对话仍需设置 OLLAMA_ORIGINS=chrome-extension://* 并重启 Ollama。拉取列表是不带扩展来源的 GET，测试连接和实际对话会带上 Origin，未放行时会 403。";
  }

  return {
    STORAGE_KEY,
    PROTOCOLS,
    PRESETS,
    CUSTOM_PRESET_ID,
    DEFAULTS,
    LIMITS,
    ANALYSIS_CHUNK_MODES,
    ACCENT_THEMES,
    THEME_MODES,
    TEXT_DENSITIES,
    REASONING_EFFORTS,
    SYSTEM_PROMPT_MAX,
    SYSTEM_PROMPT_CAPABILITIES,
    SYSTEM_PROMPT_FILES,
    analysisChunkOptions,
    normalizeOneSystemPrompt,
    normalizeCustomSystemPrompts,
    normalizeOneReasoningEffort,
    normalizeCustomReasoningEffort,
    getReasoningEffort,
    getCustomSystemPrompt,
    hasCustomSystemPrompt,
    mergeCustomSystemPrompts,
    normalizeAnalysisSystemPrompt,
    hasCustomAnalysisSystemPrompt,
    mergeAnalysisSystemPrompt,
    normalize,
    normalizeUiFontScale,
    applyUiFontScale,
    resolveThemeMode,
    applyAppearance,
    normalizeLangPreference,
    validate,
    validateBaseUrl,
    isLocalBaseUrl,
    isOllamaOriginBlock,
    ollamaOriginNote,
    ollamaOriginHint,
    ollamaModelsListCaveat,
    originOf,
    presetById,
    chatCompletionsUrl,
    modelsUrl,
  };
})();

if (typeof module !== "undefined" && module.exports) {
  module.exports = BILI_SETTINGS;
}
