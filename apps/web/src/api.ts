import type {
  ActivityEntry,
  Claim,
  CollectionPoint,
  ItemType,
  ShelterNeed,
  Suggestion,
  UncoveredNeed,
} from "@blanket-run/core";
import { currentAccessToken } from "./auth";

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, "") || "/api";

export interface Alert {
  alertId: string;
  needId: string;
  reason: "posted" | "red";
  createdAt: string;
  shelterName: string;
  area: string;
  itemType: string;
  itemName: string;
  outstanding: number;
  color: "red" | "amber" | "green";
  urgent: boolean;
  uncoveredHours: number;
  nearestPoint: { pointId: string; name: string; distanceKm: number; available: number } | null;
  gapQty: number;
  publicPath: string;
  publicUrl: string;
  text: string;
  source: "groq" | "template";
}

export interface NeedGap {
  needId: string;
  gapQty: number;
  unitPrice: number;
  amountInr: number;
  appealOpened: boolean;
  appealPath: string;
}

export interface Board {
  points: CollectionPoint[];
  needs: ShelterNeed[];
  suggestions: Suggestion[];
  uncovered: UncoveredNeed[];
  claims: Claim[];
  generatedAt: string;
  gaps?: NeedGap[];
  alerts?: Alert[];
}

export interface PublicNeed {
  needId: string;
  shelterId: string;
  shelterName: string;
  area: string;
  itemType: string;
  itemName: string;
  required: number;
  received: number;
  reserved: number;
  outstanding: number;
  urgent: boolean;
  color: "red" | "amber" | "green";
  uncoveredHours: number;
}

export interface PublicNeedResponse {
  need: PublicNeed;
  alert: Alert;
  otherNeeds: PublicNeed[];
  gapQty: number;
  appealPath: string;
}

export interface Appeal {
  needId: string;
  shelterName: string;
  area: string;
  itemType: string;
  itemName: string;
  gapQty: number;
  unitPrice: number;
  amountInr: number;
  covered: boolean;
  publicPath: string;
  publicUrl: string;
  needPath: string;
  summary: string;
  opened: boolean;
}

export interface UnitPrice {
  itemType: string;
  itemName: string;
  unitPrice: number;
  source: "default" | "edited";
  defaultUnitPrice: number;
}

export interface Brief {
  text: string;
  source: "groq" | "template";
  facts: Record<string, unknown>;
}

export function fetchPublicNeed(needId: string) {
  return request<PublicNeedResponse>(`/public/needs/${encodeURIComponent(needId)}`);
}

export function fetchPublicAppeal(needId: string) {
  return request<{ appeal: Appeal; need: PublicNeed }>(`/public/appeals/${encodeURIComponent(needId)}`);
}

export function openAppeal(needId: string) {
  return request<Appeal>(`/appeals/${encodeURIComponent(needId)}`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function fetchPrices() {
  return request<{ prices: UnitPrice[] }>("/prices");
}

export function updatePrice(itemType: string, unitPrice: number) {
  return request<{ itemType: string; unitPrice: number }>(`/prices/${encodeURIComponent(itemType)}`, {
    method: "PUT",
    body: JSON.stringify({ unitPrice }),
  });
}

export function fetchClaimBrief(claimId: string) {
  return request<Brief>(`/claims/${encodeURIComponent(claimId)}/brief`);
}

export function fetchSuggestionBrief(suggestionId: string) {
  return request<Brief>(`/suggestions/${encodeURIComponent(suggestionId)}/brief`);
}

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await currentAccessToken();
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers || {}),
    },
  });
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }
  if (!response.ok) {
    const message =
      data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error
        : "Request failed.";
    throw new ApiError(response.status, message);
  }
  return data as T;
}

export function fetchBoard() {
  return request<Board>("/board");
}

export function fetchActivity() {
  return request<{ activity: ActivityEntry[] }>("/activity");
}

export function addStock(pointId: string, itemType: ItemType, qty: number) {
  return request(`/points/${encodeURIComponent(pointId)}/stock`, {
    method: "POST",
    body: JSON.stringify({ itemName: itemType, qty }),
  });
}

export interface DropCode {
  claimId: string;
  shelterId: string;
  shelterName: string;
  pointName: string;
  volunteerName: string;
  itemType: string;
  itemName: string;
  qty: number;
  checkpoint: string;
  checkpointLabel: string;
  code: string;
  codeVersion: number;
  failedCodeAttempts: number;
  locked: boolean;
}

export function fetchDropCodes() {
  return request<{ dropCodes: DropCode[] }>("/shelter/drop-codes");
}

export type CheckpointRequest = "pickup" | "transit" | "arrive";

export function advanceClaim(claimId: string, action: CheckpointRequest, actorRole: "coordinator" | "volunteer") {
  return request<{ claim: Claim }>(`/claims/${encodeURIComponent(claimId)}/${action}`, {
    method: "POST",
    body: JSON.stringify({ actorRole }),
  });
}

export function deliverClaim(claimId: string, code: string) {
  return request<{ claim: Claim }>(`/claims/${encodeURIComponent(claimId)}/deliver`, {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}

export function cancelClaim(claimId: string, actorRole: "coordinator" | "volunteer") {
  return request<{ claim: Claim }>(`/claims/${encodeURIComponent(claimId)}/cancel`, {
    method: "POST",
    body: JSON.stringify({ actorRole }),
  });
}

export function confirmReturn(claimId: string) {
  return request<{ claim: Claim }>(`/claims/${encodeURIComponent(claimId)}/return`, {
    method: "POST",
    body: JSON.stringify({ actorRole: "coordinator" }),
  });
}

export function reissueDropCode(claimId: string) {
  return request<{ claimId: string; code: string }>(`/claims/${encodeURIComponent(claimId)}/drop-code`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function createNeed(input: {
  shelterId: string;
  itemType: ItemType;
  required: number;
  urgent: boolean;
}) {
  return request<ShelterNeed>("/needs", {
    method: "POST",
    body: JSON.stringify({ ...input, itemName: input.itemType }),
  });
}

export function claimRun(input: {
  suggestionId: string;
  needId: string;
  pointId: string;
  itemType: ItemType;
  qty: number;
  volunteerName: string;
  idempotencyKey: string;
}) {
  return request<{ claim: Claim; replayed: boolean }>("/claims", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export interface NeedAdjustment {
  claimId: string;
  volunteerName: string;
  checkpoint: string;
  checkpointLabel: string;
  qtyDeliver: number;
  qtyReturn: number;
  released: number;
  instruction: string | null;
}

export function updateNeed(
  needId: string,
  input: { required?: number; urgent?: boolean },
) {
  return request<ShelterNeed & { adjustments?: NeedAdjustment[] }>(`/needs/${encodeURIComponent(needId)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}
