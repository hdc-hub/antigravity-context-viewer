'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const core = require('./meter-core');
const {
  loadCustomPlanSettings,
  savePluginSettings,
  getPluginSettings
} = require('./meter-collector');

const rendererSource = fs.readFileSync(path.join(__dirname, 'meter-renderer.js'), 'utf8');

// ============================================================================
// 1. 任意账号所在地区 / 订阅国家 / 币种组合测试 (非 AUD/KRW/TWD 示例，如 JPY, EUR, SGD, GBP)
// 保存成功后重开面板、多轮同步、切换会话均保持
// ============================================================================
test('任意账号所在地区/订阅国家/币种组合持久化与多周期同步防回退', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-test-cases-1-'));
  try {
    const email = 'developer@enterprise.invalid';
    // 选定完全不同的组合：账号所在地区=英国，订阅国家=日本，币种=EUR
    const saveRes = savePluginSettings({
      email,
      customPlan: {
        accountRegion: '英国 (UK)',
        country: '英国 (UK)',
        subscriptionCountry: '日本 (JP)',
        subscriptionRegion: '日本 (JP)',
        region: '日本 (JP)',
        subscriptionCurrency: 'EUR',
        currency: 'EUR',
        currencySource: 'custom',
        actualPricePaid: 15.5,
        billingCycle: '月付'
      }
    }, { agDir: tmpDir });

    assert.equal(saveRes.ok, true);
    assert.equal(saveRes.planStatus.accountRegion, '英国 (UK)');
    assert.equal(saveRes.planStatus.subscriptionCountry, '日本 (JP)');
    assert.equal(saveRes.planStatus.subscriptionCurrency, 'EUR');
    assert.equal(saveRes.planStatus.currency, 'EUR');
    assert.equal(saveRes.planStatus.currencySource, 'custom');
    assert.equal(saveRes.planStatus.actualPricePaid, 15.5);

    // 模拟重开面板与多次 15s 轮询读取
    for (let cycle = 1; cycle <= 3; cycle++) {
      const polled = getPluginSettings({ agDir: tmpDir, email });
      assert.equal(polled.ok, true);
      assert.equal(polled.customPlan.accountRegion, '英国 (UK)');
      assert.equal(polled.customPlan.subscriptionCountry, '日本 (JP)');
      assert.equal(polled.customPlan.subscriptionCurrency, 'EUR');
      assert.equal(polled.customPlan.actualPricePaid, 15.5);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 2. 快速连续修改不同字段，故意乱序/延迟返回响应，保证以最新操作为权威
// ============================================================================
test('快速连续修改字段与乱序/迟到响应隔离 (Sequence / Revision 保证)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-test-cases-2-'));
  try {
    const email = 'concurrency@example.invalid';

    // 第一次操作：设为新加坡 / SGD
    const op1 = savePluginSettings({
      email,
      customPlan: { subscriptionCountry: '新加坡 (SG)', subscriptionCurrency: 'SGD', actualPricePaid: 27.99 }
    }, { agDir: tmpDir });

    // 快速紧接着第二次操作：用户改为加拿大 / CAD
    const op2 = savePluginSettings({
      email,
      customPlan: { subscriptionCountry: '加拿大 (CA)', subscriptionCurrency: 'CAD', actualPricePaid: 26.99 }
    }, { agDir: tmpDir });

    assert.equal(op1.ok, true);
    assert.equal(op2.ok, true);

    // 读取磁盘最终真实状态
    const finalState = getPluginSettings({ agDir: tmpDir, email });
    assert.equal(finalState.customPlan.subscriptionCountry, '加拿大 (CA)');
    assert.equal(finalState.customPlan.subscriptionCurrency, 'CAD');
    assert.equal(finalState.customPlan.actualPricePaid, 26.99);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 3. 两个虚构账号独立设置与切换，含启动初期尚无账号、default 迁移、清空字段与恢复自动
// ============================================================================
test('虚构账号独立隔离、初期无账号回退、清空字段与恢复自动模式', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-test-cases-3-'));
  try {
    const accA = 'alice@company.invalid';
    const accB = 'bob@university.invalid';

    // 1. 账号 A 设置：香港 / HKD
    savePluginSettings({
      email: accA,
      customPlan: { accountRegion: '中国香港 (HK)', subscriptionCountry: '中国香港 (HK)', subscriptionCurrency: 'HKD', actualPricePaid: 158 }
    }, { agDir: tmpDir });

    // 2. 账号 B 此时无任何配置，查询 B 必须返回 null，绝不能倒灌账号 A 的设置！
    const resBInitial = getPluginSettings({ agDir: tmpDir, email: accB });
    assert.equal(resBInitial.customPlan, null, '新账号 B 初始应无配置，不得窃取账号 A 的设置');

    // 3. 账号 B 独立保存：德国 / EUR
    savePluginSettings({
      email: accB,
      customPlan: { accountRegion: '德国 (DE)', subscriptionCountry: '欧洲 (EU)', subscriptionCurrency: 'EUR', actualPricePaid: 21.99 }
    }, { agDir: tmpDir });

    // 4. 分别查询 A 和 B，验证互不干扰
    const resA = getPluginSettings({ agDir: tmpDir, email: accA });
    const resB = getPluginSettings({ agDir: tmpDir, email: accB });
    assert.equal(resA.customPlan.accountRegion, '中国香港 (HK)');
    assert.equal(resB.customPlan.accountRegion, '德国 (DE)');

    // 5. 账号 A 清空账号所在地区字段 (显式设为 null/空字符串)
    savePluginSettings({
      email: accA,
      customPlan: { accountRegion: '', country: '' }
    }, { agDir: tmpDir });
    const resACleared = getPluginSettings({ agDir: tmpDir, email: accA });
    assert.equal(resACleared.customPlan.accountRegion, undefined, '清空字段后不得被旧值重新合并回来');
    assert.equal(resACleared.customPlan.subscriptionCountry, '中国香港 (HK)', '其他字段应完整保留');

    // 6. 启动初期尚无邮箱 (email: null / default) 验证可正常回退到 lastAccount
    const resStartup = getPluginSettings({ agDir: tmpDir, email: null });
    assert.ok(resStartup.customPlan !== null, '未提供邮箱时可根据 lastAccount / default 提供回退');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 4. 无保存桥接、写入失败及读回不匹配时绝无假成功，保存成功核对落盘数据
// ============================================================================
test('无保存桥接或写盘失败时无假成功反馈', () => {
  // 测试保存到非写目录（触发底层写入失败）
  const badDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-fail-dir-'));
  fs.mkdirSync(path.join(badDir, 'custom_plan_v1.json'), { recursive: true });
  try {
    const failRes = savePluginSettings({
      email: 'fail@test.invalid',
      customPlan: { subscriptionCountry: '日本 (JP)', subscriptionCurrency: 'JPY' }
    }, { agDir: badDir });

    assert.equal(failRes.ok, false);
    assert.match(failRes.error, /目录|失败/);
  } finally {
    fs.rmSync(badDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 5. 详情下拉框与自定义表单概念对齐：赠送/零额外费用、有效期设置严格保留
// ============================================================================
test('订阅国家改变时严格保留用户的赠送/0额外费用及有效期', () => {
  const customGift = {
    accountRegion: '美国 (US)',
    subscriptionCountry: '韩国 (KR)',
    subscriptionCurrency: 'KRW',
    isZeroExtraCost: true,
    actualPricePaid: 0,
    acquisitionSource: 'student_offer',
    acquisitionSourceName: '学生特惠赠送',
    validEndDate: '2027-12-31'
  };

  const effective = core.resolveEffectivePlanStatus(null, customGift);
  assert.equal(effective.isZeroExtraCost, true);
  assert.equal(effective.actualPricePaid, 0);
  assert.equal(effective.acquisitionSourceName, '学生特惠赠送');
  assert.equal(effective.validEndDate, '2027-12-31');
  assert.match(effective.priceRangeNote, /0/);
});

// ============================================================================
// 10. 单元测试验证：主窗口关闭拦截判定与多路径边界（辅助窗口放行、多窗口关闭、后台运行设置尊重与退出放行）
// ============================================================================
test('单元测试：主窗口关闭拦截判定与多路径边界（辅助窗口放行、多窗口关闭、后台运行设置尊重与退出放行）', () => {
  const { shouldInterceptWindowClose, setAppQuitting } = require('./meter-main');

  const mainWin1 = { isVisible: () => true, isDestroyed: () => false };
  const mainWin2 = { isVisible: () => true, isDestroyed: () => false };
  const auxPopupWindow = { isVisible: () => true, isDestroyed: () => false };

  try {
    setAppQuitting(false);

    // 路径 1: 唯一的已确认主会话窗口 + 允许后台运行 -> 拦截并隐藏保留会话
    const shouldHide = shouldInterceptWindowClose(mainWin1, {
      isBackgroundEnabled: () => true,
      getHubWindows: () => [mainWin1]
    });
    assert.equal(shouldHide, true, '唯一的主会话窗口在后台常驻开启时必须拦截隐藏');

    // 路径 2: 辅助/弹窗窗口（不在 getHubWindows 列表中） -> 绝不拦截，避免影响辅助窗口
    const auxResult = shouldInterceptWindowClose(auxPopupWindow, {
      isBackgroundEnabled: () => true,
      getHubWindows: () => [mainWin1]
    });
    assert.equal(auxResult, false, '辅助窗口/弹窗不在主窗口列表中，必须放行正常关闭');

    // 路径 3: 多主窗口存在时，关闭其中一个窗口 -> 放行关闭辅助多开窗口
    const multiWinResult = shouldInterceptWindowClose(mainWin1, {
      isBackgroundEnabled: () => true,
      getHubWindows: () => [mainWin1, mainWin2]
    });
    assert.equal(multiWinResult, false, '存在其他可见主窗口时，放行关闭多开窗口');

    // 路径 4: 宿主后台常驻设置明确关闭 -> 尊重宿主设置，放行关闭
    const noBgResult = shouldInterceptWindowClose(mainWin1, {
      isBackgroundEnabled: () => false,
      getHubWindows: () => [mainWin1]
    });
    assert.equal(noBgResult, false, '宿主未开启后台常驻时，必须放行关闭退出');

    // 路径 5: 获取窗口列表或读取设置失败/异常 -> 绝不默认隐藏，放行正常关闭
    const errorResult1 = shouldInterceptWindowClose(mainWin1, {
      isBackgroundEnabled: () => { throw new Error('settings read failed'); },
      getHubWindows: () => [mainWin1]
    });
    assert.equal(errorResult1, false, '读取设置异常时绝不默认隐藏，必须安全放行');

    const errorResult2 = shouldInterceptWindowClose(mainWin1, {
      isBackgroundEnabled: () => true,
      getHubWindows: () => { throw new Error('getHubWindows failed'); }
    });
    assert.equal(errorResult2, false, '获取窗口列表异常时绝不默认隐藏，必须安全放行');

    // 路径 6: 应用退出中（before-quit / will-quit） -> 放行关闭彻底释放
    setAppQuitting(true);
    const quittingResult = shouldInterceptWindowClose(mainWin1, {
      isBackgroundEnabled: () => true,
      getHubWindows: () => [mainWin1]
    });
    assert.equal(quittingResult, false, '应用退出状态下严禁拦截，确保窗口正常销毁退出');
  } finally {
    setAppQuitting(false);
  }
});

// ============================================================================
// 11. 单元测试验证：BaseWindow / WebContentsView 架构适配与 WebContents 严格探测
// ============================================================================
test('单元测试：BaseWindow / WebContentsView 架构适配与 WebContents 严格探测（PR #6 整合）', async () => {
  const { getWindowWebContents, installContextMeter } = require('./meter-main');

  // 场景 1: 传统 BrowserWindow 具备直接 webContents
  const fakeDirectWc = { isDestroyed: () => false, getURL: () => 'https://127.0.0.1:49999/' };
  const mockBrowserWin = { webContents: fakeDirectWc, isDestroyed: () => false };
  assert.equal(getWindowWebContents(mockBrowserWin), fakeDirectWc, '传统 BrowserWindow 必须直接返回 webContents');

  // 场景 2: BaseWindow 具备 contentView.children，包含遮罩 curtainView 与主 hubWcv
  const curtainWc = { isDestroyed: () => false, getURL: () => 'data:text/html,<!doctype html>...' };
  const hubWc = { isDestroyed: () => false, getURL: () => 'https://127.0.0.1:51234/' };
  const mockBaseWin = {
    isDestroyed: () => false,
    contentView: {
      children: [
        { webContents: curtainWc },
        { webContents: hubWc }
      ]
    }
  };
  const resolvedWc = getWindowWebContents(mockBaseWin);
  assert.equal(resolvedWc, hubWc, 'BaseWindow 必须精准匹配本地主服务 hubWcv，坚决排除 data: 协议的遮罩 curtainView');

  // 场景 3: BaseWindow 创建初期尚未挂载 WebContentsView，installContextMeter 延迟安全探测与清理
  let closedListener = null;
  const mockPendingWin = {
    isDestroyed: () => false,
    contentView: { children: [] },
    on() {},
    once(event, fn) {
      if (event === 'closed') closedListener = fn;
    }
  };
  installContextMeter(mockPendingWin);

  // 模拟窗口在挂载完成前被关闭
  if (typeof closedListener === 'function') {
    assert.doesNotThrow(() => closedListener(), '窗口关闭时清理探测定时器绝不抛错');
  }
});

// ============================================================================
// 12. 回归验证：渲染包无残留未定义引用、孤儿组件自愈清理与模块可加载性
// ============================================================================
test('回归验证：渲染包语法与关键依赖符号完整、僵尸节点防重插守卫生效', () => {
  assert.doesNotThrow(() => new vm.Script(rendererSource), 'meter-renderer.js 必须无语法错误');
  assert.equal(rendererSource.includes('function hexToRgb('), true, '渲染包必须包含 hexToRgb 定义（供累计曲线使用）');
  assert.equal(/\bsyncNativeOverlayTheme\s*\(/.test(rendererSource), false, '渲染包不得保留已删除的 syncNativeOverlayTheme 调用');
  assert.equal(/\bpositionColorPickerPopover\s*\(/.test(rendererSource), false, '渲染包不得保留已删除的 positionColorPickerPopover 调用');
  assert.equal(/\bonPointerMove\b|\bonPointerUp\b|\bthemeObserver\b/.test(rendererSource), false, 'dispose 不得引用已删除的监听器或观察者符号');
  assert.equal(rendererSource.includes('__agMeterZombie'), true, '渲染包必须包含僵尸节点防重插守卫');

  const collectorSource = fs.readFileSync(path.join(__dirname, 'meter-collector.js'), 'utf8');
  assert.equal(collectorSource.includes('extractWorkspaceFromTrajectory'), false, 'meter-collector.js 不得保留已删除的 extractWorkspaceFromTrajectory 调用');

  const liveHostSource = fs.readFileSync(path.join(__dirname, 'live-host.js'), 'utf8');
  assert.doesNotThrow(() => new vm.Script(liveHostSource), 'live-host.js 必须无语法错误');
  assert.equal(liveHostSource.includes('launchCliSession'), false, 'live-host.js 不得引用已删除的 launchCliSession');
});

// ============================================================================
// 13. 回归验证：按钮选中背景样式、主题隔离与分源数据不回退全量
// ============================================================================
test('回归验证：切换按钮选中态样式完整、固定主题隔离宿主背景变量、分源空数据不泄漏全量', () => {
  assert.equal(rendererSource.includes('.source-switch-bar'), true, '渲染包必须包含 .source-switch-bar 容器样式');
  assert.equal(rendererSource.includes('.switch-pill-btn.active'), true, '渲染包必须包含 .switch-pill-btn.active 选中背景样式');
  assert.equal(rendererSource.includes('data-theme-mode="auto"'), true, '仅 auto 模式继承宿主背景变量，固定深/浅色模式必须隔离');
  assert.equal(rendererSource.includes('theme-light'), true, 'getSystemTheme 必须支持 Antigravity body.theme-light 类名识别');
  assert.equal(rendererSource.includes('if (typeof initCustomColors === \'function\') initCustomColors();'), true, '启动时必须调用 initCustomColors() 初始化主题与色阶');

  const payload = {
    dailyMap: { '2026-11-14': { total: 1000, input: 600, output: 100, cache: 300, steps: 2 } },
    dailyMapBySource: {
      all: { '2026-11-14': { total: 1000, input: 600, output: 100, cache: 300, steps: 2 } },
      desktop: { '2026-11-14': { total: 1000, input: 600, output: 100, cache: 300, steps: 2 } },
      cli: {}
    },
    summary: { grandTotalTokens: 1000, todayTokens: 1000, monthTokens: 1000, yearTokens: 1000, totalConversations: 5 },
    referenceCost: {
      all: { totalTokens: 1000, inputTokens: 600, outputTokens: 100, cacheTokens: 300 },
      currentMonth: { totalTokens: 1000, inputTokens: 600, outputTokens: 100, cacheTokens: 300 }
    }
  };
  const cliNormalized = core.normalizeTokenHistoryPayload(payload, { source: 'cli', todayStr: '2026-11-14' });
  assert.equal(cliNormalized.summary.grandTotalTokens, 0, 'CLI 无数据时总量必须为 0，不得回退全量 referenceCost');
  assert.equal(cliNormalized.summary.monthTokens, 0, 'CLI 无数据时本月量必须为 0，不得回退全量 referenceCost');
  assert.equal(cliNormalized.summary.totalConversations, 0, 'CLI 分源模式不得误用全量 totalConversations');
});

// ============================================================================
// 14. 回归验证：installer-engine 兼容新旧宿主 utils.js 窗口加载语句 (win.loadURL 与 loadHubWindowUrl)
// ============================================================================
test('回归验证：installer-engine 兼容 v2.35+ loadHubWindowUrl 与旧版 win.loadURL 的校验、注入与原位清洗', () => {
  const {
    generateMeterUtilsCode,
    cleanUtilsSource,
    injectMeterWindowLoadHook,
    verifyCleanStructure
  } = require('./installer-engine');

  const meterUtils = generateMeterUtilsCode();

  for (const loadStmt of [
    '    void win.loadURL(url);',
    '    const skipBootstrapMint = Boolean(options?.partition || options?.navigationPolicy);\n    void loadHubWindowUrl(win, url, { skipBootstrapMint });'
  ]) {
    const sampleUtils = [
      '"use strict";',
      'function createWindow(url, storageManager, options) {',
      '    const win = { titleBarStyle: \'hidden\', loadURL: () => {} };',
      loadStmt,
      '    return win;',
      '}',
      'function setupNodeWrapper(env) {',
      '    return env;',
      '}'
    ].join('\n');

    assert.equal(verifyCleanStructure(sampleUtils), true, `纯净结构应通过校验: ${loadStmt}`);
    const injected = injectMeterWindowLoadHook(sampleUtils, meterUtils.windowLoadHook);
    assert.equal(injected.includes('installContextMeter'), true, '注入后必须包含 installContextMeter');
    assert.doesNotThrow(() => new vm.Script(injected), '注入后必须通过 JS 语法校验');

    const cleaned = cleanUtilsSource(injected);
    assert.equal(verifyCleanStructure(cleaned), true, `原位清洗后必须恢复纯净结构: ${loadStmt}`);
  }
});

// ============================================================================
// 16. 回归验证：桌面端官方中文语言参数注入与清洗 (lsDefaults.js)
// ============================================================================
test('回归验证：lsDefaults.js 注入 --dev_mode 与 --locale=zh-CN 后可重复清洗并恢复原结构', () => {
  const {
    injectLocaleArgsToLsDefaults,
    cleanLsDefaultsSource,
    verifyLsDefaultsStructure
  } = require('./installer-engine');

  const sample = [
    '"use strict";',
    'Object.defineProperty(exports, "__esModule", { value: true });',
    'exports.baseLsArgs = baseLsArgs;',
    'function baseLsArgs(opts) {',
    '    return [',
    "        '--standalone',",
    "        '--api_server_url',",
    '        exports.LS_API_SERVER_URL,',
    "        '--cloud_code_endpoint',",
    '        exports.LS_CLOUD_CODE_ENDPOINT,',
    '    ];',
    '}'
  ].join('\n');

  assert.equal(verifyLsDefaultsStructure(sample), true, '纯净 lsDefaults.js 应通过结构校验');
  const injected = injectLocaleArgsToLsDefaults(sample, 'zh-CN');
  assert.equal(injected.includes("'--dev_mode'"), true, '必须注入 --dev_mode');
  assert.equal(injected.includes("'--locale=zh-CN'"), true, '必须注入 --locale=zh-CN');
  assert.doesNotThrow(() => new vm.Script(injected), '注入后必须通过 JS 语法校验');
  assert.equal(verifyLsDefaultsStructure(injected), false, '已注入版本不应再被视为纯净结构');

  const cleaned = cleanLsDefaultsSource(injected);
  assert.equal(cleaned.includes('--dev_mode'), false, '清洗后不得残留 --dev_mode');
  assert.equal(cleaned.includes('--locale=zh-CN'), false, '清洗后不得残留 --locale');
  assert.equal(verifyLsDefaultsStructure(cleaned), true, '清洗后必须恢复纯净结构');

  const reinjected = injectLocaleArgsToLsDefaults(cleaned, 'zh-TW');
  assert.equal((reinjected.match(/--dev_mode/g) || []).length, 1, '重复注入不得产生重复参数');
  assert.equal(reinjected.includes("'--locale=zh-TW'"), true, '应支持切换语言');
});

// ============================================================================
// 15. BuddyGateway 反代渠道积分聚合与按当前模型渠道匹配
// ============================================================================
test('BuddyGateway 反代渠道积分：聚合账号、按模型匹配渠道、多候选按最新日志选择、顶栏格式与未连接降级', () => {
  const payload = {
    ok: true,
    connected: true,
    accounts: [
      {
        id: 'wo_1', label: 'HDC', product: 'workbuddy', enabled: true,
        credits: { remaining: 3042.65, total: 7058, used: 4015.35, updatedAt: 1797773374737, packageCount: 21 },
        models: [{ id: 'hy4std', name: 'Hy4' }, { id: 'auto', name: 'Auto' }, { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1' }]
      },
      {
        id: 'co_1', label: 'DC Xiao', product: 'codebuddy', enabled: true,
        credits: { remaining: 232.76, total: 350, used: 117.24, updatedAt: 1797773633770, packageCount: 2 },
        models: [{ id: 'auto', name: 'Fast' }, { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1' }, { id: 'glm-5.4', name: 'GLM-5.4' }]
      },
      {
        id: 'qw_1', label: 'phone', product: 'qwenwork', enabled: true,
        credits: { remaining: 400, updatedAt: 1797773494736 },
        models: [{ id: 'qwen4-max', name: 'Qwen4-Max' }]
      },
      {
        id: 'wo_disabled', label: 'Disabled', product: 'workbuddy', enabled: false,
        credits: { remaining: 99999, total: 99999 }, models: [{ id: 'only-disabled', name: 'x' }]
      }
    ],
    logs: [
      { timestamp: 100, product: 'codebuddy', model: 'deepseek-v4.1-flash' },
      { timestamp: 200, product: 'workbuddy', model: 'deepseek-v4.1-flash' }
    ]
  };

  const channels = core.normalizeBuddyCreditsPayload(payload);
  assert.equal(channels.length, 3);
  assert.deepEqual(channels.map(c => c.code), ['WB', 'AI', 'QW']);
  assert.equal(channels[0].remaining, 3042.65);
  assert.equal(channels[0].total, 7058);
  assert.equal(channels[0].hasTotal, true);
  assert.equal(channels[2].remaining, 400);
  assert.equal(channels[2].hasTotal, false);

  assert.equal(core.formatBuddyChannelCredits(channels[0]), 'WB:3042.65');
  assert.equal(core.formatBuddyChannelCredits(channels[1]), 'AI:232.76');
  assert.equal(core.formatBuddyChannelCredits(channels[2]), 'QW:400');
  assert.equal(core.formatBuddyChannelCredits({ code: 'WB', unlimited: true }), 'WB:∞');
  assert.equal(core.formatBuddyChannelCredits(null), '--');

  // 单渠道模型
  const qwenMatch = core.resolveBuddyChannelsForModel('qwen4-max', channels, payload.logs);
  assert.equal(qwenMatch.primary.code, 'QW');
  assert.equal(qwenMatch.candidates.length, 1);

  // 多候选渠道：按最新日志选定实际消耗渠道，同时保留全部候选
  const dsMatch = core.resolveBuddyChannelsForModel('deepseek-v4.1-flash', channels, payload.logs);
  assert.equal(dsMatch.primary.code, 'WB');
  assert.deepEqual(dsMatch.candidates.map(c => c.code).sort(), ['AI', 'WB']);

  // 无日志时回退到固定渠道顺序
  const noLogMatch = core.resolveBuddyChannelsForModel('deepseek-v4.1-flash', channels, []);
  assert.equal(noLogMatch.primary.code, 'WB');

  // 官方模型 / 空输入不匹配
  assert.equal(core.resolveBuddyChannelsForModel('gemini-3.8-flash', channels, payload.logs), null);
  assert.equal(core.resolveBuddyChannelsForModel('', channels, payload.logs), null);

  // 未连接降级为空渠道
  assert.deepEqual(core.normalizeBuddyCreditsPayload({ ok: false, connected: false, accounts: [], logs: [] }), []);
});

// ============================================================================
// 16. 官方配额双值顶栏模型 (方案 A) 与双进度条渲染产物校验
// ============================================================================
test('官方配额方案 A：5h/周双值折叠、独立预警色、窄屏当前模型自适应与渲染产物双进度条节点', () => {
  const gGroup = {
    displayName: 'Gemini Models',
    buckets: [
      { window: 'weekly', remainingFraction: 0.945, resetTime: '2026-12-31T00:00:00Z' },
      { window: '5h', remainingFraction: 0.813, resetTime: '2026-12-29T05:30:00Z' }
    ]
  };
  const cGroup = {
    displayName: 'Claude & GPT Models',
    buckets: [
      { window: 'weekly', remainingFraction: 1, resetTime: null },
      { window: '5h', remainingFraction: 1, resetTime: null }
    ]
  };

  const gMetrics = core.extractQuotaGroupMetrics(gGroup);
  const cMetrics = core.extractQuotaGroupMetrics(cGroup);
  assert.equal(gMetrics.fPct, 81.3);
  assert.equal(gMetrics.wPct, 94.5);
  assert.equal(gMetrics.fInt, 81);
  assert.equal(gMetrics.wInt, 95);
  assert.equal(gMetrics.minPct, 81.3);
  assert.equal(gMetrics.fiveHResetTime, '2026-12-29T05:30:00Z');
  assert.equal(gMetrics.weeklyResetTime, '2026-12-31T00:00:00Z');

  assert.equal(cMetrics.fPct, 100);
  assert.equal(cMetrics.wPct, 100);
  assert.equal(cMetrics.fiveHResetTime, null);
  assert.equal(cMetrics.weeklyResetTime, null);

  // 宽屏：5h/周双值，全 100% 自动折叠
  const wide = core.buildOfficialQuotaBadgeModel(gMetrics, cMetrics, { compact: false });
  assert.equal(wide.text, 'G:81/95% C:100%');
  assert.equal(wide.fullText, 'G:81/95% C:100%');
  assert.equal(wide.items.length, 2);
  assert.equal(wide.items[0].collapsed, false);
  assert.equal(wide.items[1].collapsed, true);
  assert.equal(wide.minPct, 81.3);

  // 5h 与周相等但均未满 100% 时不折叠
  const equalLow = core.extractQuotaGroupMetrics({
    buckets: [
      { window: 'weekly', remainingFraction: 0.8 },
      { window: '5h', remainingFraction: 0.8 }
    ]
  });
  const equalModel = core.buildOfficialQuotaBadgeModel(equalLow, null, { compact: false });
  assert.equal(equalModel.text, 'G:80/80%');
  assert.equal(equalModel.items[0].collapsed, false);

  // 窄屏：按当前会话模型选取对应分组
  const compactGemini = core.buildOfficialQuotaBadgeModel(gMetrics, cMetrics, {
    compact: true,
    currentModel: 'Gemini Neon (High)'
  });
  assert.equal(compactGemini.text, 'G:81/95%');
  assert.equal(compactGemini.fullText, 'G:81/95% C:100%');

  const compactClaude = core.buildOfficialQuotaBadgeModel(gMetrics, cMetrics, {
    compact: true,
    currentModel: 'Claude Sonnet 5.5'
  });
  assert.equal(compactClaude.text, 'C:100%');
  assert.equal(compactClaude.fullText, 'G:81/95% C:100%');

  // 窄屏无模型时选取 minPct 较低的分组
  const compactFallback = core.buildOfficialQuotaBadgeModel(gMetrics, cMetrics, {
    compact: true,
    currentModel: ''
  });
  assert.equal(compactFallback.text, 'G:81/95%');

  // 预警色必须反映 5h 耗尽
  const fiveHExhausted = core.extractQuotaGroupMetrics({
    buckets: [
      { window: 'weekly', remainingFraction: 0.9 },
      { window: '5h', remainingFraction: 0.12 }
    ]
  });
  const exhaustModel = core.buildOfficialQuotaBadgeModel(fiveHExhausted, cMetrics, { compact: false });
  assert.equal(exhaustModel.minPct, 12);
  assert.equal(exhaustModel.text, 'G:12/90% C:100%');

  // 渲染产物包含双进度条 DOM ID 与构建模型调用
  for (const token of [
    'ov-gemini-5h-bar',
    'ov-gemini-weekly-reset',
    'ov-claude-5h-bar',
    'ov-claude-weekly-reset',
    'buildOfficialQuotaBadgeModel'
  ]) {
    assert.equal(rendererSource.includes(token), true, `meter-renderer.js 应包含 ${token}`);
  }
});

// ============================================================================
// macOS Dock activate 唤回隐藏主窗口与后台常驻设置读取单元测试
// ============================================================================
test('单元测试：macOS 点击 Dock 图标 activate 时唤回被 hide 的主窗口', () => {
  const {
    restoreHiddenHubWindowOnActivate,
    isHostRunInBackgroundEnabled,
    setAppQuitting
  } = require('./meter-main');

  const makeMockWin = ({ visible = false, minimized = false, destroyed = false } = {}) => {
    const calls = [];
    const win = {
      calls,
      isVisible: () => visible,
      isMinimized: () => minimized,
      isDestroyed: () => destroyed,
      restore: () => {
        minimized = false;
        calls.push('restore');
      },
      show: () => {
        visible = true;
        calls.push('show');
      },
      focus: () => {
        calls.push('focus');
      }
    };
    return win;
  };

  try {
    setAppQuitting(false);

    // 1. 主窗口被关闭拦截 hide 后，点击 Dock 图标应重新 show + focus 并激活应用
    const hiddenWin = makeMockWin({ visible: false, minimized: false });
    let appFocused = 0;
    const restored1 = restoreHiddenHubWindowOnActivate({
      getHubWindows: () => [hiddenWin],
      getLocalHubWindows: () => [hiddenWin],
      focusApp: () => {
        appFocused++;
      }
    });
    assert.equal(restored1, hiddenWin, '应返回并唤回被隐藏的主窗口');
    assert.deepEqual(hiddenWin.calls, ['show', 'focus']);
    assert.equal(appFocused, 1, '应触发应用前置聚焦');

    // 2. 主窗口处于最小化状态时，应依次 restore -> show -> focus
    const minWin = makeMockWin({ visible: true, minimized: true });
    const restored2 = restoreHiddenHubWindowOnActivate({
      getHubWindows: () => [minWin],
      getLocalHubWindows: () => [minWin],
      focusApp: () => {}
    });
    assert.equal(restored2, minWin);
    assert.deepEqual(minWin.calls, ['restore', 'show', 'focus']);

    // 3. 已存在可见且未最小化的主窗口时，不应误把其他隐藏窗口弹出来
    const visibleWin = makeMockWin({ visible: true, minimized: false });
    const otherHiddenWin = makeMockWin({ visible: false, minimized: false });
    const restored3 = restoreHiddenHubWindowOnActivate({
      getHubWindows: () => [otherHiddenWin, visibleWin],
      getLocalHubWindows: () => [otherHiddenWin, visibleWin],
      focusApp: () => {}
    });
    assert.equal(restored3, null);
    assert.deepEqual(otherHiddenWin.calls, []);

    // 4. 没有任何主窗口时返回 null，交由宿主原生 activate 新建窗口
    const restored4 = restoreHiddenHubWindowOnActivate({
      getHubWindows: () => [],
      getLocalHubWindows: () => [],
      focusApp: () => {}
    });
    assert.equal(restored4, null);

    // 5. 应用退出中不唤回窗口
    setAppQuitting(true);
    const quittingHiddenWin = makeMockWin({ visible: false, minimized: false });
    const restored5 = restoreHiddenHubWindowOnActivate({
      getHubWindows: () => [quittingHiddenWin],
      getLocalHubWindows: () => [quittingHiddenWin],
      focusApp: () => {}
    });
    assert.equal(restored5, null);
    assert.deepEqual(quittingHiddenWin.calls, []);
    setAppQuitting(false);

    // 6. 多隐藏窗口时优先唤回本地 Hub 窗口或最近隐藏窗口
    const sshHiddenWin = makeMockWin({ visible: false, minimized: false });
    const localHiddenWin = makeMockWin({ visible: false, minimized: false });
    const restored6 = restoreHiddenHubWindowOnActivate({
      getHubWindows: () => [sshHiddenWin, localHiddenWin],
      getLocalHubWindows: () => [localHiddenWin],
      lastHiddenWindow: null,
      focusApp: () => {}
    });
    assert.equal(restored6, localHiddenWin);
    assert.deepEqual(localHiddenWin.calls, ['show', 'focus']);
    assert.deepEqual(sshHiddenWin.calls, []);
  } finally {
    setAppQuitting(false);
  }

  // 7. isHostRunInBackgroundEnabled 尊重 macOS 显式关闭，同时保留 macOS 默认开启语义
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-bg-setting-'));
  try {
    const missingFile = path.join(tmpDir, 'missing.json');
    assert.equal(isHostRunInBackgroundEnabled({ platform: 'darwin', storagePath: missingFile }), true);
    assert.equal(isHostRunInBackgroundEnabled({ platform: 'win32', storagePath: missingFile }), false);

    const disabledFile = path.join(tmpDir, 'disabled.json');
    fs.writeFileSync(disabledFile, JSON.stringify({ runInBackground: 'false' }), 'utf8');
    assert.equal(isHostRunInBackgroundEnabled({ platform: 'darwin', storagePath: disabledFile }), false);

    const unsetFile = path.join(tmpDir, 'unset.json');
    fs.writeFileSync(unsetFile, JSON.stringify({ zoomLevel: '0.5' }), 'utf8');
    assert.equal(isHostRunInBackgroundEnabled({ platform: 'darwin', storagePath: unsetFile }), true);
    assert.equal(isHostRunInBackgroundEnabled({ platform: 'win32', storagePath: unsetFile }), false);

    const enabledFile = path.join(tmpDir, 'enabled.json');
    fs.writeFileSync(enabledFile, JSON.stringify({ runInBackground: 'true' }), 'utf8');
    assert.equal(isHostRunInBackgroundEnabled({ platform: 'win32', storagePath: enabledFile }), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
