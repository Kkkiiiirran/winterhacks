import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ActivityEntry, Claim, ItemType, ShelterNeed, Suggestion, UncoveredNeed } from "@blanket-run/core";
import {
  SHELTERS,
  checkpointLabel,
  colorLabel,
  deliverQuantity,
  formatItemQuantity,
  hasPendingReturn,
  inventoryList,
  normalizeItemName,
} from "@blanket-run/core";
import {
  addStock,
  advanceClaim,
  cancelClaim,
  claimRun,
  confirmReturn,
  createNeed,
  deliverClaim,
  fetchActivity,
  fetchBoard,
  fetchDropCodes,
  reissueDropCode,
  updateNeed,
  type Board,
  type DropCode,
} from "./api";

type Role = "board" | "coordinator" | "shelter" | "volunteer";

const roles: Array<{ id: Role; label: string }> = [
  { id: "board", label: "Board" },
  { id: "coordinator", label: "Coordinator" },
  { id: "shelter", label: "Shelter" },
  { id: "volunteer", label: "Volunteer" },
];

function itemLabel(itemType: ItemType, qty: number, itemName?: string) {
  return formatItemQuantity(itemType, qty, itemName);
}

function knownItemNames(board: Board | null): string[] {
  const names = new Map<string, string>();
  for (const point of board?.points ?? []) {
    for (const entry of inventoryList(point.inventory ?? {})) {
      if (!names.has(entry.itemType)) names.set(entry.itemType, entry.itemName);
    }
  }
  for (const need of board?.needs ?? []) {
    const key = normalizeItemName(need.itemType);
    if (!names.has(key)) names.set(key, need.itemName || need.itemType);
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

function ItemNameOptions({ id, names }: { id: string; names: string[] }) {
  return (
    <datalist id={id}>
      {names.map((name) => (
        <option key={name} value={name} />
      ))}
    </datalist>
  );
}

function formatTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

export function App() {
  const [role, setRole] = useState<Role>("board");
  const [board, setBoard] = useState<Board | null>(null);
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [nextBoard, nextActivity] = await Promise.all([fetchBoard(), fetchActivity()]);
      setBoard(nextBoard);
      setActivity(nextActivity.activity);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the board.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function afterWrite(message: string) {
    setNotice(message);
    await load();
  }

  return (
    <div className="page">
      <header className="topbar">
        <div>
          <p className="eyebrow">Donation management · Phase 5</p>
          <h1>Blanket Run</h1>
          <p className="lede">
            Donation management for donated items of any kind, what nearby shelters need, and volunteer deliveries
            confirmed by the shelter. Shelter needs can change while a delivery is on the way, and needs left uncovered
            too long turn red.
          </p>
        </div>
        <nav className="roles" aria-label="Role">
          {roles.map((item) => (
            <button
              key={item.id}
              type="button"
              className={role === item.id ? "role active" : "role"}
              aria-pressed={role === item.id}
              onClick={() => {
                setRole(item.id);
                setNotice(null);
              }}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      {notice && (
        <p className="banner ok" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="banner bad" role="alert">
          {error}
        </p>
      )}

      <main className="layout">
        {role === "coordinator" && board && (
          <CoordinatorDesk board={board} onSaved={afterWrite} onError={setError} loadBoard={load} />
        )}
        {role === "shelter" && board && (
          <ShelterDesk board={board} onSaved={afterWrite} onError={setError} loadBoard={load} />
        )}
        {role === "volunteer" && (
          <VolunteerDesk
            board={board}
            loading={loading}
            onSaved={afterWrite}
            onError={setError}
            onConflict={load}
          />
        )}

        <BoardView board={board} loading={loading} activity={activity} onRefresh={load} />
      </main>
    </div>
  );
}

function BoardView({
  board,
  loading,
  activity,
  onRefresh,
}: {
  board: Board | null;
  loading: boolean;
  activity: ActivityEntry[];
  onRefresh: () => Promise<void>;
}) {
  const points = board?.points ?? [];
  const needs = board?.needs ?? [];
  const hasStock = points.some((point) =>
    inventoryList(point.inventory ?? {}).some(
      (entry) => entry.available + entry.reserved + entry.inTransit > 0,
    ),
  );

  return (
    <section className="board" aria-label="Shared board">
      <div className="section-head">
        <div>
          <h2>Shared board</h2>
          <p className="muted">
            {board ? `Updated ${formatTime(board.generatedAt)}` : "Loading the latest counts"}
          </p>
        </div>
        <button type="button" className="secondary" onClick={() => void onRefresh()}>
          Refresh
        </button>
      </div>

      <div className="columns">
        <section className="panel">
          <h3>Collection points</h3>
          <p className="muted">Where the material is now</p>
          {loading && !board ? (
            <p className="muted">Loading stock…</p>
          ) : points.length === 0 || !hasStock ? (
            <p className="empty">No material logged yet.</p>
          ) : (
            <ul className="cards">
              {points.map((point) => (
                <li key={point.pointId} className="card" data-point={point.pointId}>
                  <div className="card-title">
                    <strong>{point.name}</strong>
                    <span className="checkpoint">{point.checkpointLabel}</span>
                  </div>
                  <p className="muted">{point.area}</p>
                  <ul className="inventory">
                    {inventoryList(point.inventory ?? {}).map((entry) => (
                      <li key={entry.itemType} data-item={entry.itemType}>
                        <strong className="item-name">{entry.itemName}</strong>
                        <dl className="counts three">
                          <div>
                            <dt>Available</dt>
                            <dd data-field="available">{entry.available}</dd>
                          </div>
                          <div>
                            <dt>Reserved</dt>
                            <dd data-field="reserved">{entry.reserved}</dd>
                          </div>
                          <div>
                            <dt>In transit</dt>
                            <dd data-field="inTransit">{entry.inTransit}</dd>
                          </div>
                        </dl>
                      </li>
                    ))}
                  </ul>
                  {inventoryList(point.inventory ?? {}).some((entry) => entry.reserved > 0) && (
                    <p className="reserved-note">
                      <span className="checkpoint reserved">Reserved for pickup</span>
                    </p>
                  )}
                  {inventoryList(point.inventory ?? {}).some((entry) => entry.inTransit > 0) && (
                    <p className="reserved-note">
                      <span className="checkpoint">In transit</span>
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel">
          <h3>Shelter needs</h3>
          <p className="muted">Red needs are listed first. A need turns red when it is urgent or stays uncovered past its cover window.</p>
          {loading && !board ? (
            <p className="muted">Loading needs…</p>
          ) : needs.length === 0 ? (
            <p className="empty">No shelter needs posted yet.</p>
          ) : (
            <ul className="cards">
              {needs.map((need) => (
                <li
                  key={need.needId}
                  className={`card color-${need.color ?? (need.urgent ? "red" : "amber")}`}
                  data-need={need.needId}
                  data-color={need.color}
                >
                  <div className="card-title">
                    <strong>{need.name}</strong>
                    <span className="badges">
                      <span className={`badge color-badge ${need.color ?? "amber"}`}>{colorLabel(need.color)}</span>
                      {need.urgent ? <span className="badge">Urgent</span> : <span className="badge quiet">Routine</span>}
                    </span>
                  </div>
                  <p className="muted">{need.area}</p>
                  {need.outstanding > 0 && need.uncoveredSince && (
                    <p className="muted" data-field="uncovered">
                      Uncovered for {need.uncoveredHours ?? 0} hours, since {formatTime(need.uncoveredSince)}
                    </p>
                  )}
                  <p className="need-line">
                    Needs <strong>{itemLabel(need.itemType, need.required, need.itemName)}</strong>
                  </p>
                  <dl className="counts three">
                    <div>
                      <dt>Outstanding</dt>
                      <dd data-field="outstanding">{need.outstanding}</dd>
                    </div>
                    <div>
                      <dt>Reserved</dt>
                      <dd data-field="reserved">{need.reserved}</dd>
                    </div>
                    <div>
                      <dt>Received</dt>
                      <dd data-field="received">{need.received}</dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="panel suggestions" aria-label="Claimed runs">
        <h3>Claimed runs</h3>
        <p className="muted">Each claimed run shows its current checkpoint, from pickup to receipt by the shelter.</p>
        <ClaimList
          claims={board?.claims ?? []}
          emptyText="No claimed runs yet."
          showVolunteer
        />
      </section>

      <section className="panel suggestions" aria-label="Suggested runs">
        <h3>Suggested runs</h3>
        <p className="muted">Red needs are matched first. Suggestions do not reserve stock.</p>
        <SuggestionList
          suggestions={board?.suggestions ?? []}
          uncovered={board?.uncovered ?? []}
          loading={loading && !board}
        />
      </section>

      <section className="panel activity">
        <h3>Activity</h3>
        {activity.length === 0 ? (
          <p className="empty">No activity yet.</p>
        ) : (
          <ol>
            {activity.map((entry) => (
              <li key={entry.activityId}>
                <span className="muted">{formatTime(entry.at)}</span>
                <span>{entry.detail}</span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </section>
  );
}

function ClaimList({
  claims,
  emptyText,
  showVolunteer,
  actions,
}: {
  claims: Claim[];
  emptyText: string;
  showVolunteer: boolean;
  actions?: (claim: Claim) => ReactNode;
}) {
  if (claims.length === 0) {
    return <p className="empty">{emptyText}</p>;
  }
  return (
    <ul className="cards">
      {claims.map((claim) => (
        <li key={claim.claimId} className="card" data-claim={claim.claimId} data-checkpoint={claim.checkpoint}>
          <div className="card-title">
            <strong>
              {claim.pointName} to {claim.shelterName}
            </strong>
            <span className={claim.checkpoint === "Reserved" ? "checkpoint reserved" : "checkpoint"}>
              {claim.checkpointLabel || checkpointLabel(claim.checkpoint)}
            </span>
          </div>
          {showVolunteer && <p className="muted">Volunteer: {claim.volunteerName}</p>}
          <p className="need-line">
            {claim.checkpoint === "Received" || (claim.checkpoint === "Returned" && claim.receivedAt) || (claim.checkpoint === "ReturnPending" && claim.receivedAt)
              ? "Delivered"
              : claim.checkpoint === "Cancelled" || claim.checkpoint === "Expired"
                ? "Claimed"
                : "Deliver"}{" "}
            <strong>
              {itemLabel(
                claim.itemType,
                claim.checkpoint === "Cancelled" || claim.checkpoint === "Expired" ? claim.qty : deliverQuantity(claim),
                claim.itemName,
              )}
            </strong>
          </p>
          {claim.returnInstruction && (
            <p className="return-instruction" data-field="returnInstruction">
              {claim.returnInstruction}
            </p>
          )}
          {(claim.qtyReturn ?? 0) > 0 && claim.returnConfirmed && (
            <p className="muted">Returned {itemLabel(claim.itemType, claim.qtyReturn ?? 0, claim.itemName)} to {claim.pointName}</p>
          )}
          {claim.checkpoint === "Reserved" && (
            <p className="deadline">
              Pick up by <strong>{formatTime(claim.pickupBy)}</strong>
            </p>
          )}
          {claim.pickedUpAt && <p className="muted">Picked up {formatTime(claim.pickedUpAt)}</p>}
          {claim.inTransitAt && <p className="muted">Trip started {formatTime(claim.inTransitAt)}</p>}
          {claim.arrivedAt && <p className="muted">Arrived {formatTime(claim.arrivedAt)}</p>}
          {claim.receivedAt && <p className="muted">Received {formatTime(claim.receivedAt)}</p>}
          {actions && <div className="claim-action">{actions(claim)}</div>}
        </li>
      ))}
    </ul>
  );
}

const VOLUNTEER_NAME_KEY = "blanket-run-volunteer-name";

function storedVolunteerName() {
  try {
    return window.localStorage.getItem(VOLUNTEER_NAME_KEY) || "Volunteer 1";
  } catch {
    return "Volunteer 1";
  }
}

function newIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `claim-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function VolunteerDesk({
  board,
  loading,
  onSaved,
  onError,
  onConflict,
}: {
  board: Board | null;
  loading: boolean;
  onSaved: (message: string) => Promise<void>;
  onError: (message: string | null) => void;
  onConflict: () => Promise<void>;
}) {
  const [volunteerName, setVolunteerName] = useState(storedVolunteerName);
  const [claiming, setClaiming] = useState<string | null>(null);
  const [codes, setCodes] = useState<Record<string, string>>({});
  const attemptKeys = useRef<Record<string, string>>({});

  function changeName(value: string) {
    setVolunteerName(value);
    try {
      window.localStorage.setItem(VOLUNTEER_NAME_KEY, value);
    } catch {
      // The name still applies for this visit if storage is unavailable.
    }
  }

  const name = volunteerName.trim();
  const myClaims = (board?.claims ?? []).filter((claim) => claim.volunteerName === name);

  async function claim(suggestion: Suggestion) {
    if (!name) {
      onError("Enter your volunteer name before claiming a run.");
      return;
    }
    const attempt = `${suggestion.suggestionId}|${suggestion.qty}|${name}`;
    const idempotencyKey = attemptKeys.current[attempt] || newIdempotencyKey();
    attemptKeys.current[attempt] = idempotencyKey;
    setClaiming(suggestion.suggestionId);
    onError(null);
    try {
      const result = await claimRun({
        suggestionId: suggestion.suggestionId,
        needId: suggestion.needId,
        pointId: suggestion.pointId,
        itemType: suggestion.itemType,
        qty: suggestion.qty,
        volunteerName: name,
        idempotencyKey,
      });
      delete attemptKeys.current[attempt];
      await onSaved(
        `Reserved ${itemLabel(result.claim.itemType, result.claim.qty, result.claim.itemName)} at ${result.claim.pointName} for ${result.claim.shelterName}. Pick up by ${formatTime(result.claim.pickupBy)}.`,
      );
    } catch (err) {
      const status = err && typeof err === "object" && "status" in err ? Number(err.status) : 0;
      if (status === 409 || status === 400 || status === 404) {
        delete attemptKeys.current[attempt];
      }
      const message = err instanceof Error ? err.message : "Could not claim this run.";
      if (status === 409) {
        await onConflict();
      }
      onError(message);
    } finally {
      setClaiming(null);
    }
  }

  async function runAction(action: () => Promise<{ claim: Claim }>, message: (claim: Claim) => string) {
    setClaiming("checkpoint");
    onError(null);
    try {
      const result = await action();
      await onSaved(message(result.claim));
    } catch (err) {
      const messageText = err instanceof Error ? err.message : "Could not update this run.";
      await onConflict();
      onError(messageText);
    } finally {
      setClaiming(null);
    }
  }

  function nextAction(claim: Claim) {
    const quantity = itemLabel(claim.itemType, deliverQuantity(claim), claim.itemName);
    if (claim.checkpoint === "Reserved") {
      return (
        <div className="inline">
          <button
            type="button"
            disabled={claiming !== null}
            onClick={() =>
              void runAction(
                () => advanceClaim(claim.claimId, "pickup", "volunteer"),
                () => `Pickup confirmed for ${quantity} at ${claim.pointName}.`,
              )
            }
          >
            Confirm pickup
          </button>
          <button
            type="button"
            className="secondary"
            disabled={claiming !== null}
            onClick={() =>
              void runAction(
                () => cancelClaim(claim.claimId, "volunteer"),
                () => `Cancelled the claim for ${quantity} at ${claim.pointName}.`,
              )
            }
          >
            Cancel claim
          </button>
        </div>
      );
    }
    if (["Cancelled", "Expired", "ReturnPending", "Returned"].includes(claim.checkpoint)) {
      return <p className="muted">{claim.checkpointLabel || checkpointLabel(claim.checkpoint)}</p>;
    }
    if (claim.checkpoint === "PickedUp") {
      return (
        <button
          type="button"
          disabled={claiming !== null}
          onClick={() =>
            void runAction(
              () => advanceClaim(claim.claimId, "transit", "volunteer"),
              () => `Trip started with ${quantity} to ${claim.shelterName}.`,
            )
          }
        >
          Start trip
        </button>
      );
    }
    if (claim.checkpoint === "InTransit") {
      return (
        <button
          type="button"
          disabled={claiming !== null}
          onClick={() =>
            void runAction(
              () => advanceClaim(claim.claimId, "arrive", "volunteer"),
              () => `Arrived at ${claim.shelterName} with ${quantity}.`,
            )
          }
        >
          Mark arrived
        </button>
      );
    }
    if (claim.checkpoint === "Arrived") {
      const code = codes[claim.claimId] ?? "";
      return (
        <form
          className="inline code-form"
          onSubmit={(event) => {
            event.preventDefault();
            void runAction(
              () => deliverClaim(claim.claimId, code.trim()),
              (result) =>
                `${claim.shelterName} received ${quantity}.${result.checkpoint === "ReturnPending" && result.returnInstruction ? ` ${result.returnInstruction}.` : ""}`,
            );
          }}
        >
          <label>
            Shelter drop code
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              pattern="[0-9]{6}"
              value={code}
              onChange={(event) =>
                setCodes((current) => ({
                  ...current,
                  [claim.claimId]: event.target.value.replace(/\D/g, "").slice(0, 6),
                }))
              }
              aria-label={`Shelter drop code for ${claim.shelterName}`}
            />
          </label>
          <button type="submit" disabled={claiming !== null}>
            Confirm delivery
          </button>
          {claim.codeLocked && <p className="muted">This drop code is locked. Ask the shelter to issue a new code.</p>}
        </form>
      );
    }
    return <p className="muted">Received by shelter</p>;
  }

  return (
    <section className="panel desk" aria-label="Volunteer suggestions">
      <h2>Volunteer</h2>
      <p className="muted">Claim a suggested run to reserve it for pickup.</p>
      <label className="volunteer-name">
        Volunteer name
        <input
          value={volunteerName}
          maxLength={60}
          onChange={(event) => changeName(event.target.value)}
          aria-label="Volunteer name"
        />
      </label>

      <section className="my-run" aria-label="My Run">
        <h3>My Run</h3>
        <ClaimList
          claims={myClaims}
          emptyText="You have no claimed runs yet."
          showVolunteer={false}
          actions={nextAction}
        />
      </section>

      <h3>Suggested runs</h3>
      <SuggestionList
        suggestions={board?.suggestions ?? []}
        uncovered={board?.uncovered ?? []}
        loading={loading && !board}
        claimAction={(suggestion) => (
          <button
            type="button"
            className="claim-button"
            disabled={claiming !== null || !name}
            onClick={() => void claim(suggestion)}
          >
            {claiming === suggestion.suggestionId ? "Claiming…" : "Claim this run"}
          </button>
        )}
      />
    </section>
  );
}

function SuggestionList({
  suggestions,
  uncovered,
  loading,
  claimAction,
}: {
  suggestions: Suggestion[];
  uncovered: UncoveredNeed[];
  loading: boolean;
  claimAction?: (suggestion: Suggestion) => ReactNode;
}) {
  return (
    <div className="suggestion-list">
      {loading ? (
        <p className="muted">Loading suggested runs…</p>
      ) : suggestions.length === 0 ? (
        <p className="empty">No suggested runs right now.</p>
      ) : (
        <ul className="cards">
          {suggestions.map((suggestion) => (
            <li
              key={suggestion.suggestionId}
              className={`card color-${suggestion.color ?? (suggestion.urgent ? "red" : "amber")}`}
              data-suggestion={suggestion.suggestionId}
            >
              <div className="card-title">
                <strong>
                  {suggestion.pointName} to {suggestion.shelterName}
                </strong>
                <span className="badges">
                  {suggestion.color && <span className={`badge color-badge ${suggestion.color}`}>{colorLabel(suggestion.color)}</span>}
                  {suggestion.urgent ? (
                    <span className="badge">Urgent</span>
                  ) : (
                    <span className="badge quiet">Routine</span>
                  )}
                </span>
              </div>
              <p className="need-line">
                Pick up <strong>{itemLabel(suggestion.itemType, suggestion.qty, suggestion.itemName)}</strong>
              </p>
              <dl className="counts">
                <div>
                  <dt>Quantity</dt>
                  <dd>{suggestion.qty}</dd>
                </div>
                <div>
                  <dt>{suggestion.distanceSource === "road" ? "Road distance" : "Straight-line distance"}</dt>
                  <dd>{suggestion.distanceKm.toFixed(1)} km</dd>
                </div>
              </dl>
              <p className="reason">{suggestion.reason}</p>
              {claimAction && <div className="claim-action">{claimAction(suggestion)}</div>}
            </li>
          ))}
        </ul>
      )}

      {uncovered.length > 0 && (
        <div className="uncovered">
          <h4>Uncovered</h4>
          <ul className="cards">
            {uncovered.map((item) => (
              <li key={item.needId} className={item.urgent ? "card urgent" : "card"} data-uncovered={item.needId}>
                <div className="card-title">
                  <strong>
                    {item.shelterName}: {itemLabel(item.itemType, item.unmetQty, item.itemName)} uncovered
                  </strong>
                  {item.urgent && <span className="badge">Urgent</span>}
                </div>
                <p className="reason">{item.reason}</p>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="attribution">
        Distances ©{" "}
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
          OpenStreetMap
        </a>{" "}
        contributors, routing by{" "}
        <a href="https://project-osrm.org/" target="_blank" rel="noreferrer">
          OSRM
        </a>
      </p>
    </div>
  );
}

function CoordinatorDesk({
  board,
  onSaved,
  onError,
  loadBoard,
}: {
  board: Board;
  onSaved: (message: string) => Promise<void>;
  onError: (message: string | null) => void;
  loadBoard: () => Promise<void>;
}) {
  const [pointId, setPointId] = useState(board.points[0]?.pointId ?? "");
  const [itemType, setItemType] = useState("");
  const [qty, setQty] = useState("5");
  const [busy, setBusy] = useState(false);

  const point = board.points.find((item) => item.pointId === pointId);
  const itemNames = knownItemNames(board);
  const waiting = (board.claims ?? []).filter((claim) => claim.checkpoint === "Reserved");
  const returns = (board.claims ?? []).filter((claim) => hasPendingReturn(claim) && claim.checkpoint !== "Reserved");

  async function cancel(claim: Claim) {
    setBusy(true);
    onError(null);
    try {
      await cancelClaim(claim.claimId, "coordinator");
      await onSaved(`Cancelled the claim for ${itemLabel(claim.itemType, deliverQuantity(claim), claim.itemName)} at ${claim.pointName}.`);
    } catch (err) {
      await loadBoard();
      onError(err instanceof Error ? err.message : "Could not cancel this claim.");
    } finally {
      setBusy(false);
    }
  }

  async function acceptReturn(claim: Claim) {
    setBusy(true);
    onError(null);
    try {
      await confirmReturn(claim.claimId);
      await onSaved(
        `Confirmed the return of ${itemLabel(claim.itemType, claim.qtyReturn ?? 0, claim.itemName)} to ${claim.pointName}.`,
      );
    } catch (err) {
      await loadBoard();
      onError(err instanceof Error ? err.message : "Could not confirm the return.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmPickup(claim: Claim) {
    setBusy(true);
    onError(null);
    try {
      await advanceClaim(claim.claimId, "pickup", "coordinator");
      await onSaved(`Pickup confirmed for ${itemLabel(claim.itemType, deliverQuantity(claim), claim.itemName)} at ${claim.pointName}.`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not confirm pickup.";
      await loadBoard();
      onError(message);
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!pointId) {
      onError("Choose a collection point.");
      return;
    }
    setBusy(true);
    onError(null);
    try {
      const amount = Number(qty);
      await addStock(pointId, itemType, amount);
      await onSaved(`Logged ${itemLabel(itemType, amount, itemType.trim())} at ${point?.name ?? pointId}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not add stock.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel desk">
      <h2>Coordinator desk</h2>
      <p className="muted">Log donated items at a collection point.</p>
      <form onSubmit={submit} className="form">
        <label>
          Collection point
          <select value={pointId} onChange={(event) => setPointId(event.target.value)}>
            {board.points.map((item) => (
              <option key={item.pointId} value={item.pointId}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        {point && (
          <p className="current">
            Now at {point.name}:{" "}
            {inventoryList(point.inventory ?? {})
              .map((entry) => itemLabel(entry.itemType, entry.available, entry.itemName))
              .join(", ") || "no items"}{" "}
            available.
            <span className="checkpoint">{point.checkpointLabel}</span>
          </p>
        )}
        <label>
          Item name
          <input
            list="coordinator-items"
            value={itemType}
            maxLength={60}
            placeholder="For example rice, soap bars, or medicines"
            onChange={(event) => setItemType(event.target.value)}
            aria-label="Item name"
            required
          />
          <ItemNameOptions id="coordinator-items" names={itemNames} />
        </label>
        <label>
          Quantity to add
          <input
            inputMode="numeric"
            value={qty}
            onChange={(event) => setQty(event.target.value)}
            aria-label="Quantity to add"
          />
        </label>
        <button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Add stock"}
        </button>
      </form>

      <section aria-label="Reserved claims waiting for pickup">
        <h3>Reserved claims waiting for pickup</h3>
        <ClaimList
          claims={waiting}
          emptyText="No claims are waiting for pickup."
          showVolunteer
          actions={(claim) => (
            <div className="inline">
              <button type="button" disabled={busy} onClick={() => void confirmPickup(claim)}>
                Confirm pickup
              </button>
              <button type="button" className="secondary" disabled={busy} onClick={() => void cancel(claim)}>
                Cancel claim
              </button>
            </div>
          )}
        />
      </section>

      <section aria-label="Returns to collection points">
        <h3>Returns to collection points</h3>
        <ClaimList
          claims={returns}
          emptyText="No returns are waiting to be confirmed."
          showVolunteer
          actions={(claim) => (
            <button type="button" disabled={busy} onClick={() => void acceptReturn(claim)}>
              Confirm return
            </button>
          )}
        />
      </section>

      <section aria-label="Claimed runs and checkpoints">
        <h3>Claimed runs</h3>
        <ClaimList claims={board.claims ?? []} emptyText="No claimed runs yet." showVolunteer />
      </section>
    </section>
  );
}

function ShelterDesk({
  board,
  onSaved,
  onError,
  loadBoard,
}: {
  board: Board;
  onSaved: (message: string) => Promise<void>;
  onError: (message: string | null) => void;
  loadBoard: () => Promise<void>;
}) {
  const [shelterId, setShelterId] = useState<string>(SHELTERS[0].shelterId);
  const [itemType, setItemType] = useState("");
  const [dropCodes, setDropCodes] = useState<DropCode[]>([]);
  const [required, setRequired] = useState("1");
  const [urgent, setUrgent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const shelterNeeds = useMemo(
    () => board.needs.filter((need) => need.shelterId === shelterId),
    [board.needs, shelterId],
  );
  const itemNames = knownItemNames(board);
  const shelterClaims = (board.claims ?? []).filter((claim) => claim.shelterId === shelterId);

  const loadCodes = useCallback(async () => {
    try {
      const result = await fetchDropCodes();
      setDropCodes(result.dropCodes);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not load drop codes.");
    }
  }, [onError]);

  useEffect(() => {
    void loadCodes();
  }, [loadCodes, board]);

  async function issueCode(code: DropCode) {
    setBusy(true);
    onError(null);
    try {
      await reissueDropCode(code.claimId);
      await onSaved(`${code.shelterName} issued a new drop code.`);
      await loadCodes();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not issue a new drop code.";
      await loadBoard();
      await loadCodes();
      onError(message);
    } finally {
      setBusy(false);
    }
  }

  async function postNeed(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    onError(null);
    try {
      const amount = Number(required);
      await createNeed({ shelterId, itemType, required: amount, urgent });
      await onSaved(`Posted a need for ${itemLabel(itemType, amount, itemType.trim())}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not post the need.");
    } finally {
      setBusy(false);
    }
  }

  async function saveRequired(need: ShelterNeed) {
    const raw = drafts[need.needId] ?? String(need.required);
    setBusy(true);
    onError(null);
    try {
      const result = await updateNeed(need.needId, { required: Number(raw) });
      const splits = (result.adjustments ?? [])
        .map((item) =>
          item.instruction
            ? `${item.volunteerName}: ${item.instruction}`
            : `${item.volunteerName}: ${item.checkpointLabel}`,
        )
        .filter(Boolean);
      await onSaved(
        [`Updated ${need.name} ${need.itemName || need.itemType} need to ${result.required}.`, ...splits].join(" "),
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not update the need.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleUrgent(need: ShelterNeed) {
    setBusy(true);
    onError(null);
    try {
      await updateNeed(need.needId, { urgent: !need.urgent });
      await onSaved(
        need.urgent
          ? `Cleared urgent on ${need.name} ${need.itemName || need.itemType} need.`
          : `Marked ${need.name} ${need.itemName || need.itemType} need urgent.`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not change urgency.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel desk">
      <h2>Shelter desk</h2>
      <p className="muted">Post what the shelter needs tonight and mark urgent requests.</p>

      <form onSubmit={postNeed} className="form">
        <label>
          Shelter
          <select value={shelterId} onChange={(event) => setShelterId(event.target.value)}>
            {SHELTERS.map((shelter) => (
              <option key={shelter.shelterId} value={shelter.shelterId}>
                {shelter.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Item name
          <input
            list="shelter-items"
            value={itemType}
            maxLength={60}
            placeholder="For example rice, soap bars, or medicines"
            onChange={(event) => setItemType(event.target.value)}
            aria-label="Item name"
            required
          />
          <ItemNameOptions id="shelter-items" names={itemNames} />
        </label>
        <label>
          Required quantity
          <input
            inputMode="numeric"
            value={required}
            onChange={(event) => setRequired(event.target.value)}
            aria-label="Required quantity"
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={urgent}
            onChange={(event) => setUrgent(event.target.checked)}
          />
          Mark as urgent
        </label>
        <button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Post need"}
        </button>
      </form>

      <h3>Open needs for this shelter</h3>
      {shelterNeeds.length === 0 ? (
        <p className="empty">No shelter needs posted yet.</p>
      ) : (
        <ul className="cards">
          {shelterNeeds.map((need) => (
            <li key={need.needId} className={`card color-${need.color ?? (need.urgent ? "red" : "amber")}`}>
              <div className="card-title">
                <strong>{itemLabel(need.itemType, need.required, need.itemName)}</strong>
                <span className="badges">
                  <span className={`badge color-badge ${need.color ?? "amber"}`}>{colorLabel(need.color)}</span>
                  {need.urgent && <span className="badge">Urgent</span>}
                </span>
              </div>
              <p className="muted">Outstanding {need.outstanding}</p>
              {need.outstanding > 0 && need.uncoveredSince && (
                <p className="muted">Uncovered for {need.uncoveredHours ?? 0} hours</p>
              )}
              <div className="inline">
                <label>
                  Required
                  <input
                    inputMode="numeric"
                    value={drafts[need.needId] ?? String(need.required)}
                    onChange={(event) =>
                      setDrafts((current) => ({ ...current, [need.needId]: event.target.value }))
                    }
                    aria-label={`Required ${need.itemType} for ${need.name}`}
                  />
                </label>
                <button type="button" disabled={busy} onClick={() => void saveRequired(need)}>
                  Update quantity
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void toggleUrgent(need)}
                >
                  {need.urgent ? "Clear urgent" : "Mark urgent"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <section aria-label="Drop codes">
        <h3>Drop codes</h3>
        <p className="muted">
          Give this code to the volunteer when the delivery arrives. The volunteer enters it to confirm receipt.
        </p>
        {dropCodes.filter((code) => code.shelterId === shelterId).length === 0 ? (
          <p className="empty">No drop codes yet. A code is created when pickup is confirmed.</p>
        ) : (
          <ul className="cards">
            {dropCodes
              .filter((code) => code.shelterId === shelterId)
              .map((code) => (
                <li key={code.claimId} className="card" data-drop-code={code.claimId}>
                  <div className="card-title">
                    <strong>
                      {code.pointName} to {code.shelterName}
                    </strong>
                    <span className="checkpoint">{code.checkpointLabel}</span>
                  </div>
                  <p className="muted">
                    Volunteer: {code.volunteerName} · {itemLabel(code.itemType, code.qty, code.itemName)}
                  </p>
                  <p className="drop-code" data-field="dropCode">
                    {code.code}
                  </p>
                  {code.locked ? (
                    <div className="inline">
                      <p className="locked">This drop code is locked after 5 wrong attempts.</p>
                      <button type="button" disabled={busy} onClick={() => void issueCode(code)}>
                        Issue new code
                      </button>
                    </div>
                  ) : (
                    code.failedCodeAttempts > 0 && (
                      <p className="muted">
                        Wrong attempts: {code.failedCodeAttempts} of 5
                      </p>
                    )
                  )}
                </li>
              ))}
          </ul>
        )}
      </section>

      <section aria-label="Incoming claims">
        <h3>Incoming claims</h3>
        <ClaimList claims={shelterClaims} emptyText="No incoming claims yet." showVolunteer />
      </section>
    </section>
  );
}
