import { useEffect, useState, type ReactNode } from "react";
import { colorLabel, formatItemQuantity, formatRupees } from "@blanket-run/core";
import { fetchPublicAppeal, fetchPublicNeed, type PublicNeedResponse, type Appeal, type PublicNeed } from "./api";
import { LoadingBar, Skeleton } from "./feedback";
import { ShareButtons } from "./ShareButton";
import {
  ArrowRightIcon,
  CheckCircleIcon,
  HeartIcon,
  HomeIcon,
  InfoIcon,
  ListIcon,
  LockIcon,
  MapPinIcon,
  RupeeIcon,
  SnowflakeIcon,
} from "./icons";

export function publicRoute(pathname: string): { kind: "need" | "appeal"; needId: string } | null {
  const match = pathname.match(/^\/(needs|appeals)\/([^/]+)\/?$/);
  if (!match) return null;
  let needId = match[2];
  try {
    needId = decodeURIComponent(needId);
  } catch {
    // Keep the raw segment if it is not valid URL encoding.
  }
  return { kind: match[1] === "needs" ? "need" : "appeal", needId };
}

function ColorBadge({ color }: { color: PublicNeed["color"] }) {
  return <span className={`badge color-badge ${color}`}>{colorLabel(color)}</span>;
}

function PublicHeader() {
  return (
    <header className="public-header">
      <a href="/" className="public-logo" aria-label="Donazon home">
        <img src="/donazon-logo.png" alt="Donazon, Kindness, delivered." />
      </a>
      <nav aria-label="Public pages">
        <a href="/">Shared board</a>
        <a href="/#shareable-alerts">Donation appeals</a>
      </nav>
      <a className="secondary link-button" href="/">
        Open the shared board
      </a>
    </header>
  );
}

function PublicIntro({ children }: { children?: ReactNode }) {
  return (
    <div className="public-intro">
      <div>
        <h1>Share shelter needs. Bridge the gap. Spread warmth.</h1>
        <p className="muted">{children ?? "Every share helps us reach more kind hearts."}</p>
      </div>
      <span className="public-heart" aria-hidden="true">
        <HeartIcon size={44} />
      </span>
    </div>
  );
}

function NeedCard({ data }: { data: PublicNeedResponse }) {
  const item = data.need.itemName || data.need.itemType;
  return (
    <section className="panel public-card need-card" data-public-need={data.need.needId}>
      <div className="public-card-head">
        <span className="round-icon purple">
          <HomeIcon size={24} />
        </span>
        <div className="public-card-title">
          <span className="eyebrow-label">Shelter need</span>
          <h2>{data.need.shelterName}</h2>
          <p className="muted small">
            <MapPinIcon size={14} /> {data.need.area}
          </p>
        </div>
        <div className={`public-need-chip color-${data.need.color}`}>
          <SnowflakeIcon size={22} />
          <span>{data.need.urgent ? "Urgent need" : "Current need"}</span>
          <strong>
            {formatItemQuantity(data.need.itemType, data.need.outstanding, data.need.itemName)} needed
          </strong>
          <span className="badges">
            <ColorBadge color={data.need.color} />
            {data.need.urgent && <span className="badge">Urgent</span>}
          </span>
        </div>
      </div>
      <h3 className="public-subhead">Need status</h3>
      <dl className="status-columns">
        <div className="status-col purple">
          <span className="round-icon small">
            <ListIcon size={20} />
          </span>
          <dt>Outstanding</dt>
          <dd data-field="outstanding">{data.need.outstanding}</dd>
          <span className="muted small">{item}</span>
        </div>
        <div className="status-col blue">
          <span className="round-icon small">
            <LockIcon size={20} />
          </span>
          <dt>Reserved</dt>
          <dd>{data.need.reserved}</dd>
          <span className="muted small">{item}</span>
        </div>
        <div className="status-col green">
          <span className="round-icon small">
            <CheckCircleIcon size={20} />
          </span>
          <dt>Received</dt>
          <dd>{data.need.received}</dd>
          <span className="muted small">{item}</span>
        </div>
      </dl>
      {data.need.outstanding > 0 && <p className="muted small">Uncovered for {data.need.uncoveredHours} hours</p>}
      <p data-field="nearest" className="nearest">
        {data.alert.nearestPoint
          ? `Nearest collection point with ${data.need.itemName}: ${data.alert.nearestPoint.name}, ${data.alert.nearestPoint.distanceKm.toFixed(1)} km away, ${data.alert.nearestPoint.available} available.`
          : `No collection point currently has available ${data.need.itemName}.`}
      </p>
      {data.gapQty > 0 && (
        <p>
          Donated stock cannot cover {formatItemQuantity(data.need.itemType, data.gapQty, data.need.itemName)}.{" "}
          <a href={data.appealPath}>See the rupee appeal</a>
        </p>
      )}
      <h3 className="public-subhead">Share this need</h3>
      <blockquote className="share-text pink-note" data-field="shareText" data-source={data.alert.source}>
        <HeartIcon size={18} />
        <span>{data.alert.text}</span>
      </blockquote>
      <ShareButtons
        title={`${data.need.shelterName} needs ${data.need.itemName}`}
        text={data.alert.text}
        path={data.alert.publicPath}
        showOpenPage={false}
        variant="stacked"
      />
    </section>
  );
}

function AppealCard({ appeal, itemName }: { appeal: Appeal; itemName?: string }) {
  const item = itemName || appeal.itemName;
  return (
    <section className="panel public-card appeal-card" data-public-appeal={appeal.needId}>
      <div className="public-card-head">
        <span className="round-icon blue">
          <RupeeIcon size={26} />
        </span>
        <div className="public-card-title">
          <span className="eyebrow-label">Rupee appeal</span>
          <h2 className="capitalize">
            {appeal.itemName} for {appeal.shelterName}
          </h2>
          <p className="muted small">Help us provide warmth and dignity this winter.</p>
        </div>
        <span className={appeal.covered ? "appeal-state covered" : "appeal-state"}>
          {appeal.covered ? "Gap covered" : "Appeal open"}
        </span>
      </div>
      <p className="muted small">
        <MapPinIcon size={14} /> {appeal.area}
      </p>
      {appeal.covered ? (
        <p className="banner ok" data-field="covered">
          The gap is covered.
        </p>
      ) : (
        <>
          <div className="appeal-table" role="table" aria-label="Appeal amount">
            <div className="appeal-table-head" role="row">
              <span role="columnheader">Gap ({item})</span>
              <span role="columnheader">Quantity</span>
              <span role="columnheader">Unit price (₹)</span>
              <span role="columnheader">Total (₹)</span>
            </div>
            <dl className="appeal-table-row" role="row">
              <div role="cell">
                <dt className="sr-only">Gap quantity</dt>
                <dd data-field="gapQty">{appeal.gapQty}</dd>
                <span>outstanding</span>
              </div>
              <div role="cell">
                <dd>{appeal.gapQty}</dd>
                <span>{item}</span>
              </div>
              <div role="cell">
                <dt className="sr-only">Unit price</dt>
                <dd data-field="unitPrice">{formatRupees(appeal.unitPrice)}</dd>
                <span>per item</span>
              </div>
              <div role="cell" className="total">
                <dt className="sr-only">Total</dt>
                <dd data-field="amountInr" className="appeal-total">
                  {formatRupees(appeal.amountInr)}
                </dd>
                <span>rupees</span>
              </div>
            </dl>
          </div>
          <p className="appeal-summary">{appeal.summary}</p>
          <p className="appeal-note">
            <InfoIcon size={18} />
            <span>Your contribution in rupees helps us procure exactly what’s needed.</span>
            <strong>Total appeal: {formatRupees(appeal.amountInr)}</strong>
          </p>
          <p className="muted small">
            You can donate {appeal.itemName}, share this appeal, or contribute outside this app. This page does not take payments.
          </p>
        </>
      )}
      <ShareButtons
        title={`${appeal.shelterName} ${appeal.itemName} appeal`}
        text={appeal.summary}
        path={appeal.publicPath}
        shareLabel="Share appeal"
        showOpenPage={false}
        variant="stacked"
      />
      <p>
        <a href={appeal.needPath} className="text-link">
          See the shelter need <ArrowRightIcon size={15} />
        </a>
      </p>
    </section>
  );
}

export function PublicNeedPage({ needId }: { needId: string }) {
  const [data, setData] = useState<PublicNeedResponse | null>(null);
  const [appeal, setAppeal] = useState<Appeal | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchPublicNeed(needId)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Could not load this need.");
      });
    fetchPublicAppeal(needId)
      .then((result) => {
        if (active) setAppeal(result.appeal);
      })
      .catch(() => {
        // The need page still works when no appeal details are available.
      });
    return () => {
      active = false;
    };
  }, [needId]);

  return (
    <div className="public-page page-enter">
      <LoadingBar active={!data && !error} />
      <PublicHeader />
      <main className="public-main">
        <PublicIntro>A shelter request shared with helpers. Every share helps us reach more kind hearts.</PublicIntro>
        {error && (
          <p className="banner bad" role="alert">
            {error}
          </p>
        )}
        {!data && !error && (
          <div className="public-grid">
            <section className="panel">
              <Skeleton lines={6} />
            </section>
            <section className="panel">
              <Skeleton lines={6} />
            </section>
          </div>
        )}
        {data && (
          <>
            <div className="public-grid">
              <NeedCard data={data} />
              {appeal ? (
                <AppealCard appeal={appeal} itemName={data.need.itemName} />
              ) : (
                <section className="panel public-card">
                  <p className="muted">Appeal details are not available for this need.</p>
                  <a href={data.appealPath}>See the rupee appeal</a>
                </section>
              )}
            </div>

            {data.otherNeeds.length > 0 && (
              <section className="panel other-needs">
                <h3>Other shelter needs</h3>
                <p className="muted">Red needs are listed first.</p>
                <ul className="cards other-needs-grid">
                  {data.otherNeeds.map((need) => (
                    <li key={need.needId} className={`card color-${need.color}`}>
                      <div className="card-title">
                        <a href={`/needs/${encodeURIComponent(need.needId)}`}>
                          <strong>
                            {need.shelterName}: {formatItemQuantity(need.itemType, need.required, need.itemName)}
                          </strong>
                        </a>
                        <ColorBadge color={need.color} />
                      </div>
                      <p className="muted">Outstanding {need.outstanding}</p>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}

export function PublicAppealPage({ needId }: { needId: string }) {
  const [appeal, setAppeal] = useState<Appeal | null>(null);
  const [need, setNeed] = useState<PublicNeedResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchPublicAppeal(needId)
      .then((result) => {
        if (active) setAppeal(result.appeal);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Could not load this appeal.");
      });
    fetchPublicNeed(needId)
      .then((result) => {
        if (active) setNeed(result);
      })
      .catch(() => {
        // The appeal page still works without the need details.
      });
    return () => {
      active = false;
    };
  }, [needId]);

  return (
    <div className="public-page page-enter">
      <LoadingBar active={!appeal && !error} />
      <PublicHeader />
      <main className="public-main">
        <PublicIntro>
          Rupee appeal for a gap that donated stock cannot cover. This page does not take payments.
        </PublicIntro>
        {error && (
          <p className="banner bad" role="alert">
            {error}
          </p>
        )}
        {!appeal && !error && (
          <div className="public-grid">
            <section className="panel">
              <Skeleton lines={6} />
            </section>
            <section className="panel">
              <Skeleton lines={6} />
            </section>
          </div>
        )}
        {appeal && (
          <div className="public-grid">
            {need && <NeedCard data={need} />}
            <AppealCard appeal={appeal} itemName={need?.need.itemName} />
          </div>
        )}
      </main>
    </div>
  );
}
