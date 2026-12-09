# Xero Payroll Helper 协作规则

1. 开工前先读本文件与 `STATUS.md`。
2. 任何写入、容器启动/重启或 Xero 生产业务 API 操作前，必须已持有当前项目 V2 租约（`project-work`）。
3. 未经用户明确许可，不得把 Xero `Client Secret`、refresh token、员工税务资料或银行账户写入仓库；正式凭证只能放在不提交的环境文件或 Docker secret 中。
4. 涉及 pay run posting、IRD filing 或真实工资数据时，先在 Xero Demo Company 验证，再单独取得生产执行确认。
5. 收工前更新 `STATUS.md` 的变更、验证、影响、下一步和阻塞，并释放租约。

Accounting broker属于本项目；涉及GST消费者的变更另领GST租约。broker 读取只走白名单 GET；写入只限三个开票路径（/invoice-draft 建 ACCREC 草稿、/invoice-approve 批准销售草稿、/invoice-email 让 Xero 发邮件，用户授权），不得再增加。原tenant/Payroll scopes及TokenStore刷新锁不能放宽；业务写入与授权/刷新协议POST严格区分。
