import type { ReactNode } from "react";

import { VIEW_ONLY_HINT } from "@/lib/useMe";

/** Controls that change something (a decision, a note, a draft), switched
 *  off for a view-only account: a disabled fieldset disables every button,
 *  checkbox and text field inside it, and `display: contents` (globals.css)
 *  keeps the layout as it was. Unlocked, it renders nothing of its own. The
 *  server refuses a viewer's writes whatever the page shows
 *  (`lib/routeGuard.ts`); this is so the page does not offer them. */
export function WriteLock({ locked, children }: { locked: boolean; children: ReactNode }) {
  if (!locked) return <>{children}</>;
  return <fieldset disabled className="write-lock" data-write-lock title={VIEW_ONLY_HINT}>{children}</fieldset>;
}
