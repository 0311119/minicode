"use strict";
module.exports = async context => {
  if (context.electronPlatformName === "darwin") {
    const { Arch } = require("builder-util");
    require("./prepare-appshot-runtime").prepareAppshotRuntime(Arch[context.arch]);
  }
  await require("./release-identity").beforePack(context);
};
