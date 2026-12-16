/**
 * Bilibili Digest — service worker（MV3）：
 * 消息中转、字幕获取（WBI 签名）、LLM 调用、侧边栏按 tab 启用。
 */

importScripts(
  "settings.js",
  "lib/wbi.js",
  "lib/bili-api.js",
  "lib/transcript.js",
  "lib/ai.js",
  "lib/ai-provider.js",
  "lib/concurrency.js",
  "lib/task-manager.js",
  // 依赖顺序是硬约束：模块顶层的 typeof 守卫在 importScripts 里立即求值，
  // 被依赖的文件必须先加载，否则 service worker 直接注册失败。
  // 各文件的依赖以其 require 声明为准，manifest.test.js 会校验顺序。
  "lib/idb.js",
  "lib/learning-store.js",
  "lib/cache.js",
  "lib/note-db.js",
  "lib/ai-transport.js",
  "lib/notes-service.js",
  "lib/transcript-service.js",
  "lib/analysis-service.js",
  "lib/qa-retrieval.js",
  "lib/qa-citations.js",
  "lib/qa-service.js",
);

const DEBUG = false;
const debugLog = (...args) => {
  if (DEBUG) console.log(...args);
};

// AI 请求的传输与策略层在 lib/ai-transport.js；这里注入环境依赖后
// 解构成同名函数，业务代码的调用方式保持不变。
const {
  requestAiCompletion,
  aiErrorResponse,
  throwIfTaskCanceled,
  taskCanceledError,
} = BILI_AI_TRANSPORT.createAiTransport({
  getSettings,
  ensureHostPermission,
  log: debugLog,
  fetch: globalThis.fetch,
});

const AI_TASK_KINDS = new Set(["analysis", "polish", "translate", "note-refine", "qa"]);
const aiTasks = BILI_TASKS.createTaskManager({
  onChange(task) {
    chrome.runtime.sendMessage({ action: "aiTaskChanged", task }).catch(() => {});
  },
});

function aiTaskKey(message) {
  if (message.kind === "note-refine") return `note-refine:${message.noteId || ""}`;
  const page = Number(message.page) > 0 ? Math.floor(Number(message.page)) : 1;
  return `${message.kind}:${message.bvid || ""}:p${page}`;
}

// 笔记业务（保存去重、后台润色、AI 候选、备份）在 lib/notes-service.js。
// 字幕管线在 lib/transcript-service.js；缓存读改写助手供概览 / 顺句 / 翻译共用。
const {
  fetchTranscript: handleFetchTranscript,
  ensureTranscript,
  updateCache,
  persistable,
} = BILI_TRANSCRIPT_SERVICE.createTranscriptService({
  cache: BILI_CACHE,
  dataReady: learningDataReady,
  learningRepository,
  getSettings,
  logDebug: debugLog,
  logError: (...args) => console.error(...args),
});

// 概览生成管线在 lib/analysis-service.js。
const {
  analyzeTranscript: handleAnalyzeTranscript,
  retryFailedAnalysis: handleRetryFailedAnalysis,
} = BILI_ANALYSIS_SERVICE.createAnalysisService({
  cache: BILI_CACHE,
  dataReady: learningDataReady,
  learningRepository,
  getSettings,
  ensureTranscript,
  updateCache,
  persistable,
  loadPromptSection,
  requestAiCompletion,
  aiErrorResponse,
  broadcast: (message) => {
    chrome.runtime.sendMessage(message).catch(() => {});
  },
  onTaskProgress: (taskId, patch) => aiTasks.progress(taskId, patch),
  logDebug: debugLog,
  logError: (...args) => console.error(...args),
});

// 问答历史仓储（bili-digest 库的 qa 仓库，见 lib/idb.js）。
let qaRepo = null;
function qaRepository() {
  if (!qaRepo) {
    qaRepo = BILI_QA_SERVICE.createQaRepository({
      driver: BILI_IDB.createObjectStoreDriver({
        storeName: "qa",
        indexedDB: globalThis.indexedDB,
      }),
    });
  }
  return qaRepo;
}

// 视频问答在 lib/qa-service.js。
const qaService = BILI_QA_SERVICE.createQaService({
  cache: BILI_CACHE,
  dataReady: learningDataReady,
  ensureTranscript,
  learningRepository,
  getSettings,
  repository: qaRepository,
  loadPromptSection,
  requestAiCompletion,
  aiErrorResponse,
  onTaskProgress: (taskId, patch) => aiTasks.progress(taskId, patch),
  logError: (...args) => console.error(...args),
});

const notesService = BILI_NOTES_SERVICE.createNotesService({
  repositories: { notes: notesRepository, learning: learningRepository },
  dataReady: learningDataReady,
  ensureTranscript,
  loadPromptSection,
  requestAiCompletion,
  settingsValid: async () => BILI_SETTINGS.validate(await getSettings()).ok,
  getSettings,
  broadcast: (message) => {
    chrome.runtime.sendMessage(message).catch(() => {});
  },
  onTaskProgress: (taskId, patch) => aiTasks.progress(taskId, patch),
  logWarn: (...args) => console.warn(...args),
});

function startAiTask(message) {
  if (!message.taskId || !AI_TASK_KINDS.has(message.kind)) {
    return {
      success: false,
      error: "INVALID_TASK",
      message: "任务参数不完整。",
    };
  }
  return aiTasks.start({
    id: String(message.taskId),
    kind: message.kind,
    key: aiTaskKey(message),
  });
}

async function runManagedAiOperation(taskId, operation, { autoFinish = false } = {}) {
  const signal = taskId ? aiTasks.signal(taskId) : null;
  if (taskId && !signal) {
    return { success: false, error: "TASK_NOT_FOUND", message: "任务已经结束。" };
  }

  let result;
  try {
    result = await operation(signal);
  } catch (error) {
    result = aiErrorResponse(error);
  } finally {
    if (taskId && autoFinish) {
      const canceled = signal?.aborted;
      aiTasks.finish(taskId, {
        state: canceled ? "canceled" : result?.success ? "completed" : "failed",
        message: canceled
          ? "已取消"
          : result?.success
            ? result?.message || "已完成"
            : result?.message || "生成失败",
      });
    }
  }
  return result;
}

/**
 * MV3 只为「正在处理的事件」保活 service worker，顶层发起的异步调用不算数：
 * 求值一结束浏览器就有权回收 worker，在途的扩展 API 调用会被判死刑，
 * Chromium 回一句 `No SW`。所以这个文件的顶层不做任何异步工作，
 * 需要落地的初始化挂到真实事件上，需要数据的地方惰性触发。
 */

// 内容脚本运行在 B 站页面上下文，不应读到密钥或缓存。
function restrictStorageAccess() {
  chrome.storage.local
    .setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
    .catch((error) =>
      console.warn("[Bilibili Digest] 无法限制存储访问级别：", error),
    );
}

const learningStorage = chrome.storage.local;

// 笔记与概览快照的正牌后端是 IndexedDB（见 lib/note-db.js / lib/learning-store.js），
// 连接整个 worker 生命周期复用。indexedDB 在这里显式传入而不是让驱动自己摸全局：
// 模块文件在测试里是跨 realm 加载的，宿主的 globalThis 上没有它。
let notesRepo = null;
function notesRepository() {
  if (!notesRepo) {
    notesRepo = BILI_NOTE_DB.createNotesRepository({
      driver: BILI_NOTE_DB.createIndexedDbDriver({
        indexedDB: globalThis.indexedDB,
      }),
    });
  }
  return notesRepo;
}

let learningRepo = null;
function learningRepository() {
  if (!learningRepo) {
    learningRepo = BILI_LEARNING_STORE.createLearningRepository({
      driver: BILI_IDB.createObjectStoreDriver({
        storeName: "learning",
        indexedDB: globalThis.indexedDB,
      }),
    });
  }
  return learningRepo;
}

// 旧版本把笔记数组写在 storage.local，再往前连概览都挤在字幕缓存里。所有
// 读写都等这条迁移链完成：v2 数据迁移 → 笔记 → 字幕缓存 → 概览快照，
// 前一步是后一步的数据来源（v2 提升的概览要等最后一步统一搬走）。
// 整个 worker 生命周期只跑一次，但失败时要把记忆清掉：否则一次偶发失败会让
// 这条 worker 上的后续操作全部停在降级状态，直到浏览器下次回收它为止。
let learningMigration = null;
function learningDataReady() {
  if (!learningMigration) {
    learningMigration = (async () => {
      await BILI_LEARNING_STORE.ensureMigrated({
        storage: learningStorage,
      });
      await BILI_NOTE_DB.ensureNotesInIdb({
        storage: learningStorage,
        repository: notesRepository(),
      });
      await BILI_CACHE.ensureCacheInIdb({
        storage: learningStorage,
      });
      await BILI_LEARNING_STORE.ensureLearningInIdb({
        storage: learningStorage,
        repository: learningRepository(),
      });
    })().catch((error) => {
      console.error("[Bilibili Digest] 学习资料迁移失败：", error);
      learningMigration = null;
      // 迁移失败也先让旧笔记可读；后续写入会给出明确错误，不能因为升级元数据
      // 没写进去就把用户原有内容整个挡住。
      return { migrated: false, error };
    });
  }
  return learningMigration;
}

async function getSettings() {
  const stored = await chrome.storage.local.get(BILI_SETTINGS.STORAGE_KEY);
  return BILI_SETTINGS.normalize(stored[BILI_SETTINGS.STORAGE_KEY]);
}

// ============================================================
// 侧边栏
// ============================================================

// 页内面板打开状态独立于设置和学习数据，关闭后跨标签、刷新和重启保持关闭。
const PAGE_PANEL_KEY = "bili_digest_page_panel_open";
const PAGE_PANEL_LAYOUT_KEY = "bili_digest_page_panel_layout";

function normalizePagePanelLayout(value) {
  const layout = {};
  if (!value || typeof value !== "object") return layout;
  for (const key of ["x", "y", "width", "height", "bubbleX", "bubbleY"]) {
    if (typeof value[key] === "number" && Number.isFinite(value[key]) && value[key] >= 0) {
      if ((key === "width" || key === "height") && value[key] === 0) continue;
      layout[key] = Math.min(100000, value[key]);
    }
  }
  if (typeof value.pinned === "boolean") layout.pinned = value.pinned;
  return layout;
}

function setPagePanelLayout(patch) {
  const operation = pagePanelWrite.then(async () => {
    const stored = await chrome.storage.local.get(PAGE_PANEL_LAYOUT_KEY);
    const old = stored[PAGE_PANEL_LAYOUT_KEY];
    const version = Number.isSafeInteger(old?.version) ? old.version + 1 : 1;
    const layout = { ...normalizePagePanelLayout(old), ...patch, version };
    await chrome.storage.local.set({ [PAGE_PANEL_LAYOUT_KEY]: layout });
    const tabs = await new Promise(resolve => chrome.tabs.query({ url: "https://*.bilibili.com/*" }, resolve));
    await Promise.all(tabs.filter(tab => isBilibiliPage(tab.url)).map(tab =>
      chrome.tabs.sendMessage(tab.id, { action: "pagePanelLayoutChanged", layout }).catch(() => {}),
    ));
    return { success: true, layout };
  });
  pagePanelWrite = operation.catch(() => {});
  return operation;
}
let pagePanelWrite = Promise.resolve();

function isBilibiliPage(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      (url.hostname === "bilibili.com" || url.hostname.endsWith(".bilibili.com"));
  } catch { return false; }
}

function setPagePanelOpen(open, { expandTabId = null } = {}) {
  const operation = pagePanelWrite.then(async () => {
    await chrome.storage.local.set({ [PAGE_PANEL_KEY]: open });
    const tabs = await new Promise(resolve => chrome.tabs.query({ url: "https://*.bilibili.com/*" }, resolve));
    await Promise.all(tabs.filter(tab => isBilibiliPage(tab.url)).map(tab => {
      const payload = { action: "pagePanelStateChanged", open };
      if (open && expandTabId !== null && tab.id === expandTabId) payload.expand = true;
      return chrome.tabs.sendMessage(tab.id, payload).catch(() => {});
    }));
    return { success: true, open };
  });
  pagePanelWrite = operation.catch(() => {});
  return operation;
}

async function handleOpenSidePanel(tab) {
  if (!tab || !isBilibiliPage(tab.url)) return { success: false };
  return setPagePanelOpen(true, { expandTabId: tab.id });
}

chrome.action.onClicked.addListener(tab => {
  handleOpenSidePanel(tab).catch(error => console.warn("[Bilibili Digest] 无法打开页内面板", error));
});
chrome.runtime.onStartup.addListener(restrictStorageAccess);
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  restrictStorageAccess();
  if (reason === "install") chrome.runtime.openOptionsPage();
  await learningDataReady();
});

// ============================================================
// 消息路由
// ============================================================

// 播放页的内容脚本被 restrictStorageAccess 挡在 chrome.storage 之外
// （TRUSTED_CONTEXTS 是有意为之的安全边界），读不到外观配置也收不到
// 存储变更——由这里代读、经消息通道下发。
const contentScriptMatches = chrome.runtime
  .getManifest()
  .content_scripts.flatMap((entry) => entry.matches || []);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[BILI_SETTINGS.STORAGE_KEY]) return;
  const { accentTheme, themeMode } = BILI_SETTINGS.normalize(
    changes[BILI_SETTINGS.STORAGE_KEY].newValue,
  );
  chrome.tabs.query({ url: contentScriptMatches }, (tabs) => {
    for (const tab of tabs) {
      // 标签页正在导航或还没挂监听时 sendMessage 会 reject，属正常情况。
      chrome.tabs
        .sendMessage(tab.id, {
          action: "appearanceChanged",
          accentTheme,
          themeMode,
        })
        .catch(() => {});
    }
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (["getPagePanelState", "setPagePanelOpen", "getPagePanelHost", "setPagePanelLayout"].includes(message?.action)) {
    // 只接受 B 站宿主标签页；宿主身份从浏览器 sender 读取，不能由网页伪造。
    if (!sender.tab || !isBilibiliPage(sender.tab.url)) {
      sendResponse({ success: false });
      return false;
    }
    if (message.action === "getPagePanelHost") {
      sendResponse({ success: true, tab: sender.tab });
      return false;
    }
    if (message.action === "setPagePanelLayout") {
      const patch = normalizePagePanelLayout(message.layout);
      if (!Object.keys(patch).length) {
        sendResponse({ success: false });
        return false;
      }
      setPagePanelLayout(patch).then(sendResponse).catch(() => sendResponse({ success: false }));
      return true;
    }
    if (message.action === "setPagePanelOpen") {
      if (typeof message.open !== "boolean") {
        sendResponse({ success: false });
        return false;
      }
      setPagePanelOpen(message.open).then(sendResponse).catch(() => sendResponse({ success: false }));
    } else {
      pagePanelWrite.then(() => chrome.storage.local.get([PAGE_PANEL_KEY, PAGE_PANEL_LAYOUT_KEY]))
        .then(data => sendResponse({ success: true, open: data[PAGE_PANEL_KEY] === true,
          layout: { ...normalizePagePanelLayout(data[PAGE_PANEL_LAYOUT_KEY]), version: data[PAGE_PANEL_LAYOUT_KEY]?.version || 0 },
        }))
        .catch(() => sendResponse({ success: false }));
    }
    return true;
  }

  if (message?.action === "runRewriteTask") {
    if (!["polish", "translate"].includes(message.kind) || !BILI_API.parseBvid(message.bvid)) {
      sendResponse({ success: false, message: "改写任务参数无效。" });
      return false;
    }
    const started = startAiTask(message);
    if (!started.success) {
      sendResponse(started.error === "TASK_ALREADY_RUNNING"
        ? { success: true, attached: true, task: started.task } : started);
      return false;
    }
    // 整个队列属于后台事件；面板消息端口消失不会停止后续批次或收尾。
    runManagedAiOperation(message.taskId,
      (signal) => runRewriteQueue(message, signal), { autoFinish: true })
      .then(sendResponse);
    return true;
  }

  if (message?.action === "getRewriteState") {
    BILI_CACHE.load(message.bvid, { page: message.page || 1 }).then((cached) => {
      sendResponse({ success: true,
        tasks: aiTasks.list().filter((task) =>
          ["polish", "translate"].some((kind) => task.key === aiTaskKey({ ...message, kind }))),
        polished: cached?.polished || {}, translated: cached?.translated || {} });
    }).catch(() => sendResponse({ success: false }));
    return true;
  }

  if (message?.action === "startAiTask") {
    sendResponse(startAiTask(message));
    return false;
  }

  if (message?.action === "getExportVideoInfo") {
    (async () => {
      const bvid = BILI_API.parseBvid(message.bvid);
      if (!bvid) return { success: false };
      const page = Number(message.page) > 0 ? Math.floor(Number(message.page)) : 1;
      const videoInfo = await BILI_API.fetchVideoInfo(bvid, { page });
      if (await BILI_CACHE.load(bvid, { page })) {
        await updateCache(bvid, page, (current) => ({ ...current, videoInfo }));
      }
      return { success: true, videoInfo };
    })().then(sendResponse).catch(() => sendResponse({ success: false }));
    return true;
  }

  if (message?.action === "getAiTasks") {
    sendResponse({ success: true, tasks: aiTasks.list() });
    return false;
  }

  if (message?.action === "cancelAiTask") {
    sendResponse(aiTasks.cancel(message.taskId));
    return false;
  }

  if (message?.action === "finishAiTask") {
    const task = aiTasks.finish(message.taskId, {
      state: message.state,
      message: message.message,
    });
    sendResponse({ success: Boolean(task), task });
    return false;
  }

  if (message?.action === "updateAiTaskProgress") {
    const task = aiTasks.progress(message.taskId, {
      done: message.done,
      total: message.total,
      phase: message.phase,
      message: message.message,
    });
    sendResponse({ success: Boolean(task), task });
    return false;
  }

  if (message?.action === "fetchTranscript") {
    handleFetchTranscript(message.bvid, {
      page: message.page,
      forceRefresh: message.forceRefresh,
      lang: message.lang,
    })
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true; // 保持消息通道开启以异步回复
  }

  if (message?.action === "checkConfig") {
    getSettings()
      .then((settings) => {
        const check = BILI_SETTINGS.validate(settings);
        sendResponse({ ready: check.ok, errors: check.errors });
      })
      .catch((error) => sendResponse({ error: error.message }));
    return true;
  }

  if (message?.action === "openOptions") {
    chrome.runtime.openOptionsPage();
    sendResponse({ success: true });
    return false;
  }

  if (message?.action === "getAppearance") {
    getSettings()
      .then((settings) =>
        sendResponse({
          success: true,
          accentTheme: settings.accentTheme,
          themeMode: settings.themeMode,
        }),
      )
      .catch(() => sendResponse({ success: false }));
    return true; // 异步回复
  }

  if (message?.action === "openSidePanel") {
    handleOpenSidePanel(sender.tab)
      .then(sendResponse)
      .catch(() => sendResponse({ success: false, needsToolbarClick: true }));
    return true;
  }

  if (message?.action === "analyzeTranscript") {
    runManagedAiOperation(
      message.taskId,
      (signal) => handleAnalyzeTranscript(message.bvid, {
        page: message.page,
        forceRefresh: message.forceRefresh,
        signal,
        taskId: message.taskId,
      }),
      { autoFinish: true },
    )
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.action === "retryFailedAnalysis") {
    runManagedAiOperation(
      message.taskId,
      (signal) => handleRetryFailedAnalysis(message.bvid, {
        page: message.page,
        signal,
        taskId: message.taskId,
      }),
      { autoFinish: true },
    )
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.action === "polishSegments") {
    runManagedAiOperation(message.taskId, (signal) =>
      handlePolishSegments(message.bvid, {
        page: message.page,
        segmentIds: message.segmentIds,
        signal,
      }),
    )
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.action === "translateSegments") {
    runManagedAiOperation(message.taskId, (signal) =>
      handleTranslateSegments(message.bvid, {
        page: message.page,
        segmentIds: message.segmentIds,
        signal,
      }),
    )
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.action === "explainSelection") {
    handleExplainSelection(
      message.selectedText,
      message.transcriptContext,
      message.videoTitle,
    )
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.action === "saveNote") {
    notesService
      .saveNote(message)
      .then(sendResponse)
      .catch((error) => sendResponse(notesService.noteWriteErrorResponse(error)));
    return true;
  }

  if (message?.action === "getNotes") {
    notesService
      .getNotes(message.bvid, message.page)
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.action === "deleteNote") {
    notesService
      .deleteNote(message.noteId)
      .then(sendResponse)
      .catch((error) => sendResponse(notesService.noteWriteErrorResponse(error)));
    return true;
  }

  if (message?.action === "updateNote") {
    notesService
      .updateNote(message.noteId, message.text)
      .then(sendResponse)
      .catch((error) => sendResponse(notesService.noteWriteErrorResponse(error)));
    return true;
  }

  if (message?.action === "generateNoteDraft") {
    runManagedAiOperation(
      message.taskId,
      (signal) =>
        notesService.generateNoteDraft(message.noteId, {
          signal,
          taskId: message.taskId,
        }),
      { autoFinish: true },
    )
      .then(sendResponse)
      .catch((error) => sendResponse(aiErrorResponse(error)));
    return true;
  }

  if (message?.action === "resolveNoteDraft") {
    notesService
      .resolveNoteDraft(message.noteId, message.mode, message.expectedRevision)
      .then(sendResponse)
      .catch((error) => sendResponse(notesService.noteWriteErrorResponse(error)));
    return true;
  }

  if (message?.action === "askQuestion") {
    runManagedAiOperation(
      message.taskId,
      (signal) =>
        qaService.askQuestion({
          bvid: message.bvid,
          page: message.page,
          question: message.question,
          signal,
          taskId: message.taskId,
        }),
      { autoFinish: true },
    )
      .then(sendResponse)
      .catch((error) => sendResponse(aiErrorResponse(error)));
    return true;
  }

  if (message?.action === "getQaHistory") {
    qaService
      .getQaHistory(message.bvid, message.page)
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.action === "deleteQaEntry") {
    qaService
      .deleteQaEntry(message.id)
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.action === "checkVideoAvailable") {
    handleCheckVideoAvailable(message.bvid)
      .then(sendResponse)
      // 检查本身出错不该挡住用户，放行让 B 站自己说话。
      .catch(() => sendResponse({ available: true }));
    return true;
  }

  if (message?.action === "listSystemPromptStates") {
    (async () => {
      const settings = await getSettings();
      const items = [];
      for (const cap of BILI_SETTINGS.SYSTEM_PROMPT_CAPABILITIES) {
        items.push({
          file: cap.file,
          id: cap.id,
          label: cap.label,
          customized: BILI_SETTINGS.hasCustomSystemPrompt(settings, cap.file),
          reasoningEffort: BILI_SETTINGS.getReasoningEffort(settings, cap.file),
        });
      }
      sendResponse({ success: true, items });
    })().catch((error) =>
      sendResponse({ success: false, error: error.message }),
    );
    return true;
  }

  if (message?.action === "getSystemPromptState") {
    (async () => {
      const file = String(message.file || "");
      if (!BILI_SETTINGS.SYSTEM_PROMPT_FILES.includes(file)) {
        sendResponse({ success: false, error: "UNKNOWN_PROMPT_FILE" });
        return;
      }
      const settings = await getSettings();
      const custom = BILI_SETTINGS.getCustomSystemPrompt(settings, file);
      const builtin = await getBuiltinSystemPromptText(file);
      sendResponse({
        success: true,
        file,
        customized: Boolean(custom),
        effective: custom || builtin,
        builtin,
        custom,
        reasoningEffort: BILI_SETTINGS.getReasoningEffort(settings, file),
      });
    })().catch((error) =>
      sendResponse({ success: false, error: error.message }),
    );
    return true;
  }

  if (message?.action === "saveSystemPrompt") {
    (async () => {
      const file = String(message.file || "");
      if (!BILI_SETTINGS.SYSTEM_PROMPT_FILES.includes(file)) {
        sendResponse({ success: false, error: "UNKNOWN_PROMPT_FILE" });
        return;
      }
      const stored = await chrome.storage.local.get(BILI_SETTINGS.STORAGE_KEY);
      const current = BILI_SETTINGS.normalize(stored[BILI_SETTINGS.STORAGE_KEY]);
      const map = { ...current.customSystemPrompts };
      const nextValue = BILI_SETTINGS.normalizeOneSystemPrompt(message.prompt);
      if (nextValue) map[file] = nextValue;
      else delete map[file];
      const next = BILI_SETTINGS.normalize({
        ...stored[BILI_SETTINGS.STORAGE_KEY],
        customSystemPrompts: map,
        analysisSystemPrompt: undefined,
      });
      await chrome.storage.local.set({ [BILI_SETTINGS.STORAGE_KEY]: next });
      sendResponse({
        success: true,
        customized: BILI_SETTINGS.hasCustomSystemPrompt(next, file),
      });
    })().catch((error) =>
      sendResponse({ success: false, error: error.message }),
    );
    return true;
  }

  if (message?.action === "restoreSystemPrompt") {
    (async () => {
      const file = String(message.file || "");
      if (!BILI_SETTINGS.SYSTEM_PROMPT_FILES.includes(file)) {
        sendResponse({ success: false, error: "UNKNOWN_PROMPT_FILE" });
        return;
      }
      const stored = await chrome.storage.local.get(BILI_SETTINGS.STORAGE_KEY);
      const current = BILI_SETTINGS.normalize(stored[BILI_SETTINGS.STORAGE_KEY]);
      const map = { ...current.customSystemPrompts };
      delete map[file];
      // 「恢复默认」是一次原子回退：提示词和推理强度一起清，否则会留下
      // 「文案回到内置、请求还带着上次抬的档」这种半恢复状态。
      const effortMap = { ...current.customReasoningEffort };
      delete effortMap[file];
      const next = BILI_SETTINGS.normalize({
        ...stored[BILI_SETTINGS.STORAGE_KEY],
        customSystemPrompts: map,
        analysisSystemPrompt: undefined,
        customReasoningEffort: effortMap,
      });
      await chrome.storage.local.set({ [BILI_SETTINGS.STORAGE_KEY]: next });
      const builtin = await getBuiltinSystemPromptText(file);
      sendResponse({ success: true, customized: false, effective: builtin, builtin });
    })().catch((error) =>
      sendResponse({ success: false, error: error.message }),
    );
    return true;
  }

  if (message?.action === "saveReasoningEffort") {
    (async () => {
      const file = String(message.file || "");
      if (!BILI_SETTINGS.SYSTEM_PROMPT_FILES.includes(file)) {
        sendResponse({ success: false, error: "UNKNOWN_PROMPT_FILE" });
        return;
      }
      // 未知档位和 off 都按「回到内置行为」处理，不往存储里留无用字段。
      const value = BILI_SETTINGS.normalizeOneReasoningEffort(message.effort);
      const stored = await chrome.storage.local.get(BILI_SETTINGS.STORAGE_KEY);
      const current = BILI_SETTINGS.normalize(stored[BILI_SETTINGS.STORAGE_KEY]);
      const map = { ...current.customReasoningEffort };
      if (value && value !== BILI_SETTINGS.REASONING_EFFORTS.OFF) map[file] = value;
      else delete map[file];
      const next = BILI_SETTINGS.normalize({
        ...stored[BILI_SETTINGS.STORAGE_KEY],
        customReasoningEffort: map,
      });
      await chrome.storage.local.set({ [BILI_SETTINGS.STORAGE_KEY]: next });
      sendResponse({
        success: true,
        reasoningEffort: BILI_SETTINGS.getReasoningEffort(next, file),
      });
    })().catch((error) =>
      sendResponse({ success: false, error: error.message }),
    );
    return true;
  }

  if (message?.action === "exportLearningBackup") {
    notesService
      .exportLearningBackup()
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message?.action === "importLearningBackup") {
    notesService
      .importLearningBackup(message.backup)
      .then(async (result) => {
        if (result?.success) {
          const stored = await chrome.storage.local.get(BILI_SETTINGS.STORAGE_KEY);
          const current = BILI_SETTINGS.normalize(stored[BILI_SETTINGS.STORAGE_KEY]);
          let incoming = result.customSystemPrompts;
          if (incoming == null && result.analysisSystemPrompt != null) {
            incoming = result.analysisSystemPrompt;
          }
          if (incoming != null) {
            const merged = BILI_SETTINGS.mergeCustomSystemPrompts(
              current.customSystemPrompts,
              incoming,
            );
            const next = BILI_SETTINGS.normalize({
              ...stored[BILI_SETTINGS.STORAGE_KEY],
              customSystemPrompts: merged,
              analysisSystemPrompt: undefined,
            });
            await chrome.storage.local.set({ [BILI_SETTINGS.STORAGE_KEY]: next });
          }
        }
        sendResponse(result);
      })
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  return false;
});

// ============================================================
// 模型调用
// ============================================================

const promptFileCache = new Map();

async function loadBuiltinPromptMarkdown(fileName) {
  let markdown = promptFileCache.get(fileName);
  if (!markdown) {
    const response = await fetch(chrome.runtime.getURL(`prompts/${fileName}`));
    if (!response.ok) {
      throw new Error(`提示词文件读取失败：${fileName}`);
    }
    markdown = await response.text();
    promptFileCache.set(fileName, markdown);
  }
  return markdown;
}

async function loadPromptSection(fileName, heading, variables = {}) {
  // 各能力系统提示词可自定义；带变量的用户提示词模板不开放覆盖。
  if (heading === "系统提示词" && BILI_SETTINGS.SYSTEM_PROMPT_FILES.includes(fileName)) {
    const settings = await getSettings();
    const custom = BILI_SETTINGS.getCustomSystemPrompt(settings, fileName);
    if (custom) {
      let prompt = custom;
      for (const [key, value] of Object.entries(variables || {})) {
        prompt = prompt.split(`{${key}}`).join(String(value ?? ""));
      }
      return prompt;
    }
  }
  const markdown = await loadBuiltinPromptMarkdown(fileName);
  return BILI_AI.extractPromptSection(markdown, heading, variables);
}

async function getBuiltinSystemPromptText(fileName) {
  const markdown = await loadBuiltinPromptMarkdown(fileName);
  return BILI_AI.builtinSystemPrompt(markdown);
}

/**
 * 用户可以填任意 API 地址，而 MV3 不允许 fetch 未授权的域名。
 * 域名在安装时是未知的，所以走 optional_host_permissions 在设置页运行时申请。
 */
async function ensureHostPermission(baseUrl) {
  const origin = BILI_SETTINGS.originOf(baseUrl);
  if (!origin) {
    const error = new Error("API 地址不合法，请到设置页检查。");
    error.code = "INVALID_BASE_URL";
    throw error;
  }

  const granted = await chrome.permissions.contains({ origins: [origin] });
  if (!granted) {
    const error = new Error(
      `扩展还没有访问 ${origin} 的权限。请打开设置页，点「保存并授权」。`,
    );
    error.code = "NEED_HOST_PERMISSION";
    throw error;
  }
}

// ============================================================
// 逐条改写字幕：顺句（补标点 + 改同音错别字）与翻译（外文 → 中文）
// ============================================================

// 侧边栏按批发过来，这里再兜一道上限，避免异常大的请求。
const REWRITE_MAX_SEGMENTS_PER_CALL = 12;

/**
 * 顺句和翻译走同一条流水线：挑分段 → 查缓存 → 送模型 → 按 id 对回原位 → 写缓存。
 * 真正不同的只有下面这几项；prepare 按本次字幕算出提示词变量和对齐守卫。
 */
const REWRITE_TASKS = Object.freeze({
  polish: {
    label: "顺句",
    cacheKey: "polished",
    promptFile: "punctuate.md",
    // 原地补标点，输出量跟着输入走，再加上 JSON 结构和 id 的开销。
    tokenRatio: 1.5,
    async prepare() {
      return {
        variables: {},
        align: (parsed, todo) => {
          const { polished, rejected } = BILI_AI.alignPolishedSegments(parsed, todo);
          return { accepted: polished, rejected };
        },
      };
    },
  },
  translate: {
    label: "翻译",
    cacheKey: "translated",
    promptFile: "translation.md",
    // 中英互译字符数会变，按字符估 token 时统一放宽。
    tokenRatio: 2,
    async prepare(transcript) {
      // 方向由字幕轨语种决定：中文字幕译成英文，外文字幕译成中文。
      const toEnglish = BILI_TRANSCRIPT.isChineseSubtitle(transcript.language);
      const targetLang = toEnglish ? "en" : "zh";
      return {
        variables: {
          targetLangName: toEnglish ? "英文" : "简体中文",
          langRules: await loadPromptSection(
            "translation.md",
            toEnglish ? "英文规则" : "中文规则",
          ),
        },
        align: (parsed, todo) => {
          const { translated, rejected } = BILI_AI.alignTranslatedSegments(
            parsed,
            todo,
            { targetLang },
          );
          return { accepted: translated, rejected };
        },
      };
    },
  },
});

async function handleSegmentRewrite(
  kind,
  bvidInput,
  { page = 1, segmentIds = [], signal } = {},
) {
  const task = REWRITE_TASKS[kind];
  const bvid = BILI_API.parseBvid(bvidInput);
  if (!bvid) {
    return { success: false, error: "INVALID_BVID", message: "没有识别到 BV 号。" };
  }
  const pageNumber = Number(page) > 0 ? Math.floor(Number(page)) : 1;

  const cached = await BILI_CACHE.load(bvid, { page: pageNumber });
  const transcript = cached?.segments?.length
    ? { ...cached, success: true }
    : await ensureTranscript(bvid, pageNumber);
  if (!transcript.success) return transcript;

  const requested = new Set((segmentIds || []).map(String));
  const segments = (transcript.segments || [])
    .filter((segment) => requested.has(segment.id))
    .slice(0, REWRITE_MAX_SEGMENTS_PER_CALL);
  if (!segments.length) {
    return { success: false, error: "NO_SEGMENTS", message: "没有需要处理的分段。" };
  }

  const done = cached?.[task.cacheKey] || {};
  const todo = segments.filter((segment) => !done[segment.id]);
  if (!todo.length) {
    const hit = {};
    for (const segment of segments) hit[segment.id] = done[segment.id];
    return { success: true, fromCache: true, [task.cacheKey]: hit };
  }

  try {
    throwIfTaskCanceled(signal);
    const { variables: extraVariables, align } = await task.prepare(transcript);
    const payload = {
      segments: todo.map((segment) => ({ id: segment.id, text: segment.text })),
    };
    const variables = {
      ...extraVariables,
      videoTitle: transcript.videoInfo?.title || "未知",
      segmentsJson: JSON.stringify(payload),
    };
    const [systemPrompt, userPrompt] = await Promise.all([
      loadPromptSection(task.promptFile, "系统提示词", variables),
      loadPromptSection(task.promptFile, "用户提示词", variables),
    ]);

    const { text } = await requestAiCompletion({
      maxTokens: BILI_AI.estimateOutputTokens(variables.segmentsJson.length, {
        ratio: task.tokenRatio,
        floor: 2048,
      }),
      // 两者都是照着原文做的，不是创作，温度越低越贴近原意。
      temperature: 0.2,
      responseFormat: { type: "json_object" },
      signal,
      // 顺句和翻译共用这条管线，推理强度按各自的提示词文件查。
      capability: task.promptFile,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    });

    const { accepted, rejected } = align(BILI_AI.parseLooseJson(text), todo);
    throwIfTaskCanceled(signal);
    if (rejected.length) {
      debugLog(`[Bilibili Digest] ${task.label}丢弃的条目：`, rejected);
    }

    // 这些批次是并发跑的，读—改—写要走串行队列，否则会互相覆盖。
    // current 必须赢过任务开始时的快照，否则批次期间别处写入的
    // polished/translated/analysis 会被旧快照回滚（见 analysis-service 同款注释）。
    const saved = await updateCache(bvid, pageNumber, (current) => ({
      ...persistable(transcript),
      ...current,
      [task.cacheKey]: { ...(current[task.cacheKey] || {}), ...accepted },
    }));

    // 命中缓存的那部分也一并回给侧边栏，它只认返回值。
    const response = { ...accepted };
    for (const segment of segments) {
      if (!response[segment.id] && saved[task.cacheKey][segment.id]) {
        response[segment.id] = saved[task.cacheKey][segment.id];
      }
    }
    return { success: true, fromCache: false, [task.cacheKey]: response, rejected };
  } catch (error) {
    console.error(`[Bilibili Digest] ${task.label}失败：`, error);
    return aiErrorResponse(error);
  }
}

const handlePolishSegments = (bvid, options) =>
  handleSegmentRewrite("polish", bvid, options);
const handleTranslateSegments = (bvid, options) =>
  handleSegmentRewrite("translate", bvid, options);

// ============================================================
// 划词解释
// ============================================================

async function handleExplainSelection(selectedText, transcriptContext, videoTitle) {
  const text = String(selectedText || "").trim();
  if (!text) {
    return { success: false, error: "EMPTY_SELECTION", message: "没有选中任何文字。" };
  }

  try {
    const variables = {
      videoTitle: videoTitle || "未知",
      selectedText: text.slice(0, 1000),
      transcriptContext: String(transcriptContext || "").slice(0, 4000) || "无",
    };
    const [systemPrompt, userPrompt] = await Promise.all([
      loadPromptSection("explain.md", "系统提示词", variables),
      loadPromptSection("explain.md", "用户提示词", variables),
    ]);

    const { text: explanation } = await requestAiCompletion({
      maxTokens: 1024,
      capability: "explain.md",
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    });
    return { success: true, explanation: explanation.trim() };
  } catch (error) {
    console.error("[Bilibili Digest] 划词解释失败：", error);
    return aiErrorResponse(error);
  }
}

// 开新标签页前先问一句视频还在不在，免得用户等页面加载完才看到「稿件不可见」。
// 判不准时一律放行：拦下还能看的视频比多开一个标签页糟糕得多。
async function handleCheckVideoAvailable(bvidInput) {
  const bvid = BILI_API.parseBvid(bvidInput);
  if (!bvid) return { available: false, message: "这条笔记没有记下有效的视频号。" };

  try {
    await BILI_API.fetchVideoInfo(bvid);
    return { available: true };
  } catch (error) {
    if (error?.code === "VIDEO_UNAVAILABLE") {
      return { available: false, message: "视频已下架，无法查看原视频。" };
    }
    return { available: true };
  }
}

// 不能由 iframe 驱动批次：网页卸载会让下一批和 finally 一起消失。
async function runRewriteQueue(message, signal) {
  const { kind, bvid, taskId } = message;
  const page = message.page || 1;
  const spec = REWRITE_TASKS[kind];
  const transcript = await ensureTranscript(bvid, page);
  if (!transcript.success) return transcript;
  const cached = await BILI_CACHE.load(bvid, { page });
  const byId = new Map(transcript.segments.map((segment) => [segment.id, segment]));
  const ordered = [...new Set(message.segmentIds || transcript.segments.map((s) => s.id))]
    .map((id) => byId.get(id)).filter((s) => s && !cached?.[spec.cacheKey]?.[s.id]);
  const batches = kind === "translate" ? BILI_AI.planTranslationBatches(ordered)
    : BILI_AI.planPunctuationBatches(ordered);
  const settings = await getSettings();
  aiTasks.progress(taskId, { done: 0, total: batches.length, phase: "generating", message: "正在处理字幕…" });
  const execute = async (batch) => {
    throwIfTaskCanceled(signal);
    const result = await handleSegmentRewrite(kind, bvid, {
      page, signal, segmentIds: batch.map((s) => s.id),
    });
    if (!result.success) throw new Error(result.message || "改写失败");
    chrome.runtime.sendMessage({ action: "rewriteBatch", bvid, page, taskId, kind,
      values: result[spec.cacheKey] }).catch(() => {});
    if (batch.some((s) => !result[spec.cacheKey]?.[s.id])) throw new Error("部分分段未返回有效结果");
    return result;
  };
  const results = await BILI_CONCURRENCY.mapWithConcurrency(batches, settings.aiConcurrency,
    execute, (done, total) => aiTasks.progress(taskId, {
      done, total, phase: "generating", message: `正在处理第 ${done}/${total} 批`,
    }));
  const failed = results.map((r, i) => r.status === "rejected" ? i : -1).filter((i) => i >= 0);
  if (failed.length && failed.length < batches.length && !signal.aborted) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const retried = await BILI_CONCURRENCY.mapWithConcurrency(failed.map((i) => batches[i]),
      settings.aiConcurrency, execute);
    failed.forEach((index, i) => { results[index] = retried[i]; });
  }
  throwIfTaskCanceled(signal);
  const failures = results.filter((r) => r.status === "rejected");
  const saved = await BILI_CACHE.load(bvid, { page });
  const firstError = failures[0]?.reason?.message || "";
  const summary = !failures.length
    ? "已完成"
    : failures.length === batches.length && firstError
      ? firstError
      : firstError
        ? `${failures.length} 批失败（${firstError}），可再次启动补齐。`
        : `${failures.length} 批失败，可再次启动补齐。`;
  return {
    success: !failures.length,
    [spec.cacheKey]: saved?.[spec.cacheKey] || {},
    message: summary,
  };
}
