import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const EXPECTED_MESSAGE =
  "Pour ajouter une passkey, reconnectez-vous (votre dernière connexion date de plus de 15 minutes).";

type PasskeyEnrollmentModule = {
  RECENT_AUTHENTICATION_REQUIRED_MESSAGE: string;
  runPasskeyEnrollment: (principalName: string) => Promise<string>;
  PasskeyEnrollmentFeedback: React.ComponentType<{ status: string }>;
  PasskeyEnrollment: React.ComponentType;
};

function loadPasskeyEnrollmentModule(): PasskeyEnrollmentModule {
  const filePath = resolve("app/dashboard/settings/passkey-enrollment.tsx");
  const source = readFileSync(filePath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });

  const mod: { exports: Record<string, unknown> } = { exports: {} };
  const stubIcon = () => null;
  const localRequire = (specifier: string) => {
    if (specifier === "react") return React;
    if (specifier === "lucide-react") return { Fingerprint: stubIcon, CheckCircle2: stubIcon };
    throw new Error(`Unexpected import in passkey-enrollment.tsx: ${specifier}`);
  };

  const wrapper = vm.runInThisContext(`(function(exports, require, module) {\n${outputText}\n})`, {
    filename: filePath,
  });
  wrapper(mod.exports, localRequire, mod);
  return mod.exports as unknown as PasskeyEnrollmentModule;
}

const BEGIN_PAYLOAD = {
  providerConnectionId: "conn-1",
  identityAccountId: "acct-1",
  transactionId: "tx-1",
  challenge: "AQIDBA",
  rp: { id: "iam-azure-pme.vercel.app", name: "LUXIA Identity" },
  user: { id: "sub-1", name: "alice@example.com", displayName: "Alice" },
};

describe("PasskeyEnrollment RECENT_AUTHENTICATION_REQUIRED message", () => {
  const {
    PasskeyEnrollment,
    PasskeyEnrollmentFeedback,
    RECENT_AUTHENTICATION_REQUIRED_MESSAGE,
    runPasskeyEnrollment,
  } = loadPasskeyEnrollmentModule();

  const originalWindow = globalThis.window;
  const originalNavigator = globalThis.navigator;
  const originalFetch = globalThis.fetch;

  let credentialsCreate: ReturnType<typeof vi.fn>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    credentialsCreate = vi.fn().mockResolvedValue({
      rawId: new Uint8Array([1, 2, 3]).buffer,
      response: {
        clientDataJSON: new Uint8Array([4, 5, 6]).buffer,
        getPublicKey: () => new Uint8Array([7, 8, 9]).buffer,
        getAuthenticatorData: () => new Uint8Array([10, 11, 12]).buffer,
      },
    });
    fetchMock = vi.fn();

    vi.stubGlobal("window", {
      isSecureContext: true,
      PublicKeyCredential: function PublicKeyCredential() {},
    });
    vi.stubGlobal("navigator", {
      credentials: { create: credentialsCreate },
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      globalThis.window = originalWindow;
    }
    if (originalNavigator !== undefined) {
      Object.defineProperty(globalThis, "navigator", { value: originalNavigator, configurable: true });
    }
    globalThis.fetch = originalFetch;
  });

  it("shows the re-authentication message instead of the generic error when /begin returns 403 RECENT_AUTHENTICATION_REQUIRED", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "RECENT_AUTHENTICATION_REQUIRED" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const status = await runPasskeyEnrollment("alice@example.com");
    expect(status).toBe("reauth_required");
    expect(credentialsCreate).not.toHaveBeenCalled();

    const html = renderToStaticMarkup(React.createElement(PasskeyEnrollmentFeedback, { status }));
    expect(html).toContain(EXPECTED_MESSAGE);
    expect(html).not.toContain("L’enregistrement a échoué");
    expect(RECENT_AUTHENTICATION_REQUIRED_MESSAGE).toBe(EXPECTED_MESSAGE);
  });

  it("shows the re-authentication message instead of the generic error when /complete returns 403 RECENT_AUTHENTICATION_REQUIRED", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify(BEGIN_PAYLOAD), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "RECENT_AUTHENTICATION_REQUIRED" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const status = await runPasskeyEnrollment("alice@example.com");
    expect(status).toBe("reauth_required");
    expect(credentialsCreate).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const html = renderToStaticMarkup(React.createElement(PasskeyEnrollmentFeedback, { status }));
    expect(html).toContain(EXPECTED_MESSAGE);
    expect(html).not.toContain("L’enregistrement a échoué");
  });

  it("keeps the generic error message for other 403 errors, non-403 statuses, and renders the enrollment component", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "FORBIDDEN" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const forbiddenStatus = await runPasskeyEnrollment("alice@example.com");
    expect(forbiddenStatus).toBe("error:Error:SERVER_BEGIN:FORBIDDEN");
    const forbiddenHtml = renderToStaticMarkup(
      React.createElement(PasskeyEnrollmentFeedback, { status: forbiddenStatus }),
    );
    expect(forbiddenHtml).toContain("L’enregistrement a échoué");
    expect(forbiddenHtml).not.toContain(EXPECTED_MESSAGE);

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "RECENT_AUTHENTICATION_REQUIRED" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const serverErrorStatus = await runPasskeyEnrollment("alice@example.com");
    expect(serverErrorStatus).toBe("error:Error:SERVER_BEGIN:RECENT_AUTHENTICATION_REQUIRED");

    const componentHtml = renderToStaticMarkup(React.createElement(PasskeyEnrollment));
    expect(componentHtml).toContain("Ajouter une clé d’accès");
  });
});
