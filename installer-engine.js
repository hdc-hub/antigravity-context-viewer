'use strict';
/**
 * 极简模块注入与手术刀清洗调度引擎 (installer-engine.js)
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { getStateDir } = require('./asar-engine');

const TAGS = {
  PROXY_START: '// --- Antigravity Proxy NoTun Injection Start ---',
  PROXY_END: '// --- Antigravity Proxy NoTun Injection End ---',
  CHINESE_START: '// --- Antigravity Chinese Localization Injection Start ---',
  CHINESE_END: '// --- Antigravity Chinese Localization Injection End ---',
  METER_UTILS_START: '// --- Antigravity Context Meter utils Injection Start ---',
  METER_UTILS_END: '// --- Antigravity Context Meter utils Injection End ---',
  METER_PRELOAD_START: '// --- Antigravity Context Meter preload Injection Start ---',
  METER_PRELOAD_END: '// --- Antigravity Context Meter preload Injection End ---',
  LS_I18N_START: '// --- Antigravity UI Locale Injection Start ---',
  LS_I18N_END: '// --- Antigravity UI Locale Injection End ---'
};

function acquireFileLock(targetPath, timeoutMs = 15000) {
  const lockDir = path.join(getStateDir(), 'install.lock');
  const start = Date.now();
  while (true) {
    try {
      fs.mkdirSync(lockDir);
      const releaseFn = () => {
        try { fs.rmdirSync(lockDir); } catch {}
      };
      releaseFn.release = releaseFn;
      return releaseFn;
    } catch (e) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`获取文件锁超时 (${lockDir})，可能有并发进程正在执行安装或卸载。`);
      }
      const sleepEnd = Date.now() + 100;
      while (Date.now() < sleepEnd) {}
    }
  }
}

function validateSyntax(code, filename = 'script.js') {
  if (typeof code !== 'string') return false;
  try {
    new vm.Script(code, { filename });
    return true;
  } catch {
    return false;
  }
}

function generateMeterUtilsCode() {
  const storageFallbackLine = '    if (storageManager) globalThis.__agDefaultStorageManager = storageManager; else if (globalThis.__agDefaultStorageManager) storageManager = globalThis.__agDefaultStorageManager;';
  const hookLine = '    require("./meter-main").installContextMeter(win);\n';
  return {
    headerProxyHook: `try { require("./meter-main").ensureProxyEnvironment(process.env); } catch {}`,
    nodeWrapperHook: `\n    try { require("./meter-main").ensureProxyEnvironment(env); } catch {}`,
    storageFallback: `\n${storageFallbackLine}`,
    menuBarOption: `\n        autoHideMenuBar: true,`,
    windowLoadHook: `${TAGS.METER_UTILS_START}\n${hookLine}${TAGS.METER_UTILS_END}\n`,
    focusHook: `\n        try { require("./meter-main").installContextMeter(wins[0]); require("./meter-main").ensureMeterInjected(wins[0], { force: true }); } catch {}`,
    createHook: `\n        try { require("./meter-main").installContextMeter(_mWin); require("./meter-main").ensureMeterInjected(_mWin, { force: true }); } catch {}`
  };
}

function generateMeterPreloadCode() {
  return `\n${TAGS.METER_PRELOAD_START}
// Context Meter v2: narrow read-only conversation scan API
electron_1.contextBridge.exposeInMainWorld("contextMeterAPI", { scan: (id, force) => electron_1.ipcRenderer.invoke("context-meter:scan", id, force === true), getTokenHistory: (force) => electron_1.ipcRenderer.invoke("context-meter:token-history", force === true), syncOverlay: (opts) => electron_1.ipcRenderer.invoke("context-meter:sync-overlay", opts), recordCalls: (calls) => electron_1.ipcRenderer.invoke("context-meter:record-calls", calls), getSettings: (opts) => electron_1.ipcRenderer.invoke("context-meter:get-settings", opts), saveSettings: (payload) => electron_1.ipcRenderer.invoke("context-meter:save-settings", payload), openExternal: (url) => electron_1.ipcRenderer.invoke("context-meter:open-external", url), getModulesStatus: () => electron_1.ipcRenderer.invoke("context-meter:modules-status"), toggleModule: (name, enable, opts) => electron_1.ipcRenderer.invoke("context-meter:toggle-module", name, enable, opts), getBuddyCredits: (force) => electron_1.ipcRenderer.invoke("context-meter:buddy-credits", force === true) });
${TAGS.METER_PRELOAD_END}\n`;
}

function cleanUtilsSource(source) {
  if (!source || typeof source !== 'string') return source;
  let code = source;
  const proxyRegex = new RegExp(`\\n?\\s*${TAGS.PROXY_START}[\\s\\S]*?${TAGS.PROXY_END}\\n?`, 'g');
  code = code.replace(proxyRegex, '\n');
  const meterRegex = new RegExp(`\\n?\\s*${TAGS.METER_UTILS_START}[\\s\\S]*?${TAGS.METER_UTILS_END}\\n?`, 'g');
  code = code.replace(meterRegex, '\n');
  const storageFallbackLine = '    if (storageManager) globalThis.__agDefaultStorageManager = storageManager; else if (globalThis.__agDefaultStorageManager) storageManager = globalThis.__agDefaultStorageManager;';
  code = code
    .replace(/\s*try\s*\{\s*require\("\.\/meter-main"\)\.ensureProxyEnvironment\(process\.env\);\s*\}\s*catch\s*\{\}\r?\n?/g, '')
    .replace(/\s*try\s*\{\s*require\("\.\/meter-main"\)\.ensureProxyEnvironment\(env\);\s*\}\s*catch\s*\{\}\r?\n?/g, '')
    .replace('\n' + storageFallbackLine, '')
    .replace(/\s*require\("\.\/meter-main"\)\.installContextMeter\(win\);?\r?\n?/g, '')
    .replace(/\n\s*try\s*\{\s*require\("\.\/meter-main"\)\.installContextMeter\(wins\[0\]\);[\s\S]*?\}\s*catch\s*\{\}/g, '')
    .replace(/const _mWin = createWindow\(`\$\{constants_1\.WINDOW_ORIGIN\}:\$\{port\}\/`\);\s*\n\s*try\s*\{\s*require\("\.\/meter-main"\)\.installContextMeter\(_mWin\);[\s\S]*?\}\s*catch\s*\{\}/g, 'createWindow(`${constants_1.WINDOW_ORIGIN}:${port}/`);');
  code = code.replace(/\n {8}autoHideMenuBar:\s*true,/, '');
  return code;
}

function cleanLsDefaultsSource(source) {
  if (!source || typeof source !== 'string') return source;
  const re = new RegExp(`\\n?\\s*${TAGS.LS_I18N_START}[\\s\\S]*?${TAGS.LS_I18N_END}\\n?`, 'g');
  return source.replace(re, '\n');
}

function injectLocaleArgsToLsDefaults(source, locale = 'zh-CN') {
  if (!source || typeof source !== 'string') {
    throw new Error('lsDefaults.js 内容为空，无法注入语言参数');
  }
  const clean = cleanLsDefaultsSource(source);
  const marker = '        exports.LS_CLOUD_CODE_ENDPOINT,';
  if (!clean.includes(marker)) {
    throw new Error('无法定位 lsDefaults.js 的 baseLsArgs 结束标记');
  }
  const safeLocale = String(locale || 'zh-CN').replace(/[^A-Za-z0-9_-]/g, '') || 'zh-CN';
  const block = `\n${TAGS.LS_I18N_START}\n        '--dev_mode',\n        '--locale=${safeLocale}',\n${TAGS.LS_I18N_END}`;
  return clean.replace(marker, marker + block);
}

function verifyLsDefaultsStructure(cleanLsDefaults) {
  if (!cleanLsDefaults) return false;
  if (cleanLsDefaults.includes(TAGS.LS_I18N_START)) return false;
  return cleanLsDefaults.includes('function baseLsArgs(opts)') &&
    cleanLsDefaults.includes('exports.LS_CLOUD_CODE_ENDPOINT,') &&
    validateSyntax(cleanLsDefaults, 'dist/lsDefaults.js');
}

function cleanPreloadSource(source) {
  if (!source || typeof source !== 'string') return source;
  let code = source;
  const chineseRegex = new RegExp(`\\n?\\s*${TAGS.CHINESE_START}[\\s\\S]*?${TAGS.CHINESE_END}\\n?`, 'g');
  code = code.replace(chineseRegex, '\n');
  const meterRegex = new RegExp(`\\n?\\s*${TAGS.METER_PRELOAD_START}[\\s\\S]*?${TAGS.METER_PRELOAD_END}\\n?`, 'g');
  code = code.replace(meterRegex, '\n');
  const legacyMeterRegex = /\r?\n?\/\/ Context Meter v2: narrow read-only conversation scan API\r?\nelectron_1\.contextBridge\.exposeInMainWorld\("contextMeterAPI",\s*\{[\s\S]*?\}\);\r?\n?/g;
  code = code.replace(legacyMeterRegex, '\n');
  return code;
}

const WINDOW_LOAD_LINE_REGEX = /^[ \t]*void (?:win\.loadURL\(url\)|loadHubWindowUrl\(win,\s*url[^;\n]*\));/gm;

function injectMeterWindowLoadHook(code, windowLoadHook) {
  if (!code || typeof code !== 'string') {
    throw new Error('utils.js 内容为空，无法注入窗口加载钩子');
  }
  const matches = code.match(WINDOW_LOAD_LINE_REGEX);
  if (!matches || matches.length !== 1) {
    throw new Error('无法定位唯一的窗口 URL 加载语句 (win.loadURL / loadHubWindowUrl)');
  }
  return code.replace(WINDOW_LOAD_LINE_REGEX, line => `${windowLoadHook}${line}`);
}

function verifyCleanStructure(cleanUtils) {
  if (!cleanUtils) return false;
  if (cleanUtils.includes('installContextMeter')) return false;
  if (cleanUtils.includes(TAGS.PROXY_START) || cleanUtils.includes(TAGS.METER_UTILS_START)) return false;
  const loadMatches = cleanUtils.match(WINDOW_LOAD_LINE_REGEX);
  const setupNodeMarker = 'function setupNodeWrapper(env) {';
  const structuralOk = Boolean(loadMatches && loadMatches.length === 1) && cleanUtils.includes(setupNodeMarker);
  return structuralOk && validateSyntax(cleanUtils, 'dist/utils.js');
}

module.exports = {
  TAGS,
  acquireFileLock,
  validateSyntax,
  generateMeterUtilsCode,
  generateMeterPreloadCode,
  cleanUtilsSource,
  cleanPreloadSource,
  cleanLsDefaultsSource,
  injectLocaleArgsToLsDefaults,
  verifyLsDefaultsStructure,
  injectMeterWindowLoadHook,
  verifyCleanStructure
};
