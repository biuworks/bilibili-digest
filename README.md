# Digest for Bilibili

把 B 站视频变成学习资源：在 B 站页面内打开可移动悬浮面板，阅读字幕、对照双语、生成章节概览、划词解释，并记下带时间戳的笔记。

**B 站网页端的 [youtube-digest](https://github.com/zarazhangrui/youtube-digest) 复刻项目**，架构蓝本与提示词起点来自上游仓库（MIT）。

## 页内悬浮面板

面板直接嵌在 B 站网页中，复用完整的字幕、概览、问答与笔记界面，不改动播放器 DOM，也不再占住非 B 站标签页：

- **仅在 B 站显示**：点击视频页「Digest」按钮或浏览器扩展图标打开并展开面板；各 B 站标签页自动加载对应视频字幕，切到其他网站自然隐藏，返回 B 站自动恢复。
- **悬停展开、移出收起**：已打开的标签页显示「DG」悬浮按钮，鼠标移入展开面板，离开后自动收起；收起时保留内容与进行中的任务。点击「固定」保持展开。
- **自由调整与跨标签同步**：支持拖动悬浮按钮或面板标题栏移动位置，拖动四边或四角缩放；位置、尺寸、按钮位置与固定状态持久化保存并同步到所有 B 站标签页。小窗口仅按当前可见范围限制显示，不会覆盖已保存布局。
- **一键恢复与尊重关闭**：点击「恢复默认布局」重置尺寸、位置与固定状态；点击「×」会关闭所有 B 站标签页的面板并持久保存，再次主动点击扩展图标或「Digest」按钮前不会自动弹出。
- **外观同步**：悬浮按钮、边框与标题栏跟随设置页的主题色板与明暗模式实时切换。

<img src="imgs/floating-panel.png" width="640" alt="B 站页内悬浮面板">

---

<a id="store-install"></a>

## 安装（Chrome 与 Edge 商店）

同一份代码、同一个安装包，两边功能没有差别。需要 116 及以上的版本。

[![Chrome Web Store](https://img.shields.io/badge/Chrome_Web_Store-Digest_for_Bilibili-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/digest-for-bilibili/cfndfabkpfgihcgknbgfnkjlmndhhmfc)
[![Microsoft Edge Add-ons](https://img.shields.io/badge/Microsoft_Edge_Add--ons-Digest_for_Bilibili-0078D7?style=for-the-badge&logo=microsoftedge&logoColor=white)](https://microsoftedge.microsoft.com/addons/detail/digest-for-bilibili/jlfmjhkcbnkgghefieaagkcccjojmnkm)

| 商店 | 上线日期 | 安装链接 |
| --- | --- | --- |
| Chrome Web Store | 2026-08-15 | [安装 Digest for Bilibili](https://chromewebstore.google.com/detail/digest-for-bilibili/cfndfabkpfgihcgknbgfnkjlmndhhmfc) |
| Microsoft Edge Add-ons | 2026-08-17 | [安装 Digest for Bilibili](https://microsoftedge.microsoft.com/addons/detail/digest-for-bilibili/jlfmjhkcbnkgghefieaagkcccjojmnkm) |

商店索引可能稍晚更新，直达链接可正常使用。

---

## 字幕

字幕取自 B 站官方接口，不经第三方服务。

- 原文 / 译文 / 双语三种视图；中文译英、外文译中，方向按字幕轨语种自动选择
- 默认先用人工字幕。只有机翻中文、另有人工外文轨时用人工外文；UP 主只上传了一种语言时用那种语言。中英都有人工字幕时仍先用中文
- 同一字幕文件只留更具体的语言名。文件不同的「中文（中国）」会保留：播放器单独列出它，未登录时往往只有它有正文
- 顺句：为 AI 字幕补标点、改同音错别字，不改措辞、不动时间轴
- 顺句与翻译显示批次进度，可随时停止；已完成内容保留
- 顺句与翻译由后台调度全部批次。刷新网页、整页导航或关闭悬浮面板不会主动取消任务；重新打开同一视频可关联已有任务并读取结果。手动关闭面板后，任务完成不会使面板自动弹出。
- 若浏览器退出或扩展后台被回收，任务可能中断；重新打开后可再次启动，利用已保存的结果只补未完成分段，不会被旧的“正在运行”状态锁住。
- 当前句跟随播放高亮，点一句跳到对应时间；跟丢了有「回到当前句」
- 全文搜索（快捷键 `/`）、复制、导出 TXT
- 字幕 TXT 文件名为「充电/普通-博主名-发布日期-视频标题.txt」，根据视频是否为充电专属添加前缀，日期按北京时间显示为 `YYYY-MM-DD`。旧缓存会在导出时补取视频信息；无法获取日期时使用「未知日期」，无法确认充电属性时使用「未知类型」，避免误标为普通视频。

<img src="imgs/transcript.png" width="440" alt="字幕双语对照">

## 概览

AI 通读字幕，产出带时间戳的章节，金句按时间挂在所属章节之下。点章节或金句即可跳转。

长视频按分段切块并发生成，块与块之间携带重叠上下文；部分失败不影响已完成的部分，概览里可单独补失败块。生成期间可停止，完成后可重新生成。分块长度与重叠字数在设置页调整。

<img src="imgs/overview.png" width="440" alt="概览章节与金句">

## 划词解释

选中字幕里的术语或概念，点「解释」。AI 结合前后文用大白话说明，浮层贴在选中文字旁边。

<img src="imgs/explain.png" width="440" alt="划词解释">

## 笔记

播放时点播放器上的「笔记」或按 `n`，记下当前时间点。AI 把当时那句字幕整理成通顺一句话。页内小窗出现时，这个按钮会让开，避免挡住小窗的关闭按钮。

卡片可编辑、回放、复制和跳转。手动改过正文后，可让 AI 给出优化建议，预览后再选择保留、替换或追加。优化可以停止，取消不改写正文。

笔记按视频与分 P 保存；可只看当前分 P，或翻全部历史。卡片上会标出 UP 主，翻全部时还会带视频标题。当前列表可导出为带时间戳链接的 Markdown，范围跟「本视频 / 全部」一致，也可按正文、标题或 UP 主搜索。概览或本视频笔记里还可以导出学习稿：YAML 头、章节、金句、笔记，可选附带当前视图的字幕。

设置页可导出或恢复 JSON 备份（不含 API 密钥）；外观上可选主题色板、明暗模式、文字浓度与界面字号，即改即生效，播放页上的扩展按钮也会跟随主题色。概览、翻译、顺句、划词解释、笔记与问答的系统提示词可在「管理提示词」独立页查看与自定义。

<img src="imgs/settings-prompts-entry.png" width="440" alt="设置页进入管理提示词">

<img src="imgs/prompts-manage.png" width="440" alt="提示词管理，自定义系统提示词">

<img src="imgs/notes.png" width="440" alt="时间戳笔记">

<img src="imgs/notes-refine.png" width="440" alt="笔记 AI 优化建议">

<img src="imgs/notes-search.png" width="440" alt="按 UP 主检索全部笔记">

<img src="imgs/learning-export.png" width="440" alt="导出完整学习稿">

## 问答

针对当前视频自由提问。AI 先在字幕里检索相关内容再组织回答，关键结论都带时间戳引用，点一下就跳回视频对应位置；引用必须是字幕原文，字幕里没有依据时如实回答「未找到」，不编造。

长视频只把检索命中的片段送给模型，省额度也更快；生成中可以随时停止。问答历史按视频保存，回答可一键复制。笔记和这些资料现在都存进浏览器的 IndexedDB，容量不再受旧存储的上限约束，升级自动迁移。

<img src="imgs/qa.png" width="440" alt="视频问答，结论带可点时间戳">

## 本地 Ollama

选择「本地 Ollama」后，测试连接若出现 403，是 Ollama 拒绝了扩展页面的来源，与 API 密钥无关。默认安装只接受本机页面，不接受 `chrome-extension://`。拉取模型列表可能成功，但对话和测试连接仍需设置 `OLLAMA_ORIGINS`。

启动 Ollama 前设置环境变量 `OLLAMA_ORIGINS=chrome-extension://*`，然后完全退出并重新启动 Ollama（只改变量、不重启不会生效）。

- macOS：终端执行 `launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"`，再从菜单栏退出 Ollama 并重新打开
- Windows：在系统环境变量中新增 `OLLAMA_ORIGINS`，值为 `chrome-extension://*`，然后从托盘退出 Ollama 再打开
- Linux：启动前 `export OLLAMA_ORIGINS=chrome-extension://*`，或在 systemd 服务里加上 `Environment=OLLAMA_ORIGINS=chrome-extension://*` 后重启服务

## 本地加载

商店安装见顶部 [安装](#store-install)。

跑 `npm run package` 得到 `dist/` 下的 zip，解压后打开扩展管理页（`chrome://extensions` 或 `edge://extensions`），开启开发者模式，加载解压目录。

装好后会打开设置页。字幕阅读开箱即用；顺句、翻译、概览、划词解释、笔记整理和问答需要先填模型服务地址和密钥。

商店审核底稿见 [STORE-LISTING.md](STORE-LISTING.md)。

## 许可与致谢

[MIT](LICENSE)。源自 [youtube-digest](https://github.com/zarazhangrui/youtube-digest)（MIT，Copyright (c) Zara Zhang），架构蓝本与部分提示词模板来自该仓库。出处见 LICENSE 与 `prompts/` 各文件头部。
