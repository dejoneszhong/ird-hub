# 可靠人工过账与 Xero 状态同步设计

日期：2026-09-23
状态：用户已批准
适用项目：Xero Payroll Helper（新西兰、单员工、每周工资）

## 1. 目标

在 Xero Payroll NZ 没有公开、受支持的“将现有 Draft 自动过账”接口这一前提下，提供一个可恢复、可审计的工资处理闭环：

1. 用户可在周三 10:00（`Pacific/Auckland`）前随时输入税前 Bonus 并点击 `Draft`。
2. 工具在 Xero 创建或更新本周唯一 Draft，并展示税前 Bonus、Bonus 税后增加额及人工转账总额。
3. 周二 09:00 若 Xero 没有唯一有效 Draft，工具发提醒邮件。
4. 周三 10:00 工具停止接受本周期修改，提醒用户在 Xero 执行 `Post and file`。
5. 工具持续从 Xero 查询该 PayRun；确认 `payRunStatus=Posted` 后同步状态并发成功邮件。
6. 查询、网络或服务重启不会把本周期永久封存为失败；恢复后继续检查。
7. 工具分别表达 Xero 过账状态与 IRD filing 状态，不把 `Posted` 误报成“IRD 已接受”。

## 2. 已确认的产品决策

采用“人工 Post and file + 工具持续复核”的生产基线。

- 不使用未公开或未明确支持的 Xero API 行为执行生产过账。
- 不用浏览器自动化代替 Xero 的人工确认；该方案脆弱，并扩大凭证与误操作风险。
- 不假设 Xero NZ 存在自身定时自动过账。若将来 Xero 官方提供该能力，状态复核流程仍可保留。
- 可在 Xero Demo Company 中单独验证 `POST /PayRuns` 对 `payRunStatus=Posted` 的真实行为，但该验证结果在取得官方支持确认前不得进入生产路径。

## 3. 系统边界

### 3.1 Web 服务

Web 服务负责：

- 接收税前 Bonus；
- 查询本周 Xero pay run；
- 创建或更新同一个 Draft；
- 读取 Xero 重算后的 payslip；
- 展示金额、状态、最近检查时间和需要用户执行的动作；
- 在周三锁定后拒绝继续修改本周期。

Web 服务不负责定时任务，也不决定 Xero 是否已经过账。

### 3.2 Scheduler 服务

Scheduler 独立于 Web 运行，负责：

- 周二 Draft 检查；
- 周三切换到等待人工过账状态；
- 周三后周期性查询 Xero 状态；
- 发送状态变化通知和需要人工处理的提醒；
- 写心跳，供容器健康检查和外部监控使用。

Web 停机不能阻止 Scheduler 查询 Xero；Scheduler 重启后必须从持久化状态恢复。

### 3.3 Xero

Xero 是工资金额和 pay run 状态的事实来源。本地只存关联 ID、金额快照、工作流状态、通知标记和审计记录。

## 4. 每周工作流

### 4.1 Draft 阶段

1. 用户提交税前 Bonus。
2. 工具取得本周跨进程业务锁。
3. 工具从 Xero 查询与 payroll calendar、周期和员工一致的 pay run。
4. 若不存在，创建 Draft；若唯一 Draft 已存在，更新该 Draft；若存在多个候选、已 Posted 或资料不匹配，停止并返回明确错误。
5. 更新前保存该员工不含本次 Bonus 的基础 `totalPay`；更新后重新 GET payslip，等待并使用 Xero 的重算结果。
6. 工具计算并展示：
   - `Bonus 税后增加额 = 更新后 totalPay - 基础 totalPay`
   - `人工转账总额 = 更新后 totalPay`
7. 保存 Xero `PayRunID`、`PaySlipID`、税前 Bonus、基础净额、更新后净额和检查时间。
8. 释放业务锁。

同一周期重复点击 `Draft` 必须更新同一个 pay run 和同一个 Bonus earning line，不得累计重复行。

### 4.2 周二检查

周二 09:00，Scheduler 直接查询 Xero：

- 唯一有效 Draft：记录检查成功，不发邮件；
- 无 Draft、多个 Draft、员工或周期不匹配：记录 `NeedsAttention`，发送一封提醒邮件；
- 临时网络/OAuth 错误：记录可重试错误，在下一检查周期重试，并按通知去重规则告警。

“本地已有 Draft 记录”不能替代 Xero 查询结果。

### 4.3 周三等待人工过账

周三 10:00，Scheduler：

1. 取得本周业务锁；
2. 最后一次从 Xero 复核 Draft、周期、员工和本地快照；
3. 将本周期状态写为 `AwaitingManualPost` 并锁定 Web 修改；
4. 发送一封“请在 Xero 执行 Post and file”的邮件；
5. 释放业务锁；
6. 随后每 5 分钟查询 Xero，直到出现 `Posted`。

查询期间不重复发送相同邮件。30 分钟仍为 Draft 时发送一次延迟提醒；2 小时仍为 Draft 时升级为 `NeedsAttention` 并发送一次升级提醒。即使进入 `NeedsAttention`，查询仍继续；人工过账后仍能自动恢复成 `XeroPosted`。

### 4.4 发现 Posted

只有 GET 对应 `PayRunID` 返回 `payRunStatus=Posted` 才能记录成功。成功记录包含：

- PayRunID；
- Xero `postedDateTime`（若 API 返回）及本工具确认时间；
- 税前 Bonus；
- Bonus 税后增加额；
- 人工转账总额；
- 最近一次 Xero 状态检查结果。

工具发送一次成功邮件，并停止该周期的高频查询。之后可进行低频一致性检查，但不得重复发成功邮件。

## 5. 状态模型

每个工资周期使用以下状态：

- `DraftMissing`：尚无唯一有效 Xero Draft；
- `DraftReady`：唯一 Draft 已创建/更新并经 GET 复核；
- `AwaitingManualPost`：周三截止时间已到，等待用户在 Xero 过账；
- `NeedsAttention`：出现不一致、超时或确定性错误，需要用户处理，但仍允许后续复核恢复；
- `XeroPosted`：Xero 已通过 GET 确认为 Posted。

终态只有 `XeroPosted`。`NeedsAttention` 和任何查询错误都不是永久终态。

IRD filing 使用独立字段 `filingStatus=Unknown` 表达，不能作为上述工作流状态，也不能覆盖 `XeroPosted`。

每个周期记录 `lastCheckedAt`、`nextCheckAt`、`attemptCount`、`lastErrorCode`、`lastErrorMessage`、`notificationFlags` 和完整审计事件。错误消息必须移除令牌、请求头、银行账户和员工税务敏感字段。

## 6. 调度与恢复

- 所有时间以 `Pacific/Auckland` 计算，覆盖夏令时切换。
- Scheduler 不使用只存在于内存的 `completed` 集合决定永久跳过；是否继续执行由持久化状态和 `nextCheckAt` 决定。
- 服务重启后重新读取所有未达到 `XeroPosted` 的当前周期，并恢复应执行动作。
- 操作幂等键按动作和周期稳定生成；查询失败先复核 Xero，不盲目重复创建或更新。
- 系统时钟跳跃、重复 tick 或两个 Scheduler 实例同时启动时，只允许一个实例执行同一周期动作。

## 7. 跨进程一致性

保留 JSON 状态文件，但新增共享的业务锁目录，使用同一文件系统上的原子 `mkdir` 获取锁：

- 锁键按 pay period 生成；
- Web 的“检查锁状态 → 查询/更新 Xero → 写本地快照”在同一锁内完成；
- Scheduler 的“锁定周期 → 最后复核 → 写等待状态”使用同一把锁；
- 锁中记录 owner、PID、host、acquiredAt 和 lease expiry；
- 进程崩溃留下的锁只能在租约过期且持有者心跳失效后回收；
- 锁等待有上限，超时返回可操作错误，不无限阻塞。

JSON 文件继续采用临时文件加 rename 的原子替换。业务锁解决跨文档、跨进程的检查后执行竞态；原子替换解决单文件半写入问题，两者职责不同。

## 8. 邮件通知

生产邮件适配器使用 SMTP，配置通过未提交环境文件或 Docker secret 提供。测试使用内存或 stream transport，不连接外部服务器。

通知事件为：

- 周二 Draft 缺失或异常；
- 周三等待人工 `Post and file`；
- 等待 30 分钟提醒；
- 等待 2 小时升级；
- Xero Posted 成功；
- OAuth 失效、候选不唯一、员工/周期不一致等需要人工处理的错误。

每种事件按“周期 + 事件类型”去重。临时查询错误只在首次出现和错误类别变化时通知；恢复时可发一封恢复通知，不在状态未变化时刷邮件。

## 9. IRD filing 表达

`payRunStatus=Posted` 不等于 IRD 已接受。

- 若 Xero Payroll API 没有返回 filing 状态，工具显示：`Xero 已 Posted；IRD filing 结果请在 Xero 核对`。
- 工具不得显示 `IRD Filed`、`IRD Accepted` 或同义成功文案，除非未来有受支持接口返回明确状态并完成独立设计审查。
- 首次 Demo 和首次生产观察必须在 Xero 中核对 filing history 的 `Filed` 或 `Declined`。

## 10. Xero 适配器安全规则

- OAuth refresh token 只存仓库外 0600 文件或 Docker secret，不进入日志、公告板和测试夹具。
- `PUT /PaySlips/{PaySlipID}` 前读取完整 payslip，并回传所有必须保留的行项目，避免 Xero 删除缺失行。
- 未知 `payRunStatus` 必须作为错误处理，不得默认映射为 Draft。
- 创建和更新后必须 GET 复核 ID、周期、员工、状态和金额。
- Demo 与生产配置严格分离；`live`/`production` 默认拒绝启动，直到生产启用得到单独确认。

## 11. 容器与部署

- Docker 镜像从 `package-lock.json` 安装生产依赖，确保 `xero-node` 和 SMTP 客户端存在。
- Web 与 Scheduler 使用同一镜像、不同命令和同一具名数据卷。
- 两个服务都有健康检查与自动重启策略。
- Compose 验证必须基于当前源代码重新构建，不复用引入依赖前的旧镜像结论。
- 外部心跳监控只检测 Scheduler/主机离线并告警，不持有 Xero 写权限。

## 12. 故障处理

- 网络超时、429、5xx：指数退避并重新 GET；不得创建重复 pay run。
- 401/403 或 refresh token 失效：停止写操作、进入 `NeedsAttention`、发送一次凭证告警。
- 多个 Draft、员工或周期不一致：停止写入和状态推进，保留证据供人工处理。
- 本地状态损坏：停止写 Xero，保留损坏文件副本并告警；不得自动猜测。
- 邮件发送失败：工资状态仍落盘；邮件进入可重试队列，不能把 Xero 成功回滚成失败。
- Web 或 Scheduler 崩溃：由 Compose 重启；恢复逻辑依据持久状态与 Xero 事实继续。

## 13. 验证策略

所有行为变更使用测试驱动开发：先写失败测试并确认失败原因，再写最小实现。

### 13.1 离线自动化验证

- 状态机：失败可恢复、人工 Posted 后转成功、成功通知只发一次；
- Scheduler：重启恢复、重复 tick、夏令时、延迟提醒去重；
- 锁：Web/Scheduler 竞争、锁超时、陈旧锁回收、双 Scheduler；
- Xero 映射：未知状态拒绝、完整 payslip 回传、重复 Bonus 更新不累计；
- SMTP：模板、收件人、去重、发送失败重试；
- Docker：全新镜像安装运行时依赖，Web 与 Scheduler 健康。

### 13.2 Demo Company 验证

按以下顺序执行，并为每一步保存脱敏证据：

1. 创建基础 Draft；
2. 读取基础净额；
3. 添加税前 Bonus；
4. 读取 Bonus 后净额和扣款；
5. 修改同一 Bonus，确认没有重复行；
6. 触发周二缺失提醒；
7. 触发周三等待人工过账提醒；
8. 在 Xero 人工 `Post and file`；
9. 工具查询到 Posted、显示金额并发送成功邮件；
10. 在 Xero 核对 payday filing history；
11. 单独、受控地验证 `POST /PayRuns` 对 Posted 的行为，不把该探针连接到生产路径。

### 13.3 生产闸门

只有以下条件全部成立后，才能请求生产启用确认：

- 离线测试、类型检查、全新 Docker 构建和 Compose 健康检查通过；
- Demo Company 完整闭环通过；
- SMTP 实际投递通过；
- OAuth 轮换与重启恢复通过；
- 用户审阅 Demo 证据并明确批准生产连接。

## 14. 分阶段实施

1. **可靠性基线**：修复 Docker 依赖、未知状态映射、持久状态机和恢复调度。
2. **并发与通知**：实现跨进程业务锁、SMTP 适配器和通知去重/重试。
3. **界面与文档**：展示等待人工过账、Posted、filing unknown、金额和建议动作；同步 README 与公告板。
4. **Demo 联调**：配置仓库外凭证，完成端到端验证和受控 API 能力探针。
5. **生产启用**：另行取得用户确认后再配置生产凭证和定时运行。

## 15. 不在本设计范围内

- 自动银行转账；
- 通过浏览器自动点击 Xero；
- 未经确认的生产 Xero 写入；
- 将 Posted 宣称为 IRD 已接受；
- 多组织、多员工或复杂审批流；
- 用本工具自行计算 PAYE、KiwiSaver 或 student loan 税额。

## 16. 验收结果

实现完成后，用户获得的可见行为是：周三前可重复更新同一 Draft；界面显示 Xero 计算出的 Bonus 税后增加额和总净工资；周二缺 Draft 会收到邮件；周三收到人工 `Post and file` 提醒；完成 Xero 操作后，工具自动发现 Posted、同步结果并发成功邮件；任何查询或服务重启都不会让本周期永久卡死或被误报成功。
