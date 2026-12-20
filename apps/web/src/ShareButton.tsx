import { useId, useState } from "react";
import { Modal } from "./feedback";
import {
  CheckIcon,
  CopyIcon,
  ExternalIcon,
  LinkIcon,
  MailIcon,
  MessageIcon,
  ShareIcon,
  XIcon,
} from "./icons";

export function absoluteUrl(path: string) {
  if (/^https?:\/\//.test(path)) return path;
  return `${window.location.origin}${path.startsWith("/") ? path : `/${path}`}`;
}

async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "0";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.focus();
  area.select();
  area.setSelectionRange(0, text.length);
  const copied = document.execCommand("copy");
  document.body.removeChild(area);
  if (!copied) throw new Error("Copy failed");
}

type PanelMode = "share" | "link";

export function ShareButtons({
  title,
  text,
  path,
  shareLabel = "Share alert",
  showOpenPage = true,
  variant = "default",
}: {
  title: string;
  text: string;
  path: string;
  shareLabel?: string;
  showOpenPage?: boolean;
  variant?: "default" | "stacked";
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<PanelMode>("share");
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState<string | null>(null);
  const [moreMessage, setMoreMessage] = useState<string | null>(null);
  const titleId = useId();
  const url = absoluteUrl(path);
  const content = text.includes(url) ? text : `${text} ${url}`.trim();
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  async function copyValue(value: string) {
    setManual(null);
    try {
      await copyText(value);
      setCopied(true);
    } catch {
      setCopied(false);
      setManual(value);
    }
  }

  function openPanel(next: PanelMode) {
    setMode(next);
    setOpen(true);
    setMoreMessage(null);
    setCopied(false);
    setManual(null);
    void copyValue(next === "link" ? url : content);
  }

  async function shareMore() {
    setMoreMessage(null);
    if (canShare) {
      try {
        await navigator.share({ title, text, url });
        setMoreMessage("Shared.");
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    }
    setMoreMessage("Use Email, Messages, or copy the message to share it from any app.");
  }

  const emailHref = `mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(content)}`;
  const smsHref = `sms:?&body=${encodeURIComponent(content)}`;

  return (
    <div className={`share share-${variant}`}>
      <div className="share-actions">
        <button type="button" className={variant === "stacked" ? "" : "share-primary"} onClick={() => openPanel("share")}>
          <ShareIcon size={17} />
          {shareLabel}
        </button>
        <button type="button" className="secondary" onClick={() => openPanel("link")}>
          <LinkIcon size={17} />
          Copy link
        </button>
        {showOpenPage && (
          <a className="link-button" href={path}>
            <ExternalIcon size={16} />
            Open page
          </a>
        )}
      </div>

      <Modal open={open} onClose={() => setOpen(false)} labelledBy={titleId} className="share-modal">
        <div className="share-modal-head">
          <span className="share-modal-icon" aria-hidden="true">
            <ShareIcon size={20} />
          </span>
          <h2 id={titleId}>Share</h2>
          <button type="button" className="icon-button" aria-label="Close share panel" onClick={() => setOpen(false)}>
            <XIcon size={20} />
          </button>
        </div>
        <div className="share-modal-body">
          <div className="share-copied">
            <span className={copied ? "share-check done" : "share-check"} aria-hidden="true">
              {copied ? <CheckIcon size={24} strokeWidth={2.6} /> : <CopyIcon size={22} />}
            </span>
            <div className="share-copied-text" role="status">
              {copied ? (
                <>
                  <strong>{mode === "link" ? "Link copied" : "Message copied"}</strong>
                  <p>Paste it wherever you’d like to share.</p>
                </>
              ) : manual ? (
                <>
                  <strong>{mode === "link" ? "Copy this link:" : "Sharing is unavailable here. Copy this message and link:"}</strong>
                </>
              ) : (
                <>
                  <strong>Ready to share</strong>
                  <p>Copy the message, or choose a way to send it.</p>
                </>
              )}
            </div>
            {manual && (
              <input
                className="manual-copy"
                readOnly
                value={manual}
                aria-label="Text to copy"
                onFocus={(event) => event.currentTarget.select()}
                ref={(element) => element?.select()}
              />
            )}
            <button
              type="button"
              className="secondary copy-again"
              onClick={() => void copyValue(mode === "link" ? url : content)}
            >
              <LinkIcon size={16} />
              Copy again
            </button>
            <p className="share-preview">{mode === "link" ? url : content}</p>
          </div>
          <nav className="share-options" aria-label="Sharing options">
            <a href={emailHref}>
              <MailIcon size={20} />
              Email
            </a>
            <a href={smsHref}>
              <MessageIcon size={20} />
              Messages
            </a>
            <button type="button" className="share-more" onClick={() => void shareMore()}>
              <LinkIcon size={20} />
              More
            </button>
            <a href={path} className="share-open">
              <ExternalIcon size={20} />
              Open page
            </a>
          </nav>
        </div>
        {moreMessage && (
          <p className="share-more-message" role="status">
            {moreMessage}
          </p>
        )}
      </Modal>
    </div>
  );
}
