import type { ReviewSignal, SignalBand } from "@/lib/types/images";

/** Border/text colour per band. P3 and P4 are muted, never green: a low band
 *  is a reading-order position, not a clean result. */
const BAND_COLOUR: Record<SignalBand, string> = {
  P1: "var(--sev-impossible)",
  P2: "var(--sev-highly)",
  unscored: "var(--sev-indeterminate)",
  P3: "var(--muted, #6b7280)",
  P4: "var(--muted, #6b7280)",
};

/** "P1 · 0.34", or "unscored". */
export function signalText(s: ReviewSignal): string {
  return s.band === "unscored" || s.p == null ? "unscored" : `${s.band} · ${s.p.toFixed(2)}`;
}

/** The hover text: what the band and P mean, and why this item got them. */
export function signalTitle(s: ReviewSignal): string {
  const lines = [
    s.band === "unscored"
      ? "Unscored: the priority model cannot score this item. It sorts between P2 and P3, never last."
      : `Priority ${s.band}: P(true issue) ${s.p?.toFixed(2) ?? "?"}, calibrated on the labelled training mix.`,
    s.signal ? `Signal ${s.signal}` + (s.concern ? ` · concern ${s.concern}` : "") : s.concern ? `Concern ${s.concern}` : "",
    ...(s.reasons || []),
    "A reading order, not a judgment: no item is hidden or cleared by it.",
  ];
  return lines.filter(Boolean).join("\n");
}

export function SignalChip({ signal }: { signal: ReviewSignal | null | undefined }) {
  if (!signal) return <span className="muted" title="This store has no priority scores yet">—</span>;
  const colour = BAND_COLOUR[signal.band] || BAND_COLOUR.unscored;
  return (
    <span data-signal-band={signal.band} title={signalTitle(signal)}
          style={{ display: "inline-block", fontSize: 11, padding: "0 6px", borderRadius: 8, whiteSpace: "nowrap",
                   border: `1px solid ${colour}`, color: colour, fontWeight: signal.band === "P1" ? 600 : 400 }}>
      {signalText(signal)}
    </span>
  );
}
