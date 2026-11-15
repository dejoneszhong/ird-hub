import { XeroClient } from "xero-node";
import type { TokenSetParameters, IXeroClientConfig } from "xero-node";
import type { AppConfig } from "../config.ts";
import { readSecretFile } from "../security/secret-file.ts";

export interface Connection { tenantId: string; tenantName: string; }
interface ConsentClient { buildConsentUrl(): Promise<string>; apiCallback(url: string): Promise<TokenSetParameters>; updateTenants(fullOrgDetails?: boolean): Promise<unknown[]>; }
export class XeroOAuthClient {
  readonly #config: AppConfig; readonly #secret: () => Promise<string>; readonly #factory: (options: IXeroClientConfig) => ConsentClient;
  constructor(config: AppConfig, secret = () => readSecretFile(config.oauth.clientSecretFilePath), factory: (options: IXeroClientConfig) => ConsentClient = options => new XeroClient(options)) {
    this.#config = config; this.#secret = secret; this.#factory = factory;
  }
  async #client(state: string): Promise<ConsentClient> {
    return this.#factory({ clientId: this.#config.xero.clientId, clientSecret: await this.#secret(), redirectUris: [this.#config.oauth.redirectUri], scopes: [...this.#config.oauth.scopes], state, httpTimeout: 15_000 });
  }
  async authorizationUrl(state: string): Promise<string> {
    try { return await (await this.#client(state)).buildConsentUrl(); } catch { throw new Error("OAUTH_AUTHORIZATION_FAILED"); }
  }
  async exchange(callbackUrl: string, state: string): Promise<{ tokens: TokenSetParameters; connections: Connection[] }> {
    try {
      const url = new URL(callbackUrl);
      if (url.origin + url.pathname !== this.#config.oauth.redirectUri || url.searchParams.get("state") !== state || !url.searchParams.get("code")) throw new Error();
      const client = await this.#client(state);
      const tokens = await client.apiCallback(callbackUrl);
      const scopes = new Set(tokens.scope?.split(" "));
      if (this.#config.oauth.scopes.some(scope => !scopes.has(scope))) throw new Error();
      const connections = (await client.updateTenants(false)).map(item => {
        const c = item as Connection;
        if (typeof c.tenantId !== "string" || typeof c.tenantName !== "string") throw new Error();
        return { tenantId: c.tenantId, tenantName: c.tenantName };
      });
      return { tokens, connections };
    } catch { throw new Error("OAUTH_EXCHANGE_FAILED"); }
  }
}
