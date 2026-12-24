/**
 * Minimal read-only client for the Xero Accounting API v2.0.
 * Only HTTP GET requests are ever sent to the Accounting API. There are no create, update or delete calls.
 * Credentials come only from environment variables; nothing is hardcoded.
 */

const DEFAULT_API_BASE = "https://api.xero.com/api.xro/2.0";
const DEFAULT_IDENTITY_BASE = "https://identity.xero.com";

export type QueryValue = string | number | boolean | undefined;

export class XeroApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "XeroApiError";
  }
}

export interface XeroConfig {
  tenantId: string;
  apiBase: string;
  identityBase: string;
  accessToken?: string;
  refreshToken?: string;
  clientId?: string;
  clientSecret?: string;
}

// HTTPS is required, except plain HTTP to the local machine (used only by the test suite's mock server).
const okUrl = (u: string) => u.startsWith("https://") || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(u);

/** Reads configuration from environment variables and validates it. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): XeroConfig {
  const tenantId = (env.XERO_TENANT_ID ?? "").trim();
  if (!/^[A-Za-z0-9-]{1,64}$/.test(tenantId)) {
    throw new Error("XERO_TENANT_ID is required (the Xero organisation tenant ID, a GUID).");
  }

  const apiBase = (env.XERO_API_BASE ?? DEFAULT_API_BASE).trim().replace(/\/+$/, "");
  const identityBase = (env.XERO_IDENTITY_BASE ?? DEFAULT_IDENTITY_BASE).trim().replace(/\/+$/, "");
  if (!okUrl(apiBase) || !okUrl(identityBase)) {
    throw new Error("XERO_API_BASE and XERO_IDENTITY_BASE must be https:// URLs.");
  }

  const accessToken = env.XERO_ACCESS_TOKEN?.trim() || undefined;
  const refreshToken = env.XERO_REFRESH_TOKEN?.trim() || undefined;
  const clientId = env.XERO_CLIENT_ID?.trim() || undefined;
  const clientSecret = env.XERO_CLIENT_SECRET?.trim() || undefined;

  const canRefresh = Boolean(refreshToken && clientId && clientSecret);
  if (!accessToken && !canRefresh) {
    throw new Error(
      "Set XERO_ACCESS_TOKEN, or set XERO_REFRESH_TOKEN together with XERO_CLIENT_ID and XERO_CLIENT_SECRET.",
    );
  }

  return { tenantId, apiBase, identityBase, accessToken, refreshToken, clientId, clientSecret };
}

export class XeroClient {
  private token?: string;
  private tokenExpiresAt = 0;
  private refreshToken?: string;

  constructor(private readonly cfg: XeroConfig) {
    this.token = cfg.accessToken;
    this.refreshToken = cfg.refreshToken;
    // If a static token is supplied, use it until Xero rejects it.
    this.tokenExpiresAt = cfg.accessToken ? Number.POSITIVE_INFINITY : 0;
  }

  private get canRefresh(): boolean {
    return Boolean(this.refreshToken && this.cfg.clientId && this.cfg.clientSecret);
  }

  private async refreshAccessToken(): Promise<void> {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: this.refreshToken!,
    });
    const basic = Buffer.from(`${this.cfg.clientId}:${this.cfg.clientSecret}`).toString("base64");

    // The identity token endpoint is the only non-GET call, and it does not change any Xero data.
    const res = await fetch(`${this.cfg.identityBase}/connect/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body,
    });
    const json = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
    };
    if (!res.ok || !json.access_token) {
      throw new XeroApiError(
        `Could not refresh the Xero access token (${json.error ?? res.status}). Check XERO_REFRESH_TOKEN, XERO_CLIENT_ID and XERO_CLIENT_SECRET.`,
        res.status,
      );
    }
    this.token = json.access_token;
    // Xero rotates refresh tokens; keep the newest one in memory only.
    if (json.refresh_token) this.refreshToken = json.refresh_token;
    const ttl = typeof json.expires_in === "number" ? json.expires_in : 1800;
    this.tokenExpiresAt = Date.now() + Math.max(60, ttl - 60) * 1000;
  }

  private async getToken(): Promise<string> {
    if ((!this.token || Date.now() >= this.tokenExpiresAt) && this.canRefresh) {
      await this.refreshAccessToken();
    }
    if (!this.token) throw new XeroApiError("No Xero access token available.");
    return this.token;
  }

  /**
   * Sends a GET request to a Xero Accounting API path, e.g. "/Invoices".
   * Retries once after refreshing the token if Xero answers 401.
   */
  async get(path: string, query: Record<string, QueryValue> = {}): Promise<Record<string, unknown>> {
    if (!path.startsWith("/")) throw new Error("Path must start with '/'.");
    let retried = false;

    for (;;) {
      const token = await this.getToken();
      const url = new URL(`${this.cfg.apiBase}${path}`);
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
      }

      const res = await fetch(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "xero-tenant-id": this.cfg.tenantId,
          Accept: "application/json",
        },
      });

      if (res.status === 401 && this.canRefresh && !retried) {
        retried = true;
        await this.refreshAccessToken();
        continue;
      }

      const body = (await res.json().catch(() => ({}))) as Record<string, unknown> & {
        Title?: string;
        Detail?: string;
        Message?: string;
      };

      if (!res.ok) {
        let hint = "";
        if (res.status === 401) {
          hint = " The access token may have expired (Xero access tokens last 30 minutes). Use the refresh-token settings for longer sessions.";
        } else if (res.status === 403) {
          hint = " Check XERO_TENANT_ID and that the token has the read scopes for this data.";
        } else if (res.status === 429) {
          hint = " Xero rate limit reached. Wait a minute and try again.";
        }
        const detail = body.Detail ?? body.Message ?? body.Title ?? res.statusText;
        throw new XeroApiError(`Xero request failed (${res.status}): ${detail}.${hint}`, res.status);
      }
      return body;
    }
  }
}
