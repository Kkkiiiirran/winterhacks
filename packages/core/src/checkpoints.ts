import { ConflictError, ValidationError } from "./errors";

export type Checkpoint =
  | "Reserved"
  | "PickedUp"
  | "InTransit"
  | "Arrived"
  | "Received"
  | "Cancelled"
  | "Expired"
  | "ReturnPending"
  | "Returned";

export const CHECKPOINT_LABELS: Record<Checkpoint, string> = {
  Reserved: "Reserved for pickup",
  PickedUp: "Picked up",
  InTransit: "In transit",
  Arrived: "Arrived at shelter",
  Received: "Received by shelter",
  Cancelled: "Cancelled",
  Expired: "Pickup window expired",
  ReturnPending: "Return to collection point",
  Returned: "Returned to collection point",
};

export const CANCELLED_BY_NEED_LABEL = "Cancelled because the shelter need changed";

export type CheckpointAction = "pickup" | "transit" | "arrive" | "deliver";

export const CHECKPOINT_TRANSITIONS: Record<
  CheckpointAction,
  { from: Checkpoint; to: Checkpoint; verb: string }
> = {
  pickup: { from: "Reserved", to: "PickedUp", verb: "confirm pickup" },
  transit: { from: "PickedUp", to: "InTransit", verb: "start the trip" },
  arrive: { from: "InTransit", to: "Arrived", verb: "mark arrival" },
  deliver: { from: "Arrived", to: "Received", verb: "confirm delivery" },
};

export const MAX_CODE_ATTEMPTS = 5;

export function checkpointLabel(checkpoint: string): string {
  return CHECKPOINT_LABELS[checkpoint as Checkpoint] || checkpoint;
}

export function nextCheckpoint(current: string, action: CheckpointAction): Checkpoint {
  const transition = CHECKPOINT_TRANSITIONS[action];
  if (current !== transition.from) {
    throw new ConflictError(
      `Cannot ${transition.verb} while this run is ${checkpointLabel(current).toLowerCase()}.`,
    );
  }
  return transition.to;
}

export function parseDropCode(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new ValidationError("Drop code must be exactly 6 digits.");
  }
  const code = String(value).trim();
  if (!/^\d{6}$/.test(code)) {
    throw new ValidationError("Drop code must be exactly 6 digits.");
  }
  return code;
}

export function isCodeLocked(failedCodeAttempts: number): boolean {
  return failedCodeAttempts >= MAX_CODE_ATTEMPTS;
}

export function codeMatches(expectedHash: string, providedHash: string): boolean {
  if (!expectedHash || expectedHash.length !== providedHash.length) return false;
  let difference = 0;
  for (let index = 0; index < expectedHash.length; index++) {
    difference |= expectedHash.charCodeAt(index) ^ providedHash.charCodeAt(index);
  }
  return difference === 0;
}

export const PICKED_UP_CHECKPOINTS = ["PickedUp", "InTransit", "Arrived"] as const;

export function isCarrying(checkpoint: string): boolean {
  return (PICKED_UP_CHECKPOINTS as readonly string[]).includes(checkpoint);
}
