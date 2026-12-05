import type { Item } from "@/app/images/lib";
import { crossFacts, crossLabels, triageCategoryLabel, triageOpinions } from "@/lib/images/crossContext";
import { PaperReferences } from "./PaperReferences";

const CHIP = { display: "inline-block", padding: "1px 6px", margin: "0 4px 3px 0",
               border: "1px solid var(--line)", borderRadius: 3 } as const;
const HIGHLIGHT = { ...CHIP, borderColor: "var(--accent)", fontWeight: 600 } as const;

/** Above the two articles of a cross-paper finding: both references, what
 *  the scan recorded about the two papers, and each model's opinion.
 *
 *  The opinions are always printed when present and always labelled as
 *  machine opinions: they are context for the reviewer, never a decision,
 *  and nothing here records or changes one. An older cross-paper item has
 *  neither `cross_context` nor `model_triage`; the references still show
 *  and nothing is said about the missing blocks. */
export function CrossContextStrip({ item }: { item: Item }) {
  if (item.kind !== "cross") return null;
  const facts = crossFacts(item.cross_context);
  const labels = crossLabels(item.cross_context);
  const opinions = triageOpinions(item.model_triage);
  return (
    <section aria-label="Cross-paper context" data-cross-context
             style={{ padding: "4px 10px", fontSize: 12, borderBottom: "1px solid var(--line)",
                      overflow: "auto", flex: "0 1 auto", maxHeight: "30%", minHeight: 0 }}>
      <PaperReferences item={item} />
      {(facts.length > 0 || labels.length > 0) && (
        <div role="group" aria-label="What the two papers share" style={{ margin: "0 0 4px" }}>
          {facts.map((f) => (
            <span key={f.key} data-fact={f.key} data-highlight={f.highlight ? "true" : undefined}
                  style={f.highlight ? HIGHLIGHT : CHIP}>{f.text}</span>
          ))}
          {labels.map((l) => (
            <span key={`label:${l}`} data-label className="mono" style={CHIP}>{l}</span>
          ))}
        </div>
      )}
      {opinions.length > 0 && (
        <div role="group" aria-label="Machine opinions" style={{ margin: "0 0 2px" }}>
          <p className="muted" style={{ margin: "0 0 2px" }}>
            <b>Machine opinions</b> — what each model made of this pair. Not decisions: nothing is recorded until a reviewer decides.
          </p>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {opinions.map((o, i) => (
              <li key={`${o.model}:${i}`} data-model-opinion>
                <span className="mono">{o.model}</span>: <b>{triageCategoryLabel(o.category)}</b>
                {" "}({o.confidence ? `${o.confidence} confidence` : "confidence not recorded"})
                {o.reason ? <> — {o.reason}</> : <span className="muted"> — no reason recorded</span>}
                {o.prompt_version && <span className="muted"> · prompt {o.prompt_version}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
