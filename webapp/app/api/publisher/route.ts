import { NextResponse } from "next/server";

import { publisherDir } from "@/lib/publisher";
import { guard } from "@/lib/routeGuard";

export const dynamic = "force-dynamic";

/** Whether an optional findings publisher is present (lib/publisher.ts): the
 *  website buttons show only when it is. Says nothing about where it is. */
export async function GET(req: Request) {
  const refused = await guard(req); if (refused) return refused;
  return NextResponse.json({ enabled: publisherDir() !== null });
}
