"use client";

import React, { useState } from "react";
import { Fingerprint, CheckCircle2 } from "lucide-react";

const decode = (value: string) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=")), c => c.charCodeAt(0));
const encode = (value: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const RECENT_AUTHENTICATION_REQUIRED_MESSAGE =
  "Pour ajouter une passkey, reconnectez-vous (votre dernière connexion date de plus de 15 minutes).";

export type PasskeyEnrollmentStatus =
  | "idle"
  | "busy"
  | "done"
  | "unsupported"
  | "cancelled"
  | "reauth_required"
  | `error:${string}`;

export async function runPasskeyEnrollment(principalName: string): Promise<PasskeyEnrollmentStatus> {
  try {
    if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials) {
      throw new Error("WEBAUTHN_UNAVAILABLE");
    }
    const beginResponse = await fetch("/api/auth/local/enrollment/begin", { method: "POST", headers: { "Content-Type": "application/json", "x-luxia-change-id": `self:passkey-enroll-begin:${crypto.randomUUID()}` }, body: JSON.stringify({ principalName }) });
    if (!beginResponse.ok) {
      const failure = await beginResponse.json().catch(() => ({ error: "ENROLLMENT_BEGIN_FAILED" }));
      if (beginResponse.status === 403 && failure?.error === "RECENT_AUTHENTICATION_REQUIRED") {
        return "reauth_required";
      }
      throw new Error(`SERVER_BEGIN:${failure?.error ?? "ENROLLMENT_BEGIN_FAILED"}`);
    }
    const begin = await beginResponse.json();
    const credential = await navigator.credentials.create({ publicKey: {
      challenge: decode(begin.challenge), rp: begin.rp,
      user: { id: new TextEncoder().encode(begin.user.id), name: begin.user.name, displayName: begin.user.displayName },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "required", userVerification: "required" },
      timeout: 120000, attestation: "none",
    } }) as PublicKeyCredential | null;
    if (!credential) throw new Error();
    const attestation = credential.response as AuthenticatorAttestationResponse;
    const publicKey = attestation.getPublicKey?.();
    const authenticatorData = attestation.getAuthenticatorData?.();
    if (!publicKey || !authenticatorData) throw new Error("PUBLIC_KEY_UNAVAILABLE");
    const completed = await fetch("/api/auth/local/enrollment/complete", { method: "POST", headers: { "Content-Type": "application/json", "x-luxia-change-id": `self:passkey-enroll-complete:${crypto.randomUUID()}` }, body: JSON.stringify({
      providerConnectionId: begin.providerConnectionId, identityAccountId: begin.identityAccountId,
      transactionId: begin.transactionId, challenge: begin.challenge,
      credentialId: encode(credential.rawId), clientDataJSON: encode(attestation.clientDataJSON),
      authenticatorData: encode(authenticatorData), publicKey: encode(publicKey),
    }) });
    if (!completed.ok) {
      const failure = await completed.json().catch(() => ({ error: "ENROLLMENT_COMPLETE_FAILED" }));
      if (completed.status === 403 && failure?.error === "RECENT_AUTHENTICATION_REQUIRED") {
        return "reauth_required";
      }
      throw new Error(`SERVER_COMPLETE:${failure?.error ?? "ENROLLMENT_COMPLETE_FAILED"}`);
    }
    return "done";
  } catch (error) {
    if (error instanceof Error && error.message === "WEBAUTHN_UNAVAILABLE") {
      return "unsupported";
    }
    if (error instanceof DOMException && error.name === "NotAllowedError") {
      return "cancelled";
    }
    const code = error instanceof Error ? `${error.name}:${error.message}` : "UNKNOWN";
    return `error:${code}`;
  }
}

export function PasskeyEnrollmentFeedback({ status }: { status: PasskeyEnrollmentStatus }) {
  if (status === "done") {
    return <p className="mt-3 flex items-center gap-2 text-sm font-medium text-green-700"><CheckCircle2 className="h-4 w-4" aria-hidden /> Clé d’accès enregistrée.</p>;
  }
  if (status === "unsupported") {
    return <p className="mt-3 text-sm font-semibold text-amber-800">Ce navigateur ne prend pas en charge les clés d’accès. Utilisez Microsoft Edge ou Google Chrome.</p>;
  }
  if (status === "cancelled") {
    return <p className="mt-3 text-sm font-semibold text-amber-800">La confirmation a été annulée ou a expiré. Vous pouvez réessayer.</p>;
  }
  if (status === "reauth_required") {
    return <p role="alert" className="mt-3 text-sm font-semibold text-amber-800">{RECENT_AUTHENTICATION_REQUIRED_MESSAGE}</p>;
  }
  if (status.startsWith("error:")) {
    return <p className="mt-3 text-sm font-semibold text-red-700">L’enregistrement a échoué. Vos accès n’ont pas été modifiés. Code : <span className="font-mono">{status.slice(6)}</span></p>;
  }
  return null;
}

export function PasskeyEnrollment() {
  const [principalName, setPrincipalName] = useState("");
  const [status, setStatus] = useState<PasskeyEnrollmentStatus>("idle");
  async function enroll() {
    setStatus("busy");
    setStatus(await runPasskeyEnrollment(principalName));
  }
  return <section className="rounded-lg border border-slate-200 bg-white p-5">
    <div className="flex items-start gap-4">
      <div className="rounded-md bg-accent-soft p-2.5 text-accent"><Fingerprint className="h-6 w-6" aria-hidden /></div>
      <div className="flex-1">
        <h2 className="text-base font-semibold text-slate-900">Clé d’accès</h2>
        <p className="mt-1 text-sm text-slate-600">Utilisez Windows Hello, Touch ID ou le déverrouillage de votre appareil pour vous connecter. Vos données biométriques restent sur l’appareil.</p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row">
          <input value={principalName} onChange={e => setPrincipalName(e.target.value)} className="flex-1 rounded-md border border-slate-300 bg-white px-3 py-2.5 text-base" placeholder="Votre identifiant, par exemple prenom.nom@entreprise.com" />
          <button onClick={enroll} disabled={!principalName || status === "busy"} className="rounded-md bg-accent px-4 py-2.5 font-medium text-white hover:bg-accent-strong disabled:opacity-50">{status === "busy" ? "Enregistrement..." : "Ajouter une clé d’accès"}</button>
        </div>
        <PasskeyEnrollmentFeedback status={status} />
      </div>
    </div>
  </section>;
}
