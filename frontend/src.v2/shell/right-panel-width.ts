// Right panel width bounds for the app shell.
export const rightPanelMaximumWidth = (mainContentWidth: number) => Math.max(320, mainContentWidth - 352);

// The native default combines the height/content and capped-width candidates;
// the persisted ratio owns subsequent viewport changes.
export const rightPanelDefaultWidth = (mainContentWidth: number, shellHeight: number) =>
  Math.max(320, Math.min(shellHeight * 1.6, mainContentWidth - 500), Math.min(640, mainContentWidth - 352));

export const codeRightPanelDefaultWidth = (mainContentWidth: number, chatShare: number) => {
  const maxWidth = rightPanelMaximumWidth(mainContentWidth);
  const clampedShare = Math.max(0.18, Math.min(0.82, chatShare));
  return Math.max(320, Math.min(maxWidth, 640, Math.round(mainContentWidth * clampedShare)));
};

export const rightPanelWidthRatio = (width: number, mainContentWidth: number) => {
  const range = rightPanelMaximumWidth(mainContentWidth) - 320;
  return range === 0 ? 0 : Math.max(0, Math.min(1, (width - 320) / range));
};

export const rightPanelWidthFromRatio = (ratio: number, mainContentWidth: number) =>
  320 + ratio * (rightPanelMaximumWidth(mainContentWidth) - 320);
