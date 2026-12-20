import { useEffect, useState } from "react";
import { fetchClaimBrief, fetchSuggestionBrief, type Brief } from "./api";

export function RunBrief({
  kind,
  id,
  version,
  facts,
}: {
  kind: "claim" | "suggestion";
  id: string;
  version: string;
  facts: string;
}) {
  const [brief, setBrief] = useState<Brief | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setBrief(null);
    setFailed(false);
    const load = kind === "claim" ? fetchClaimBrief(id) : fetchSuggestionBrief(id);
    load
      .then((result) => {
        if (active) setBrief(result);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [kind, id, version]);

  if (failed) return null;

  return (
    <div className="run-brief" data-brief={id} data-source={brief?.source}>
      <p className="brief-label">Run brief{brief ? ` · ${brief.source === "groq" ? "Groq" : "template"}` : ""}</p>
      {brief ? (
        <p className="brief-text">{brief.text}</p>
      ) : (
        <p className="brief-loading">
          <span className="brief-shimmer" aria-hidden="true" />
          Preparing the run brief…
        </p>
      )}
      <p className="muted brief-facts">{facts}</p>
    </div>
  );
}
