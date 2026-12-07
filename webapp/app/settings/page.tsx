"use client";

import { useEffect, useState } from "react";

import { readReviewer } from "@/app/ReviewerChip";
import {
  BACKENDS, BACKEND_LABEL, DEFAULT_DRAFT_BACKEND, DEFAULT_DRAFT_MODEL, MODELS, MODEL_LABEL, isBackend, isModel,
  type DraftBackend, type DraftModel,
} from "@/lib/draftModel";
import { MAX_FOOTER_CHARS, footerParts } from "@/lib/emailFooter";
import { errorMessage, getJson, postJson } from "@/lib/getJson";
import { useMe } from "@/lib/useMe";

type Profile = { name: string; email_footer: string; draft_model?: DraftModel; draft_backend?: DraftBackend };

/** Each user's own settings: the model that writes their email and PubPeer
 *  drafts, and the footer that email drafts put under their name. */
export default function SettingsPage() {
  const { readOnly } = useMe();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [footer, setFooter] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [modelMsg, setModelMsg] = useState<string | null>(null);
  const [backendMsg, setBackendMsg] = useState<string | null>(null);

  useEffect(() => {
    getJson<Profile>(`/api/profile?reviewer=${encodeURIComponent(readReviewer())}`)
      .then((p) => { setProfile(p); setFooter(p.email_footer); })
      .catch((e) => setErr(errorMessage(e)));
  }, []);

  const save = async () => {
    setBusy(true); setErr(null); setSaved(false);
    try {
      const p = await postJson<Profile>("/api/profile", { reviewer: readReviewer(), email_footer: footer });
      setProfile(p); setFooter(p.email_footer); setSaved(true);
    } catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); }
  };

  // The model is saved as soon as it is picked: a dropdown has no draft state.
  const pickModel = async (m: string) => {
    if (!isModel(m) || !profile) return;
    const before = profile;
    setProfile({ ...profile, draft_model: m }); setModelMsg(null); setErr(null);
    try {
      const p = await postJson<Profile>("/api/profile", { reviewer: readReviewer(), draft_model: m });
      setProfile((cur) => (cur ? { ...cur, draft_model: p.draft_model } : cur));
      setModelMsg(`Saved. New drafts are written by ${MODEL_LABEL[m]}.`);
    } catch (e) { setProfile(before); setErr(errorMessage(e)); }
  };

  // Saved as soon as it is picked, like the model.
  const pickBackend = async (b: string) => {
    if (!isBackend(b) || !profile) return;
    const before = profile;
    setProfile({ ...profile, draft_backend: b }); setBackendMsg(null); setErr(null);
    try {
      const p = await postJson<Profile>("/api/profile", { reviewer: readReviewer(), draft_backend: b });
      setProfile((cur) => (cur ? { ...cur, draft_backend: p.draft_backend } : cur));
      setBackendMsg(`Saved. New drafts use: ${BACKEND_LABEL[b]}.`);
    } catch (e) { setProfile(before); setErr(errorMessage(e)); }
  };

  const preview = footerParts(footer);
  const dirty = profile !== null && footer !== profile.email_footer;
  // These settings are all about drafting, which a view-only account cannot do.
  if (readOnly)
    return (
      <div className="page" style={{ maxWidth: 760 }}>
        <h1 style={{ fontSize: 20, margin: "0 0 6px" }}>Settings</h1>
        <p className="muted">Your account is view-only, so there is nothing to set here.</p>
      </div>
    );
  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <h1 style={{ fontSize: 20, margin: "0 0 6px" }}>Settings</h1>
      {!profile && !err && <p className="muted">Loading…</p>}
      {err && <p role="alert" style={{ color: "var(--sev-impossible)" }}>{err}</p>}
      {profile && (
        <section className="settings-section">
          <h2 style={{ fontSize: 15, margin: "10px 0 4px" }}>Drafting model</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            The Claude model that writes your email and PubPeer drafts (reached as chosen under
            Drafting backend below).
          </p>
          <p style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <select aria-label="Drafting model" value={profile.draft_model || DEFAULT_DRAFT_MODEL}
                    onChange={(e) => void pickModel(e.target.value)}>
              {MODELS.map((m) => <option key={m} value={m}>{MODEL_LABEL[m]}</option>)}
            </select>
            {modelMsg && <span className="muted" role="status">{modelMsg}</span>}
          </p>
          <h2 style={{ fontSize: 15, margin: "14px 0 4px" }}>Drafting backend</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            How the model is reached: the Anthropic API (billed to the API key), the Claude Code CLI
            (the machine&rsquo;s Claude Code login), or the API with the CLI as a fallback. The journal-contact
            lookup uses the same choice.
          </p>
          <p style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <select aria-label="Drafting backend" value={profile.draft_backend || DEFAULT_DRAFT_BACKEND}
                    onChange={(e) => void pickBackend(e.target.value)}>
              {BACKENDS.map((b) => <option key={b} value={b}>{BACKEND_LABEL[b]}</option>)}
            </select>
            {backendMsg && <span className="muted" role="status">{backendMsg}</span>}
          </p>
        </section>
      )}
      {profile && (
        <section className="settings-section">
          <h2 style={{ fontSize: 15, margin: "10px 0 4px" }}>Email footer</h2>
          <p className="muted" style={{ marginTop: 0 }}>
            Added under your name ({profile.name || "not set"}) in the emails you draft. Write{" "}
            <code>[link text](https://…)</code> for a link; it shows as a link when you use
            &ldquo;Copy formatted email&rdquo;.
          </p>
          <textarea value={footer} onChange={(e) => { setFooter(e.target.value); setSaved(false); }}
                    rows={4} maxLength={MAX_FOOTER_CHARS} aria-label="Email footer"
                    placeholder="Your title, [Your organisation](https://example.org)"
                    style={{ width: "100%", font: "13px/1.5 ui-monospace, monospace", padding: 8 }} />
          {preview.plain.length > 0 && (
            <div className="settings-preview" aria-label="Footer preview">
              <div className="muted" style={{ fontSize: 11 }}>Preview, under your signature:</div>
              <div>{profile.name}</div>
              {/* Built by footerParts from escaped text and http(s) links only. */}
              {preview.html.map((h, i) => <div key={i} dangerouslySetInnerHTML={{ __html: h }} />)}
            </div>
          )}
          <p style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <button className="primary" onClick={save} disabled={!dirty || busy}>{busy ? "Saving…" : "Save"}</button>
            {saved && !dirty && <span className="muted" role="status">Saved. New drafts use it.</span>}
          </p>
        </section>
      )}
    </div>
  );
}
