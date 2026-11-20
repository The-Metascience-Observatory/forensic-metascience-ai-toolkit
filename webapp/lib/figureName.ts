/** The name a saved overlay figure gets: the paper's folder, then the
 *  figure's own name ("10.1126--sciadv.adv6642_figure_2_overlay.png").
 *  Pure: the figures pane and the figure route both use it. */
export function figureSaveName(dir: string, name: string): string {
  const folder = (dir.split("/").pop() || "").replace(/[^A-Za-z0-9._-]/g, "_");
  return folder ? `${folder}_${name}` : name;
}
