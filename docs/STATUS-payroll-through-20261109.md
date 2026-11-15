# Xero Payroll Helper 协作状态公告板

本文件只保留当前状态、安全边界、有效业务规则、待办和近期里程碑。完整逐轮记录已归档，见文末。

## 项目信息

- **项目路径**: `/opt/docker/xero-payroll-helper`
- **用途**: 单员工新西兰公司每周工资助手；连接 Xero Payroll，管理固定工资、可变 Bonus、净额提示、人工 Post 后复核与提醒
- **时区**: `Pacific/Auckland`
- **原核验分支/revision**: 2026-09-29 `main` / `cbdca56`；接手现场用git核对

## 下次聊天优先提醒（用户于2026-10-17要求）

下次在本项目开启或继续聊天时，读取本公告板后先主动提醒用户：

1. 请确认专用 Telegram 机器人 `payroll_tradepro_bot` 是否已收到真实工资周期提醒；测试消息成功不等于真实调度提醒验收完成。不要为验证而修改真实工资或重复发送消息。
2. 工作区仍有多个会话留下的未提交代码，涉及工资状态、Accounting broker 与 Telegram；需按来源审查并分别提交，不能混合提交或丢弃。
3. DE 工作副本其他真实 session/resume/clear/冲突验收仍由对应任务跟进，当前聊天不将其标记完成。

本聊天的状态灯与通知配置已完成。2026-10-17 核验146/146测试、类型及Compose通过，web/scheduler健康；这是当日记录，下次不得直接当作实时状态。
此提醒依赖新聊天读取本项目 STATUS.md，不是跨聊天定时推送。

## 当前轮次

- **owner**: `none`
- **state**: `idle`
- **since**: 2026-09-29 10:31 NZDT
- **goal**: 正式工资Draft/人工Post工作流及Accounting只读broker已交接；文档维护完成
- **blocked by**: 没有新的运行结论；Telegram迁移验证已接受；下一周期提醒验收待完成
- **next**: 下一周期核对Telegram提醒；保留既有未提交现场

## 开工与安全规则

1. 先读项目 `AGENTS.md` 与本文件；任何写入、容器启动/重启或 Xero 生产 API 调用前领取本公告板租约。
2. 不把 Xero Client Secret、OAuth token、员工税务资料、银行账户或 SMTP 密码写入仓库、日志、提交或公告板。
3. 涉及 pay run posting、IRD filing 或真实工资数据时，先在 Demo Company 验证，再单独取得生产执行确认。
4. 不存在受支持的自动 Post API 路径：工具只能创建/更新 Draft、提醒，并在用户到 Xero 执行 **Post and file** 后复核。
5. Xero 是工资状态和金额的事实来源；本地状态不能覆盖 Xero，也不能把网络/OAuth 失败误报为未 Posted。
6. 不得删除、重置或覆盖当前工作区的未提交代码；接手者先检查 `git status` 与 `git diff`。

## 最近核验事实（2026-09-29至10-02；本轮未调用Xero）

- 正式模式 `live` 已上线；Web 与 scheduler 负责 Draft、实时状态、定时同步与提醒。
- 本周周期 2026-09-28 至 2026-10-04 已由 Xero 确认为 `Posted`；上一周期也已同步为 `Posted`。
- Web 刷新会实时查询本周 Xero 状态；每日 07:00 同步当前及尚未确认 Posted 的逾期周期。
- 周四起每日 09:00 仅在当天检查完成且仍未 Posted 时，按日期去重写入提醒 outbox。
- `XeroPosted` 是不可逆的本地终态；后续单次网络/OAuth 失败不会将其降级，也不会触发误提醒。
- Gmail SMTP 已配置并启用正式 SmtpMailer；测试邮件已获 SMTP 接受；通知保留原有去重和持久队列。

## 未提交现场（2026-10-04只读Git核对）

- `main` 当前 HEAD 为 `cbdca56`。
- 除本公告板外，当前有 **18 个修改的实现/测试文件**，以及新增broker、测试与部署文件，涉及实时状态、每日同步、提醒、页面与调度测试。
- 2026-09-29 本轮只读验证：沙箱外完整测试 **131/131**、TypeScript 类型检查、Compose 配置均通过。
- 沙箱内单独运行 OAuth HTTP 用例会因禁止监听 `127.0.0.1` 报 `EPERM`；沙箱外同一用例通过。这是执行环境限制，不是工资断言失败。
- 本次公告板整理不提交、不暂存、不重置上述文件；下一位实现者必须先审查 diff，再决定如何提交。

复核命令：

```sh
cd /opt/docker/xero-payroll-helper
git status --short
git diff --stat
# 下列业务验证只在相关实现/发布时执行，纯文档本轮不重跑
npm test
npm run typecheck
docker compose config -q
```

## 长期有效业务规则

1. 每周一按正式 Payroll Calendar 创建或复用本周唯一 Draft；不得创建重复周期。
2. 网页允许明确选择「无 Bonus」或输入税前 Bonus；写入后必须从 Xero 读回重算结果。
3. 「无 Bonus」删除 Bonus earnings 行，不写零金额行。
4. 银行每周自动转账固定为 **587.20 NZD**；网页显示：
   `本周需手工转账 = Xero 本周税后总额 - 587.20 NZD`。
5. 周三由用户在 Xero 手工执行 **Post and file**；工具绝不自动 Post 或假装成功。
6. 已 Posted 后只做状态、金额与提醒复核；IRD filing 结果仍需在 Xero 核对。
7. PayRun、周期、员工或 Draft 候选不唯一时必须停止并提示，不自动猜测。
8. 所有金额以 Xero 读回值为准；缺失、非有限、负增量或无法建立可靠基准时停止处理。

## 有效待办

- 通知已于10-10改为专用 Telegram 机器人 payroll_tradepro_bot；旧 SMTP 测试收件确认不再作为待办。下一周期真实提醒验收仍待用户确认。
- 审查既有18个修改文件和新增broker/测试/部署文件，再由对应实现任务决定提交；不得使用会丢失现场的 reset/checkout/clean。
- 下一工资周期验证：周一 Draft 创建/复用、07:00 状态同步、周四 09:00 未 Posted 提醒、人工 Post 后自动恢复为 `XeroPosted`。
- 继续确认 outbox 日期去重、逾期周期复核以及已 Posted 不降级。

## 最近里程碑

- 2026-09-29：修复 Draft/Posted 状态误报；Web 实时核对，07:00 同步，周四 09:00 未 Posted 提醒；本周和上一周期均确认 Posted。
- 2026-09-28：正式 Draft 工作流上线；明确 587.20 NZD 自动转账与手工转账差额口径。
- 2026-09-28：正式只读阶段完成后切换到受控 `live`，OAuth token 和凭证继续放在仓库外安全位置。
- 2026-09-26：独立 OAuth、原子 token 存储、刷新锁、Demo 发现、SMTP Sandbox 与 Runbook 完成。
- 2026-09-23：确定生产基线为「人工 Post and file + 工具持续复核」，放弃没有官方支持证据的自动 Post。

## 历史归档

- 完整旧公告板：`/opt/docker/project-status/archive/xero-payroll-helper/STATUS-full-through-2026-09-29.md`
- SHA-256 清单：`/opt/docker/project-status/archive/xero-payroll-helper/STATUS-full-through-2026-09-29.sha256`
- 归档前公告板：433 行、49733 字节。

校验命令：

```sh
sha256sum -c /opt/docker/project-status/archive/xero-payroll-helper/STATUS-full-through-2026-09-29.sha256
```


## 10-01/02后续里程碑与有效边界

- 10-01：本周工资/读回状态灯完成；未知/查询失败显示明确黄色，不把Posted降级。原验证137/137；样式回滚镜像 `xero-payroll-helper:before-status-lights-20261001`。
- 10-02：Gmail正式SmtpMailer已部署，测试邮件SMTP接受但收件箱仍待用户确认；最终138/138、类型/Compose通过，回滚镜像 `xero-payroll-helper:before-smtp-20261002`，环境备份在仓库外安全目录。旧“SMTP未配置”阻塞已被此记录替代。
- 10-02：GST共用Accounting GET-only broker已增加，并完成真实授权/读回；原Payroll scopes和Tradepro公司保留，工资web/scheduler当轮未重建。
- broker内部8093无主机端口；只允许Contacts/单张Invoices/Payments/BankTransactions/P&L，拒绝Payroll/任意URL/写接口；内部认证响应不返回token。
- 授权保留8项Payroll/身份scope并增加5项Accounting只读；state单次/10分钟/绑定GST会话；验证原tenant后备份私有token并原子写入，授权交换与刷新共用TokenStore锁。
- 内部key/Client Secret/token不能读入上下文；回调必须保留工资8445并追加GST8448，旧独立GST配置不用。
- broker相关原验证143/143及GST34/35，不能把程序通过当用户授权；后续记录10-02已实际验证Accounting授权。
- 跨项目业务资料：GST的E2/奶粉/年度原表和取数故障进度仅由 `/opt/docker/gst-return/STATUS.md` 管理；本板只保留工资/broker边界，不复制每次GST对账。
- broker回退仅停止独立broker并恢复GST对应备份，不停止工资调度、不删卷；授权后轮换token不能直接回退旧副本。原未提交实现与测试仍需保护。
- 本周Posted指的是09-28至10-04的原核验周期，不能照抄为以后“本周已Posted”。

## 增量历史

- 09-29之后的状态灯、SMTP、Accounting授权/安全协议与回滚：[CONTEXT-HISTORY-20261004.md](/opt/docker/project-status/archive/xero-payroll-helper/CONTEXT-HISTORY-20261004.md)。
- 旧09-29归档和校验继续保留；不再整板复制第二份完整历史。

## 2026-10-04 上下文维护

- 署名：`codex-cd-context-20261004-root`；保留09-29紧凑基线并增量归档；移出重复GST进度，纠正SMTP/授权旧阻塞和未提交文件计数，工资规则与回滚未删。
- 验证：文档差异、唯一owner/state、入口/归档路径核对；历史日期保留，本轮未重查业务运行或调用生产API。
- 影响：仅协作文档；不改代码/测试/配置/权限，不重启、不提交或push，原有未提交修改保留。
- 下一步：按有效待办继续，后续只追加新增变化；本轮文档无阻塞，记录后释放租约。

## 2026-10-09 CD DE independent development workspace
- 变更：/home/dejones/projects/de-workspaces/xero-payroll-helper；独立 Git 源码副本，不共享生产历史/数据/凭据。
- 验证：baseline 17fb48bfd1620df1fad6e51696e036c6b7e77bfa; 100 files; 4 excluded; main checkout unchanged
- 影响：仅新增 DE 工作副本及本 STATUS 记录；未部署、重启、改业务功能或原工作区。
- 下一步：管理员精确 ACL 后真实 DE claim/write/commit/release 验收；通过主项目审核合入。
- 阻塞：管理员 ACL/真实 DE 验收未完成

## 2026-10-08T23:00:29.369360+00:00 DE administrator onboarding
- 变更：DE onboarding FAIL: RuntimeError; rollback /var/backups/pn64-de-all-admin-pg9kmlyn
- 验证：精确 ACL/原有效权限比较；真实 DE session 测试另行执行。
- 影响：仅 DE 新工作区、规则、授权；原源码/分支/未提交改动/生产服务不变。
- 下一步：在真实 DE Bash 工具运行 de-acceptance.py。
- 阻塞：真实 DE session/resume/clear 和 Mac 端未验收。

## 2026-10-08T23:10:30.645345+00:00 DE administrator onboarding
- 变更：DE onboarding PASS (ACL/workspaces/NAS); real Claude session tests pending; rollback /var/backups/pn64-de-all-admin-2xufkl69
- 验证：精确 ACL/原有效权限比较；真实 DE session 测试另行执行。
- 影响：仅 DE 新工作区、规则、授权；原源码/分支/未提交改动/生产服务不变。
- 下一步：在真实 DE Bash 工具运行 de-acceptance.py。
- 阻塞：真实 DE session/resume/clear 和 Mac 端未验收。

## 2026-10-08T23:21:01.982567+00:00 DE real-session acceptance
- 变更：xero-payroll-helper 独立工作副本本地验收 artifact；无业务/生产变化。
- 验证：原生身份 de-845cd225；claim、Git 写入/本地提交 PASS。
- 影响：仅 DE 工作副本和本 STATUS。
- 下一步：其他真实 session/resume/clear/冲突测试；按主项目流程审核合入。
- 阻塞：无（本项）

## 2026-10-10 通知改为 Telegram
- 变更：新增 TelegramMailer、通知渠道配置与3项测试；live web/scheduler 改用 telegram，SMTP_HOST/USER/FROM/PASSWORD_FILE 运行值清空。使用已有 PackGo Telegram env_file，机器人 pn64_TPL_bot；不输出凭据。既有队列、去重及工资业务逻辑不改，未提交既有他人改动。
- 验证：146/146 测试、typecheck、compose config、diff check通过；实际迁移消息 Telegram 接受。Node fetch 双栈连接超时，改显式 IPv4 HTTPS 后成功；容器状态最终核对另见本轮工具结果。
- 影响：仅工资提醒出口和 web/scheduler 重建；不执行工资过账、IRD filing或手动Xero操作。模板内容完整保留；发送失败仍保留队列等待重试。
- 下一步：下一周期确认真实提醒；源配置备份 backups/telegram-20261010-111922。
- 阻塞：无迁移阻塞；旧镜像tag回退尝试因旧image不存在失败，不能依赖该回退tag，可从配置/源码备份重建；源码工作区原有未提交改动保留。

## 2026-10-10 工资通知专用 payroll_tradepro_bot
- 变更：用户隐藏输入录入令牌并/start后，getMe确认payroll_tradepro_bot；Compose通知env_file改用/home/dejones/.config/payroll-telegram/telegram.env（0600），不再共享PackGo Telegram配置。仅按现有镜像重建web/scheduler（--no-deps --no-build --pull never），SMTP继续关闭。
- 验证：实际店主会话测试成功；Compose逐字段比较除TELEGRAM_BOT_TOKEN外无差异；镜像保持2b42a04befdd；运行web使用TelegramMailer发送验证成功，输出payroll_tradepro_bot runtime delivery accepted；两个容器running/healthy/restarts0、channel=telegram、SMTP_HOST/USER/FROM/PASSWORD_FILE为空。
- 影响：仅工资提醒机器人及web/scheduler短暂重建；原队列、去重、工资金额及Xero业务逻辑不变；没有手动工资过账、申报或Xero业务调用。PackGo配置/容器不改。
- 下一步：下一周期真实通知验收；配置备份/home/dejones/.config/payroll-telegram/compose.yaml.before-*（0600）。
- 阻塞：无。

## 2026-10-17 本聊天归档前收尾
- 变更：核对本聊天状态灯、正式提示及通知配置任务均已完成；消除已被 Telegram 迁移替代的 SMTP 收件确认待办。保留所有其他会话未提交现场，不混合提交。
- 验证：typecheck、Compose 配置、git diff --check通过；沙箱内HTTP监听受限，外部完整回归146/146通过；web/scheduler均running healthy，实际通知渠道telegram。
- 影响：仅状态文档；无发送测试消息、生产Xero业务API、工资写入或服务重启。
- 下一步：本聊天可归档；真实下一周期Telegram提醒需实际事件/用户验收；混合未提交代码及DE验收由对应实现任务继续，不标记为本聊天已完成。
- 阻塞：本聊天无待实现项；未自行声称用户收到通知，未提交他人修改。

## 2026-10-17 下次聊天提醒落盘
- 变更：在公告板顶部增加用户指定的下次聊天优先提醒。
- 验证：提醒内容、Markdown位置及git diff --check核对；纯文档不重复测试。
- 影响：仅文档，不发送通知或操作生产服务。
- 下一步：新聊天读取STATUS后先提醒上述三项，再按实际任务领取租约。
- 阻塞：跨聊天主动提示依赖新会话读取公告板，未建立自动推送。

## 2026-11-09 并入 ird-hub（de-7ea819ba）

- **变更**：用户要求并入 `/opt/docker/ird-hub`（本项目移至 `ird-hub/payroll` 或 `ird-hub/gst`），旧登记退役，唯一公告板改为 `/opt/docker/ird-hub/STATUS.md`。工作区未提交改动原样保留，未做 git 提交/丢弃；合并前备份 `ird-hub/backups/pre-merge-20261109.tgz`（600，含 .env，勿外传）。
- **验证**：移动后见 ird-hub/STATUS.md。**影响**：旧路径将删除。**下一步/阻塞**：见 ird-hub/STATUS.md。
