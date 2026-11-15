"use strict";

const path = require("node:path");

function createDockIcon({ app, nativeTheme, nativeImage, getPreferences, platform = process.platform }) {
  const paths = {
    appDefault: path.join(__dirname, "build", "icon.png"),
    minicodeLight: path.join(__dirname, "build", "dock-icon-light.png"),
    minicodeDark: path.join(__dirname, "build", "dock-icon-dark.png"),
  };
  let images;
  const getImages = () => images ??= Object.fromEntries(Object.entries(paths)
    .map(([key, file]) => [key, nativeImage.createFromPath(file)]));
  const sync = () => {
    if (platform !== "darwin") return;
    if (getPreferences().dockIconPreference === "app-default") {
      app.dock.setIcon(app.isPackaged ? null : getImages().appDefault);
      return;
    }
    const icons = getImages();
    app.dock.setIcon(nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ? icons.minicodeDark : icons.minicodeLight);
  };
  return {
    sync,
    initialize() {
      if (platform !== "darwin") return;
      sync();
      nativeTheme.on("updated", sync);
    },
    getPreviews() {
      if (platform !== "darwin") return null;
      return Object.fromEntries(Object.entries(getImages()).map(([key, image]) => [key, image.toDataURL()]));
    },
    dispose() {
      if (platform === "darwin") nativeTheme.off("updated", sync);
    },
  };
}

module.exports = { createDockIcon };
