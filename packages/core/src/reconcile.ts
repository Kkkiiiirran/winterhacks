import { ConflictError, ValidationError } from "./errors";
import { CANCELLED_BY_NEED_LABEL, checkpointLabel, isCarrying, type Checkpoint } from "./checkpoints";
import { formatItemQuantity } from "./items";

export const URGENT_COVER_WINDOW_MS = 3 * 60 * 60 * 1000;
export const ROUTINE_COVER_WINDOW_MS = 6 * 60 * 60 * 1000;

export type NeedColor = "red" | "amber" | "green";

export interface ReconcileClaim {
  claimId: string;
  needId: string;
  claimedAt: string;
  checkpoint: string;
  qty: number;
  qtyDeliver?: number;
  qtyReturn?: number;
  returnConfirmed?: boolean;
  receivedAt?: string;
}

export interface ClaimAdjustment {
  claimId: string;
  checkpoint: Checkpoint;
  checkpointLabel: string;
  qtyDeliver: number;
  qtyReturn: number;
  returnConfirmed: boolean;
  released: number;
  returnAdded: number;
  changed: boolean;
  previousCheckpoint: string;
}

export function deliverQuantity(claim: { qty: number; qtyDeliver?: number }): number {
  return claim.qtyDeliver === undefined ? Number(claim.qty) : Number(claim.qtyDeliver);
}

export function returnQuantity(claim: { qtyReturn?: number }): number {
  return Number(claim.qtyReturn ?? 0);
}

export function hasPendingReturn(claim: { qtyReturn?: number; returnConfirmed?: boolean }): boolean {
  return returnQuantity(claim) > 0 && !claim.returnConfirmed;
}

export function deliveryReceived(claim: { checkpoint: string; receivedAt?: string; qtyDeliver?: number; qty: number }): boolean {
  if (claim.checkpoint === "Received") return true;
  return Boolean(claim.receivedAt) && (claim.checkpoint === "ReturnPending" || claim.checkpoint === "Returned");
}

export function isActiveForReconcile(claim: ReconcileClaim): boolean {
  if (claim.checkpoint === "Reserved" || isCarrying(claim.checkpoint)) return true;
  if (claim.checkpoint === "ReturnPending" && !deliveryReceived(claim) && hasPendingReturn(claim)) return true;
  return false;
}

export function parseRequiredQuantity(value: unknown): number {
  if (typeof value === "string" && value.trim() !== "" && /^-?\d+$/.test(value.trim())) {
    value = Number(value.trim());
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new ValidationError("Required quantity must be a whole number of 0 or more.");
  }
  if (value > 100000) {
    throw new ValidationError("Required quantity is too large.");
  }
  return value;
}

export function assertRequiredCoversReceived(required: number, received: number) {
  if (required < received) {
    throw new ValidationError("Required quantity cannot be lower than the quantity already received.");
  }
}

export function reconcileNeed(
  need: { needId: string; required: number; received: number },
  claims: ReconcileClaim[],
  newRequired: number,
): { adjustments: ClaimAdjustment[]; needReserved: number } {
  assertRequiredCoversReceived(newRequired, need.received);

  const active = claims
    .filter((claim) => claim.needId === need.needId && isActiveForReconcile(claim))
    .sort((a, b) => a.claimedAt.localeCompare(b.claimedAt) || a.claimId.localeCompare(b.claimId));

  let remaining = Math.max(0, newRequired - need.received);
  const adjustments: ClaimAdjustment[] = [];

  for (const claim of active) {
    const currentDeliver = deliverQuantity(claim);
    const previousReturn = returnQuantity(claim);
    const keep = Math.min(currentDeliver, remaining);
    remaining -= keep;
    const excess = currentDeliver - keep;
    const checkpoint = (claim.checkpoint || "Reserved") as Checkpoint;

    if (checkpoint === "Reserved") {
      if (keep === 0) {
        adjustments.push({
          claimId: claim.claimId,
          checkpoint: "Cancelled",
          checkpointLabel: CANCELLED_BY_NEED_LABEL,
          qtyDeliver: 0,
          qtyReturn: 0,
          returnConfirmed: false,
          released: currentDeliver,
          returnAdded: 0,
          changed: true,
          previousCheckpoint: checkpoint,
        });
      } else {
        adjustments.push({
          claimId: claim.claimId,
          checkpoint,
          checkpointLabel: checkpointLabel(checkpoint),
          qtyDeliver: keep,
          qtyReturn: 0,
          returnConfirmed: false,
          released: excess,
          returnAdded: 0,
          changed: excess > 0,
          previousCheckpoint: checkpoint,
        });
      }
      continue;
    }

    const nextReturn = previousReturn + excess;
    const pendingReturn = nextReturn > 0 && (excess > 0 || !claim.returnConfirmed);
    let nextCheckpoint: Checkpoint = checkpoint;
    if (keep === 0 && pendingReturn) {
      nextCheckpoint = "ReturnPending";
    }

    adjustments.push({
      claimId: claim.claimId,
      checkpoint: nextCheckpoint,
      checkpointLabel: checkpointLabel(nextCheckpoint),
      qtyDeliver: keep,
      qtyReturn: nextReturn,
      returnConfirmed: nextReturn > 0 ? (excess > 0 ? false : Boolean(claim.returnConfirmed)) : false,
      released: 0,
      returnAdded: excess,
      changed: excess > 0 || nextCheckpoint !== checkpoint,
      previousCheckpoint: checkpoint,
    });
  }

  const needReserved = adjustments
    .filter((item) => item.checkpoint !== "Cancelled")
    .reduce((sum, item) => sum + item.qtyDeliver, 0);

  return { adjustments, needReserved };
}

export function canCancel(checkpoint: string) {
  if (checkpoint !== "Reserved") {
    throw new ConflictError(`Cannot cancel while this run is ${checkpointLabel(checkpoint).toLowerCase()}.`);
  }
}

export function isPickupExpired(claim: { checkpoint: string; pickupBy: string }, now: Date | string | number): boolean {
  if ((claim.checkpoint || "Reserved") !== "Reserved") return false;
  const deadline = new Date(claim.pickupBy).getTime();
  const current = now instanceof Date ? now.getTime() : typeof now === "number" ? now : new Date(now).getTime();
  return Number.isFinite(deadline) && current >= deadline;
}

export function canConfirmReturn(claim: { qtyReturn?: number; returnConfirmed?: boolean; checkpoint: string }) {
  if (!hasPendingReturn(claim)) {
    if (returnQuantity(claim) > 0 && claim.returnConfirmed) {
      throw new ConflictError("This return has already been confirmed.");
    }
    throw new ConflictError("This run has no items waiting to be returned.");
  }
}

export function checkpointAfterReturn(claim: {
  checkpoint: string;
  receivedAt?: string;
  qtyDeliver?: number;
  qty: number;
}): Checkpoint {
  if (deliveryReceived(claim) || deliverQuantity(claim) === 0 || claim.checkpoint === "ReturnPending") {
    return "Returned";
  }
  return claim.checkpoint as Checkpoint;
}

export function checkpointAfterDelivery(claim: { qtyReturn?: number; returnConfirmed?: boolean }): Checkpoint {
  return hasPendingReturn(claim) ? "ReturnPending" : "Received";
}

export function returnInstruction(
  claim: { itemType: string; itemName?: string; qty: number; qtyDeliver?: number; qtyReturn?: number; returnConfirmed?: boolean; pointName: string; checkpoint?: string; receivedAt?: string },
): string | null {
  if (returnQuantity(claim) <= 0 || claim.returnConfirmed) return null;
  const deliver = deliverQuantity(claim);
  const returning = formatItemQuantity(claim.itemType, returnQuantity(claim), claim.itemName);
  const delivered = Boolean(claim.receivedAt) && claim.checkpoint === "ReturnPending";
  if (deliver <= 0 || delivered) {
    return `Return ${returning} to ${claim.pointName}`;
  }
  return `Deliver ${formatItemQuantity(claim.itemType, deliver, claim.itemName)}, return ${returning} to ${claim.pointName}`;
}

export function coverWindowMs(urgent: boolean): number {
  return urgent ? URGENT_COVER_WINDOW_MS : ROUTINE_COVER_WINDOW_MS;
}

export function needColor(
  need: { outstanding: number; urgent: boolean; uncoveredSince?: string | null },
  now: Date | string | number = Date.now(),
): NeedColor {
  if (need.outstanding <= 0) return "green";
  if (need.urgent) return "red";
  if (!need.uncoveredSince) return "amber";
  const since = new Date(need.uncoveredSince).getTime();
  const current = now instanceof Date ? now.getTime() : typeof now === "number" ? now : new Date(now).getTime();
  if (Number.isFinite(since) && current - since > coverWindowMs(false)) return "red";
  return "amber";
}

export function uncoveredHours(uncoveredSince: string | null | undefined, now: Date | string | number = Date.now()): number {
  if (!uncoveredSince) return 0;
  const since = new Date(uncoveredSince).getTime();
  const current = now instanceof Date ? now.getTime() : typeof now === "number" ? now : new Date(now).getTime();
  if (!Number.isFinite(since)) return 0;
  return Math.max(0, Math.round(((current - since) / (60 * 60 * 1000)) * 10) / 10);
}

export function agedToRed(
  need: { outstanding: number; urgent: boolean; uncoveredSince?: string | null },
  now: Date | string | number = Date.now(),
): boolean {
  return !need.urgent && need.outstanding > 0 && needColor(need, now) === "red";
}

export function nextUncoveredSince(
  previous: string | null | undefined,
  outstanding: number,
  now: string,
): string | undefined {
  if (outstanding <= 0) return undefined;
  return previous || now;
}

const COLOR_ORDER: Record<NeedColor, number> = { red: 0, amber: 1, green: 2 };

export function compareNeedPriority(
  a: { color?: NeedColor; uncoveredSince?: string | null; outstanding: number; needId: string },
  b: { color?: NeedColor; uncoveredSince?: string | null; outstanding: number; needId: string },
): number {
  const colorDiff = COLOR_ORDER[a.color ?? "amber"] - COLOR_ORDER[b.color ?? "amber"];
  if (colorDiff !== 0) return colorDiff;
  const aSince = a.uncoveredSince || "9999";
  const bSince = b.uncoveredSince || "9999";
  if (aSince !== bSince) return aSince.localeCompare(bSince);
  if (a.outstanding !== b.outstanding) return b.outstanding - a.outstanding;
  return a.needId.localeCompare(b.needId);
}

export function colorLabel(color: NeedColor | undefined): string {
  if (color === "red") return "Red";
  if (color === "green") return "Covered";
  return "Amber";
}
