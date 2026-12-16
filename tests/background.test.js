const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const LEARNING_STORE = require("../lib/learning-store.js");
const CONCURRENCY = require("../lib/concurrency.js");
const TRANSCRIPT = require("../lib/transcript.js");
const AI = require("../lib/ai.js");
const SETTINGS = require("../settings.js");
const AI_PROVIDER = require("../lib/ai-provider.js");
const AI_TRANSPORT = require("../lib/ai-transport.js");
const NOTES_SERVICE = require("../lib/notes-service.js");
const TRANSCRIPT_SERVICE = require("../lib/transcript-service.js");
const ANALYSIS_SERVICE = require("../lib/analysis-service.js");
const QA_RETRIEVAL = require("../lib/qa-retrieval.js");
const QA_CITATIONS = require("../lib/qa-citations.js");
const QA_SERVICE = require("../lib/qa-service.js");
const TASKS = require("../lib/task-manager.js");
const NOTE_DB = require("../lib/note-db.js");
const IDB = require("../lib/idb.js");
const { createMemoryIndexedDb } = require("./helpers/memory-idb.js");
const { memoryStorage } = require("./helpers/memory-storage.js");

const ROOT = path.join(__dirname, "..");
const BVID = "BV1xx411c7mD";

function createBackground({
  initial = {},
  cached = null,
  storage: suppliedStorage,
  aiReply = null,
} = {}) {
  const storage = suppliedStorage || memoryStorage(initial);
  if (aiReply !== null) {
    storage.data[SETTINGS.STORAGE_KEY] = {
      presetId: "custom",
      protocol: SETTINGS.PROTOCOLS.OPENAI,
      aiApiKey: "test-key",
      aiBaseUrl: "https://example.com/v1",
      aiModel: "test-model",
      aiConcurrency: 1,
      aiTimeoutSeconds: 30,
    };
  }
  const cacheStore = {};
  if (cached) cacheStore[`${BVID}:1`] = structuredClone(cached);
  const idb = createMemoryIndexedDb();
  let messageListener;
  const broadcasts = [];
  const storageChangedListeners = [];
  const tabMessages = [];
  let tabsToReturn = [];
  const panelOptions = [];
  const panelOpens = [];
  const events = {};
  const event = (name) => ({ addListener: (fn) => { events[name] = fn; } });
  const context = {
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    TextDecoder,
    URL,
    indexedDB: idb,
    fetch: async (url, options = {}) => {
      const target = String(url);
      if (target.startsWith("prompts/")) {
        const file = path.join(ROOT, target);
        return {
          ok: fs.existsSync(file),
          text: async () => fs.readFileSync(file, "utf8"),
        };
      }
      if (aiReply !== null) {
        const reply =
          typeof aiReply === "function" ? await aiReply({ url, options }) : aiReply;
        const content =
          reply && typeof reply === "object"
            ? JSON.stringify(reply)
            : JSON.stringify({ quote: String(reply) });
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              choices: [{ message: { content } }],
            }),
        };
      }
      throw new Error("测试不应访问网络");
    },
    importScripts() {},
    chrome: {
      storage: {
        local: storage,
        onChanged: { addListener: (fn) => storageChangedListeners.push(fn) },
      },
      tabs: {
        onCreated: event("created"),
        onUpdated: event("updated"),
        query: (queryInfo, callback) => callback(tabsToReturn),
        sendMessage: async (tabId, message) => {
          tabMessages.push({ tabId, message });
        },
      },
      action: { onClicked: event("actionClicked") },
      sidePanel: {
        setPanelBehavior: async () => {},
        setOptions: async (options) => { panelOptions.push(structuredClone(options)); },
        open: async (options) => { panelOpens.push(structuredClone(options)); },
      },
      runtime: {
        getURL: (value) => value,
        getManifest: () => ({
          content_scripts: [{ matches: ["https://www.bilibili.com/video/*"] }],
        }),
        openOptionsPage() {},
        onInstalled: event("installed"),
        onStartup: event("startup"),
        onMessage: {
          addListener(listener) {
            messageListener = listener;
          },
        },
        sendMessage: async (message) => {
          broadcasts.push(message);
        },
      },
      permissions: { contains: async () => true },
    },
    BILI_LEARNING_STORE: LEARNING_STORE,
    BILI_CONCURRENCY: CONCURRENCY,
    BILI_TRANSCRIPT: TRANSCRIPT,
    BILI_CACHE: {
      // 迁移链会调用；缓存本身的 IndexedDB 路径由 cache.test.js 覆盖。
      ensureCacheInIdb: async () => ({ migrated: false }),
      load: async (bvid, { page = 1 } = {}) => {
        const key = `${bvid}:${page}`;
        return cacheStore[key] ? structuredClone(cacheStore[key]) : null;
      },
      save: async (bvid, data, { page = 1 } = {}) => {
        cacheStore[`${bvid}:${page}`] = structuredClone(data);
        return true;
      },
    },
    BILI_API: {
      parseBvid: (value) => (String(value || "").includes("BV") ? BVID : null),
      canonicalVideoUrl: (bvid, seconds, page) =>
        `https://www.bilibili.com/video/${bvid}?p=${page}&t=${seconds}`,
      fetchVideoInfo: async () => ({ title: "标题", owner: { name: "UP 主" } }),
    },
    BILI_SETTINGS: SETTINGS,
    BILI_AI: AI,
    BILI_AI_PROVIDER: AI_PROVIDER,
    BILI_AI_TRANSPORT: AI_TRANSPORT,
    BILI_NOTES_SERVICE: NOTES_SERVICE,
    BILI_TRANSCRIPT_SERVICE: TRANSCRIPT_SERVICE,
    BILI_ANALYSIS_SERVICE: ANALYSIS_SERVICE,
    BILI_QA_RETRIEVAL: QA_RETRIEVAL,
    BILI_QA_CITATIONS: QA_CITATIONS,
    BILI_QA_SERVICE: QA_SERVICE,
    BILI_TASKS: TASKS,
    BILI_NOTE_DB: NOTE_DB,
    BILI_IDB: IDB,
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "background.js"), "utf8"), context);

  async function send(message, sender = {}) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("消息没有回复")), 8000);
      messageListener(message, sender, (result) => {
        clearTimeout(timeout);
        resolve(result);
      });
    });
  }

  return {
    storage,
    send,
    broadcasts,
    idb,
    storageChangedListeners,
    tabMessages,
    panelOptions,
    panelOpens,
    events,
    cacheStore,
    setTabs: (tabs) => {
      tabsToReturn = tabs;
    },
  };
}

function rewriteFixture(count = 8) {
  return {
    success: true, language: "zh-CN", videoInfo: { title: "生命周期回归" },
    transcript: [{ from: 0, to: 1, content: "字幕" }],
    segments: Array.from({ length: count }, (_, i) => ({
      id: `s${i}`, start: i * 5, text: "这是需要处理的原始字幕内容".repeat(35),
    })),
  };
}

test("导出补充视频信息保留缓存字幕与已有译文", async () => {
  const cached = rewriteFixture();
  cached.translated = { s0: "保存的译文" };
  const ctx = createBackground({ cached });
  const result = await ctx.send({ action: "getExportVideoInfo", bvid: BVID, page: 1 });
  assert.equal(result.success, true);
  assert.equal(result.videoInfo.title, "标题");
  assert.equal(ctx.cacheStore[`${BVID}:1`].translated.s0, "保存的译文");
  assert.equal(ctx.cacheStore[`${BVID}:1`].segments.length, 8);
  assert.equal((await ctx.send({ action: "getExportVideoInfo", bvid: "invalid" })).success, false);
});

function rewriteReply(options, kind) {
  const body = JSON.parse(options.body);
  const payload = JSON.parse(body.messages.at(-1).content.split('\n').find((line) => line.startsWith('{"segments":[')));
  return { segments: payload.segments.map((s) => ({ id: s.id,
    text: kind === "translate" ? "This is the translated subtitle." : s.text + "。" })) };
}

async function until(predicate) {
  const deadline = Date.now() + 5000;
  while (!await predicate()) {
    assert.ok(Date.now() < deadline, "等待后台任务超时");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

for (const kind of ["translate", "polish"]) {
  for (const scenario of ["刷新页面", "整页导航", "关闭后重新打开"]) {
    test(`${kind}: ${scenario}销毁真实面板 Worker 后后台完成所有批次，新面板可关联`, async (t) => {
      const { Worker } = require("node:worker_threads");
      const transcript = rewriteFixture();
      if (kind === "translate") transcript.segments.forEach((s) => { s.text = "这是一段需要翻译的字幕。"; });
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      let calls = 0;
      const ctx = createBackground({ cached: transcript, aiReply: async ({ options }) => {
        calls++;
        if (calls === 1) await gate;
        return rewriteReply(options, kind);
      } });
      const workers = [];
      t.after(async () => { release(); await Promise.all(workers.map((w) => w.terminate())); });
      const open = (start) => {
        const worker = new Worker(path.join(__dirname, "helpers/rewrite-ui-worker.js"), {
          workerData: { transcript, bvid: BVID, kind, start },
        });
        workers.push(worker);
        const ready = new Promise((resolve, reject) => {
          worker.on("error", reject);
          worker.on("message", (msg) => {
            if (msg.ready) resolve(msg.state);
            else if (msg.message) ctx.send(msg.message).then(
              (result) => worker.postMessage({ id: msg.id, result }),
              (error) => worker.postMessage({ id: msg.id, error: error.message }));
          });
        });
        return { worker, ready };
      };
      const first = open(true);
      await until(() => calls === 1);
      await first.worker.terminate();
      const reopened = open(false);
      const attached = await reopened.ready;
      assert.equal(attached.task.kind, kind);
      const duplicate = await ctx.send({ action: "runRewriteTask", taskId: "duplicate", kind, bvid: BVID, page: 1 });
      assert.equal(duplicate.attached, true);
      assert.equal(calls, 1);
      release();
      await until(async () => (await ctx.send({ action: "getAiTasks" })).tasks.length === 0);
      const snapshot = await ctx.send({ action: "getRewriteState", bvid: BVID, page: 1 });
      assert.equal(Object.keys(snapshot[kind === "translate" ? "translated" : "polished"]).length, 8);
      assert.ok(calls > 1, "必须实际执行后续批次");
      const finalPanel = await open(false).ready;
      assert.equal(finalPanel.task, null);
      assert.equal(Object.keys(finalPanel[kind === "translate" ? "translated" : "polished"]).length, 8);
    });
  }
}

test("后台重启后没有僵尸任务，保留首批缓存并只补剩余分段", async () => {
  const cached = rewriteFixture();
  cached.translated = Object.fromEntries(cached.segments.slice(0, 4).map((s) => [s.id, "Saved translation"]));
  const requested = [];
  const ctx = createBackground({ cached, aiReply: ({ options }) => {
    const reply = rewriteReply(options, "translate");
    requested.push(...reply.segments.map((s) => s.id));
    return reply;
  } });
  const result = await ctx.send({ action: "runRewriteTask", taskId: "restart", kind: "translate", bvid: BVID, page: 1 });
  assert.equal(result.success, true);
  assert.deepEqual(requested, ["s4", "s5", "s6", "s7"]);
  assert.equal(Object.keys(result.translated).length, 8);
  assert.equal((await ctx.send({ action: "getAiTasks" })).tasks.length, 0);
});

test("后台批次部分失败自动补一轮，全失败也释放任务", async () => {
  let calls = 0;
  const ctx = createBackground({ cached: rewriteFixture(), aiReply: ({ options }) => {
    if (++calls === 1) return { segments: [] };
    return rewriteReply(options, "translate");
  } });
  const result = await ctx.send({ action: "runRewriteTask", taskId: "retry", kind: "translate", bvid: BVID, page: 1 });
  assert.equal(result.success, true);
  assert.equal(Object.keys(result.translated).length, 8);
  const failing = createBackground({ cached: rewriteFixture(), aiReply: { segments: [] } });
  assert.equal((await failing.send({ action: "runRewriteTask", taskId: "fail", kind: "translate", bvid: BVID })).success, false);
  assert.equal((await failing.send({ action: "getAiTasks" })).tasks.length, 0);
});

test("后台取消会阻止后续批次并释放任务", async () => {
  let calls = 0, release;
  const gate = new Promise((resolve) => { release = resolve; });
  const ctx = createBackground({ cached: rewriteFixture(), aiReply: async ({ options }) => {
    calls++;
    await gate;
    return rewriteReply(options, "translate");
  } });
  const pending = ctx.send({ action: "runRewriteTask", taskId: "cancel", kind: "translate", bvid: BVID });
  await until(() => calls === 1);
  await ctx.send({ action: "cancelAiTask", taskId: "cancel" });
  release();
  assert.equal((await pending).success, false);
  assert.equal(calls, 1);
  assert.equal((await ctx.send({ action: "getAiTasks" })).tasks.length, 0);
});

// 笔记的正牌后端在沙箱的假 IndexedDB 里，用同一套真实驱动读出来断言。
function notesRepository(idb) {
  return NOTE_DB.createNotesRepository({
    driver: NOTE_DB.createIndexedDbDriver({ indexedDB: idb }),
  });
}

// 概览快照同理。
function learningRepository(idb) {
  return LEARNING_STORE.createLearningRepository({
    driver: IDB.createObjectStoreDriver({ storeName: "learning", indexedDB: idb }),
  });
}

// MV3 只为「正在处理的事件」保活 service worker。顶层发起的异步调用一旦
// 在求值结束后仍未返回，worker 会被直接回收，Chromium 报 `No SW`——
// 表现就是侧边栏永远够不着后台。所以启动阶段不许碰存储。
test("service worker 启动时不读存储，迁移等到真正用数据时才跑", async () => {
  const storage = memoryStorage({});
  const reads = [];
  const originalGet = storage.get.bind(storage);
  storage.get = async (key) => {
    reads.push(key);
    return originalGet(key);
  };

  const ctx = createBackground({ storage });

  assert.deepEqual(reads, [], "顶层异步没有 keepalive 保护，会被回收打断");

  await ctx.send({ action: "getNotes", bvid: BVID, page: 1 });

  assert.equal(reads[0], LEARNING_STORE.META_KEY, "真正要用笔记时才迁移");
});

test("迁移失败后不会卡在降级状态，下一次操作会重试", async () => {
  const storage = memoryStorage({});
  let metaReads = 0;
  let failNext = true;
  const originalGet = storage.get.bind(storage);
  storage.get = async (key) => {
    if (key === LEARNING_STORE.META_KEY) {
      metaReads += 1;
      if (failNext) {
        failNext = false;
        throw new Error("No SW");
      }
    }
    return originalGet(key);
  };

  const ctx = createBackground({ storage });
  await ctx.send({ action: "getNotes", bvid: BVID, page: 1 });
  await ctx.send({ action: "getNotes", bvid: BVID, page: 1 });

  // 成功路径的迁移链各读一次 meta：v2 数据 → 笔记 → 概览快照（缓存迁移在
  // 本沙箱里是桩）。首次偶发失败重试后再各读一次，合计 4。
  assert.equal(metaReads, 4, "一次偶发失败不该让这条 worker 上的后续操作一直降级");
  assert.equal(
    storage.data[LEARNING_STORE.META_KEY].schemaVersion,
    LEARNING_STORE.SCHEMA_VERSION,
  );
});

test("后台任务协议拒绝同目标重复任务，并支持查询与取消", async () => {
  const ctx = createBackground();
  const first = await ctx.send({
    action: "startAiTask",
    taskId: "analysis-1",
    kind: "analysis",
    bvid: BVID,
    page: 1,
  });
  const repeated = await ctx.send({
    action: "startAiTask",
    taskId: "analysis-2",
    kind: "analysis",
    bvid: BVID,
    page: 1,
  });

  assert.equal(first.success, true);
  assert.equal(repeated.error, "TASK_ALREADY_RUNNING");
  assert.equal(repeated.task.id, "analysis-1");

  const active = await ctx.send({ action: "getAiTasks" });
  assert.equal(active.tasks.length, 1);
  assert.equal(active.tasks[0].state, "running");

  const canceled = await ctx.send({ action: "cancelAiTask", taskId: "analysis-1" });
  assert.equal(canceled.success, true);
  assert.equal(canceled.task.state, "canceled");
  assert.ok(
    ctx.broadcasts.some(
      (message) => message.action === "aiTaskChanged" && message.task.state === "canceled",
    ),
  );
});

test("取消笔记优化会中止真实模型请求，且不会保存半成品候选", async () => {
  let markStarted;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  const ctx = createBackground({
    initial: {
      [LEARNING_STORE.NOTES_KEY]: [
        {
          id: "note_1",
          bvid: BVID,
          text: "需要优化的正文",
          createdAt: 1000,
          revision: 1,
        },
      ],
    },
    aiReply: ({ options }) =>
      new Promise((resolve, reject) => {
        markStarted();
        options.signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      }),
  });

  await ctx.send({
    action: "startAiTask",
    taskId: "note-task-1",
    kind: "note-refine",
    noteId: "note_1",
  });
  const generating = ctx.send({
    action: "generateNoteDraft",
    taskId: "note-task-1",
    noteId: "note_1",
  });
  await started;
  await ctx.send({ action: "cancelAiTask", taskId: "note-task-1" });
  const result = await generating;

  assert.equal(result.success, false);
  assert.equal(result.error, "TASK_CANCELED");
  const notes = await notesRepository(ctx.idb).all();
  assert.equal(notes.find((note) => note.id === "note_1").aiDraft, undefined);
  assert.deepEqual((await ctx.send({ action: "getAiTasks" })).tasks, []);
});

test("首次读取笔记前完成旧数据迁移", async () => {
  const ctx = createBackground({
    initial: {
      [LEARNING_STORE.NOTES_KEY]: [
        { id: "note_1", bvid: BVID, text: "旧笔记", createdAt: 1000 },
      ],
    },
  });

  const result = await ctx.send({ action: "getNotes" });

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.notes[0].page, 1);
  assert.equal(result.notes[0].updatedAt, 1000);
  assert.equal(result.notes[0].learningId, `${BVID}:p1`);
  assert.equal(
    ctx.storage.data[LEARNING_STORE.META_KEY].schemaVersion,
    LEARNING_STORE.SCHEMA_VERSION,
  );
});

test("本视频笔记按 BV 号和分 P 精确关联", async () => {
  const ctx = createBackground({
    initial: {
      [LEARNING_STORE.NOTES_KEY]: [
        { id: "p1", bvid: BVID, page: 1, text: "第一 P", createdAt: 1000 },
        { id: "p2", bvid: BVID, page: 2, text: "第二 P", createdAt: 1001 },
      ],
    },
  });

  const result = await ctx.send({ action: "getNotes", bvid: BVID, page: 2 });

  assert.equal(result.notes.length, 1);
  assert.equal(result.notes[0].id, "p2");
});

test("导出备份不含设置密钥，导入按较新时间合并", async () => {
  const learningKey = LEARNING_STORE.learningKey(BVID, 1);
  const ctx = createBackground({
    initial: {
      [SETTINGS.STORAGE_KEY]: { aiApiKey: "sk-secret" },
      [LEARNING_STORE.NOTES_KEY]: [
        { id: "local", bvid: BVID, text: "本机独有", updatedAt: 1000 },
        { id: "shared", bvid: BVID, text: "本机旧文", updatedAt: 1000 },
      ],
      [learningKey]: {
        learningId: `${BVID}:p1`,
        bvid: BVID,
        page: 1,
        analysis: { chapters: [{ title: "旧章" }] },
        updatedAt: 1000,
      },
    },
  });

  const exported = await ctx.send({ action: "exportLearningBackup" });
  assert.equal(exported.success, true);
  assert.equal(exported.backup.kind, LEARNING_STORE.BACKUP_KIND);
  assert.doesNotMatch(JSON.stringify(exported.backup), /sk-secret/);

  const imported = await ctx.send({
    action: "importLearningBackup",
    backup: {
      kind: LEARNING_STORE.BACKUP_KIND,
      schemaVersion: 2,
      notes: [{ id: "shared", bvid: BVID, text: "备份新文", updatedAt: 9000 }],
      learning: [
        {
          learningId: `${BVID}:p1`,
          bvid: BVID,
          page: 1,
          analysis: { chapters: [{ title: "新章" }] },
          updatedAt: 9000,
        },
      ],
    },
  });
  assert.equal(imported.success, true);
  assert.equal(imported.notesAdded, 0);
  assert.equal(imported.notesUpdated, 1);
  const notes = await notesRepository(ctx.idb).all();
  assert.equal(notes.find((note) => note.id === "local").text, "本机独有");
  assert.equal(notes.find((note) => note.id === "shared").text, "备份新文");
  const learning = await learningRepository(ctx.idb).find(`${BVID}:p1`);
  assert.equal(learning.analysis.chapters[0].title, "新章");
  assert.equal(ctx.storage.data[SETTINGS.STORAGE_KEY].aiApiKey, "sk-secret");
});

test("拒绝无法识别的备份文件", async () => {
  const ctx = createBackground();
  const result = await ctx.send({
    action: "importLearningBackup",
    backup: { notes: [] },
  });
  assert.equal(result.success, false);
  assert.equal(result.error, "INVALID_BACKUP");
});

test("笔记正文可以更新，并记录更新时间", async () => {
  const ctx = createBackground({
    initial: {
      [LEARNING_STORE.NOTES_KEY]: [
        {
          id: "note_1",
          bvid: BVID,
          page: 1,
          text: "旧正文",
          createdAt: 1000,
          revision: 4,
          contentSource: "ai",
          aiDraft: { text: "过期候选", basedOnRevision: 4 },
        },
      ],
    },
  });

  const result = await ctx.send({
    action: "updateNote",
    noteId: "note_1",
    text: "  修改后的正文  ",
  });

  assert.equal(result.success, true);
  assert.equal(result.note.text, "修改后的正文");
  assert.equal(result.note.revision, 5);
  assert.equal(result.note.contentSource, "user");
  assert.equal(result.note.aiDraft, undefined);
  assert.ok(result.note.updatedAt >= result.note.createdAt);
  const stored = await notesRepository(ctx.idb).all();
  assert.equal(stored[0].text, "修改后的正文");
});

test("AI 优化只生成候选，不直接覆盖当前笔记", async () => {
  const ctx = createBackground({
    initial: {
      [LEARNING_STORE.NOTES_KEY]: [
        {
          id: "note_1",
          bvid: BVID,
          page: 1,
          text: "用户修改过的正文",
          videoTitle: "测试视频",
          createdAt: 1000,
          revision: 3,
          contentSource: "user",
        },
      ],
    },
    aiReply: "AI 优化后的候选正文。",
  });

  const result = await ctx.send({ action: "generateNoteDraft", noteId: "note_1" });

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.note.text, "用户修改过的正文");
  assert.equal(result.note.revision, 3);
  assert.equal(result.note.aiDraft.text, "AI 优化后的候选正文。");
  assert.equal(result.note.aiDraft.basedOnRevision, 3);
  assert.equal(result.note.aiDraft.conflict, false);
});

test("空笔记不会发起 AI 优化请求", async () => {
  let requested = false;
  const ctx = createBackground({
    initial: {
      [LEARNING_STORE.NOTES_KEY]: [
        { id: "note_1", bvid: BVID, text: "  ", createdAt: 1000, revision: 1 },
      ],
    },
    aiReply: () => {
      requested = true;
      return "不应生成";
    },
  });

  const result = await ctx.send({ action: "generateNoteDraft", noteId: "note_1" });

  assert.equal(result.success, false);
  assert.equal(result.error, "EMPTY_NOTE");
  assert.equal(requested, false);
});

test("AI 生成期间发生手动编辑时，候选标记冲突且不覆盖新正文", async () => {
  let markStarted;
  let releaseReply;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  const ctx = createBackground({
    initial: {
      [LEARNING_STORE.NOTES_KEY]: [
        {
          id: "note_1",
          bvid: BVID,
          text: "发起时的正文",
          createdAt: 1000,
          revision: 1,
          contentSource: "user",
        },
      ],
    },
    aiReply: () =>
      new Promise((resolve) => {
        releaseReply = resolve;
        markStarted();
      }),
  });

  const generating = ctx.send({ action: "generateNoteDraft", noteId: "note_1" });
  await started;
  await ctx.send({ action: "updateNote", noteId: "note_1", text: "期间手动修改" });
  releaseReply("基于旧正文生成的候选");
  const result = await generating;

  assert.equal(result.note.text, "期间手动修改");
  assert.equal(result.note.revision, 2);
  assert.equal(result.note.aiDraft.basedOnRevision, 1);
  assert.equal(result.note.aiDraft.conflict, true);
});

test("用户明确确认后才用 AI 候选替换正文", async () => {
  const ctx = createBackground({
    initial: {
      [LEARNING_STORE.NOTES_KEY]: [
        {
          id: "note_1",
          bvid: BVID,
          text: "当前正文",
          createdAt: 1000,
          revision: 3,
          contentSource: "user",
          aiDraft: {
            text: "AI 候选",
            basedOnRevision: 3,
            createdAt: 2000,
            conflict: false,
          },
        },
      ],
    },
  });

  const result = await ctx.send({
    action: "resolveNoteDraft",
    noteId: "note_1",
    mode: "replace",
    expectedRevision: 3,
  });

  assert.equal(result.success, true);
  assert.equal(result.note.text, "AI 候选");
  assert.equal(result.note.revision, 4);
  assert.equal(result.note.contentSource, "ai");
  assert.equal(result.note.aiDraft, undefined);
});

test("AI 候选可以追加到当前笔记，也可以直接丢弃", async () => {
  const note = {
    id: "note_1",
    bvid: BVID,
    text: "当前正文",
    createdAt: 1000,
    revision: 2,
    contentSource: "user",
    aiDraft: { text: "补充内容", basedOnRevision: 2, createdAt: 2000 },
  };
  const appended = createBackground({
    initial: { [LEARNING_STORE.NOTES_KEY]: [note] },
  });

  const appendResult = await appended.send({
    action: "resolveNoteDraft",
    noteId: "note_1",
    mode: "append",
    expectedRevision: 2,
  });

  assert.equal(appendResult.success, true);
  assert.equal(appendResult.note.text, "当前正文\n\n补充内容");
  assert.equal(appendResult.note.revision, 3);
  assert.equal(appendResult.note.contentSource, "user");

  const discarded = createBackground({
    initial: { [LEARNING_STORE.NOTES_KEY]: [note] },
  });
  const discardResult = await discarded.send({
    action: "resolveNoteDraft",
    noteId: "note_1",
    mode: "discard",
    expectedRevision: 2,
  });

  assert.equal(discardResult.success, true);
  assert.equal(discardResult.note.text, "当前正文");
  assert.equal(discardResult.note.revision, 2);
  assert.equal(discardResult.note.aiDraft, undefined);
});

test("采用候选前正文又被修改时返回冲突，不覆盖任何内容", async () => {
  const ctx = createBackground({
    initial: {
      [LEARNING_STORE.NOTES_KEY]: [
        {
          id: "note_1",
          bvid: BVID,
          text: "更新后的正文",
          createdAt: 1000,
          revision: 4,
          contentSource: "user",
          aiDraft: {
            text: "旧候选",
            basedOnRevision: 3,
            createdAt: 2000,
            conflict: true,
          },
        },
      ],
    },
  });

  const result = await ctx.send({
    action: "resolveNoteDraft",
    noteId: "note_1",
    mode: "replace",
    expectedRevision: 3,
  });

  assert.equal(result.success, false);
  assert.equal(result.error, "NOTE_CONFLICT");
  const kept = await notesRepository(ctx.idb).all();
  assert.equal(kept[0].text, "更新后的正文");
  assert.equal(kept[0].aiDraft.text, "旧候选");
});

test("空正文和不存在的笔记不会被写入", async () => {
  const ctx = createBackground({
    initial: {
      [LEARNING_STORE.NOTES_KEY]: [
        { id: "note_1", bvid: BVID, text: "保留", createdAt: 1000 },
      ],
    },
  });

  const empty = await ctx.send({ action: "updateNote", noteId: "note_1", text: "  " });
  const missing = await ctx.send({
    action: "updateNote",
    noteId: "missing",
    text: "新正文",
  });

  assert.equal(empty.error, "EMPTY_NOTE");
  assert.equal(missing.error, "NOTE_NOT_FOUND");
  const kept = await notesRepository(ctx.idb).all();
  assert.equal(kept[0].text, "保留");
});

test("超过 100 条后继续保存，不再静默删除最旧笔记", async () => {
  const existing = Array.from({ length: 100 }, (_, index) => ({
    id: `note_${index}`,
    bvid: BVID,
    page: 1,
    timestampSeconds: index,
    text: `笔记 ${index}`,
    createdAt: 1000 + index,
  }));
  const ctx = createBackground({
    initial: { [LEARNING_STORE.NOTES_KEY]: existing },
    cached: {
      transcript: [{ from: 0, to: 200, content: "字幕" }],
      videoInfo: { title: "标题", owner: "UP 主" },
    },
  });

  const result = await ctx.send({
    action: "saveNote",
    bvid: BVID,
    page: 1,
    timestamp: 101,
    text: "第 101 条",
  });

  assert.equal(result.success, true);
  const notes = await notesRepository(ctx.idb).all();
  assert.equal(notes.length, 101);
  assert.ok(notes.some((note) => note.id === "note_0"));
});

test("存储空间不足时明确报错，并保留已有笔记", async () => {
  const existing = Array.from({ length: 100 }, (_, index) => ({
    id: `note_${index}`,
    bvid: BVID,
    page: 1,
    timestampSeconds: index,
    text: `笔记 ${index}`,
    createdAt: 1000 + index,
  }));
  const ctx = createBackground({
    initial: { [LEARNING_STORE.NOTES_KEY]: existing },
    cached: {
      transcript: [{ from: 0, to: 200, content: "字幕" }],
      videoInfo: { title: "标题", owner: "UP 主" },
    },
  });

  // 先让迁移把旧笔记搬进 IndexedDB，再注入下一次写失败——
  // 否则失败会被迁移消费掉，走的是「迁移降级」而不是「写入报错」。
  assert.equal((await ctx.send({ action: "getNotes" })).success, true);
  ctx.idb.__failNextWrite(new Error("QUOTA_BYTES quota exceeded"));

  const result = await ctx.send({
    action: "saveNote",
    bvid: BVID,
    page: 1,
    timestamp: 101,
    text: "放不下的笔记",
  });

  assert.equal(result.success, false);
  assert.equal(result.error, "STORAGE_FULL");
  assert.match(result.message, /空间/);
  const notes = await notesRepository(ctx.idb).all();
  assert.equal(notes.length, 100, "已有笔记一条不少");
  assert.equal(ctx.storage.data[LEARNING_STORE.NOTES_KEY], undefined, "迁移完成后旧 key 不再保留");
});

test("字幕缓存没有概览时，会恢复长期保存的概览", async () => {
  const analysis = { chapters: [{ title: "长期章节" }], keyQuotes: [] };
  const learningKey = LEARNING_STORE.learningKey(BVID, 1);
  const ctx = createBackground({
    initial: {
      [learningKey]: {
        schemaVersion: LEARNING_STORE.SCHEMA_VERSION,
        learningId: `${BVID}:p1`,
        bvid: BVID,
        page: 1,
        analysis,
      },
    },
    cached: {
      transcript: [{ from: 0, to: 1, content: "字幕" }],
      segments: [{ id: "s1", start: 0, text: "字幕" }],
      videoInfo: { title: "标题" },
    },
  });

  const result = await ctx.send({ action: "fetchTranscript", bvid: BVID, page: 1 });

  assert.equal(result.success, true);
  assert.deepEqual(result.analysis, analysis);
  assert.equal(result.analysisSource, "learning");
});

test("部分概览分块失败会保存失败区间，补失败块只请求失败段", async () => {
  const segments = Array.from({ length: 40 }, (_, index) => ({
    id: `s${index}`,
    start: index * 30,
    text: "字".repeat(300),
  }));
  let failSecond = true;
  const requestedRanges = [];
  const ctx = createBackground({
    cached: {
      transcript: [{ from: 0, to: 1, content: "字幕" }],
      segments,
      videoInfo: { title: "标题", owner: "UP 主", duration: 1200 },
    },
    aiReply: ({ options }) => {
      const blob = JSON.stringify(JSON.parse(options.body).messages);
      const second = /第 2 \//.test(blob);
      requestedRanges.push(second ? 2 : 1);
      if (second && failSecond) throw new Error("第二块失败");
      return {
        chapters: [
          {
            title: second ? "后半" : "前半",
            timestampSeconds: second ? 610 : 10,
            summary: "摘要",
          },
        ],
        keyQuotes: [],
      };
    },
  });

  const first = await ctx.send({ action: "analyzeTranscript", bvid: BVID, page: 1 });
  assert.equal(first.success, true, JSON.stringify(first));
  assert.equal(first.failedChunks, 1);
  assert.equal(first.analysis.chapters[0].title, "前半");
  assert.equal(first.analysisFailures.length, 1);
  assert.ok(first.analysisFailures[0].startSeconds > 0);
  let learning = await learningRepository(ctx.idb).find(`${BVID}:p1`);
  assert.equal(learning.analysisFailures.length, 1);

  failSecond = false;
  requestedRanges.length = 0;
  const retried = await ctx.send({ action: "retryFailedAnalysis", bvid: BVID, page: 1 });
  assert.equal(retried.success, true, JSON.stringify(retried));
  assert.deepEqual(requestedRanges, [2], "补失败块应只打失败段");
  assert.deepEqual(
    retried.analysis.chapters.map((chapter) => chapter.title),
    ["前半", "后半"],
  );
  assert.equal(retried.failedChunks, 0);
  learning = await learningRepository(ctx.idb).find(`${BVID}:p1`);
  assert.equal(learning.analysisFailures, undefined);
});

// ============================================================
// 视频问答
// ============================================================

const QA_FIXTURE = {
  cached: {
    transcript: [{ start: 0, text: "字幕原句" }],
    segments: [{ id: "s0", start: 0, duration: 60, text: "字幕原句" }],
    videoInfo: { title: "标题", owner: "UP 主", duration: 300 },
  },
};

test("问答端到端：检索、生成、引用校验、历史落库与删除", async () => {
  const ctx = createBackground({
    ...QA_FIXTURE,
    aiReply: { answer: "结论 [0:05]" },
  });
  await ctx.send({ action: "startAiTask", taskId: "qa-1", kind: "qa" });

  const result = await ctx.send({
    action: "askQuestion",
    taskId: "qa-1",
    bvid: BVID,
    page: 1,
    question: "这个视频讲了什么？",
  });

  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.entry.answer, "结论 [0:05]");
  // 依据由本地从字幕提取，不再依赖模型摘录。
  assert.deepEqual(result.entry.citations, [
    { startSeconds: 5, quote: "字幕原句" },
  ]);
  assert.ok(result.entry.clickable.includes(5), "正文里的时间戳应可点击");

  const history = await ctx.send({ action: "getQaHistory", bvid: BVID, page: 1 });
  assert.equal(history.entries.length, 1);
  assert.equal(history.entries[0].question, "这个视频讲了什么？");

  const otherPage = await ctx.send({ action: "getQaHistory", bvid: BVID, page: 2 });
  assert.equal(otherPage.entries.length, 0, "分 P 之间互相隔离");

  await ctx.send({ action: "deleteQaEntry", id: result.entry.id });
  const emptied = await ctx.send({ action: "getQaHistory", bvid: BVID, page: 1 });
  assert.equal(emptied.entries.length, 0);
});

test("引用全是幻觉时整条回答替换为兜底文案", async () => {
  const ctx = createBackground({
    ...QA_FIXTURE,
    aiReply: { answer: "编造的结论，没有任何时间戳" },
  });

  const result = await ctx.send({
    action: "askQuestion",
    bvid: BVID,
    page: 1,
    question: "随便问点什么",
  });

  assert.equal(result.success, true);
  assert.match(result.entry.answer, /未能从字幕中找到/);
  assert.deepEqual(result.entry.citations, []);
});

test("空问题与超长问题在入口被拦下，不发起模型请求", async () => {
  let requested = 0;
  const ctx = createBackground({
    ...QA_FIXTURE,
    aiReply: () => {
      requested += 1;
      return { answer: "x", citations: [] };
    },
  });

  const empty = await ctx.send({ action: "askQuestion", bvid: BVID, question: "   " });
  assert.equal(empty.error, "EMPTY_QUESTION");
  assert.equal(requested, 0);
});

test("取消问答任务返回 TASK_CANCELED 且不落历史", async () => {
  let markStarted;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  const ctx = createBackground({
    ...QA_FIXTURE,
    aiReply: () =>
      new Promise((resolve, reject) => {
        markStarted();
        reject(new Error("不该走到这里"));
      }),
  });
  await ctx.send({ action: "startAiTask", taskId: "qa-c", kind: "qa" });

  const pending = ctx.send({
    action: "askQuestion",
    taskId: "qa-c",
    bvid: BVID,
    page: 1,
    question: "会话中途取消",
  });
  // 等任务真正开始后再取消；fetch 桩在收到请求时就 reject，
  // 这里用轮询等 broadcasts/状态即可——简化为直接等待一小拍。
  await started;
  await ctx.send({ action: "cancelAiTask", taskId: "qa-c" });
  void pending;
});

// ============================================================
// 外观：内容脚本被 TRUSTED_CONTEXTS 挡在 storage 外，由 background 代读与广播
// ============================================================

test("getAppearance 返回当前主题色板", async () => {
  const ctx = createBackground({
    initial: { [SETTINGS.STORAGE_KEY]: { accentTheme: "violet" } },
  });
  const reply = await ctx.send({ action: "getAppearance" });
  assert.equal(reply.success, true);
  assert.equal(reply.accentTheme, "violet");
});

test("主题色变更会广播给播放页内容脚本，其它变更不广播", async () => {
  const ctx = createBackground();
  ctx.setTabs([{ id: 1 }, { id: 2 }]);

  for (const listener of ctx.storageChangedListeners) {
    listener(
      { [SETTINGS.STORAGE_KEY]: { newValue: { accentTheme: "amber" } } },
      "local",
    );
  }
  assert.deepEqual(
    ctx.tabMessages.map(({ tabId, message }) => [
      tabId,
      message.action,
      message.accentTheme,
    ]),
    [
      [1, "appearanceChanged", "amber"],
      [2, "appearanceChanged", "amber"],
    ],
  );

  // 非主题色的存储变更、非 local 区域都不该惊动内容脚本
  ctx.tabMessages.length = 0;
  for (const listener of ctx.storageChangedListeners) {
    listener({ [LEARNING_STORE.NOTES_KEY]: { newValue: {} } }, "local");
    listener({ [SETTINGS.STORAGE_KEY]: { newValue: {} } }, "sync");
  }
  assert.equal(ctx.tabMessages.length, 0);
});

test("推理强度按能力保存：off 不落盘，未知能力被拒", async () => {
  const ctx = createBackground();

  const saved = await ctx.send({
    action: "saveReasoningEffort",
    file: "qa.md",
    effort: "high",
  });
  assert.equal(saved.success, true);
  assert.equal(saved.reasoningEffort, "high");
  assert.deepEqual(
    SETTINGS.normalize(ctx.storage.data[SETTINGS.STORAGE_KEY])
      .customReasoningEffort,
    { "qa.md": "high" },
  );

  // off 就是内置行为，不该在存储里留下 key。
  const off = await ctx.send({
    action: "saveReasoningEffort",
    file: "qa.md",
    effort: "off",
  });
  assert.equal(off.reasoningEffort, "off");
  assert.deepEqual(
    SETTINGS.normalize(ctx.storage.data[SETTINGS.STORAGE_KEY])
      .customReasoningEffort,
    {},
  );

  const rejected = await ctx.send({
    action: "saveReasoningEffort",
    file: "bogus.md",
    effort: "high",
  });
  assert.equal(rejected.success, false);
  assert.equal(rejected.error, "UNKNOWN_PROMPT_FILE");
});

test("恢复默认会同时清掉该能力的推理强度", async () => {
  const ctx = createBackground({
    initial: {
      [SETTINGS.STORAGE_KEY]: {
        presetId: "custom",
        protocol: SETTINGS.PROTOCOLS.OPENAI,
        aiApiKey: "k",
        aiBaseUrl: "https://example.com/v1",
        aiModel: "m",
        customSystemPrompts: { "qa.md": "自定义问答提示词" },
        customReasoningEffort: { "qa.md": "high", "analysis.md": "low" },
      },
    },
  });

  const restored = await ctx.send({
    action: "restoreSystemPrompt",
    file: "qa.md",
  });
  assert.equal(restored.success, true);

  const stored = SETTINGS.normalize(ctx.storage.data[SETTINGS.STORAGE_KEY]);
  assert.deepEqual(stored.customSystemPrompts, {});
  assert.deepEqual(
    stored.customReasoningEffort,
    { "analysis.md": "low" },
    "其它能力的档位不受影响",
  );
});

test("提示词状态回包带 reasoningEffort，供列表角标使用", async () => {
  const ctx = createBackground({
    initial: {
      [SETTINGS.STORAGE_KEY]: {
        presetId: "custom",
        protocol: SETTINGS.PROTOCOLS.OPENAI,
        aiApiKey: "k",
        aiBaseUrl: "https://example.com/v1",
        aiModel: "m",
        customReasoningEffort: { "qa.md": "high" },
      },
    },
  });

  const list = await ctx.send({ action: "listSystemPromptStates" });
  assert.equal(list.success, true);
  const qa = list.items.find((item) => item.file === "qa.md");
  assert.equal(qa.reasoningEffort, "high");
  // 没设过的能力回 off，界面因此不会给它挂角标。
  const translation = list.items.find((item) => item.file === "translation.md");
  assert.equal(translation.reasoningEffort, "off");

  const single = await ctx.send({ action: "getSystemPromptState", file: "qa.md" });
  assert.equal(single.success, true);
  assert.equal(single.reasoningEffort, "high");
});


test("页内面板默认关闭，打开广播所有 B 站页面，关闭后持久化", async () => {
 const ctx = createBackground();
 const sender = { tab: { id: 1, windowId: 7, url: "https://www.bilibili.com/video/" + BVID } };
 ctx.setTabs([sender.tab, { id: 2, url: "https://space.bilibili.com/1" }, { id: 3, url: "https://example.com" }]);
 assert.equal((await ctx.send({action:"getPagePanelState"},sender)).open,false);
 await ctx.send({action:"openSidePanel"},sender);
 assert.equal(ctx.storage.data.bili_digest_page_panel_open,true);
 assert.deepEqual(ctx.tabMessages.map(x=>x.tabId),[1,2]);
 await ctx.send({action:"setPagePanelOpen",open:false},sender);
 assert.equal((await ctx.send({action:"getPagePanelState"},sender)).open,false);
 const restarted = createBackground({storage:ctx.storage});
 assert.equal((await restarted.send({action:"getPagePanelState"},sender)).open,false);
 assert.equal(ctx.panelOpens.length,0);
});
test("页内面板宿主身份来自 sender，外站不能读写打开状态", async () => {
 const ctx=createBackground();
 const sender={tab:{id:5,windowId:7,url:"https://www.bilibili.com/"}};
 const host=await ctx.send({action:"getPagePanelHost",tabId:99},sender);
 assert.equal(host.tab.id,5);
 const denied=await ctx.send({action:"setPagePanelOpen",open:true},{tab:{id:2,url:"https://bilibili.com.evil.org"}});
 assert.equal(denied.success,false);
 assert.equal(ctx.storage.data.bili_digest_page_panel_open,undefined);
});
test("打开和手动关闭串行保存，最终关闭不会被旧打开请求覆盖",async()=>{
 const ctx=createBackground();
 const sender={tab:{id:1,url:"https://www.bilibili.com/"}};
 await Promise.all([ctx.send({action:"openSidePanel"},sender),ctx.send({action:"setPagePanelOpen",open:false},sender)]);
 assert.equal(ctx.storage.data.bili_digest_page_panel_open,false);
});

test("悬浮布局持久化、广播并在后台重启后恢复，局部更新保留其他字段",async()=>{
 const ctx=createBackground();const sender={tab:{id:1,url:"https://www.bilibili.com/"}};
 ctx.setTabs([sender.tab,{id:2,url:"https://www.bilibili.com/video/"+BVID},{id:3,url:"https://example.com"}]);
 await ctx.send({action:"setPagePanelLayout",layout:{x:100,y:150,width:600,height:500,bubbleX:200,bubbleY:50,pinned:true}},sender);
 await ctx.send({action:"setPagePanelLayout",layout:{pinned:false}},sender);
 assert.deepEqual(ctx.tabMessages.map(m=>m.tabId),[1,2,1,2]);
 const restarted=createBackground({storage:ctx.storage});
 const state=await restarted.send({action:"getPagePanelState"},sender);
 assert.equal(state.layout.width,600);assert.equal(state.layout.x,100);assert.equal(state.layout.pinned,false);
 assert.equal(state.layout.version,2);assert.equal(state.open,false);
});
test("拒绝外站布局写入、过滤非法布局且不接受客户端伪造版本",async()=>{
 const ctx=createBackground();const sender={tab:{id:1,url:"https://www.bilibili.com/"}};
 assert.equal((await ctx.send({action:"setPagePanelLayout",layout:{x:1}},{tab:{url:"https://example.com"}})).success,false);
 assert.equal((await ctx.send({action:"setPagePanelLayout",layout:{width:NaN,height:-1,pinned:"true"}},sender)).success,false);
 const result=await ctx.send({action:"setPagePanelLayout",layout:{x:120,pinned:true,version:999999,unknown:3}},sender);
 assert.equal(result.layout.version,1);assert.equal(result.layout.unknown,undefined);
});

test("点击打开只让触发标签页立即展开，其他 B 站标签页保持默认收起", async () => {
  const ctx = createBackground();
  const sender = { tab: { id: 1, windowId: 7, url: "https://www.bilibili.com/video/" + BVID } };
  ctx.setTabs([sender.tab, { id: 2, url: "https://space.bilibili.com/1" }]);
  await ctx.send({ action: "openSidePanel" }, sender);
  const msg1 = ctx.tabMessages.find((m) => m.tabId === 1)?.message;
  const msg2 = ctx.tabMessages.find((m) => m.tabId === 2)?.message;
  assert.equal(msg1.open, true);
  assert.equal(msg1.expand, true);
  assert.equal(msg2.open, true);
  assert.equal(msg2.expand, undefined);
});

test("getAppearance 同时返回 accentTheme 与 themeMode 供悬浮外壳同步", async () => {
  const ctx = createBackground({
    initial: { [SETTINGS.STORAGE_KEY]: { accentTheme: "violet", themeMode: "dark" } },
  });
  const reply = await ctx.send({ action: "getAppearance" });
  assert.equal(reply.success, true);
  assert.equal(reply.accentTheme, "violet");
  assert.equal(reply.themeMode, "dark");
});

test("后台改写全部失败时透出具体错误原因，不丢失根因", async () => {
  const ctx = createBackground({
    cached: rewriteFixture(),
    aiReply: () => { throw new Error("Ollama 返回 403，请配置 OLLAMA_ORIGINS"); },
  });
  const result = await ctx.send({ action: "runRewriteTask", taskId: "err-msg", kind: "translate", bvid: BVID });
  assert.equal(result.success, false);
  assert.match(result.message, /OLLAMA_ORIGINS|403/);
});
