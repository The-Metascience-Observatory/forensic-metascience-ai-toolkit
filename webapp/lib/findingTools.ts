import { pyModuleJson } from "@/lib/python";
import { rngCards } from "@/lib/websiteCards";

/** The run kinds `forensic_metascience_ai_toolkit.finding_tools` reads. */
export type FindingComponent = "image_forensics" | "copy_paste" | "rng" | "review";

/** Which code (and model) produced a paper's finding, `{tools, run_id, run_at}`, read from the
 *  paper's newest run of that kind by the toolkit's `finding_tools` (docs/tool_stamp.md).
 *  "Add to website" passes it to the findings publisher, which stores it and shows the tool
 *  versions on the website. Null when the paper has no such run or it cannot be read: the
 *  finding is then added without tools ("not recorded"), never refused for want of them. */
export async function findingTools(paperDir: string, component: FindingComponent): Promise<Record<string, unknown> | null> {
  try {
    const out = await pyModuleJson("forensic_metascience_ai_toolkit.finding_tools", [paperDir, component],
      { timeoutMs: 30_000 }) as Record<string, unknown> | null;
    return out && Array.isArray(out.tools) && out.tools.length ? out : null;
  } catch {
    return null;
  }
}

/** The run kind behind a review project's data finding: an RNG screen's export, else copy-paste. */
export const dataComponent = (project: string): FindingComponent => rngCards(project).length ? "rng" : "copy_paste";
