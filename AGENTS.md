# Email Outreach 项目约定（Agent 指令）

本目录是 Obsidian 插件 **Email Outreach** 的源码与构建产物，独立 git 仓库。根目录另有 vault 级 `AGENTS.md`；本文件优先级更高。

## 定位与边界

- 插件做：筛选客户、解析联系人、调用 AI 生成开发邮件、审核、把邮件写回 Markdown，并按提醒时间通过**用户自备的 SMTP 账号**把已验收邮件发出去（AI 选择附件、正文可内嵌图、发送时附加签名）。
- 只读收件箱（IMAP INBOX）里的退信（NDR）来判断邮箱是否还有效：不展示邮件、不解析回复与退订、不改邮件状态（一律 `BODY.PEEK[]`，不发 `UID STORE`）、不删信不移动、只读 INBOX 且默认只回溯最近 7 天；不抓客户网站、不走第三方邮件服务商中转；不支持密送；抄送由联系人名下其余可用邮箱自动派生（见数据契约）。
- 另有一个手动命令「插入收件箱邮件到当前笔记」（仅编辑模式）：选当前客户的某个联系邮箱 → 只查最近 7 天（`INBOX_LOOKBACK_DAYS`）：`UID SEARCH SINCE <7 天前>` 拉窗口内信头（最多 `INBOX_SCAN_LIMIT`＝300 封，一条 `UID FETCH a,b,c` 批量取，服务器不认再退回逐封），在本地按 From / To / Cc 过滤（不依赖服务端 FROM/TO 搜索）；`includeRecipients`＝「也包含我发给他的邮件」时把 To/Cc 也算上，并额外 `LIST` 找「已发送」文件夹（优先 `\Sent` 标记，否则 modified UTF-7 解码后的中文名）查我发给他的邮件 → 选一封把 **主题 / 发件人 / 时间 / 正文 / 附件 / `cid:` 内嵌图**插到光标处（`src/core/inbox-message.ts`，签名与引用历史按 A 方案去掉；内嵌图原位写成 `![[attachments/…]]`，其余附件进 `- 附件：`；附件与内嵌图写 vault 的 `attachments/`，重名加 `-2` 等序号并改写双链）。弹窗（`src/obsidian/modals/inbox-pick.ts`）顶部固定「联系人邮箱下拉 + 也包含我发给他的邮件」复选框，换邮箱直接刷新下面的邮件列表（新在前、卡片式，列表内部滚动不撑破弹窗）；**没有预览/编辑页**，每行右边一个「插入」按钮，点了直接取整封、去签名与引用历史、落盘附件与内嵌图并插到光标（插入块只有 `- 发件人/时间/主题/附件` 元数据行 + 正文，**不写标题**）；上次选的邮箱记在 `{输出目录}/.state/inbox-pick.json`，查询排错日志追加到 `{输出目录}/.state/inbox-pick-log.jsonl`。全程仍只读收件箱（`BODY.PEEK[]`，不发 `UID STORE`）；手动命令只要求 IMAP 账号配好，不看 `imapEnabled`（那个开关只管退信定时检查）。
- 联网查找联系人只在用户手动触发时走 DeepSeek 官方 Search API（`POST {base}/v1/tools/search`，Bearer 鉴权，复用 AI 的地址与 Key，不走 chat 工具；`src/obsidian/web-search.ts` 的 `SearchProvider` 目前只有 DeepSeek 一项）：把搜索结果的 `summary` / 正文里的联系方式行 + 用户粘贴的内容交给 AI 按固定 JSON 契约（`CONTACT_SEARCH_SYSTEM_PROMPT`）抽出候选；找谁优先、保留谁、谁排前面、保留多少位由设置 `contactSearchInstructionFile` 指向的 Markdown 文件决定（`src/core/prompt.ts` 的 `DEFAULT_CONTACT_SEARCH_GUIDE` 是内置默认，留空/读不到就用它；只读主文件、不展开双链；超过 `MAX_CONTACT_SEARCH_GUIDE_CHARS` 截断并告警；默认文案直接列在设置项下方，插件不会自动往 vault 写这个文件），指导块只能改变取舍与顺序、不得改变输出契约，候选上限仍写死在 `MAX_SEARCH_CONTACTS` / `MAX_SEARCH_UPDATES`（= 20，按模型返回顺序截断）；**必须经复选框确认**才写盘；新增默认全选、已有联系人的补充默认不选；写入仍只经 `src/core/contact-editor.ts`（`appendContactToContent` / `replaceContactInContent`），更新只做增补（不删已有联系方式、不改 `#联系状态/…`、不覆盖真人姓名与已有备注），只动联系人区段，来源链接与证据不落盘。
- 一个客户可以针对多位适合的联系人各生成一封邮件（不限制每客户封数）；本地没有带邮箱联系人不调用 AI，AI 判断没有合适联系人时只标记提醒。
- 客户原始笔记只允许写：`AI开发信息`、用户勾选发送提醒 / 邮件发送成功后更新的 `最近联系时间`，同一时机把未开发的 `进度` 提升为 `2.初步开发`，以及联系状态标记——只在 `## Contact` / `## 联系人` 区段里包含该联系方式的那一行值后面增删一个 `#联系状态/<状态>` 标签。
  - `AI开发信息` 只在验收通过时写入一个双链。
  - `最近联系时间` 只写日期 `YYYY-MM-DD`，在用户勾选发送提醒主任务或邮件真的发出后写入；`跟进次数` 只读，不自动加 1。验收本身不写。
  - `进度` 只在原进度为空 / `0.` / `1.` 开头 / `已筛选` 时提升为 `2.初步开发`（数组保持数组、字符串保持字符串）；已到初步开发及更后面阶段不回退。逻辑在 `src/core/contact-log.ts` 的 `applyContactLogToFrontmatter`。
  - 验收提醒写入 AI 开发信息文件的 `## 发送提醒` 区段，不写客户笔记正文。
  - 联系状态标签（`src/core/contact-status.ts` 的 `setContactStatusInContent(content, { kind, value }, status)`，`kind` 是 `email` / `phone` / `link` / `channel`）：固定 5 个取值 `#联系状态/有效沟通`、`/失效`、`/不存在`、`/已满`、`/拒收`；未知二级值按 `失效` 处理但保留原文。**「失效」类状态（失效 / 不存在 / 已满 / 拒收）只跟邮箱走**：电话 / 链接 / 其它渠道行只能标 `有效沟通`，`setContactStatusInContent` 对非邮箱行写失效状态直接拒绝，解析时也把非邮箱行上的失效标签当没写（只有 `有效沟通` 记入 `Contact.statuses` / `ContactChannel.status`）。只做行级操作（邮箱按整地址、电话按纯数字、链接按 URL、渠道按「标签 + 内容」定位那一行），其它行 / 缩进 / frontmatter / 其它联系人一概不碰，写新标签时顺手清掉同一行上的旧写法标签；没有单独的数据文件。旧标签 `#邮箱状态/…` 仍读取，插件加载时由 `src/obsidian/status-tags.ts` 的 `migrateContactStatusTags` 自动改成 `#联系状态/…`（只改联系人区段、幂等），写入端只写 `#联系状态/…`。编辑入口统一在「管理当前客户联系人」里每行的状态控件：邮箱是「失效状态下拉（无标记 / 失效 / 不存在 / 已满 / 拒收）+ 有效沟通复选框」两套分离（互斥，勾选有效沟通会清空失效选择，选择失效状态会取消勾选），电话 / 链接 / 其它渠道只有「有效沟通」可标，只用复选框（失效类状态只跟邮箱走），审核弹窗与邮件列表只做只读展示。
  - `#联系状态/有效沟通` 是唯一不算失效的状态：保存联系人时只要有任意一行（邮箱 / 电话 / 链接 / 其它渠道）带着它，就把客户 `进度` 改成 `3.有效沟通`（`src/core/contact-log.ts` 的 `applyEffectiveContactProgress`，只向前推：已有阶段序号 ≥ 3 或无序号的人工结论如 `不开发` 不动；数组保持数组、字符串保持字符串；不写 `最近联系时间`）。其余 4 个状态一律算失效。
- 旧 AI 文件里的 `## AI 分析` 区段仍会解析，作为写邮件的参考上下文；新生成不再产生分析结果，也不再自动写客户分析字段。
- 例外（用户主动操作）：ribbon「管理当前客户联系人」会改该客户笔记的 `## Contact` / `## 联系人` 区段（新增 / 编辑 / 删除，逻辑在 `src/core/contact-editor.ts`，按行操作、只动目标联系人块），其它区段与 frontmatter 不碰；不动 AI 文件里的邮件块与 `## 发送提醒`。表单里岗位可选历史项（`settings.contactRoleHistory`，最多 50 条）也可自填；渠道标签作为电话/链接行尾的选项：电话行用复选框多选（一个号码可同时是 WhatsApp / WeChat 等，可不选，显示 `channelDisplayLabel` 的可读名称，按可读名称去重），链接行自动识别平台用复选框/下拉单选，写进文件仍是 `#Contact/...`（同一行可多个标签，内容去掉全部标签），认不出行的旧渠道原样保留（`extraChannels`），不再有单独的「其它渠道」输入框；备注写在首行 `- 姓名(岗位) 备注`，岗位未知写空小括号 `- 姓名() 备注`（`splitNameAndRole` 把空括号当姓名/备注的分隔符，`raw` 会去掉这组空括号；括号紧贴姓名或括号里只有号码/符号时也当岗位分隔符，落单括号会被丢掉；备注里的号码不再被当成电话（`extractTokens(text, true)`），避免 `(222) 3333` 这种备注把姓名和括号切断）。
- 姓名保留字：不知道对方姓名时姓名写 `官网公共`（公司公共邮箱）或 `无姓名`，两者都作为常用选项固定排在表单姓名下拉最前面（`src/core/contact-name.ts` 的 `contactNameKind` / `CONTACT_NAME_OPTIONS`）；读取端还认 `官网公共邮箱` / `公共邮箱` / `公司公共邮箱` / `未具名` / `未命名联系人`，以及旧数据里「用邮箱当名字」的情况，都算非真人（写入端只写规范写法）。文件里仍写 `- 官网公共() 备注`、`- 无姓名(采购) 备注`，不加字段不加标签；编辑回填时统一成规范写法（`canonicalContactName`）。提示词里非真人联系人的 `name` 给空串并带 `name_kind`（`generic` / `missing`），称呼规则（只在用户提示词，不进系统提示词）要求这类联系人一律用对方公司/团队名称称呼，不得把保留字或邮箱当人名；邮件块 `contact` 与发送提醒标题仍写文件里的名字文本。
- AI 输出结构由插件定义（`src/core/schema.ts`），指令文件只能提供业务知识，不能改变字段。
- 系统提示词固定在代码里（`src/core/prompt.ts` 的 `EMAIL_SYSTEM_PROMPT` 等），**不提供设置项**。里面只写代码会校验/补全的硬约束（JSON 契约、`contact_id`、附件与内嵌图、不写签名、不输出发送时间）和两条安全底线；写作风格、角色、市场策略一律写在 AI 指令文件里。同一规则只在系统提示词或用户提示词里出现一次。唯一例外是联网查找联系人的**人物筛选与排序指导**（找谁 / 保留谁 / 排序 / 数量，不含数据结构）：放在 `settings.contactSearchInstructionFile` 指向的 Markdown 文件里，作为用户提示词里的独立区块注入（`buildContactSearchUserPrompt` 的 `guide` 入参，空则用 `DEFAULT_CONTACT_SEARCH_GUIDE`）。

## 目录结构

```
src/core/       纯 TS：解析、校验、提示词、文件格式、筛选、语言表（禁止 import "obsidian"）
src/obsidian/   Obsidian 层：设置、视图、Bases、模态框、AI 客户端、流水线
tests/          自研 runner（tests/harness.ts）+ fixtures
scripts/        build.mjs / test.mjs / smoke-load.cjs / dev-parse-report.mjs
main.js         构建产物（纳入 git，便于回滚到可用状态）
styles.css      手写样式（不是产物）
```

## 命令

```bash
npm install --ignore-scripts
npm run typecheck
npm run test
npm run build
node scripts/smoke-load.cjs
```

沙箱/CI 里不要用 esbuild、vitest：它们会 spawn 子进程，在受限环境直接失败。构建与测试都必须保持「纯 Node 进程内」。

## 架构红线

1. `src/core/**` 不得 `import "obsidian"`；所有 Obsidian API 只能在 `src/obsidian/**`。
2. AI 返回必须先 `parseJsonLoose` → `validateAIResult` → 才能落盘。禁止跳过校验。
3. 收件邮箱只能来自本地联系人解析结果；AI 返回的邮箱仅用于比对。
4. 写客户 frontmatter 只能经 `adapter.updateFrontmatter`：验收时只写 `AI开发信息` 双链；`最近联系时间` 只能在用户勾选发送提醒或邮件发送成功后写入（同时可把未开发的 `进度` 提升为 `2.初步开发`），`跟进次数` 不写。
5. 修改邮件只能在原邮件块上追加版本（`addEmailVersion`），不新建「副本文件」。
6. 一个客户 = 一个 `{客户名} - AI开发信息.md`；客户属性只放一个双链（默认 `AI开发信息`）。
7. API 失败/取消不得删除已生成内容；失败原始响应写 `{输出目录}/.state/`；已有 AI 文件无法解析时不得覆盖。
8. MIME 构建与 SMTP / IMAP 协议只在 `src/core`（`mime.ts` / `smtp.ts` / `imap.ts` / `mail-compose.ts` / `bounce-report.ts`）；`net` / `tls` 只在 `src/obsidian/smtp-transport.ts` 与 `src/obsidian/imap-transport.ts` 出现，且必须懒加载并做 `typeof require !== "function"` 守卫。
8.1 附件路径必须经 `resolveAttachment`（vault 解析）校验才能写进文件；正文里解析不到的图片引用要被移除并记 warning，不得让一封图片写错就永远发不出去。
8.2 签名只在组装 MIME 时附加（`core/signature.ts` + `composeMail` 的 `signature` 入参），**不得写进邮件正文/修改历史**；正文里也不得出现姓名/职位/联系方式（由系统提示词的硬规则约束）。
9. 发送失败（网络、认证、收件人被拒、附件缺失、超限）**一律不修改任何本地文件**，只追加 `.state/send-log.jsonl`；`sent` / `sent_at` / 提醒勾选 / `最近联系时间` 只能由「服务器返回 250」这条路径写入。
9.1 失效邮箱：收件邮箱被标了失效状态（除 `有效沟通` 外的任何 `#联系状态/…`）就不发（`stage: "suppress"`，fail-closed，只写发送日志）；自动回写标签只有两条路径——SMTP 在 `rcpt` 阶段 550/551/552/553/554 且应答文本明确指向收件人（`src/core/bounce-rules.ts`，网易系 163/126/yeah.net/188 先查专属表），以及 IMAP 读到的退信（`src/core/bounce-report.ts`，`Final-Recipient` + `Status`/`Diagnostic-Code`）；发件侧/内容级拒收（`554 DT:SPM`、`MI:SPAM`、`client host blocked`、`relay denied`、认证失败）与 4xx 临时错误（含网易 `421 HL:`）不自动标记；唯一例外是 IMAP 退信正文明确写收件域/MX 不存在的硬失败，即使 DSN 标了 `delayed` / `4.x` 也按失效标记。
10. 同一封邮件不得并发发送（inFlight 键 `filePath#emailId`）；自动发送在 AI 生成任务运行期间暂停，避免同文件整篇写入互相覆盖。
11. 附件/图片缺失、附件数量或体积超限、收件邮箱非法时整封拒发（fail-closed），不静默截断、不发半成品。

## 数据契约不变式

- 勾选列（客户列表与邮件列表）支持 Shift 区间选择：纯逻辑在 `src/core/selection.ts` 的 `rangeSelectionAction`（按当前可见顺序取闭区间、跳过不可勾选行、整段已选中则取消），调用方只维护 anchor（上一次普通点击的行键）并在筛选/排序/搜索/翻页/全选后重置；不要用 index 当 anchor。
- AI 开发信息文件：`src/core/ai-file.ts` 的 `renderCustomerAIFile` / `parseCustomerAIFile` 必须保持往返一致（`tests/ai-file.test.ts`）。
- 邮件块标题格式：`### 邮件 NNN · 联系人 · 状态`；元数据为 `- key: value`；版本用动态加长反引号围栏。
- 邮件块的可选发送元数据只有 `attachments`（`record.extraMeta.attachments`），写法是**双链单行** `- attachments: [[附件/a.pdf]], [[附件/b.jpg]]`，渲染与解析必须往返一致（`tests/email-send-state.test.ts`）。
- 位置即语义：`- attachments:` 里的一律作为普通附件发送（图片也是）；正文 `![[图片]]` 才是 `multipart/related` 内嵌图。`- cc:` / `- bcc:` 不写进 AI 文件（旧文件里的这两行加载时仍由 `removeLegacyMailMetaInContent` 清掉）。
- 正文同时支持 `![[...]]` 与 `[[...]]`：审核弹窗里都会显示双链提醒与渲染预览，并支持输入 `[[` / `![[` 弹出模糊选择；`![[非图片]]` / 找不到的 `[[...]]` 只记 warning 并按文字渲染，不阻断发送。
- 联系状态：真源是客户笔记联系人行上的 `#联系状态/…` 标签（`src/core/contact-status.ts`，失效邮箱索引在 `src/obsidian/invalid-email-index.ts`）。`Contact.statuses` 记每行取值（`kind` 为 `email` / `phone` / `link` / `channel`）的状态，`ContactChannel.status` / `statusTag` 记渠道行的状态；`usableEmails` / `usablePhones` / `usableLinks` / `usableChannels` 给出可用项（后三个因为非邮箱行没有失效状态，实际等于不过滤，保留作防御）：生成阶段只用可用项（`contactEmails` 映射、收件人、给 AI 的联系人清单），验收 / 重新生成 / 发送前重读该客户笔记复核；渠道破冰的 `selectContactChannel` 跳过失效渠道并顺延，`buildEmailReminders` 也不为失效渠道写渠道任务，`whatsAppLinkInLines` 遇到带失效邮箱的行不给跳转链接（电话行上的失效标签不算）。除 `有效沟通` 外的状态都同样拦截，分类只作展示与统计（`summarizeInvalidStatuses`）。旧写法 `#邮箱失效/…`、`#有效沟通` 不再识别（只在清理文本时一起剥掉）。同名地址在另一份客户笔记里没被标记时不受影响。
- 退信检查（IMAP）：`src/core/imap.ts` 只做 `LOGIN → [ID] → SELECT INBOX → UID SEARCH → UID FETCH <uid> (BODY.PEEK[]) → LOGOUT`，**不发 `UID STORE`、不改邮件状态**；`src/core/bounce-report.ts` 只解析退信（`message/delivery-status` 的 `Final-Recipient` / `Action` / `Status` / `Diagnostic-Code`，`4.x` 与 `action: delayed` 本身不标记；唯一例外是解码后的退信正文明确写收件域/MX 不存在这种硬失败，即使 DSN 标了 `delayed` / `4.x` 也按失效标记，连接超时等临时原因仍不标记）；只检查「最近 N 天内真的发过邮件」（`sent: true` + `sent_at` 在窗口内，`settings.bounceLookbackDays` 1–90 天默认 7，`recentlySentRecipients`）且尚未被标失效的地址——没发过的不查、已标记的不重复查；首次回溯窗口同样按这个天数算。进度放 `{输出目录}/.state/bounce-check.json`（按 `账号@主机` 记 `lastUid`，单轮上限 50 封、只有本轮读完才推进）；识别出的地址只在含它的客户笔记联系人行上写 `#邮箱状态/…`，找不到就跳过。
- `.state/send-log.jsonl` 由 `src/core/send-log.ts` 维护，最多 200 条，不含密码与附件内容。
- 一个客户可以有多封邮件（多位适合联系人），全部追加在同一个 AI 开发信息文件里，ID 连续。
- 发送日期由 AI 决定：`send_time` 是客户当地日期 `YYYY-MM-DD`，期限工作日、避开当地周末与公共节假日（系统提示词给字段与工作日硬约束，用户提示词给当前时间/时区/各封最早日期/最晚日期并列出节假日与错峰要求）。程序用 `src/core/send-time.ts` 的 `resolveSendTime` 校验：真实日期、当地工作日（`weekendDaysForRegion`，中东/北非按周五+周六、伊朗/阿富汗仅周五，其余周六+周日）、不早于 `planSendTime` 基准日期（由客户地区时区、`跟进次数`、`最近联系时间`、旧版已发送记录（只读）按 3/5/7 工作日节奏与多封错峰算出）、不晚于基准 + `MAX_AI_SEND_DELAY_DAYS`（30 天）、换算后未过期；缺失/非法一律回退基准并告警（`time_reason` 记录回退原因）。时刻固定客户当地 09:30，时区仍由 `resolveTimezone` 解析；验收时发送时间已过期则重新用 `planSendTime` 计算。
- 邮件文件里的 `status` 有 `Generated` / `Accepted` / `Cancelled` / `Rejected`；旧文件里的 `Revision` 在解析时归一化为 `Generated`。「已发送」在界面上是额外展示状态 `Sent`（由 `sent` / `sent_at` 派生，用于列表筛选与徽标），不写进文件 `status`。`Cancelled` 表示客户已进入后续阶段、未发送计划被取消（终止态：不可验收/重新生成/发送/拒绝），默认列表隐藏、状态筛选可查看。
- 验收通过时写 `- auto_send: true`（`EmailRecord.autoSend`）；旧文件里已经 `Accepted` 但没有该字段的邮件不参与自动发送，只能手动发。重新生成 / 拒绝会收回资格，需再次验收。
- 验收通过时在 AI 文件末尾维护 `## 发送提醒` 区段：`src/core/reminder.ts` 的 `buildEmailReminders` / `upsertEmailRemindersInContent` / `removeEmailReminderFromContent`；任务行顺序固定为 `动作/联系人 · [[客户]] (@YYYY-MM-DD HH:mm)`（北京时间，时间在行尾），邮件用同文件标题链接 `[[#邮件 NNN · 联系人 · 状态]]`，邮箱子项直接写地址（不带 `邮箱：`），并用 `<!-- eo-reminder: ID -->` 幂等关联邮件。
- 联系人 `#Contact/...` 渠道由 `src/core/contact-parser.ts` 解析到 `Contact.channels`；提醒里按渠道各生成一条任务（共用 `<!-- eo-reminder-contact: ID -->`），标题经 `src/core/channel-labels.ts` 转成可读渠道名（WA → WhatsApp），二级项直接写渠道内容，不再带 `WhatsApp：` 前缀。
- WhatsApp 跳转链接**不写进 Markdown**：阅读视图由 `src/obsidian/whatsapp-links.ts` 的 Markdown 后处理器生成，Live Preview / 源码模式由 `src/obsidian/whatsapp-editor.ts` 的 CodeMirror 扩展生成（`registerMarkdownPostProcessor` 在 Live Preview 不会执行）。两处都按文本模式识别电话——带 `#Contact/WA` 标签的联系人行、写着 WhatsApp 的提醒任务（旧 `WhatsApp：号码` 与新 `WhatsApp 联系 …` + 二级项号码都支持）。手动写的行同样生效；链接号码只保留数字（去掉 `+`、空格、括号），原文展示不变。识别逻辑在 `src/core/whatsapp-line.ts`，提醒时间 `(@…)` 里的数字不算号码。提醒任务块里有 `- 文案：…` 子项时，链接追加 `?text=<encodeURIComponent(文案)>`；客户笔记联系人行不带文案。
- 已过开发阶段的客户不再联系：`src/core/contact-log.ts` 的 `isDormantProgress(进度)` 在进度为空 / `0.` / `1.` / `已筛选` / `2.` 阶段返回 false，序号 ≥ 3（含 `3.有效沟通`）或无序号的人工结论（如 `不开发`）返回 true。命中时用 `src/core/ai-file.ts` 的 `cancelUnsentEmailsInContent` 把未发送的 `Generated` / `Accepted` 邮件改为 `Cancelled`（收回 `auto_send`，同步残留提醒里的同文件标题链接），再用 `src/core/reminder.ts` 的 `removePendingRemindersInContent` 按原有策略删除 `## 发送提醒` 里未勾选且无 `eo-reminder-sent:` 标记的任务（含邮件主任务与所有渠道任务）；已勾选 / 已发送任务与已发送/已拒绝邮件不动。触发点是 `promoteProgressToEffective` 推进成功后与 AI 文件改动时的 `checkCheckedReminders`；插件启动 `migrateLegacyReminders` 不自动检测 dormant（历史数据由命令面板「修正已有效沟通客户的历史待办」按联系人区段实际带 `#联系状态/有效沟通` 标签的客户批量修正，幂等）。`src/core/send-queue.ts` 的 `selectDueEmails` / `nextDueAt` 保留 `isCustomerDormant` 兜底跳过；`acceptEmail` / `regenerateEmail` 拦截 dormant 客户与 `Cancelled` 邮件；`isSendable` 对 `Cancelled` 为 false。
- 渠道破冰：设置页 `channelGreetingEnabled`（总开关）+ `channelConfigs`（渠道 / 指导文件 / 列表上下位置就是优先级，越靠前越优先 / enabled）决定每位联系人选哪个 `#Contact/...` 渠道（`src/core/channel-config.ts`，Email 不参与，关闭顺延到下一条）。生成时按客户 + 渠道分组调 AI（`GREETING_SYSTEM_PROMPT` + `buildGreetingUserPrompt`，`validateGreetingResult` 校验），文案存在 AI 开发信息文件 trailing 的 `## 渠道破冰` 区段（`src/core/channel-greeting.ts`，整段重写：重跑覆盖、失效清理、AI 失败保留旧记录）。验收邮件时按「联系人 id + 渠道名」把文案写成原渠道提醒任务的 `- 文案：…` 子项；总开关关闭时不生成也不改已有内容。
- 插件加载时自动把未勾选的旧格式提醒迁移成新格式，并用 `cleanupOrphanReminderMarkersInContent` 清理没有对应任务的孤立标记；已勾选/已带 sent 标记的提醒保持原样。勾选新格式主任务会直接经 `adapter.updateFrontmatter` 写 `最近联系时间`（`YYYY-MM-DD`），不弹确认框、不改 `跟进次数`，并写 `<!-- eo-reminder-sent: ID -->` 防重复。
- 邮件 `sent: true` 时提醒任务必须保持勾选：加载和 AI 文件被修改时用 `reconcileSentEmailRemindersInContent` 按 `sent` 对账。Reminder 插件「稍后提醒」会把任务改回未勾选（隐藏的 sent 标记仍在），对账只补勾并补 sent 标记，保留用户推迟的时间，不动未发送的邮件；`markEmailReminderSentInContent` 在已有 sent 标记但复选框被勾掉时也要补勾。
- 客户属性 `AI开发信息` 写**短双链** `[[客户名 - AI开发信息]]`（`core/wikilinks.ts` 的 `shortLinkTarget`：basename 能唯一解析回该 AI 文件才写短链，同名冲突时退回完整路径）；写入与判断「是否已指向同一文件」都按链接解析比对（`adapter.resolveLinkPath`），不按字符串包含。插件加载时 `src/obsidian/customer-links.ts` 的 `migrateAILinks` 会把带目录的旧值改短（幂等、解析不到或不唯一不改）；AI 文件里的 `customer: "[[客户]]"` 本来就是短链。
- 不写 `customer_path`；客户定位只用 `customer: "[[...]]"`。
- 旧 AI 文件的分析区段仍按原格式解析；新生成不再写分析字段。
- `email_summary_zh` 必须简体中文，30–60 字仅告警、不拦截。

## 改动流程

1. 先改 `src/core` 并补测试，`npm run test` 通过。
2. 再接 `src/obsidian`，`npm run typecheck` 通过。
3. `npm run build` + `node scripts/smoke-load.cjs`。
4. 在 Obsidian 里手动验证（重载插件），把结论写进提交正文。
5. 提交。

## 常见坑

- 联系人标题有 `## Contact` 和 `## 联系人` 两种；Tab 缩进要先换成 4 空格。
- 有的客户用「纯姓名行 + 顶级列表」，不要把它们误判成多个联系人（见 `looksLikeNameLine`）。
- 中文文件名清洗：`sanitizeFileName`。
- `app.secretStorage` 可能不存在，必须回退到 `data.json`。
- Bases API 自 1.10 起提供，但类型与行为仍在演进；只依赖 `data` / `config` / `onDataUpdated`，不要缓存 `entry` / `view.data` 引用。
- 客户改名时双链会自动更新，但 AI 文件名不会自动改；有「同步 AI 文件名」需求时另做命令。
- `.obsidian/` 不被 vault 索引，也不是 fast-note-sync 的同步对象；备份靠 git push。
- 发送时间用 `Intl.DateTimeFormat` 按客户 IANA 时区计算，测试传固定 `now`；不要用运行机器本地时区猜客户时间。
- AI 文件末尾的 `## 发送提醒` 属于 `trailing`，不是邮件块；改邮件时用 `updateEmailInContent` 会保留它，单独增删提醒用 `src/core/reminder.ts`。提醒的邮件链接是**同文件**标题链接 `[[#邮件 ...]]`，不要改成文件路径；勾选后的幂等依赖 `eo-reminder-sent` 标记，删除任务时必须一起清理。
- 发送写回必须「一次写盘」：`setEmailSent(record)` + `markEmailReminderSentInContent(content, id)` 一起交给 `emailStore.saveRecord` 的 transform，然后再 `updateFrontmatter` 写 `最近联系时间`；拆成多次写盘会让 `vault.modify` 事件把提醒检查误触发。
- 到期时间一律用 `src/core/send-time.ts` 的 `suggestedTimeUtc` 换算，不要用本机时区或重新拼字符串。
- 附件候选清单 = `{输出目录}/附件/` 递归扫描 + 知识库正文里点名的文件（`core/attachments.ts` 的 `buildAttachmentCatalog`）；**不要再引入「默认附件目录」「默认抄送」这类全局设置**，每封邮件的发送内容只由该邮件自身决定。
- 收件人与抄送（`core/contact-parser.ts` 的 `selectPrimaryAndCcEmails` / `ccEmailsForPrimary`）：一个联系人只生成一封邮件，主收件人（To）取该联系人可用邮箱里第一个域名匹配客户官网域名的（`core/website.ts` 的 `companyEmailDomainFromFrontmatter`，子域也算），没有官网或无匹配时退回第一个可用邮箱；该联系人其余可用邮箱全部自动抄送（实时从客户笔记派生，不存 AI 文件、不在弹窗里编辑）。旧邮件里已保存的 `email` 不会被静默改写，重新生成时才重选。抄送地址格式非法整封拒发；SMTP 信封收件人包含 To + Cc，抄送地址被收件人级硬退信时把 `#联系状态/…` 写回那一行邮箱。
- 签名是设置里的一段 HTML（`settings.emailSignatureHtml`，空=关闭），纯文本版由 `htmlToPlainText` 推导；不要为签名单独维护纯文本字段。
- 写已打开的文件会让 Obsidian 重新加载视图，阅读视图可能被滚回开头（勾选发送提醒后最明显）。所有落盘统一走 `VaultAdapter.write` / `updateFrontmatter`，它们会用 `src/obsidian/scroll-preserve.ts` 记录并还原阅读/编辑位置；不要在别处直接 `vault.modify`，也不要在刷新插件视图时跳过 `captureViewScroll` / `restoreViewScroll`。

## 提交约定

- 前缀：`feat:` / `fix:` / `refactor:` / `test:` / `docs:` / `build:` / `chore:`。
- 每个可验证阶段一次提交；提交正文写「为什么」和手动验证结论。
- 不要把 `data.json`（含 API Key）、`node_modules/`、`.test-build/`、`.npm-cache/` 提交进去。
