# 词篇

把每天背的单词，变成当天能读完的文章、长难句和复习节奏。

当前生产版本：`v0.8.2`。

## 个人静态版

词篇仍然是纯静态的个人学习站，不需要账号，也没有自建数据库：

- 首次打开会把内置的 855 个高考生词写入当前浏览器的单词本；
- 这 855 个词来自 `gaokao_uncertain_2026-12-04`，全部命中词库目录；
- 新增、移除、搜索和导出始终先写入当前设备，离线也能继续使用；
- 开启“跨设备学习同步”后，手机和电脑可通过一个私有 GitHub 仓库交换加密快照；
- 服务端只托管静态文件；私有仓库只保存 AES-GCM 密文，不保存明文单词、账号或口令。

内置基线在 `personal/seed-gaokao-855.json`。种子 ID 用于保证已移除的词不会在
每次刷新时重新出现；以后提供新的词表基线时，应生成新的种子 ID，而不是覆盖用户
的移除记录。

## 先跑起来

在 `E:\Learning\English\词篇` 下运行：

```powershell
node tools\serve.mjs
```

浏览器打开 `http://localhost:4173`。手机和电脑在同一个 Wi-Fi 时，手机打开电脑局域网地址即可预览；正式使用时部署 `dist/` 到 GitHub Pages、Cloudflare Pages 或任意静态站点。

> 手机正式安装 PWA 需要 HTTPS。局域网 HTTP 只能预览页面，Service Worker 和“添加到主屏幕”的完整能力请用 Cloudflare Pages、GitHub Pages 或其它 HTTPS 静态站验证。

## 正式构建

```powershell
node tools\verify.mjs
node tools\build-site.mjs
node tools\serve.mjs --dir dist --port 4174
```

`build-site.mjs` 只复制公开 PWA、内容包和内置词库，不会把工具、截图、任务状态或
生成器源码发布到静态站。

## 导入每日学习包

词篇不重复实现文章生成，而是接收现有流水线产出的学习包。生成完成后运行：

```powershell
node tools\ingest-pack.mjs `
  --pack "E:\Learning\English\00_学习包_20261129_645词" `
  --date 2026-12-04
```

脚本会：

1. 复制 `10_全部文章_交互阅读.html` 到 `content/<id>/reader.html`；
2. 在阅读器顶栏注入“⌂ 词篇”返回首页入口；
3. 生成内容包 `manifest.json`；
4. 计算阅读器 SHA-256；
5. 更新 `content/manifest.json` 的日期列表。

需要覆盖同一日期时加 `--force`。内容包导入后，手机上点右上角同步按钮即可看到新内容；已经打开过的阅读器会进入离线缓存。

## 同步内置词库

`cipian-vocab-review` 仍是四套摸底页的生成源；词篇保存一份同源发布副本，
因此从词库卡进入时不会跳出应用，也可以被 Service Worker 离线缓存。

词库源更新并重新生成后，在 `词篇` 下运行：

```powershell
node tools\sync-vocab-review.mjs
node tools\verify.mjs
```

同步脚本会：

1. 复制中考、高考、四级、六级四个页面及对应 manifest 到 `vocab/`；
2. 断言词数仍为 1541 / 2212 / 1985 / 1092；
3. 从四个页面抽取统一词库目录，生成 `vocab/catalog.json`；
4. 生成 `vocab/manifest.json`，记录来源 commit、目录、字节数和 SHA-256；
5. 让 `verify.mjs` 校验内置副本没有漂移。

## 单词本

四套摸底仍以原有 localStorage 键保存“高亮 / 不熟”状态。词篇读取统一目录后，
把高亮词自动派生为本地单词本：

- 按中考、高考、四级、六级分类；
- 支持全部/来源筛选、搜索和按首次加入日期分组；
- 点击单词进入详情，可看到中文释义、音标、常用搭配、来源分类、来源编号、加入时间和状态；
- 可从详情移出单词本，并同步取消对应摸底高亮；
- 支持 UTF-8 CSV 和空格分隔 TXT 导出（单词去重）；
- 统一目录和四套摸底页都会进入 Service Worker 缓存，断网也能查看。

详情数据由 `personal/word-details.json` 静态提供，覆盖统一目录的全部
6830 个词；释义来自 MIT 许可的 ECDICT，搭配优先使用 ECDICT 词典短语，
缺失时使用语料频率邻居兜底。数据在构建时固化，不在用户打开详情时联网。

旧的高亮词会在升级后首次打开词篇时自动迁入；首次发现时间不是历史高亮时间，
只表示词篇第一次建立该单词本记录的时间。

## 六级真题专栏

“文库”中的“六级真题”入口打开独立考试子站。试卷范围是完整非听力试卷：只排除
听力，Writing、Reading Section A/B/C、Translation、题型说明、题目、选项和必要
图片的数据契约都会保留。图片校验与渲染管线已经接入，合成卷包含必要图、装饰图
空 `alt`、A)–O) 词库与段落、10 个选词填空和 10 条匹配陈述；真实卷图片抽取随后续
导入票实现。阅读正文使用接近考试卷面的栏宽、字号、行距和段落缩进，桌面 1440
宽度下校准样本满行词数中位数为 15–17；试卷头部提供字号缩放，手机端自动改为单栏。

真实真题正文、题目、图片和答案不进入公开仓库。默认构建只包含原创合成演示卷：

```powershell
node tools\verify.mjs
node tools\build-site.mjs
node tools\verify.mjs --public-dist
node tools\privacy_regression.mjs
```

需要在本机预览真实内容时，把私用内容包放在 `reading/packs/private/`，再显式构建：

```powershell
node tools\build-site.mjs --include-private-exam-pack
node tools\serve.mjs --dir dist --port 4174
```

`reading/packs/private/` 已被 `.gitignore` 忽略。构建后的
`verify.mjs --public-dist` 会递归枚举 `dist/`，拒绝未列入清单的文件、私用包路径
和非合成阅读内容；`privacy_regression.mjs` 会临时注入正文、答案和图片旁路文件，
断言发布闸门拒绝后再清理，避免真实内容随 Pages 工件上传。

## 跨设备学习同步

同步仍然是个人静态模式，不提供多账号体系，也不需要自建服务器。每台设备首次使用时：

1. 在 GitHub 创建一个只授权 `arunguptan/cipian-sync` 的 fine-grained PAT，权限只需
   `Contents: Read and write`；
2. 打开词篇“设置 → 跨设备学习同步”，输入 PAT 和一个至少 8 个字符的同步口令；
3. 所有设备使用同一个同步口令；
4. 建议先让保存着当前标记的手机连接并上传，再让电脑连接拉取。

同步范围：

- 中考、高考、四级、六级四套词汇摸底高亮；
- 单词本条目、来源编号、加入时间和复习状态；
- 文章马克笔、直线下划线、波浪下划线；
- 已读文章、阅读进度和最后打开的内容包；
- 阅读字号、三档阅读模式、主题和侧栏状态。

不同步内容源配置、翻译缓存、文章包、应用版本和 Service Worker 缓存。远端快照使用
PBKDF2-SHA-256 + AES-256-GCM 加密；口令错误时同步会停止并保留本机数据，绝不会用
错误解密结果覆盖远端。离线、令牌失效、GitHub 限流和并发冲突都不会阻断阅读、
标记或单词本，恢复网络后会自动重试。

PAT 和口令默认只保存在当前浏览器的 IndexedDB 中；“忘记此设备”会删除本机凭据和
同步元数据，但不会删除私有仓库中的加密快照。口令无法找回，丢失后需要重新建立
同步口令和快照。

## 每日自动流水线

入口：

```powershell
node tools\pipeline.mjs submit `
  --words "E:\path\to\words.tsv" `
  --date 2026-12-04
```

这条命令复用现有 `_daily_reading` 生成器：

1. 冻结词表并记录 SHA-256；
2. 调用现有规格生成文章、长难句和题目；
3. 强制运行 `build -> validate -> build -> validate`；
4. 发布学习包；
5. 导入词篇 `content/`；
6. 校验版本、发布清单和内容 SHA-256。

任务状态在 `pipeline/jobs/<job-id>/status.json`。失败会保留失败阶段和错误，不会
生成 `PASS` 内容包。

GitHub Actions 模板：
`deploy/github-source/.github/workflows/daily-pack.yml`。它只从仓库 Secret
读取 `OPENAI_API_KEY`，不把 Key 放入客户端。

## 已验证

```powershell
py -3.13 tools\smoke_test.py
```

当前原型在 390×844 手机视口下通过：

- 首页 645 词、23 篇文章、123 条长难句；
- 底栏顺序为今天、词库、文库、设置；
- 词库分为“摸底 / 单词本”两个子板块；
- 词库页恰好提供四个应用内入口：中考基础 1541、高考增量 2212、四级增量 1985、六级增量 1092；
- `#vocab` 打开四张卡总览，`#vocab/zhongkao|gaokao|cet4|cet6` 可直接打开对应摸底页；
- 摸底页在词篇内嵌工作区打开，保留底部导航，不再跳到独立站点；
- 摸底高亮自动进入单词本，支持四类来源筛选、搜索、日期分组和单词详情；
- 单词详情支持中文释义、音标、常用搭配、返回来源摸底和移出单词本；
- 单词本 CSV/TXT 导出内容与当前筛选一致，TXT 用单个空格分隔并去重；
- `#vocab/wordbook` 和 `#vocab/wordbook/<source>/<word>` 支持直接打开；
- 四个内置摸底页加入 Service Worker 预缓存，断网也可打开；
- 四层互斥累计：高考阶段 3753、四级阶段 5738、六级阶段 6830；
- 文库和设置切换；
- 阅读器 23 篇文章与统一选区面板；
- Service Worker 注册；
- 版本号先本地显示，更新检查或 Service Worker 卡住时不再停留在“版本载入中”；
- 最新阅读器在首次安装后即预缓存；
- 全新离线导航仍能打开阅读器和统一选区面板；
- 两台独立浏览器可以同步词汇高亮、单词本、文章标记和阅读设置；
- 首次接入远端时的 tombstone 不会被 855 词种子复活；
- 删除单词可跨设备传播，错误口令不会触发上传；
- 离线修改保留在本机，恢复网络后补传；
- 手机端同步设置页无横向溢出；
- 六级真题旅程在 390×844 和 1440×900 下完成入口、目录、试卷、部分导航和缺包状态；
- 合成卷覆盖 Writing 必要图、A)–O) 词库、A)–O) 匹配段落、字号缩放和图片 `alt`；
- 桌面正文满行词数中位数为 15–17，手机正文左对齐、选项单列且内部元素无越界；
- 合成试卷正文按需读取并缓存，子站壳与目录可离线打开；
- 公开构建递归校验 `dist/`，真实私用内容包不会进入 Pages 工件；
- 发布清单与内容 reader SHA-256 全部匹配。

## 发布应用壳

每次改完界面或逻辑，用版本号生成应用发布清单：

```powershell
node tools\release.mjs --version 0.8.2
```

脚本会同步更新 `version.json`、`app.js` 和 Service Worker 缓存版本，生成 `release.json` 与 `SHA256SUMS.txt`。`tools/build-site.mjs` 会生成独立的 `dist/`；把 `dist/` 部署到静态站后，手机端会检查 `release.json` 并刷新 Service Worker。

## HTTPS 部署

建议使用 GitHub Pages：

1. 把本目录推送到 GitHub 仓库；
2. 仓库 Settings → Pages → Source 选择 GitHub Actions；
3. `.github/workflows/pages.yml` 会自动验证 SHA、构建 `dist/` 并发布；
4. 手机打开 `https://<账号>.github.io/<仓库>/`，浏览器菜单选择“添加到主屏幕”。

如果使用包含 `_daily_reading` 的完整源码仓库，使用
`deploy/github-source/.github/workflows/` 下的模板。

## 应用 OTA 与内容 OTA 分开

参考 TokenSwitchHub 的发布模型：

- 源码和构建配置不直接暴露在客户端；
- 发布端生成版本号、资产清单和 SHA-256；
- 客户端检查版本，下载后校验，再切换到新版本；
- 内容包和应用壳各自独立更新。

词篇 PWA 当前使用：

- `version.json` + Service Worker：应用壳版本更新；
- `content/manifest.json` + `readerSha256`：每日内容包更新；
- 浏览器缓存：离线阅读；
- `navigator.onLine`：网络不可用时显示离线状态，但保留阅读和标记。

正式上架时可在外层套 Capacitor：

- Android：APK 内更新或企业分发，内容仍走静态 manifest；
- iOS：App Store / TestFlight 分发，内容包可独立更新；
- 不建议把长期 API Key 放进客户端，生成服务应放在服务端或 GitHub Actions。

## 目录

```text
词篇/
  index.html
  styles.css
  app.js
  learning-sync-core.js
  learning-sync-client.js
  sw.js
  version.json
  manifest.webmanifest
  assets/
    icon.svg
  content/
    manifest.json
    <date>-<count>/
      manifest.json
      reader.html
  personal/
    seed-gaokao-855.json
    word-details.json
  vocab/
    manifest.json
    catalog.json
    zhongkao/
    gaokao/
    cet4/
    cet6/
  reading/
    index.html
    reader.html
    pack.js
    index.js
    reader.js
    styles.css
    packs/
      config.json
      synthetic/
  tools/
    serve.mjs
    ingest-pack.mjs
    sync-vocab-review.mjs
    pipeline.mjs
    verify.mjs
    build-site.mjs
    build-word-details.py
    privacy_regression.mjs
    release.mjs
    reading_smoke_test.py
    site-manifest.mjs
    smoke_test.py
    smoke_sync.py
    live_sync_test.py
  tests/
    learning-sync-core.test.mjs
    learning-sync-engine.test.mjs
  pipeline/
    prompts/generate-pack.md
    jobs/
  deploy/
    github-source/
  dist/
```

## 当前产品边界

这是可安装的移动优先 PWA，不是 App Store 原生包。它已经覆盖：

- 今日阅读入口；
- 个人静态版内置 855 个高考生词，无需账号；
- 内容包列表和搜索；
- 中考基础摸底、高考增量摸底、四级增量摸底、六级增量摸底四个入口；
- 文库中的六级真题入口、按套卷目录和非听力完整试卷骨架；
- 按来源分类的本地单词本、单词详情与 CSV/TXT 导出；
- 阅读器打开与本地进度；
- 阅读器内马克笔、下划线和波浪线；
- 内容源配置；
- 应用版本检查；
- 离线缓存和安装提示；
- 通过私有加密快照同步本机学习状态。

单词本继续以本机 `localStorage` 为实时数据源；跨设备同步是可选能力，通过用户自己的
私有仓库完成。应用源码和构建产物中不包含 PAT、同步口令或解密密钥。

“发单词文件自动生成文章”由 `tools/pipeline.mjs` 调用现有
`_daily_reading` 流水线完成；词篇负责接收、同步和展示成品包。服务端自动化入口
使用 `deploy/github-source/` 下的 GitHub Actions 模板。
