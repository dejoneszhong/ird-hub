import type { AppConfig } from "../config.ts";
import type { SetupState } from "../oauth/discovery-state.ts";
import type { PayrollOptions } from "../oauth/discovery-service.ts";

const escape = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export function renderOAuthPage(config: AppConfig, state?: SetupState, options?: PayrollOptions): string {
  const select = (name: string, items: { id: string; name: string }[]) => `<select required name="${name}"><option value="">请选择</option>${items.map(i => `<option value="${escape(i.id)}">${escape(i.name)} — ${escape(i.id)}</option>`).join("")}</select>`;
  const secretInput = '<label>配置密钥 <input type="password" name="setupToken" required autocomplete="off"></label>';
  let content = `<form method="post" action="/oauth/start">${secretInput}<button>开始 Xero Demo 授权</button></form><form method="post" action="/oauth/unlock">${secretInput}<button>继续已有配置 / 测试邮件</button></form>`;
  if (state) {
    content = state.authorized ? "<p>OAuth 已保存。工资操作须在完成配置并退出配置模式后启用。</p>" : "<p>尚未完成授权。</p>";
    if (state.authorized && !state.confirmed) content += `<form method="post" action="/oauth/tenant">${select("tenantId", (state.connections ?? []).map(c => ({ id: c.tenantId, name: c.tenantName })))}<label><input required type="checkbox" name="confirmDemo" value="true">我确认这是新西兰 Demo Company，名称检查不能替代此确认</label><button>确认 Demo 组织</button></form>`;
    if (state.tenant && !state.confirmed) content += `<p>已选组织：${escape(state.tenant.tenantName)}</p><a href="/oauth/options">读取工资配置</a>`;
    if (options) content += `<form method="post" action="/oauth/confirm"><label>工资日历 ${select("calendarId", options.calendars.map(c => ({ id: c.id, name: `${c.name} (${c.type}, ${c.periodStartDate} 至 ${c.periodEndDate}, 付款 ${c.paymentDate})` })))}</label><label>员工 ${select("employeeId", options.employees)}</label><label>Bonus ${select("earningsId", options.earnings.map(e => ({ id: e.id, name: `${e.name} (${e.type}, ${e.rateType})` })))}</label><label><input required type="checkbox" name="confirmTaxable" value="true">我已在 Xero 核对 Bonus 是应税额外收入</label><button>保存 Demo 配置</button></form>`;
    if (state.confirmed) content += `<p>配置已确认：${escape(state.confirmed.tenantName)}。下一步：测试邮件，然后按 Demo 手册关闭配置模式并验收 Draft。</p>`;
    content += '<form method="post" action="/oauth/test-email"><button>发送 Sandbox 测试邮件</button></form>';
  }
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Xero Demo 配置</title><body><main><h1>Xero Demo 配置</h1><p>仅用于 Demo Company。时区 Pacific/Auckland。</p><p>回调地址：${escape(config.oauth.redirectUri)}</p><details><summary>授权权限</summary><p>${escape(config.oauth.scopes.join(" "))}</p></details>${content}</main></body></html>`;
}
