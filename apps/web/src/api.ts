import type {
  ActivityEntry,
  Claim,
  CollectionPoint,
  ItemType,
  ShelterNeed,
  Suggestion,
  UncoveredNeed,
} from "@blanket-run/core";

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, "") || "/api";

export interface Board {
  points: CollectionPoint[];
  needs: ShelterNeed[];
  suggestions: Suggestion[];
  uncovered: UncoveredNeed[];
  claims: Claim[];
  generatedAt: string;
}

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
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
