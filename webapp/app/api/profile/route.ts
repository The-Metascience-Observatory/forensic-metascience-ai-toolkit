import { identity } from "@/lib/auth";
import { isModel, type DraftModel } from "@/lib/draftModel";
import { jsonError } from "@/lib/err";
import { rejectCrossOrigin } from "@/lib/mutation";
import { currentUser, readProfile, saveProfile } from "@/lib/profiles";
import { guard } from "@/lib/routeGuard";
import { loadSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

/** The signed-in user's own preferences (the email footer, the drafting model). Each user reads
 *  and writes only their own: the key comes from the sign-in when hosted. */
export async function GET(req: Request) {
  const refused = await guard(req); if (refused) return refused;
  const reviewer = new URL(req.url).searchParams.get("reviewer") || "";
  const who = currentUser(identity(req), reviewer, loadSettings().reviewers);
  return Response.json({ name: who.name, ...readProfile(who.key) }, { headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  const rejected = rejectCrossOrigin(req); if (rejected) return rejected;
  const refused = await guard(req); if (refused) return refused;
  const body = await req.json().catch(() => ({})) as { reviewer?: string; email_footer?: unknown; draft_model?: unknown };
  const who = currentUser(identity(req), String(body.reviewer || ""), loadSettings().reviewers);
  if (!who.key) return Response.json({ error: "Set your name in the header first" }, { status: 400 });
  const footer = typeof body.email_footer === "string" ? body.email_footer : undefined;
  if (footer === undefined && body.draft_model === undefined) {
    return Response.json({ error: "email_footer or draft_model required" }, { status: 400 });
  }
  if (body.draft_model !== undefined && !isModel(body.draft_model)) {
    return Response.json({ error: "draft_model must be sonnet or opus" }, { status: 400 });
  }
  try {
    return Response.json({ name: who.name, ...saveProfile(who.key, { email_footer: footer, draft_model: body.draft_model as DraftModel | undefined }) });
  } catch (e) { return jsonError(e); }
}
