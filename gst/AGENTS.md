# GST Return 协作规则

1. 读本文件、运行 `scripts/doctor.sh`，读 `/opt/docker/ird-hub/STATUS.md`（唯一公告板；本项目旧细节见 docs/）。
2. 写入、容器操作（包括写操作）、Xero 生产业务 API 操作前，必须已持有当前项目 V2 租约（`project-work`）。
3. 麦子数据库只读；禁止迁移、修改或重启麦子服务。查询默认 read-only，金额使用 Decimal，月份按 Pacific/Auckland 创建日期计算，取消订单排除。
4. 用户2026-10-02授权因两个未认证App上限改为共用工资App。GST通过认证的Accounting GET-only broker取数，不自己持有/刷新工资token。broker沿用工资TokenStore同一刷新锁；授权保留Payroll并验证原公司一致后才写入token。工资业务改动仍须工资项目租约。仅授权/刷新协议请求允许对Xero POST；不提交IRD或会计交易。
5. 密钥、token、源 Excel、客户订单和结果只保存在不入库的 Docker 数据卷。禁止日志记录密钥和 OAuth 回调参数。
6. 自动失败不得沿用旧自动值或当作 0；手动 0 有效，清空恢复自动。每次点击均重新读取，计算快照不可覆盖。
7. 奶粉月份必须显式确认单元格；不得从错误日期自动推断，不重复统计明细和汇总。
8. 测试：在隔离测试镜像运行 `python -m unittest -q test_app`；上线仅操作 gst-return Compose 项目。

9. 钱芳最终口径：以订单重量为准。逐订单应用最低1kg/0.1kg进位并乘2.50后相加；不同订单不合并取整，同单多个运单不重复计重或扣减。
   - 运费与“商品重量×费率”对不上时，再按店里的实际计费核对（`core.shop_billed_deduction`）：后台改过订单重量（`weightOverrideKg`）以改后重量为准；没改过则允许装箱最低计费（每箱至少 1kg，上限 = 商品件数）；代买单价 0 = 该件不收运费。扣减只算真正按 $7/kg 收费的重量 × 2.50。仍对不上才报“需手动核对”。

10. E2代理运费仅纳入code 220单据的实际付款；code 210为商品采购，排除。混合科目付款不得猜测分摊。

11. 申报后回填NAS年度原表的功能已于2026-11-10按用户要求取消（代码已移除，旧实现备份 `/opt/docker/ird-hub/backups/removed-writeback-20261110.py`）；年度主表由用户手工维护，GST只读NAS原文件，不得写入。

12. 年度收入主表唯一来源是NAS GST RETURN - Annual.xlsx；历年展示/导出须实时读原文件，不叠加计算快照或独立导入副本。不可读报错，计算与备份仅供核对审计。

当前待办与部署/核验只写唯一STATUS；本轮文档维护不执行doctor的py_compile缓存写入、不运行无关业务测试/构建或重启。历史计划/完整日志仅按任务定位。
