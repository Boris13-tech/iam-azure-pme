// ALMA v0: observe, reason, recommend. Never acts.
// Input is the posture the viewer already received (lib/dashboard/posture.ts): ALMA reads no database, holds no
// grant and sees nothing the viewer cannot see. Restricted widgets never appear, not even as a blind spot.
// ALMA is the orchestrator of the six LUXIA products; v0 starts with Identity. Design: docs/architecture/ALMA-V0.md.
import { WIDGETS, attentionCount, type PostureResponse, type SectionId, type Widget, type WidgetId } from "../dashboard/posture-contract";

type AttentionId = { [K in WidgetId]: (typeof WIDGETS)[K] extends { attention: true } ? K : never }[WidgetId];
export type Priority = 1 | 2 | 3;

/** One rule per attention widget; the compiler refuses a new attention widget without its rule. */
export const ALMA_RULES = {
  "auth.compromisedLocalAuthenticators": { priority: 1, action: "Révoquer les authentificateurs compromis et faire réenrôler leurs titulaires." },
  "access.nonActiveSubjectsWithEffectiveAccess": { priority: 1, action: "Retirer les accès des identités qui ne sont plus actives." },
  "access.activeRowsPastValidity": { priority: 1, action: "Clore les attributions dont la date de fin est passée." },
  "identity.unresolvedProviderCollisions": { priority: 1, action: "Résoudre les conflits d’identité entre fournisseurs avant toute nouvelle liaison." },
  "governance.reviewItemsRequiringRemediation": { priority: 1, action: "Examiner les éléments de revue à corriger (accès modifié pendant la revue ou conflit de séparation des tâches) et les résoudre ; aucun retrait n’a été décidé." },
  "auth.lockedLocalIdentities": { priority: 2, action: "Vérifier les identités verrouillées : tentative d’attaque ou utilisateur bloqué." },
  "identity.recoveryRequiredSubjects": { priority: 2, action: "Accompagner les identités en récupération jusqu’à un nouvel authentificateur." },
  "auth.pendingCredentialReenrollments": { priority: 2, action: "Relancer les réenrôlements d’authentificateurs en attente." },
  "governance.overdueReviewCampaigns": { priority: 2, action: "Clore ou prolonger les campagnes de revue en retard." },
  "governance.myPendingReviewDecisions": { priority: 2, action: "Prendre vos décisions de revue en attente." },
  "access.effectiveLegacyRoleAssignments": { priority: 3, action: "Remplacer les rôles hérités par des droits natifs." },
  "identity.activeSubjectsWithoutActiveAccount": { priority: 3, action: "Vérifier les identités actives sans compte : une personne doit en avoir un ; un service, un appareil ou un agent peut légitimement s’en passer." },
  "access.expiringWithin7d": { priority: 3, action: "Renouveler ou laisser expirer les accès qui finissent sous 7 jours." },
  "governance.pendingReviewItems": { priority: 3, action: "Suivre l’avancement des éléments de revue en attente." },
} as const satisfies Record<AttentionId, Readonly<{ priority: Priority; action: string }>>;

export type AlmaRecommendation = Readonly<{ id: AttentionId; priority: Priority; section: SectionId; action: string;
  evidence: Readonly<{ widgetId: AttentionId; count: number; asOf: string }> }>;
export type AlmaBlindSpot = Readonly<{ widgetId: WidgetId; reason: string }>;
export type AlmaReport = Readonly<{ almaVersion: 0; mode: "observe_only"; asOf: string;
  recommendations: readonly AlmaRecommendation[]; blindSpots: readonly AlmaBlindSpot[] }>;

export function recommend(posture: PostureResponse): AlmaReport {
  // Only the contract's own widgets, first entry per widget: an unknown widget id (a newer server during a deploy) or an
  // inherited key such as "toString" is ignored before any lookup. The input itself is the server's typed posture response.
  const widgets = new Map<WidgetId, Widget>();
  for (const w of Object.values(posture.sections).flat())
    if (Object.prototype.hasOwnProperty.call(WIDGETS, w.id) && !widgets.has(w.id)) widgets.set(w.id, w);
  // Built from the widgets with the server's own attentionCount, never from the attention summary.
  const recommendations = [...widgets.values()].flatMap(w => {
    const count = attentionCount(w);
    if (count === null || count <= 0) return [];
    const id = w.id as AttentionId;
    return [{ id, priority: ALMA_RULES[id].priority as Priority, section: WIDGETS[id].section as SectionId,
      action: ALMA_RULES[id].action, evidence: { widgetId: id, count, asOf: posture.asOf } }];
  }).sort((x, y) => x.priority - y.priority || y.evidence.count - x.evidence.count || x.id.localeCompare(y.id));
  // What ALMA could not observe for this viewer: said plainly, never guessed.
  const blindSpots = [...widgets.values()].flatMap(w =>
    w.state === "unavailable" || w.state === "not_implemented" ? [{ widgetId: w.id, reason: w.reason }] : []);
  return { almaVersion: 0, mode: "observe_only", asOf: posture.asOf, recommendations, blindSpots };
}
