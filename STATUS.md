# IRD Hub 协作公告板

- **owner**: `de-92324c1b`
- **state**: `active`
- **goal**: 精简公告板（旧版全文已存档）
- **blocked by**: 无
- **next**: 见文末“待办”

> 2026-11-18 精简：旧公告板全文（102 节）存档在 `docs/STATUS-ird-hub-through-20261118.md`；更早的完整规则/验证记录在 `docs/STATUS-payroll-through-20261109.md`、`docs/STATUS-gst-through-20261109.md`。需要业务规则细节、某功能的来龙去脉时去那里查。

## 项目结构（2026-11-09 合并）

- `payroll/`：原 xero-payroll-helper（独立 git、`.env`、`data/`；有他人未提交现场，原样保留）。Compose 项目 `xero-payroll-helper`（web 回环18080→tailnet 8445、scheduler）与 `compose.gst-broker.yaml`（`gst-accounting-broker`）。
- `gst/`：原 gst-return。容器 `gst-return`（回环8092→tailnet 8448）、`gst-packgo-reader`；数据卷 `gst-return_gst-data`（`invoicing.json` 含 contacts/invoices/terms/drafts/scheduled）。
- 旧路径 `/opt/docker/xero-payroll-helper`、`/opt/docker/gst-return` 已退役。合并前备份 `backups/pre-merge-20261109.tgz`（权限 600，含 .env，勿外传）。
- 页面：`https://docker.tail24acbd.ts.net:8448/`，工资 / GST Return / 家庭办公室 / 开票等同级分页，样式一致、自动日夜。

## 必守规则摘要（完整见各子目录 AGENTS.md）

- 工资：Xero 为事实来源；不自动 Post；银行转账 587.20 NZD；真实工资/过账先 Demo 验证并单独确认；凭据只放仓库外。
- GST：麦子库只读；Decimal；NZ 时区；失败不沿用旧值；年度主表唯一来源 NAS `GST RETURN - Annual.xlsx`；只有“复制文本”后的年度回填（`annual_fill.py`，只填空格、写前备份，见 gst/AGENTS 第 11 条）会写它，其余一律只读。
- Accounting broker 对 Xero 读取只走白名单；写入仅 `/invoice-draft`、`/invoice-approve`、`/invoice-email`；共用 TokenStore 刷新锁，不放宽 scope。
- 不 `down -v`、不 `--remove-orphans`；不打印 env/token/源订单；Compose 项目名、容器名、数据卷名不得改。

## 现状（截至 2026-11-18）

- **Xero**：2026-11-15 起已恢复调用（`XERO_PAUSED=0`，web/scheduler/broker 运行）。
- **开票（gst）**：开票页与开票记录页都支持“定时发送”（新西兰时间，日历周一为首、时间手动输入 HH:mm）；到点由 app 后台线程（20 秒轮询，`SCHEDULER=0` 可关）在 Xero 建草稿，直接发送则再批准+发邮件。任务状态 pending/running/failed，失败在记录里显示“定时发送失败”，可“移除”；取消会还原本地草稿；重启时停在“发送中”的任务标失败，不自动重发。发票号在 Xero 全库唯一，`_taken()/_INFLIGHT/_free_next()` 防撞号。
- **成本类科目校验**：`gst/invoicing.py` 的 `COST_ACCOUNTS`（2026-11-16 Xero 科目表快照，58 个成本/费用类科目）+ `cost_account_error`，在 `clean_invoice` 拦截“成本类科目 + 销项 GST”（Xero 会报 OUTPUT2 不能用于该科目）；前端 `badLine()` 提前提示，校验提示用 `warn()` 红色醒目显示。**Xero 新建成本类科目后须手动更新该快照。**
- **GRABME LTD**：默认科目 223（Local Freight，收入类，15% GST on Income，用户在 Xero 新建）；INV-0914 已用 223 开出。
- **broker**：发票行描述允许换行（`descText`）。broker 镜像已重建。
- **payroll**：2026-11-18 依赖安全升级已部署（nodemailer 10.6.0、follow-redirects 1.16.3），回滚镜像 `xero-payroll-helper:rollback-web-20261118`；为读取 `telegram.env` 做过最小 ACL（sudo，仅该目录穿越 + 该文件只读）。部署用工作区构建（线上本就含未提交的 Telegram 通知代码）。
- **家庭办公室**：账单从 NAS Bills 共享读取并给建议值；保险/房贷条款卡；EV charge 由 Home Assistant 推送（夜间时段已确认）。
- **运维命令**：gst 重建 `cd gst && docker compose --env-file /opt/docker/secrets/shopping/shop.env -f compose.yaml up -d --build web`（服务名 `web`）；测试 `docker run --rm --network none -v "$PWD":/w:ro -w /w gst-return:0.1.0 python -m unittest -q test_app`（宿主无 flask；当前 130 项通过）。

## GitHub 备份

- 仓库 `dejoneszhong/ird-hub`（根目录一个仓库，origin `git@github-ird-hub:...`，部署密钥 `~/.ssh/id_ed25519_github_ird-hub`）；**PN64 是主源**，推送前先 fetch 查分叉。
- 已推送到 main 最新提交（2026-12-10，含体检修复与运费实收口径；推送前 fetch 确认无分叉）。
- 根仓库命令加 `git -c safe.directory=/opt/docker/ird-hub`；`payroll/` 是嵌套 git，文件进根仓库索引须用 `hash-object -w` + `update-index --index-info`，不要直接 `git add payroll/`。

## 待办 / 提醒

1. 确认 Telegram 机器人 `payroll_tradepro_bot` 已收到真实工资周期提醒（不要为验证改真实工资或重复发消息）。
2. `payroll/` 有他人未提交代码（工资状态、broker、Telegram，约 38 处），须按来源审查后分别提交，不能混合提交或丢弃。
3. 需要时更新 GitHub 备份（见上）。
4. 家庭办公室：房贷固定利率到期提醒（62.00 部分 2027-02-22、836.00 部分 2027-08-22）；11 月电费口径沿用“账单电费 − EV charge”。

## 本次变更（2026-11-18 精简公告板）

- **变更**：STATUS.md 由 770 行精简为现状 + 规则 + 待办；旧全文原样存档 `docs/STATUS-ird-hub-through-20261118.md`；未改代码与服务。
- **验证**：存档行数与原文一致（770）；规则、命令、待办已逐项迁入。
- **影响**：无运行影响；旧节标题可在存档里检索。
- **下一步**：见“待办”。
- **阻塞**：无。

## 本次变更（2026-11-19 发票加一行空行）

- **变更**：`gst/static/invoice.js` 的 `addLine`：末尾是空白行时直接填入，不再留空行（先点“加一行”再点关键词/往期内容的场景）；index.html 的 invoice.js 版本号 v=20261119a；已按 README 重建并重启 `web`（gst-return）。
- **验证**：`node --check` 通过；容器重建后启动中（healthy 待稳定）；未做浏览器实测。
- **影响**：仅开票页前端行为。
- **下一步**：用户在页面实测（强刷）。
- **阻塞**：无。

## 本次变更（2026-11-19 发票页载入慢）

- **变更**：`gst/app.py` `/api/invoice`：为 1914 个联系人算“下一个发票号”时每个都重读一次 invoicing.json，改为只读一次（`_free_next(num,taken)`，`_taken()` 在 invoice_data 里算一次）；已重建并重启 web。
- **验证**：容器内计时 `invoice_data` 11.3s → 0.06s；py_compile 通过；未做浏览器实测。
- **影响**：开票页首次载入及每次保存/刷新草稿（refreshDrafts 也调该接口）明显变快；返回内容不变。
- **下一步**：用户实测；若仍慢再查 Xero lookup（选联系人时）。
- **阻塞**：无。

## 本次变更（2026-11-20 草稿保留定时发送时间）

- **变更**：草稿原先不存“定时发送”时间：填了周一再点“保存”→“继续编辑”，定时被清空，直接点开票就会立刻发出（INV-0916 即此情形的可能原因，Xero 实际 08:55 NZ 已批准并发送，无定时任务残留）。现 `invoicing.clean_draft` 保存 `scheduleAt`，`invoice.js` 保存时带上、`invEditDraft` 恢复，`schedule.js` 新增 `spSet`；版本号 v=20261120a；已重建重启 web。
- **验证**：node --check / ast 通过；容器内 clean_draft 保存 scheduleAt、非法值清空；未做浏览器实测。INV-0916 为只读核对，未改 Xero。
- **影响**：仅草稿与开票页前端；定时到期时间若已过，开票会被现有校验拒绝。
- **下一步**：用户实测：填定时→保存→继续编辑，定时应仍在。
- **阻塞**：无。

## 本次变更（2026-11-20 发送前检查定时）

- **变更**：开票页“直接发送”与历史页“确认发送”：没设定时发送时，第一次点只变红提示“没有设定时！再点一次=立刻发送”，第二次才真发；定时格式不对仍报错。服务端 `send-existing`：该发票已有 pending/running 的定时任务时拒绝立刻发送（`issue` 原本已按发票号拒绝）。版本号 invoice/history v=20261120b、style v=20261120a；已重建重启 web。
- **验证**：node --check / ast 通过；未做浏览器实测、未实际发送任何发票。
- **影响**：仅发送前交互与一处服务端防护；有定时时流程不变。
- **下一步**：用户实测两处弹框。
- **阻塞**：无。

## 本次变更（2026-11-20 撤销二次确认，改后台自动检查定时）

- **变更**：撤销上一条加的“没设定时要再点一次”的前端二次确认（开票页/历史页恢复原样）。改为服务端 `/api/invoice/xero` 自动核对：直接发送时请求没带定时、但该草稿存过 `scheduleAt` → 自动按草稿定时登记；若该时间已过则报错拒绝，不会悄悄立刻发出。保留 `send-existing` 对已有定时任务的拒绝，及 `issue` 按发票号占用的拒绝。版本号 invoice/history v=20261120c、style v=20261120b；已重建重启 web。
- **验证**：node --check / ast 通过；未做浏览器实测、未实际发送。
- **影响**：已设定时的草稿不会因表单没带定时而立刻发出；用户若想对存过定时的草稿改成立刻发，需先清空定时并再保存一次草稿。
- **下一步**：用户实测。
- **阻塞**：无。

## 本次变更（2026-11-25 房屋保险读取最新变更函）

- **变更**：NAS `AON Insurance` 新到 `…_1599.pdf`（年保单 2026-11-21 起，月扣 303.80→322.83）。`bills.suggest_terms('insurance')` 原正则把“全年保费 3,645.58→3,873.88”当月保费读成 3873.88，且没有生效月；改为优先读 “Total DD Monthly instalment/premium”，生效月从 “effective from: dd/mm/yyyy”推（>20 日顺延下月）。已重建重启 web，并把已保存条款 `home-terms.json` 的保险改为 322.83、自 2026-12、复查 2027-11-21。
- **验证**：新旧两份 PDF 读出 322.83/2026-12 与 303.80/2026-08；条款已写入并读回。未做浏览器实测。
- **影响**：2026-12 起空白月份按 322.83 自动带入；11 月空白、不再被自动带入（11-20 扣款仍是旧价 303.80，需确认后手填）；2026-08~10 已填 303.80 不变。生效月 2026-12 是按“每月 20 日扣款、11-21 起新价”推断，变更函未写明首扣日。
- **下一步**：用户核对 12 月首扣金额；11 月保险手填 303.80。
- **阻塞**：无。

## 本次变更（2026-11-25 股东往来核对，只读）

- **变更**：无代码/数据变更；经 broker 只读查询 Xero BankTransactions（2026-04-01 附近 1 万元收款）。
- **验证**：见对话；未写 Xero。
- **影响**：无。
- **下一步**：用户确认公司替股东还信用卡 1,884.16 的记账科目（850）。
- **阻塞**：无。

## 本次变更（2026-11-25 试查 Xero Balance Sheet，只读）

- **变更**：无代码/数据变更；只读试查。
- **验证**：Xero 连接器资产负债表仅支持近 3 个财年且只给汇总；共用 broker 读 `Reports/BalanceSheet` 返回 HTTP 502（broker 只开了 contacts/invoices/payments/banktransactions/P&L 读权限）。
- **影响**：无。
- **下一步**：股东往来历史需用户从 Xero 导出科目交易明细/试算平衡表放 NAS `Documents/ird-hub/`；或另行评估给 broker 增加 reports.read 权限（需用户决定与重新授权）。
- **阻塞**：无。

## 本次变更（2026-12-01 钱芳运费待核对提示写明原因）

- **变更**：`gst/core.py` `shop_billed_deduction` 原一句“混合费率或重量不一致”改为写明商品重量/应计费重量、订单运费及具体原因（代买单价 0、没收运费、两部分运费合计不符、按 $7/$11 反算重量、代买单价）；扣减计算未改。已重建重启 web。
- **验证**：容器内 unittest 119 项通过；用已存 ORD-20261118-7529 复算出新提示；未浏览器实测。同日商城已上线代买单价固定规则（见商城公告板）。
- **影响**：页面上已保存的结果仍是旧提示，须重新读取订单才更新。
- **下一步**：商城规则下钱芳自己采购未勾选为 $11、网站商品 $7 的混合单会列待核对（现算法不拆分混合费率）；是否按 $7 部分计扣减待用户定。
- **阻塞**：无。

## 本次变更（2026-12-01 钱芳混合费率按实际分开扣减）

- **变更**：用户确认“按实际记录”：$7 收费重量每 kg 扣 2.50，$11 部分不扣；麦子运费是国际运费、无 GST。`gst/core.py` `shop_billed_deduction` 现支持网站商品与代买 $7/$11 混合、整单只有代买且混合单价（按重量占比分）；有效性改按整单计费重量为 0.1kg 整数倍判断。代买单价 0/没收运费仍待核对。README 同步。已重建重启 web。
- **验证**：容器内 unittest 123 项通过（含 4 项新增）；未浏览器实测。
- **影响**：混合费率单不再列待核对；已保存结果须重新读取订单才更新。
- **下一步**：无。
- **阻塞**：无。

## 本次变更（2026-12-01 钱芳扣减改为 上家价 − 钱芳价）

- **变更**：用户说明 GST 汇总的运费按付给上家的金额计，须扣掉与钱芳应付的差价；原固定 2.50（9.5−7）改为 `上家价−钱芳价`，读麦子 `SiteSetting qianfang-shipping-rate`（后台钱芳客户页填，商城侧尚未上线；未填默认 9−7=2.00），按订单下单时间取价。用户定历史也一律按 2。`core.py`、`sources.py`、页面说明、README、AGENTS 同步；已重建重启 web。
- **验证**：容器内 unittest 124 项通过；重读 9/10/11 月扣减 17.40/19.80/6.00（11 月另有 7529 待核对）。历史按 2.50 为 21.75/24.75/7.50，差额合计 10.80（少扣回、即汇总收入应多计 10.80）。未浏览器实测。
- **影响**：页面已保存结果仍是旧值，须重新计算。是否有月份已按旧值申报未核。
- **下一步**：商城钱芳页设置上线（待用户授权）；用户决定商城利润报表固定 2.5 是否同改。
- **阻塞**：无。

## 本次变更（2026-12-01 只读查 E2 账单能否识别每公斤运费）

- **变更**：无代码/数据改动；经 broker 只读查 Xero E2 账单。
- **验证**：9 月以来抽到 6 张 E2 账单，Xero 内每张只有一行、数量 1、单价=总额、无描述（code 220 运费 / 210 商品），均带附件；未见重量或每公斤价；附件未读取。
- **影响**：无。
- **下一步**：如要自动识别，需先看一张 E2 账单 PDF 原件确认是否列出重量/单价。
- **阻塞**：无。

## 本次变更（2026-12-01 GST 复制文本按钮修复）

- **变更**：用户反馈复制后粘贴给会计失败。原只用对隐藏只读文本框的 `execCommand('copy')`（部分浏览器提示成功但剪贴板为空，此为推断、未在用户浏览器复现）。`gst/static/app.js` 改为先 `navigator.clipboard.writeText`，失败退回旧法，再失败把文本显示出来供手动复制；app.js 版本号更新，已重建重启 web。
- **验证**：node --check 通过；无界面 Chromium 桩页面测成功与拒绝两条路径；unittest 见本次运行；未在用户浏览器与登录页实测。
- **影响**：仅复制按钮。
- **下一步**：用户强刷后再试。
- **阻塞**：无。

## 本次变更（2026-12-07 草稿 INV-0918 改号）

- **变更**：用户问某张定时发票为何没发：实为草稿（GRABME，30.00）带着已过期的定时时间，草稿本身不会登记成定时任务，开票时才会；且发票号 INV-0918 已被一张已发送的 59.66 发票占用。经 Xero 只读查下一个可用号为 INV-0920（INV-0919 已在 Xero 使用）。用户确认 0918 被占用后，将该草稿 id 705c8085a300 的发票号改为 INV-0920、清空定时时间；其余内容未动，未开票、未发送。
- **验证**：改后读回草稿号 INV-0920、定时为空；定时任务列表为空。
- **影响**：仅这一张本地草稿。
- **下一步**：用户打开该草稿，要定时就重新选将来时间再点开票；建议打开草稿时自动清空已过期的定时时间（待用户同意）。
- **阻塞**：无。

## 本次变更（2026-12-07 发票号已被占用：比对内容，不一致自动换号）

- **变更**：用户要求：开票时若发现发票号已有，先查内容是否一致，不一致则自动换新号并按原定（含定时）时间发送。`gst/app.py` `_issue_inner` 在上传 Xero 前只读查同号销售发票（含作废/删除，号码仍占用）：联系人、合计、每行描述都一致 → 报“已有内容相同发票，没有重复开票”（定时任务则变成失败项留在历史页供查看）；不一致 → 取下一个 Xero 和本地都未用的号（`_new_free_number`），在发票记录写 `note`（原号被占、改为新号），历史页状态下用小字显示；其余流程（批准、发邮件、定时）不变。定时登记时的校验不查 Xero 号，到点执行才查。`invoicing.history_rows`、`history.js` 同步；已重建重启 web。
- **验证**：unittest 127 项通过（含 3 项新增：同内容不重复、不同内容换号并继续发送、作废号不可复用）；线上只读验证：INV-0918 在 Xero 找到并带行项目，与自身比对一致、金额改动后不一致、不存在的号返回空、新号会取 INV-0921。未做真实开票/发送测试。
- **影响**：仅开票与定时发送；每次开票多一次 Xero 只读查询。“内容一致”不含日期、税率差异；若同号的是同联系人同金额同行描述但其实是另一张，会被当作已开过而拦下，需人工确认。
- **下一步**：无。
- **阻塞**：无。

## 本次变更（2026-12-07 发票号冲突规则写入项目规则）

- **变更**：把“发票号已被占用：比对内容，一致不重复开、不一致自动换号继续”及“草稿里的定时时间不是定时任务”写入 `gst/AGENTS.md` 第 13 条；上一条变更记录保留。
- **验证**：只改文档，未动代码和服务。
- **影响**：无。
- **下一步**：无。
- **阻塞**：无。

## 本次变更（2026-12-07 取消 EV charge）

- **变更**：用户因小米插座夏天过热问题要求完全取消 EV charge。①数据：先备份 `gst/backups/home-office-before-ev-20261207.json`（0600），再把 24 个月已填的 EV 金额并回当月电费、EV 置空（各财年合计前后断言一致：2024=35391.43、2025=36888.85、2026=37548.03、2027=24060.88）。②代码：`home_office.py` 去掉 ev 字段与导出列（导出合计改 B:F、总计列 G）；`home.js`/`index.html` 去掉 EV 列、EV charge 分页和“账单电费 − EV charge”的扣法，新账单电费直接取账单全额；`app.py` 去掉 ev-reading/ev 单价接口与 ev-push-key 生成；删除 `ev.py` 与 EvTests；Dockerfile 去掉 ev.py；home.js 版本号更新。已重建重启 web。
- **验证**：unittest 123 项通过（EV 测试类 4 项已删）；线上合计复核不变；旧接口 401（无登录）；容器内 ev.py 不存在、页面无 EV 分页；用户 Chrome 实看家庭办公室费用表只剩 电费/煤气/保险/房屋贷款/地税/合计，账单与条款分页为 电费/地税/保险/房贷，控制台无报错。
- **影响**：以后月份的电费直接是 Genesis 账单全额；Home Assistant 若还在向 `/api/internal/ev-reading` 上报会失败，需在 HA 端停掉该自动化（未动）。数据卷里的 `ev-readings.json`、`ev-push-key` 保留未删。
- **下一步**：用户在 Home Assistant 停掉 EV 上报；确认不再需要后可删上述两个文件。
- **阻塞**：无。

## 本次变更（2026-12-07 清理 EV 旧文件）

- **变更**：按用户要求删除数据卷里 `ev-readings.json`（254 字节）和 `ev-push-key`（64 字节，上报令牌，未查看内容）；EV 功能已于前一条变更取消。
- **验证**：删除后 `exists()` 为假，数据目录里无 ev 相关文件；容器仍 healthy。
- **影响**：无；home-office.json 合计未动。
- **下一步**：用户在 Home Assistant 停掉 EV 上报。
- **阻塞**：无。

## 本次变更（2026-12-07 复制文本后自动填年度表）

- **变更**：用户要求“以后点复制文本后自动填入年度表”，并因 10、11 月在「申报结果」仍显示待补充。新增 `gst/annual_fill.py`、`POST /api/annual/fill`：复制成功后把最近一次完整计算填进 NAS `GST RETURN - Annual.xlsx` 当月行的 I 保健品收入(商品−扣减)、J 运费收入、K 奶粉成本、L 奶粉收入；只填空格，已有不同数不覆盖（整月跳过并提示），一致则不动；只改工作表与 workbook.xml 条目（同步依赖的缓存值 C/D/G/G15，保留整表重算），写前备份（数据卷 `annual-fill-backups`，另一份放 NAS `Documents/ird-hub/backups/GST-RETURN-Annual.before-auto-fill-20261207.xlsx`）、写记录；原表被打开不写。复制按钮改为进度弹窗（复制文本 / 填入年度表）。compose 将 `/nas-annual` 挂载由只读改为可写；AGENTS 第 11 条改写（旧直写 C/D 的回填不恢复）。已重建重启 web。
- **验证**：unittest 127 项通过（新增 4 项：填空格并可读回、二次不改、已有不同数不覆盖、未齐全/表被打开拒绝）；真实年度表副本试填只改 workbook.xml 与 sheet8.xml，10月=260.00/1701.03、11月=1310.75/393.59；线上在用户 Chrome 点复制：弹窗“已填入 2026-10、2026-11”，再点一次“已有且一致”；NAS 文件 12-07 10:06 更新，其余条目字节不变；整页刷新后「申报结果」10、11 月有数，仅 12 月待补充。
- **影响**：这是对用户 NAS 主表的写入（用户要求）；已填入 10、11 月 I..L 共 8 格，行内 C/D/G 与 G15 缓存已同步。若表正被 Excel 打开则不会填、会提示。
- **下一步**：用户用 Excel 打开年度表看一眼（会自动重算）；之后每期计算后点复制即可。
- **阻塞**：无。

## 本次变更（2026-12-10 全局体检修复，de-92324c1b）

- **变更**：按体检报告逐项修复。
  1. 发票行描述上限统一为 500（gst `invoicing.MAX_DESC`、broker `policy.ts` `MAX_DESC`；原 broker 200 导致 201–500 字的行被拒、定时到点才失败）。常用内容改用同一上限并保留换行（原 200 字/压成一行，删除常用内容会报“太长”）。
  2. `core.months()` 不再写死 2026～2027-03：允许 2026 年起至新西兰当前年份次年；前端期间下拉不再写死年份。
  3. 规则文档纠正：gst/AGENTS 第 4 条（broker 有三个开票写入路径）、第 6 条（手动值已取消）、第 9 条子项（×差价，不是 2.50）；payroll/AGENTS（broker 不是 GET-only）；根 AGENTS 第 4 条（gst 由根仓库跟踪）；本板“年度主表只读”改为注明回填例外。
  4. 删除残骸：手动值（`effective(auto)` 只收自动值、计算不再带 overrideNotes）；gst 独立 Xero 授权（`/api/xero/config`、`/api/xero/companies`、`/api/xero/company`、自持 token 刷新、页面 Client ID/Secret 表单）；无前端调用的 `/api/milk`、`/api/milk/upload`、`/api/milk/map` 与 `workbook_preview`。数据卷里 `xero-config.json`（含旧独立 App Secret）、`overrides.json`、`override-notes.json` 移到卷内 `retired-20261210/`（700/600），未删除。
  5. NAS 奶粉表更新时不再一律清空已确认月份：旧格子合计在新文件里不变就保留（2026-08/09），变了才作废。
  6. broker：刷新 token 合并为 `withTokens()`、Xero 报错提取合并为 `xeroMessages()`；输入错误（白名单外路径、坏请求体等）返回 400 而非 502；重新授权的旧 token 回滚副本改为单个 `before-gst.json`（原有 2 个带时间戳的旧副本未删）。gst 侧 broker 请求合并为 `_broker_post()`。
  7. `/api/calculate` 读来源改在锁外，仅落盘持锁；`/api/internal/tn-purchases` 不再占全局锁。
  8. 小项：发票号本地查重改为全公司（`_local_dup`）；定时登记去掉不可能触发的判断、锁内复查占号，已有发票定时防重含 running；`_issue_inner` 改号变量不再复用 `new`；家庭办公室导出文件名改为 `FY<起>-<止>`、两个导出默认年按当前财年；指纹校验异常改为可读提示；账单读取先校验类型；`invoicing.py` 过期说明与无用常量；payroll `package.json` 描述（不自动 Post）。
- **验证**：gst 隔离镜像 unittest 130 项通过（新增长描述常用内容、全公司查重、奶粉映射保留、无 broker 不得自取 token 等）；payroll `node --test` 171 项通过；scratch 安装的 tsc 对 payroll 全量类型检查 0 错误；broker、gst-return 已重建且 healthy；gst 容器内经 broker 只读查 E2 联系人成功、白名单外路径得 400；临时实例无头 Chromium 截图：主页与“Xero 连接”页正常（只剩共用授权）。未对 Xero 做任何写入，未实测开票。
- **影响**：开票可用 500 字以内的多行描述；2027-04 起 GST 可计算；Xero 设置页不再有独立授权入口。回滚镜像 `gst-return:rollback-20261210`、`xero-gst-broker:rollback-20261210`。
- **下一步**：①工资页 :8445 无登录（只靠 tailnet 与 Origin，gst 转发会代填 Origin），是否加保护待用户决定；②代理运费目前只勾“付供应商账单”，直接银行支出给 E2 的 220 科目不计入，是否有意待用户确认；③两个旧 token 回滚副本 `before-gst-*.json` 是否删除待用户决定；④GitHub 推送待用户同意；⑤`payroll/` 嵌套仓库仍有他人未提交代码（含 broker），本次对 broker/测试/package.json 的改动也留在其工作区未提交。
- **阻塞**：无。

## 本次变更（2026-12-10 运费收入改按订单实收，de-92324c1b）

- **变更**：用户确认（E2 即 UPR；特殊算法只限钱芳；钱芳有 7/kg 也有 9/kg）：自 2026-12 起保健品相关收入 = 订单商品小计 + 订单上客户实付运费，按下单月份；不再读 E2 运费、不再算钱芳扣减。2026-10/11 已申报，保持旧口径不回改。`core.SHOP_FREIGHT_FROM='2026-12'`、`order_figures(...,deduct)` 返回 `shipping`；`app.calculate` 按月份分流，复制文本在新月份不列钱芳扣减、运费写“运费（订单实收）”；前端工作表与说明同步（app.js v=20261210b）；gst/AGENTS 第 9、10 条限定为 2026-11 及以前，新增第 14 条。年度回填 J 列 = 当月运费，口径随之变化。另发现旧算法把钱芳非折扣价写死为 $11（实际为 9），其 9/kg 单会被标“待核对”——新口径下不再涉及。
- **验证**：隔离镜像 unittest 133 项通过（新增实收模式、旧月份不变、12 月计算不调用 E2）；gst-return 重建 healthy；容器内只读重读麦子库：10 月 商品 1495.77/扣减 20.20/实收运费 218.50，11 月 254.80/8.00/39.00（扣减与 12-01 计算一致），12 月至今 466.90 + 运费 63.70、无待核对。未点页面“重新计算”（未覆盖 last.json）。
- **影响**：12 月起收入与 E2 账单的称重差、月份差不再进入收入，作为运费盈亏留在 Xero。
- **下一步**：12 月申报期（2026-12/2027-01）计算时用户核对；工资页登录保护、旧 token 副本、GitHub 推送仍待用户决定。
- **阻塞**：无。

## 本次变更（2026-12-10 GitHub 推送）

- **变更**：根仓库 main 推送到 `dejoneszhong/ird-hub`（e116495 → 最新）；推送前 fetch 确认 GitHub 无新提交、无分叉。`payroll/` 嵌套仓库未推送（其中有他人未提交代码）。
- **验证**：推送后 fetch，本地与 origin/main 相差 0/0。
- **影响**：无运行影响。
- **下一步**：工资页登录保护、旧 token 副本是否删除待用户决定。
- **阻塞**：无。

## 本次变更（2026-12-10 删除旧 token 回滚副本）

- **变更**：按用户要求删除工资数据卷 `/app/data/secrets/` 下两份旧回滚副本 `before-gst-1790926407143.json`（10-02）、`before-gst-1794273620832.json`（11-10）；未查看内容。当前 token `xero-payroll-token.json` 未动。以后重新授权只保留一份 `before-gst.json`。
- **验证**：目录只剩当前 token；broker 状态 authorized/invoiceWrite 均为 true。
- **影响**：无运行影响；这两次授权前的旧 token 已不可回滚（本来也已失效）。
- **下一步**：工资页 :8445 登录保护待用户决定。
- **阻塞**：无。

## 本次变更（2026-12-10 工资页 :8445 不加登录，用户决定）

- **变更**：无代码改动。用户决定工资页 :8445 维持现状、不加登录：仅 tailnet（本人 8 台设备）可达；不登录最多能改 Xero 工资草稿的奖金、标记转账、查看工资信息，Post 只能在 Xero 手动做。用户过账前在 Xero 核对金额即可。今后不再提此项。
- **验证**：只读核对 `src/server/main.ts` 写入路由（/api/draft、/api/transfer-click）与 tailscale serve 配置。
- **影响**：无。
- **下一步**：无。
- **阻塞**：无。

## 本次变更（2026-12-10 工资过账金额核对警告）

- **变更**：用户要求“双保险”：Xero 已 Posted 的本人税后总额 > 银行自动转账 + 本周需手工转账时醒目警告（防草稿在工具外被改或输错）。payroll：新增 `src/domain/transfer-guard.ts`（`postedOverTransfer`）；网页实时检查在 Posted 时带出 payslip `totalPayCents`；`page.ts` 在本周页与周期页顶部显示红框（含正确的手工转账额 = 过账税后 − 自动转账），带 data-* 供弹窗；未建草稿时按配置的自动转账比较，未配置则不比较。gst：`payroll.js` 见到红框即弹窗（同一周期同一组金额每个浏览器会话弹一次，红框常驻），`payroll.css` 样式；版本号 v=20261210a。只读显示，不改任何金额、不新增 Xero 调用（沿用页面原有的 pay run 读取）。
- **验证**：payroll `node --test` 174 项通过（新增 3 项），tsc 0 错误；gst unittest 133 项通过；临时实例 + 模拟“过账 1300 / 转账 1000”片段，无头 Chromium 截图弹窗与红框正常；已重建 `xero-payroll-helper` web 与 gst-return（healthy，scheduler 未动）；实测本周（2026-12-07）Posted 949.56 = 587.20 + 362.36，未误报。回滚镜像 `xero-payroll-helper:rollback-pre-payalert-20261210`。
- **影响**：仅工资页显示；scheduler 与 Telegram 通知未改。
- **下一步**：本次提交未推送 GitHub，待用户同意。
- **阻塞**：无。

## 本次变更（2026-12-10 开票页拖入 Mainfreight 账单）

- **变更**：新增 `gst/mainfreight.py`（解析 Mainfreight 周账单 PDF 文字：每条运单含税须≈不含税×1.15，运单含税合计须等于账单 Charge (incl GST)，否则整份报错不猜）；`POST /api/invoice/mainfreight`（只读，不存文件；标出默认不开的：Your Ref 为 TPL、运单号已出现在以前的发票或待执行定时发票里）。开票页加拖入区：拖入后联系人 GRABME LTD、含税、参考 `Mainfreight Week <周号>`，每条运单一行（`<运单号> <名称>`、科目 223、单价=含税金额）；删掉的行和默认未放的运单列在上方可“加回”；发送仍走原有开票流程。用户选择：每条运单一行、TPL 默认去掉、邮件自动导入暂不做。Dockerfile 加入 mainfreight.py；invoice.js / style.css 版本号 20261210。
- **验证**：gst unittest 136 项通过（新增解析、合计不符拒绝、接口标记 3 项）；用户给的真实账单 202649 解析 4 条、合计 414.00 对上；临时实例 + 无头 Chromium（CDP 模拟拖入）：放进 3 条合计 282.18、YAN HAI 标 TPL 未放、删一行后进入加回列表、加回生效；已重建 gst-return（healthy）。回滚镜像 `gst-return:rollback-pre-mainfreight-20261210`。
- **影响**：仅开票页新增入口；原开票、定时、Xero 写入流程未改。
- **下一步**：邮件自动导入（需 Gmail IMAP 只读凭据）待用户决定；上次提交 f67b080 与本次提交均未推送 GitHub，待用户同意。
- **阻塞**：无。

## 本次变更（2026-12-10 Mainfreight 账单邮件自动导入）

- **变更**：新增 `gst/mailbox.py`：IMAP 只读（按 `\All` 找“所有邮件”，`select readonly`、`BODY.PEEK`，不改已读、不删不移）查收发件人 `nzwgn04accountquery@mainfreight.com` 近 21 天邮件，取文件名含 TRAPRW 的 PDF。`app.py`：调度线程启动 1 分钟后、之后每 3 小时 `_mail_check()`，解析后按周号存 `mainfreight-inbox.json`（已存的周不覆盖）；`GET /api/invoice/mainfreight/inbox`、`POST .../check`（手动查收）、`POST .../dismiss`（忽略）；`_mf_mark` 抽出共用：发票参考或内容写着 `Mainfreight Week <周号>` 的周不再列为待开票；只写周号没列运单号的旧发票整周算已开过。开票页拖入框上方列待开票周（导入 / 忽略 / 查收）。凭据：sudo 新建 `/opt/docker/secrets/ird-hub/`（2750 dejones:pn64-dev）与空占位 `gmail-imap`（600，属主 10001），compose 只读挂到 `/secrets/gmail-imap`（create_host_path:false）；内容由用户用隐藏输入 + `sudo tee` 原地写入（保持 inode，无需重启）。
- **验证**：gst unittest 138 项通过（新增假 IMAP 只读取信、查收/解析失败/忽略/已开过隐藏 2 项）；临时实例截图待开票列表正常；已重建 gst-return（healthy），实际查收返回“未配置邮箱凭据”。回滚镜像 `gst-return:rollback-pre-mailimport-20261210`。
- **影响**：gst-return 新增对 imap.gmail.com:993 的只读连接；不自动开票、不自动发送。
- **下一步**：用户写入 Gmail 应用专用密码后点“查收”核实；首次会列出近 3 周，INV-0917 周号写成 2026457，202647 可能显示为待开票，需点忽略。
- **阻塞**：等用户提供凭据。

## 本次变更（2026-12-10 修邮件查收：发件人与文件夹）

- **变更**：用户已写入 Gmail 应用专用密码。实测发现：实际发件人是 `nzwgn04.AccountQuery@mainfreight.com`（带点），原按无点地址搜不到；用户 Gmail 未在 IMAP 显示“所有邮件”。`mailbox.py` 改为按 `mainfreight.com` 搜（仍只取文件名含 TRAPRW 的 PDF），无 `\All` 时查 INBOX 与 Archive（均只读）。
- **验证**：gst unittest 138 项通过（假 IMAP 增加无“所有邮件”时查 INBOX+Archive 的断言）；已重建 gst-return（healthy）；真实查收：202647（1 条 79.07）、202648（1 条 59.66）、202649（4 条 414.00）解析成功；待开票只剩 202647（INV-0917 周号误写 2026457，预期内，用户点忽略即可）。
- **影响**：无新增写入；仍只读邮箱。
- **下一步**：9d0bde6 与本次提交待用户同意后推送 GitHub。
- **阻塞**：无。

## 本次变更（2026-12-10 Mainfreight 新账单 Telegram 提醒）

- **变更**：gst `compose.yaml` 以 env_file 只读注入工资提醒同一个 Telegram 机器人配置（`/home/dejones/.config/payroll-telegram/telegram.env`，未读取、未复制 token）；`app.py` 新增 `_telegram()`（错误信息不含 token）与 `_mail_notify()`：查收后新存的周（`notified=False`）若仍待开票，发一条“Mainfreight Week X 账单到了：N 条待开票，合计 Y”+ 开票页链接；读取失败的也提醒；已开过/已忽略的不发；发送失败留到下次查收重发；每周只提醒一次。旧周无 `notified` 字段，视为已提醒。
- **验证**：gst unittest 138 项通过（提醒内容、失败重发、同周不重复、已开过不发）；已重建 gst-return（healthy）；向用户发送测试消息成功；真实查收无错误、未对旧周补发。回滚镜像 `gst-return:rollback-pre-mftelegram-20261210`。
- **影响**：gst-return 容器多了 Telegram 机器人凭据环境变量；新增对 api.telegram.org 的出站请求。
- **下一步**：等下周账单（约 12-14 起）实际触发一次核对；本次提交待用户同意推送。
- **阻塞**：无。

## 本次变更（2026-12-10 忽略 Mainfreight 202647）

- **变更**：按用户要求把 gst-return `mainfreight-inbox.json` 中 202647 标为已忽略（INV-0917 周号误写 2026457，实际已开票）。
- **验证**：待开票列表为空。
- **影响**：仅该周不再显示；无代码改动。
- **下一步**：无。
- **阻塞**：无。

## 本次变更（2026-12-11 草稿带定时自动发送；关闭旧待办）

- **变更**：用户要求“草稿到了定时时间自动发送掉”：`POST /api/invoice/draft` 保存后，若填了定时时间，即按“直接发送”（建草稿→批准→Xero 发邮件）登记定时任务（先 dry 校验，草稿转为定时任务，取消定时会还原成草稿）；登记不成（时间已过、内容不全、无开票权限等）草稿照样保存，返回原因并在列表提示。`invoice.js` 保存后的提示相应区分。取代 12-07 “打开草稿时自动清空过期定时”的建议。旧待办关闭：①“商城钱芳页设置上线 / 利润报表 2.5”——商城 12-01 已上线（钱芳页每公斤运费 793c67d、利润报表去掉黑卡 2.5 e9f9e92），且 12 月起本项目已不扣钱芳差价；②EV 旧文件 12-07 已删，近 72 小时无 `/api/internal/ev-reading` 请求，HA 上报已停。
- **验证**：gst unittest 139 项通过（新增：保存带定时草稿→登记 send 任务且不上传→到点后建草稿、批准、发邮件各 1 次；过期时间只存草稿并给原因）；已重建 gst-return（healthy）；当前无草稿、无定时任务。回滚镜像 `gst-return:rollback-pre-draftsched-20261211`。
- **影响**：今后保存带定时的草稿会在到点时直接发给客户；不想发的要先清空定时或到列表取消。
- **下一步**：用户下次用定时草稿时看一眼列表里的定时任务。
- **阻塞**：无。
