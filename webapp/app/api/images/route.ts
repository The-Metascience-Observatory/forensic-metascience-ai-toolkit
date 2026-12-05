import { jsonError } from "@/lib/err";
import { withReviewer } from "@/lib/auth";
import { rejectCrossOrigin } from "@/lib/mutation";
import { guard } from "@/lib/routeGuard";
import { NextResponse } from "next/server";
import { workbench, workbenchTimed, serverTiming } from "@/lib/workbench";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const params = Object.fromEntries(new URL(req.url).searchParams);
  const scoped = await guard(req, { project: params.project });
  if (scoped) return scoped;
  try {
    // The queue's facet counts and run options are separate requests (see
    // useInfiniteFeed); rows come with facets=none.
    const view = params.view;
    delete params.view;
    if (view === "facets" || view === "runs") {
      const { value: feed, timings } = await workbenchTimed(
        view === "facets" ? "feed_facets" : "image_run_options",
        { component: "image_forensics", ...params, undecided: params.undecided === "true" },
        { signal: req.signal },
      );
      return NextResponse.json(
        { project: params.project, feed },
        { headers: { "Server-Timing": serverTiming(timings) } },
      );
    }
    const { value: feed, timings } = await workbenchTimed(
      "feed",
      { component: "image_forensics", ...params, undecided: params.undecided === "true" },
      { signal: req.signal },
    );
    return NextResponse.json(
      { project: params.project, feed },
      { headers: { "Server-Timing": serverTiming(timings) } },
    );
  } catch (e) {
    return jsonError(e);
  }
}
export async function POST(req: Request) {
  const rejected = rejectCrossOrigin(req);
  if (rejected) return rejected;
  const refused = await guard(req);
  if (refused) return refused;
  try {
    const body = withReviewer(req, await req.json());
    const scoped = await guard(req, { project: body?.project });
    if (scoped) return scoped;
    return NextResponse.json({
      ok: true,
      decision: await workbench("review", { component: "image_forensics", ...body }),
    });
  } catch (e) {
    return jsonError(e);
  }
}
