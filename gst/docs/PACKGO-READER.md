# PackGo 内部 Xero 只读接口

内部地址 `http://gst-packgo-reader:8094`，仅现有 `tpl-billing-helper_default` / broker Docker 网络可达，无主机端口、Serve、Funnel 或公网代理。非浏览器接口，无 CORS 授权。网络中其他容器仍必须持有独立凭据。

凭据为独立随机256-bit bearer，私有 Docker 卷 `gst-return_packgo-reader-data` 中 `/app/data/packgo-broker-key`，0600。它不是 GST/Milk/broker/OAuth token，不能直接认证 Accounting broker。读接口不返回任何凭据、联系人资料或 OAuth token；新服务仅挂载 broker 单个内部调用密钥，不挂载 GST 数据或工资 OAuth token。broker 保持原刷新锁与固定公司。

## 请求

```
GET /v1/payments?from=2026-09-28&to=2026-10-02&page=1
Authorization: Bearer <从私有配置读取，禁止硬编码/日志>

GET /v1/invoices/<InvoiceID>
Authorization: Bearer <同一独立凭据>
```

日期两端含当天。省略 from/to 自动按请求时 Pacific/Auckland 日期选前五个完整自然日；例如 2026-10-03 请求选 2026-09-28 至 2026-10-02。任何显式区间必须完全在该五日窗口内，不能查当天、未来或更早历史。按付款 Date 筛选，不按发票 Date。日期筛选和固定 pageSize 在服务端生成；不接受 where、URL、资源名、pageSize 或重复参数。

Payments 响应字段：from/to/timezone/page/pageSize/hasMore/nextPage/truncated、Payments[]。每条只含 PaymentID/Date/Status/PaymentType/Amount/BankAmount/CurrencyRate/Reference/Invoice.InvoiceID。付款日期保留 Xero 格式，可能为 ISO 或 /Date(...)/。金额可能为字符串，客户端必须用 Decimal，不使用浮点相等。

每页固定50条；page为1–20。hasMore=true时继续nextPage；满第20页会truncated=true、nextPage=null，此时不能把结果当完整查询。空列表成功才是无付款；所有错误不能当零、不能沿用旧查询结果自动销账。

InvoiceID必须标准UUID，且当天已在合法Payments查询中出现；其他ID返回403。授权清单每日到期并持久化，只可读单张Invoices/<UUID>。发票响应 Invoices[] 只含 InvoiceID/InvoiceNumber/Reference/Type/Status/CurrencyCode/Total/AmountPaid/AmountDue/LineAmountTypes 和 LineItems 的 Description/AccountCode/Quantity/UnitAmount/LineAmount/TaxAmount。不允许枚举所有发票、Contacts、BankTransactions、报表、OAuth或任意资源。

所有业务路由仅GET。缺失/错误凭据401；非法参数400；未关联发票403；其他路由404；写入方法405；上游错误502；限流429/Retry-After。只有不返回业务数据的healthz不需要认证。无缓存，每次查询重新读取上游。

## 限流和午夜任务

独立持久预算：最多20次上游查询/滚动60秒，500次/滚动24小时，Payments每页和Invoices每次各算一次，上游失败也计入。单进程4线程且串行执行上游读取。重启不清预算，限流返回429/Retry-After=60；滚动日预算耗尽时需等待额度恢复，不能持续密集重试。若 broker/Xero 本身429同样返回429，PackGo有限退避、记录失败并告警。

PackGo每日调度必须显式Pacific/Auckland（DST自动适配），不可用固定UTC时间代替NZ午夜。先取全部付款页，再读取所需关联发票；全部成功、无truncated后才提交本地核销。先去重PaymentID和InvoiceID，同一付款不能重复入账。

PackGo核销前逐笔核对：付款AUTHORISED且ACCRECPAYMENT；发票ACCREC、状态有效、NZD，付款汇率/BankAmount与NZD金额一致；发票全部业务行科目202，混合科目不猜分摊；Reference/InvoiceNumber/Description中的运单号按PackGo既有明确规则唯一对应，本地运单/发票/金额一致。部分付款、多运单、缺失字段、退款/删除、币种不符或金额冲突应留待人工，不能静默自动销账。只由PackGo本地记录ANZ；GST服务既不核销PackGo，也不改Xero银行账户或任何单据。

## 安全录入

已经在接口私有卷生成 `/app/data/packgo-reader.env`（0600），内容仅为 `GST_XERO_READ_URL` / `GST_XERO_READ_TOKEN`。不在聊天粘贴、不要cat到终端、不要放Git或NAS备份。由PackGo维护会话先读该项目规则、领取PackGo租约，再直接复制到其私有配置目录独立文件（目标不存在时执行，不覆盖现有.env）：

```sh
sg docker -c 'docker cp gst-packgo-reader:/app/data/packgo-reader.env /home/dejones/packgo-data/gst-reader.env'
chmod 600 /home/dejones/packgo-data/gst-reader.env
```

PackGo后端按项目发布规则读取这个文件/注入上述两个环境变量，HTTP客户端在内存组装Authorization。禁止将该配置注入前端、记录请求头、将token放URL或命令行。以上为凭据安全录入方法，不代表当前仍待接入。首次接口交付未修改PackGo；后续PackGo已于2026-10-03完成接入发布。当前部署与验收状态统一见本项目STATUS及PackGo主项目STATUS，勿重复导入或覆盖现有凭据。

## 部署/回退

`sg docker -c 'docker compose -f /opt/docker/ird-hub/gst/compose.packgo.yaml up -d --build --no-deps packgo-reader'` 仅新服务。Compose中已有GST容器会提示orphan，禁止remove-orphans，禁止down -v。

回退只stop packgo-reader，保留卷/密钥，PackGo报取数失败而不销账。轮换独立key前协调PackGo同步，同时更新其env副本，不改shop-broker-key或原broker-key。现有GST/奶粉/工资/broker文件和容器均不修改。

首次交付历史验证（2026-10-03）：无网络隔离镜像53项测试全部通过（原47+新6）；真实2026-09-28至10-02付款HTTP200/12条/hasMore=false，关联发票HTTP200/NZD；无/错token401；PackGo容器DNS/网络实际请求401；新服务无Host Port且healthy；5个既有容器Image/StartedAt前后完全一致，doctor健康。未执行任何核销、Xero写入、GST重算或NAS写入。
