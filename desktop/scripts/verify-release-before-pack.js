"use strict";
module.exports = async context => {
  if (context.electronPlatformName === "darwin") {
    const { Arch } = require("builder-util");
    require("./prepare-appshot-runtime").prepareAppshotRuntime(Arch[context.arch]);
    require("./prepare-dictation-runtime").prepareDictationRuntime(Arch[context.arch]);
    require("./prepare-native-cua-runtime").prepareNativeCuaRuntime(Arch[context.arch]);
  }
  require("./prepare-official-agents").prepareOfficialAgents({ install: false });
  await require("./release-identity").beforePack(context);
};
