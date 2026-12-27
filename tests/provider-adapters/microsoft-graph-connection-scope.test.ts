import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// Graph acts with application permissions inside one customer directory: tenant, identity and secret must be the
// connection's own. Sign-in (OIDC) keeps its configuration and is not guarded here.

const connections: Record<string, { id: string; externalScopeId: string }> = {
  "conn-a": { id: "conn-a", externalScopeId: "tenant-a" },
  "conn-b": { id: "conn-b", externalScopeId: "tenant-b" },
};
vi.mock("../../lib/db/scoped-client", () => ({
  withTenantDb: vi.fn(async (_scope: unknown, work: (tx: unknown) => unknown) => work({
    tenant: { findFirst: vi.fn(async () => ({ id: "t" })) },
    providerConnection: { findFirst: vi.fn(async ({ where }: { where: { id: string } }) => connections[where.id] ?? null) },
  })),
}));

const msal = vi.hoisted(() => ({ built: [] as Array<{ authority: string; clientId: string; clientSecret: string }> }));
vi.mock("@azure/msal-node", () => ({
  LogLevel: { Error: 0 },
  ConfidentialClientApplication: class {
    constructor(config: { auth: { authority: string; clientId: string; clientSecret: string } }) {
      msal.built.push(config.auth);
    }
    async acquireTokenByClientCredential() { return { accessToken: "token" }; }
  },
}));
vi.mock("@microsoft/microsoft-graph-client", () => ({
  Client: { init: () => ({ api: () => ({ select: () => ({ get: async () => ({ value: [] }) }), get: async () => ({ value: [] }) }) }) },
}));

import { PrismaMicrosoftEntraConnectionConfigResolver } from "../../lib/provider-adapters/implementations/microsoft-entra/connection-config";
import { MicrosoftGraphGateway } from "../../lib/provider-adapters/implementations/microsoft-entra/graph-client";
import { EnvironmentSecretResolver } from "../../lib/provider-adapters/infrastructure/environment-secret-resolver";

const context = (providerConnectionId: string) => ({
  organizationId: "org", tenantId: "t", providerConnectionId, operationId: `op-${providerConnectionId}`,
  requestedBy: { kind: "SYSTEM" as const, id: "test" }, purpose: "IDENTITY_LIFECYCLE" as const,
});
const resolver = new PrismaMicrosoftEntraConnectionConfigResolver();
const globals = {
  GRAPH_TENANT_ID: "tenant-global", NEXT_PUBLIC_GRAPH_TENANT_ID: "tenant-global",
  GRAPH_CLIENT_ID: "client-global", NEXT_PUBLIC_GRAPH_CLIENT_ID: "client-global", GRAPH_CLIENT_SECRET: "secret-global",
  ENTRA_AUTH_CLIENT_ID: "auth-client", ENTRA_AUTH_CLIENT_SECRET: "auth-secret",
};
const stub = (values: Record<string, string>) => { for (const [k, v] of Object.entries(values)) vi.stubEnv(k, v); };

afterEach(() => { vi.unstubAllEnvs(); msal.built.length = 0; });

describe("Microsoft Graph connection scope", () => {
  it("gives each of two clients, in parallel, its own tenant, identity and secret, whatever the globals say", async () => {
    stub({
      ...globals,
      ENTRA_CONNECTION_CONN_A_GRAPH_CLIENT_ID: "client-a", ENTRA_CONNECTION_CONN_A_GRAPH_CLIENT_SECRET: "secret-a",
      ENTRA_CONNECTION_CONN_B_GRAPH_CLIENT_ID: "client-b", ENTRA_CONNECTION_CONN_B_GRAPH_CLIENT_SECRET: "secret-b",
      ENTRA_CONNECTION_CONN_A_GRAPH_TENANT_ID: "tenant-b",
    });
    const gateway = new MicrosoftGraphGateway(new EnvironmentSecretResolver());
    const run = async (id: string) => gateway.listUsers(context(id), await resolver.resolve(context(id)));
    await Promise.all([run("conn-a"), run("conn-b")]);
    expect(msal.built.map((a) => `${a.authority}|${a.clientId}|${a.clientSecret}`).sort()).toEqual([
      "https://login.microsoftonline.com/tenant-a|client-a|secret-a",
      "https://login.microsoftonline.com/tenant-b|client-b|secret-b",
    ]);
  });

  it("refuses Graph when only shared globals exist, and never borrows the sign-in secret", async () => {
    stub(globals);
    const config = await resolver.resolve(context("conn-a"));
    expect(config.graphClientId).toBeUndefined();
    expect(config.graphClientSecret).toBeUndefined();
    expect(config.graphTenantId).toBe("tenant-a");
    await expect(new MicrosoftGraphGateway(new EnvironmentSecretResolver()).listUsers(context("conn-a"), config))
      .rejects.toMatchObject({ code: "MISCONFIGURED" });
    expect(msal.built).toHaveLength(0);
  });

  it("refuses the environment store for Graph in Production before any secret read", async () => {
    stub({ ...globals, VERCEL_ENV: "production",
      ENTRA_CONNECTION_CONN_A_GRAPH_CLIENT_ID: "client-a", ENTRA_CONNECTION_CONN_A_GRAPH_CLIENT_SECRET: "secret-a" });
    const secrets = new EnvironmentSecretResolver();
    const read = vi.spyOn(secrets, "withSecret");
    const gateway = new MicrosoftGraphGateway(secrets);
    const env = process.env;
    const names: PropertyKey[] = [];
    process.env = new Proxy(env, { get: (target, name) => { names.push(name); return Reflect.get(target, name); },
      has: (target, name) => { names.push(name); return Reflect.has(target, name); } });
    try {
      await expect(gateway.listUsers(context("conn-a"), await resolver.resolve(context("conn-a"))))
        .rejects.toThrow("PRODUCTION_SECRET_STORE_REQUIRED");
    } finally { process.env = env; }
    expect(names).not.toContain("ENTRA_CONNECTION_CONN_A_GRAPH_CLIENT_SECRET");
    expect(read).not.toHaveBeenCalled();
    expect(msal.built).toHaveLength(0);
  });

  it("leaves sign-in configuration unchanged in Production", async () => {
    stub({ ...globals, VERCEL_ENV: "production", NEXT_PUBLIC_APP_URL: "https://app.example.test" });
    const config = await resolver.resolve(context("conn-a"));
    expect(config.directoryTenantId).toBe("tenant-a");
    expect(config.oidcClientId).toBe("auth-client");
    expect(config.oidcClientSecret).toEqual({ key: "ENTRA_AUTH_CLIENT_SECRET" });
    expect(config.redirectUri).toBe("https://app.example.test/auth/callback");
  });

  it("no application code reads a shared Graph tenant, identity or secret", () => {
    const files: string[] = [];
    const walk = (dir: string) => readdirSync(dir).forEach((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path); else if (/\.(ts|tsx)$/.test(name)) files.push(path);
    });
    walk("lib"); walk("app");
    const offenders = files.filter((file) =>
      /["'`](NEXT_PUBLIC_)?GRAPH_(TENANT_ID|CLIENT_ID|CLIENT_SECRET)["'`]/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});
