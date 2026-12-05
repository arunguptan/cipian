# 词篇

把每天背的单词，变成当天能读完的文章、长难句和复习节奏。

当前生产版本：`v0.6.1`。

## 个人静态版

词篇现在是纯静态的个人学习站，不需要账号，也没有云端数据库：

- 首次打开会把内置的 855 个高考生词写入当前浏览器的单词本；
- 这 855 个词来自 `gaokao_uncertain_2026-12-04`，全部命中词库目录；
- 之后新增、移除、搜索和导出都在当前设备完成；
- 不同手机或浏览器之间不会自动同步，换设备后会从同一份 855 词基线重新开始；
- 服务端只负责托管静态文件，不保存账号、密码或个人单词。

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
- 发布清单与内容 reader SHA-256 全部匹配。

## 发布应用壳

每次改完界面或逻辑，用版本号生成应用发布清单：

```powershell
node tools\release.mjs --version 0.6.1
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
  tools/
    serve.mjs
    ingest-pack.mjs
    sync-vocab-review.mjs
    pipeline.mjs
    verify.mjs
    build-site.mjs
    build-word-details.py
    release.mjs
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
- 按来源分类的本地单词本、单词详情与 CSV/TXT 导出；
- 阅读器打开与本地进度；
- 阅读器内马克笔、下划线和波浪线；
- 内容源配置；
- 应用版本检查；
- 离线缓存和安装提示。

单词本采用本机存储，不提供跨设备同步。需要多设备一致时，应另行设计带认证的
云端同步方案，不能把密码或长期密钥放进静态网页。

“发单词文件自动生成文章”由 `tools/pipeline.mjs` 调用现有
`_daily_reading` 流水线完成；词篇负责接收、同步和展示成品包。服务端自动化入口
使用 `deploy/github-source/` 下的 GitHub Actions 模板。
