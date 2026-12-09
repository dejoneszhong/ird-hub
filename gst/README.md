# GST 收入核账

协作入口：`AGENTS.md` → `STATUS.md` → `/opt/docker/project-status/LEASE-PROTOCOL.md`；当前核验/任务只写STATUS，以下使用规则不维护第二份待办。

## 当前 Xero 接入方式（2026-10-02 更新）

Tradepro 已达到两个未认证App上限，用户授权使用原 PN64 Payroll Helper Demo App 共用入口。先在原App Configuration追加回调 `https://docker.tail24acbd.ts.net:8448/xero/callback`，保留原工资回调；然后在GST页面点击“通过工资App增加只读权限”。保留全部Payroll权限，新增Accounting只读范围。不需要断开任何App，不使用新GST App的Client ID/Secret。

独立broker `gst-accounting-broker` 使用原工资TokenStore锁和token文件，GST只持有内部调用密钥，不读refresh token。broker固定原公司且只允许Contacts、Invoices单据读取、Payments、BankTransactions、ProfitAndLoss；不暴露公网端口。工资web/scheduler容器维持原镜像。授权回调在权限与公司验证后才写token，旧token备份于原私有卷。权限实际授予前不会读Accounting业务数据或声明取数完成。

Accounting授权已实际验证，连接公司为Tradepro Limited。

独立 Docker App，只读麦子订单与 Xero Accounting，上传奶粉 Excel。会计负责每两个月申报；本 App 不提交 IRD。

## 使用

推荐使用 Chrome 打开 https://docker.tail24acbd.ts.net:8448/（须连接 Tailscale），Homepage“我的业务”已有入口。Xero 回调地址为 `https://docker.tail24acbd.ts.net:8448/xero/callback`。以下 SSH 转发仅作本机备用访问。

服务仅监听 pn64 回环 `127.0.0.1:8092`。在 MacBook 执行 `ssh -L 8092:127.0.0.1:8092 pn64`，保持终端打开，在浏览器访问 http://localhost:8092。

选择自然月或双月周期（2–3、4–5、6–7、8–9、10–11、12–1），输入必要手动值，点击“重新读取并计算”。每次计算重新查询来源，保留月度覆盖和不可覆盖的快照。失败产生待补充项，不沿用旧自动值。0 是有效手动值，清除后恢复自动。

NAS奶粉源及8/9月映射已于2026-10-02确认并启用自动利润；手动上传仅备用。文件内容变化必须重新确认月份，手动值仍优先，清除后才使用自动值。不能同计汇总与明细，源版本/时间/hash保持可见。最新核验入口见STATUS。

## 取数规则

- 麦子：订单 `createdAt`（数据库 UTC）按 Pacific/Auckland 月边界；排除 CANCELLED；含已付与未付；订单 `subtotal` 已含普通和代买商品，不再叠加明细；待完善代买货值阻止自动收入完成。
- 钱芳：用户最终确认以订单重量为准。每个订单独立使用普通商品和代买总重量，最低1kg、向上进位到0.1kg，再乘（上家价 − 钱芳价）（两个价在麦子后台钱芳客户页填，默认 9 − 7 = 2.00，按下单时间取价；下文 $7 指钱芳价），最后汇总。不能合并不同订单重量后进位；同一订单拆成多张运单不改变重量、不重复应用起步重量或扣减。存储运费必须匹配计费重量×7且代买费率全为7；原价11不扣；网站商品与代买单价不同（$7/$11 混合）时按实际分开算，只扣按 $7 收费的重量（2026-12-01）；对不上的留待核对。麦子运费是国际运费，不含 GST。
- 奶粉：利润 + Xero 标准损益表 `Purchase - Milk Powder` 唯一科目；默认权责发生制。科目缺失或报表多列不当作0。
- 代理运费：通过共用只读授权按 E2 trading ltd 唯一联系人读取 Payments 与直接 BankTransactions，按付款日期分月。付款使用 Amount，银行直接收支使用 Total；排除非 AUTHORISED；拒绝非 NZD。已核对真实记录，纳入 ACCPAYPAYMENT 且仅 code 220，code 210 商品采购排除；缺失或混合科目停止计算，不能猜测分摊。

## 部署与验证

需领取项目租约；只启动本项目。借外部 shop env 文件给本容器传递数据库密码，不打印文件，不复制到仓库，不修改麦子。默认用现有数据库身份，但每条连接与事务强制 read-only，固定 SELECT，无 SQL 输入接口。未来可由麦子发布角色建立专用 SELECT-only 身份进一步限制权限；本轮不改生产权限。

```
sg docker -c 'docker compose --env-file /opt/docker/secrets/shopping/shop.env -f /opt/docker/ird-hub/gst/compose.yaml build'
sg docker -c 'docker compose --env-file /opt/docker/secrets/shopping/shop.env -f /opt/docker/ird-hub/gst/compose.yaml up -d --no-deps web'
scripts/doctor.sh
```

数据卷 `gst-return_gst-data` 包含奶粉源文件、覆盖值、内部连接配置和快照，保留卷以恢复状态。卸载时不可带 `down -v`。当前未创建定时取数，只有点击计算触发业务读取。会计参考图已收到；现行文本“本轮GST return”与NZD标识，复制失败保留手动全选，不等待Clipboard API。

会计文本包含各项金额、手动来源标注、来源读取/待核对说明、Excel更新时间和上传时间，以及计算快照编号。缺失值保留“待补充”，不能作为最终申报金额。

订单修正后已获通知重新核对（历史详情见STATUS归档）；新计算以实际来源/覆盖为准，不按旧暂停记录禁止读取。

会计参考图已收到：月表使用月份、Sales-Milk Powder、Sales-Overseas三列。月表预览保留，现用简洁会计文本与复制/选中文本按钮。示例历史金额不导入，缺失显示待补充。

## NAS奶粉源

只读挂载NAS OneDrive奶粉发货记录目录至/nas-milk，自动读取奶粉发货记录2026.xlsx（2026-04至2027-03）。每次计算和奶粉预览重新读取；显示源修改时间、同步时间及hash，内容版本保存在私有卷。文件内容变化需重新确认月份单元格；断连或格式失败不能用旧副本自动值。手动值仍优先，清除后才用文件自动利润。NAS源存在时优先于备用手动上传；不修改NAS文件。

## 全年度Excel导出与历史数据

历年显示/导出实时读NAS年度原表，见下方唯一数据源规则；每财年十二个月与六个双月周期，导出不表示已向IRD申报。当前计算结果不进入导出，须先由用户填入原表，缺失月份保留待补充，真零保留。旧快照优先导出和独立历史导入说明已由10-03唯一主表决定替代；旧导入仅历史备份，详见STATUS归档。

## 申报后回填NAS原表（已取消）

该功能已于2026-11-10按用户要求取消，代码已移除；申报后由用户自己在NAS年度原表填写当月两项收入。页面只读该表。

## 当前年度表唯一数据源（2026-10-03更新，优先于早期导入说明）

历年展示和全年Excel导出都直接读取NAS GST RETURN - Annual.xlsx，不再读取独立历史导入JSON，也不叠加计算快照。年度导出包含月度收入、双月汇总、原表来源。尚未回填的计算结果不会纳入原表导出；会计申报后确认回填才更新NAS。NAS不可读时直接报错，不使用旧副本。旧导入JSON仅归档备份，计算快照和回填前备份保留用于审计。
