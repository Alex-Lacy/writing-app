/** Below this width (phones) the story list is a drawer and the panel covers the screen. */
export const PHONE = 860;
const LIST = 260;
/** The story keeps at least this much width before the list gives way to the panel. */
export const STORY_MIN = 480;
/** Under this width the top bar puts running jobs on their own line. */
const BAR_MIN = 760;

export interface RoomInput {
  width: number;
  panelOpen: boolean;
  panelWidth?: number;
  panelWide?: boolean;
  sidebarHidden?: boolean;
}

/** How the window is shared out: `folded` when the list and the panel together would squeeze the
 * story (the list then opens over it as a drawer), `slim` when the story column is narrow. */
export function roomFor({ width, panelOpen, panelWidth, panelWide, sidebarHidden }: RoomInput) {
  if (width <= PHONE) return { folded: false, slim: true };
  const beside = width - (panelOpen ? (panelWide ? width / 2 : (panelWidth ?? 380)) : 0);
  const folded = panelOpen && beside - LIST < STORY_MIN;
  return { folded, slim: beside - (folded || sidebarHidden ? 0 : LIST) < BAR_MIN };
}
