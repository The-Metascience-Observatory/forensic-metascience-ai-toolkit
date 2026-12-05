"use client";

import type { Issue } from "@/lib/types/review";

/** One shared sequence as rngdetect's data-reuse exporter files it
 *  (`computed.sequences`): where it sits in each paper and its first values. */
type Seq = {
  earlier_page?: number; later_page?: number; kind?: string; axis?: string; n?: number;
  earlier_values?: (number | null)[]; later_values?: (number | null)[];
};

function fmt(v: unknown): string {
  if (typeof v === "number") return String(Number(v.toPrecision(6)));
  return v == null ? "" : String(v);
}

/** Evidence of a `reuse_track` row: the earlier paper the numbers also appear
 *  in, and the shared sequences side by side (values as extracted: table
 *  cells, or marker positions in PDF points for plotted data, where scale and
 *  offset differ between the copies). */
export function ReuseEvidence({ issue }: { issue: Issue }) {
  const inputs = (issue.inputs ?? {}) as Record<string, unknown>;
  const computed = (issue.computed ?? {}) as Record<string, unknown>;
  const seqs = (Array.isArray(computed.sequences) ? computed.sequences : []) as Seq[];
  const doi = typeof inputs.source_doi === "string" ? inputs.source_doi : "";
  const pmcid = typeof inputs.source_pmcid === "string" ? inputs.source_pmcid : "";
  return (
    <section className="rng-evidence">
      <h4 style={{ margin: "6px 0 4px" }}>Also published in</h4>
      <p style={{ margin: "0 0 6px" }}>
        {fmt(inputs.source_title)}
        {inputs.source_citation ? <span className="muted"> — {fmt(inputs.source_citation)}</span> : null}
        <br />
        {doi && <a href={`https://doi.org/${doi}`} target="_blank" rel="noreferrer">doi:{doi}</a>}
        {pmcid && <> · <a href={`https://pmc.ncbi.nlm.nih.gov/articles/${pmcid.split(".")[0]}/`}
                        target="_blank" rel="noreferrer">{pmcid.split(".")[0]}</a></>}
      </p>
      <p className="muted" style={{ fontSize: 11, margin: "0 0 6px" }}>
        {fmt(inputs.n_shared)} shared sequence(s), longest {fmt(inputs.max_n)} values;
        later paper cites the earlier one: {inputs.cites ? "yes" : "no"}.
      </p>
      {seqs.map((s, i) => {
        const a = s.earlier_values ?? [], b = s.later_values ?? [];
        const rows = Math.max(a.length, b.length);
        return (
          <details key={i} open={i === 0}>
            <summary>
              Earlier p{s.earlier_page} ↔ this paper p{s.later_page}: {s.kind} {s.axis}, n = {s.n}
            </summary>
            <table className="grid rng-values">
              <thead><tr><th>#</th><th>earlier paper</th><th>this paper</th></tr></thead>
              <tbody>
                {Array.from({ length: rows }, (_, j) => (
                  <tr key={j}>
                    <td>{j + 1}</td>
                    <td className="mono">{fmt(a[j])}</td>
                    <td className="mono">{fmt(b[j])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        );
      })}
    </section>
  );
}
