// Native app operations use the receiving host; browser operations use its bound host invocation.
export function createCuaApi(request, nodeRepl, implementation, enabledSurfaces) {
  const macOS = implementation === 'minicode-macos';
  const computerEnabled = enabledSurfaces.includes('computer'), browserEnabled = enabledSurfaces.includes('browser');
  const computerDocumentation = `MiniCode native ${macOS ? 'macOS' : 'Windows'} computer API (independent implementation).
await cua.getState() lists running visible windows; it does not capture the desktop.
let app = await cua.getApp({window_id: '<id from getState>'}) selects and requests access to that exact app/window.
await app.getState() returns title, window bounds${macOS ? ' in macOS points and the actual Accessibility tree' : ' in physical pixels'}.
await app.screenshot() emits the target window PNG and returns its dimensions.
await app.click({x,y,button:'left',click_count:1}); await app.move({x,y});
await app.type({text:'...'}); await app.keypress({keys:['${macOS ? 'META' : 'CTRL'}','L']});
await app.scroll({x,y,delta:-120}); await app.focus();
Coordinates use physical pixels relative to the screenshot. ${macOS ? 'Take a target screenshot before coordinate input; take another after the window moves or resizes. The native receiver maps that exact image into macOS points. META/CMD is Command. Input requires Accessibility permission and the same original focused AX window.' : 'Input requires Windows to grant foreground to that same target.'}
Selected targets belong to their original turn. Select again after turn completion or reset.
Only running-window computer control is implemented. App launch and audio are unavailable.
${macOS ? 'Window screenshots require Screen Recording permission and use ScreenCaptureKit for the exact selected window. Both app approval and macOS permissions are required.' : 'No Accessibility tree is exposed. PrintWindow can fail or return application-rendered blank/protected content.'} Desktop capture is never substituted. Use nodeRepl.write for extra text.`;
  const browserDocumentation = `MiniCode Embedded Browser API. It operates existing tabs only.
await cua.getState() returns ${computerEnabled ? '{windows,browser}' : '{browser}'} and prints the actual browser state and API documentation.
let browser = await cua.getBrowser({id:'iab'}); let tab = await cua.getTab('<id from targets>', {browser:'iab'});
getBrowser and getTab print this documentation and the actual browser or tab state.
await browser.listTabs() returns {targets:[{id,type,title,url,faviconUrl,active,loading,canGoBack,canGoForward}]}.
await tab.getState() prints the actual get_dom response. await tab.screenshot() emits the actual page image through nodeRepl.emitImage and returns the original response.
await tab.navigate({url:'...'}); await tab.click({selector:'...'}); await tab.type({selector:'...',text:'...',clear:true});
await tab.keypress({key:'Enter'}); await tab.scroll({selector:'...',delta_x:0,delta_y:600});
await tab.getUrl(); await tab.getText({max_chars:20000}); await tab.getHtml({max_chars:20000});
await tab.waitForElement({selector:'...',timeout_ms:5000}); await tab.getConsoleLogs({wait_ms:100}); await tab.getNetworkLogs({wait_ms:100});
await tab.evaluate({expression:'...'}); executes selected-page JavaScript, subject to the original browser policy.
await browser.execute({action:'...',target_id:'<actual id>',...}); await tab.execute({action:'...',...}); pass the original BrowserControl parameters. Only actions from the actual setup.actions list are available. Tab methods retain that exact returned target.id.
For allow_download, pass the exact url before the action; for set_blob_download_origin, pass the current main-frame origin (or null to clear). list_downloads reports the actual conversation results. wait_for_file_chooser/upload_files retain the original chooser id and file_paths. history_search uses query/source/limit within the user's task.
No createBrowserTab, tab close/activate, raw CDP, WebMCP or external-browser API is supplied. Select an existing target; never navigate another tab to simulate creating one.
Navigation accepts public HTTP(S) URLs or existing workspace .html/.htm paths and applies the original network/preview ownership policy. Navigation acceptance, HTTP readiness and rendered-page verification are separate observations.
Each browser action remains bound to the real current MCP execution, window and turn. Respect actual approvals and cleanup receipts. Await every operation; reset, timeout and cancellation await its original cleanup. Browser screenshots never use whole-desktop capture. Use nodeRepl.write for extra text.`;
  const documentation = [computerEnabled ? computerDocumentation : '', browserEnabled ? browserDocumentation : ''].filter(Boolean).join('\n\n');
  const setupBrowser = () => request('setup', {}, 'browser');
  const selectBrowser = async selector => {
    const state = await setupBrowser();
    if (!state.browserEnabled) throw new Error('MiniCode Embedded Browser control is disabled in the actual host settings');
    if (selector && selector.id !== 'iab' && selector.id !== state.browser) throw new Error('Only the actual MiniCode Embedded Browser is available');
    return state;
  };
  const browserExecutor = state => {
    const actions = new Set(state.actions);
    return args => {
      if (!actions.has(args.action)) throw new Error('The actual browser host does not expose action: ' + args.action);
      return request('execute', args, 'browser');
    };
  };
  const selectTab = async (id, options = {browser:'iab'}) => {
    const state = await selectBrowser({id:options.browser});
    const target = state.targets.find(item => item.id === id && item.type === 'page');
    if (!target) throw new Error('The actual browser has no existing page target: ' + id);
    const execute = browserExecutor(state);
    const invoke = (action, args = {}) => execute({...args, action, target_id:target.id});
    const tab = {id:target.id, execute:args => invoke(args.action,args)};
    if (state.actions.includes('get_dom')) tab.getState = async () => {
      const result = await invoke('get_dom'); nodeRepl.write(result); return result;
    };
    if (state.actions.includes('screenshot')) tab.screenshot = async () => {
      const result = await invoke('screenshot');
      if (result.ok) await nodeRepl.emitImage({data:result.data,mimeType:result.mimeType});
      else nodeRepl.write(result);
      return result;
    };
    for (const [name, action] of Object.entries({navigate:'navigate',click:'click',type:'type',keypress:'press_key',scroll:'scroll',
      getUrl:'get_url',getText:'get_text',getHtml:'get_html',waitForElement:'wait_for_element',
      getConsoleLogs:'get_console_logs',getNetworkLogs:'get_network_logs',evaluate:'evaluate'})) {
      if (state.actions.includes(action)) tab[name] = args => invoke(action,args);
    }
    nodeRepl.write({tab:target,documentation:browserDocumentation,actions:state.actions});
    return Object.freeze(tab);
  };
  const api = {
    async getState() {
      const windows = computerEnabled ? await request('list_windows', {}) : undefined;
      if (!browserEnabled) { nodeRepl.write({documentation,windows}); return windows; }
      const browser = await setupBrowser();
      const state = computerEnabled ? {windows,browser} : {browser};
      nodeRepl.write({documentation,...state});
      return state;
    },
    async rewriteDocumentation() { nodeRepl.write(documentation); return documentation; },
  };
  if (computerEnabled) {
    api.getApp = async ({ window_id }) => {
      const selected = await request('select_window', { window_id });
      const invoke = (method, args = {}) => request(method, { ...args, target: selected.target });
      nodeRepl.write({ app: selected.name, window_id: selected.window_id, title: selected.title,
        bounds: selected.bounds, documentation });
      return Object.freeze({
        window_id: selected.window_id, app_id: selected.app_id,
        async getState() { const state = await invoke('get_state'); nodeRepl.write(state); return state; },
        async screenshot() {
          const image = await invoke('screenshot');
          await nodeRepl.emitImage(image);
          return { width: image.width, height: image.height };
        },
        click: args => invoke('click', args), move: args => invoke('move', args),
        type: args => invoke('type_text', args), keypress: args => invoke('keypress', args),
        scroll: args => invoke('scroll', args), focus: () => invoke('focus'),
      });
    };
  }
  if (browserEnabled) {
    api.getBrowser = async selector => {
      const state = await selectBrowser(selector);
      const execute = browserExecutor(state);
      nodeRepl.write({documentation:browserDocumentation,...state});
      return Object.freeze({id:'iab',name:state.browser,execute,
        async listTabs() { const result = await execute({action:'list_targets'}); nodeRepl.write(result); return result; },
        getTab: id => selectTab(id),
      });
    };
    api.getTab = selectTab;
  }
  return Object.freeze(api);
}
