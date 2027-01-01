/**
 * Browser client half of dsh-quota-statusbar.
 *
 * Contributes:
 *  - `conversation.input.right`: model-following Quota Chip + Portal Popover
 *  - `conversation.composer.dock`: uncluttered, clickable ZCode-style bottom statusbar
 *    (Speed / Session / Today / Total / Tools / Gear quick-settings — each clickable to
 *    open an interactive Analytics Dashboard Popover with Speed Calendar Heatmap,
 *    Token Breakdown, and Tool Latency Ranking) + clean shadowing of duplicate native pills
 *  - `plugins.bundle.config`: 3-tab settings card (Display & Template, Providers, Extensions)
 *
 * Uses browser-bundled React, ReactDOM, UI primitives and DSH `--dsw-*` theme tokens.
 */
window.__ModuleLoader__.load({
  id: 'dsh-quota-statusbar',
  factory(require) {
    const React = require('react');
    const ReactDOM = require('react-dom');
    const h = React.createElement;
    const Fragment = React.Fragment;

    // DSH theme sprite first. Older clients and missing glyphs use the same 16px stroke grid.
    let quotaPrimitives;
    try { quotaPrimitives = require('@deepseek-ai/dsh-client-ui-primitives'); } catch { /* older DSH */ }
    const metricIcons = {
      counts: 'Gauge', speed: 'Bolt', ttft: 'AlarmClock', session: 'Transfer', cache: 'Database',
      durations: 'Clock', today: 'Calendar', total: 'FolderOpen', tools: 'Wrench',
    };
    const quotaPaths = {
      Database:'M2 4a6 2.5 0 1 0 12 0a6 2.5 0 1 0-12 0M2 4v8a6 2.5 0 0 0 12 0V4M2 8a6 2.5 0 0 0 12 0',
      AlarmClock:'M2 4l2-2m8 0 2 2 M13.5 9a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0 M8 6v3l2 1',
      Transfer:'M1.5 5h12L10 1.8M14.5 11h-12l3.5 3.2',
      Bolt:'M9.2 1 2.5 9H7l-.6 6L13.5 7H9z',
      Settings: 'M6 2l.5-1h3l.5 1 1 1 2-.2 1.5 2.6-1.2 1.5v2.2l1.2 1.5-1.5 2.6-2-.2-1 1-.5 1h-3L6 14l-1-1-2 .2-1.5-2.6 1.2-1.5V6.9L1.5 5.4 3 2.8l2 .2z M10.5 8a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
      Check: 'M2.5 8l3.5 3.5L13.5 4', Close: 'M3.5 3.5l9 9m0-9-9 9',
      Info: 'M14.5 8a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0 M8 7v4M8 4.5v.1',
      ChevronLeft: 'M10 3L5 8l5 5', ChevronRight: 'M6 3l5 5-5 5', ChevronDown: 'M3 6l5 5 5-5',
      WarningTriangle: 'M8 1.5L15 14H1z M8 6v3m0 2.2v.1',
      Refresh: 'M14 6a6 6 0 1 0 0 4 M14 2v4h-4', Plus: 'M8 2v12M2 8h12',
      Gauge: 'M2 12a6.5 6.5 0 1 1 12 0H2z M8 10l3-4',
      Data: 'M2 14h12M3 11V7m5 4V2m5 9V5',
      Clock: 'M14.5 8a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0 M8 4v4l3 2',
      FolderOpen: 'M1.5 12V3h5l2 2h5v2M1.5 13l2-6H15l-2 6z',
      Chat: 'M4 2h8q2 0 2 2v6q0 2-2 2H7l-4 2v-2q-1 0-1-2V4q0-2 2-2z M5 6h6M5 9h4',
      Calendar: 'M2 3.5h12V14H2z M5 1.5v4m6-4v4M2 7h12M5 10h2',
      Wrench: 'M14 4.5a4 4 0 0 1-5 5L4.5 14A1.8 1.8 0 0 1 2 11.5L6.5 7a4 4 0 0 1 5-5L9 4.5 11.5 7z',
    };
    function quotaIcon(name, size = 13) {
      const Component = quotaPrimitives?.[`Icon${name}OutlineRegular`] ?? quotaPrimitives?.[`Icon${name}OutlineMedium`];
      const className = 'dqs-icon';
      return Component ? h(Component, { size, className }) : h('svg', {
        className, width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false',
      }, h('path', { d: quotaPaths[name] }));
    }
    function quotaCaption(name, label) {
      return h(Fragment, null, quotaIcon(name), ' ', label);
    }

    const PLUGIN_ID = 'dsh-quota-statusbar';
    const LOCALE_NS = 'dsh-quota-statusbar';
    const STYLE_ID = 'dsh-quota-statusbar/styles';
    const API_BASE_REL = 'quota-statusbar/api';

    /* =========================================================================
     * Localization (zh / en)
     * ======================================================================= */
    const zh = {
      '__lang': 'zh',
      'chip.loading': '拉取额度…',
      'chip.noData': '暂无数据',
      'chip.unsynced': '远端未同步',
      'chip.unconfigured': '待配置',
      'chip.stub': '可拓展',
      'chip.connected': '已连接',
      'chip.authFailed': '鉴权失败',
      'chip.error': '查询失败',
      'pop.issueLog': '诊断日志（可直接作为 Issue 正文）',
      'pop.issueLogHint': '额度查询出错时自动生成，凭据与账号标识已脱敏；粘贴到插件仓库即可反馈问题。',
      'pop.copyReport': '复制报告',
      'pop.copyPath': '复制路径',
      'pop.copied': '已复制',
      'pop.copyFailed': '复制失败，请手动复制',
      'pop.issueOccurrences': '同类错误已累计 {n} 次',
      'sec.issueReport': '额度查询出错时生成诊断日志',
      'sec.issueReportHint': '在插件数据目录的 issue-reports 文件夹生成可直接开 Issue 的 Markdown（自动脱敏）；额度卡片会标明文件位置。',
      'chip.ariaPrefix': '当前套餐额度，点击立即刷新，悬停查看详情：',
      'pop.planTitle': '套餐额度',
      'pop.balanceTitle': '账号余额',
      'pop.telemetryTitle': '供应商用量',
      'pop.protocol': 'API 协议',
      'pop.todayUsage': '今日用量',
      'pop.speed': '生成速度',
      'pop.validUntil': '有效期至',
      'pop.renewsAt': '下次续费',
      'pop.used': '已用',
      'pop.remaining': '剩余',
      'pop.remainShort': '余',
      'pop.reset': '重置',
      'pop.expires': '到期',
      'pop.coverage': '覆盖范围',
      'pop.peakActive': '高峰',
      'pop.peakIdle': '非高峰',
      'pop.currentModel': '当前',
      'pop.previewBadge': '预览其他源',
      'pop.pinnedPrefix': '固定源',
      'pop.close': '关闭弹窗',
      'pop.tools': '工具调用',
      'pop.resetCards': '重置卡',
      'pop.resetAvail': '可用 {n} 张',
      'pop.resetExpire': '最早到期',
      'pop.resetRecentExp': '近7天已过期 {n} 张',
      'pop.resetLastUsed': '上次使用',
      'pop.resetUse': '使用重置卡',
      'pop.resetUse5h': '使用 5时卡',
      'pop.resetUseWeekly': '使用周卡',
      'pop.resetConfirm': '确认使用？（不可撤销）',
      'pop.resetCancel': '取消',
      'pop.resetRedeeming': '正在使用…',
      'pop.resetSuccess': '重置卡已使用，已刷新额度',
      'pop.resetFailed': '使用失败',
      'pop.autoRedeemBadge': '自动使用重置卡',
      'pop.autoRedeemRuleHint': '剩余 ≤ {pct}%（已用 ≥ {used}%）自动核销',
      'pop.emptyWindows': '当前账户暂无额度窗口记录',
      'pop.cycle5h': '近 5 小时',
      'pop.cycle7d': '近 7 天',
      'pop.cycleMonth': '本周期',
      'pop.cycleEmpty': '当前周期暂无本机消耗',
      'pop.cycleLoading': '读取周期消耗…',
      'pop.cycleError': '周期消耗读取失败',
      'pop.retry': '重试',
      'pop.balance': '当前余额',
      'pop.updatedAt': '更新于',
      'pop.stale': '（使用缓存，拉新失败）',
      'pop.refresh': '刷新',
      'pop.refreshing': '刷新中…',
      'pop.modeUsed': '已用',
      'pop.modeRemaining': '余量',
      'pop.modeBoth': '双显',
      'pop.autoFollow': '跟随模型',
      'pop.defaultNote': '套餐池为账号级：同账号所有模型共用，不是单个模型独享。单击胶囊立即刷新，悬停仅查看详情。',
      'pop.settingsHint': '可在「设置 → 插件 → 用量额度与综合状态栏」配置密钥或自定义适配器。',

      // Dock items & interactive analytics popovers
      'dock.speedTip': '点击查看生成速度仪表盘与日历热力图',
      'dock.sessionTip': '点击查看当前会话 Token 用量明细',
      'dock.todayTip': '点击查看今日 Token 与模型分布',
      'dock.totalTip': '点击查看全部会话 Token 统计',
      'dock.toolsTip': '点击查看工具调用统计与耗时分布',
      'dock.gearTip': '快捷显示设置（控制底部状态栏显示项，减少拥挤）',
      'dock.todayTag': '今日',
      'dock.totalTag': '全局',
      'dock.reqsSuffix': '次',
      'dock.sessSuffix': '会话',
      'dock.ttftPrefix': '出字前等待',
      'dock.cachePrefix': '缓存',

      'an.tabSpeed': '生成速度',
      'an.tabTokens': 'Token 用量',
      'an.tabTools': '工具调用',
      'an.scopeLabel': '范围',
      'an.scopeRecent': '最近',
      'an.scopeSession': '会话',
      'an.scopeProject': '项目',
      'an.scopeAll': '全部',
      'an.rangeLabel': '时间',
      'an.rangeRecent': '20轮',
      'an.rangeToday': '今天',
      'an.range7d': '近7天',
      'an.range30d': '30天',
      'an.rangeMonth': '本月',
      'an.rangeAll': '全部',
      'an.rangeCustom': '自定义',
      'an.from': '从',
      'an.to': '至',
      'an.singleDay': '仅当天',
      'an.invalidDates': '请检查日期范围',
      'an.datesUnavailable': '日期筛选尚未加载，请重启 DSH 后再试。',
      'an.modelFilter': '模型筛选',
      'an.selectedModels': '已选 {sel}/{total}',
      'an.avgSpeedHead': '平均速度 · {models} 模型 · {turns} 轮',
      'an.tierFast': '快 · ≥70 t/s',
      'an.tierMid': '一般 · 40–70 t/s',
      'an.tierSlow': '较慢 · <40 t/s',
      'an.modelDist': '所选模型分布 · 按请求数',
      'an.colModel': '模型',
      'an.colSpeed': '均速',
      'an.colShare': '占比',
      'an.colTokens': '总量',
      'an.colCache': '缓存',
      'an.colReqs': '请求',
      'an.maxDaily': '最高日均',
      'an.minDaily': '最低日均',
      'an.latestDaily': '最近日均',
      'an.calTitle': '日均生成速度',
      'an.trendTitle': '最近请求速度趋势',
      'an.viewCal': '月历',
      'an.viewTrend': '趋势',
      'an.noData': '当前筛选范围内暂无消耗记录',
      'an.loadError': '统计数据读取失败',
      'an.switch7d': '切到近 7 天',
      'an.switchAll': '查看全部',
      'an.updating': '更新中…',
      'an.cutoff': '截至',
      'an.loading': '正在加载统计数据…',
      'an.tokHero': '累计消耗 Token',
      'an.tokInput': '计费输入',
      'an.tokCacheRead': '缓存读取',
      'an.tokOutput': '模型输出',
      'an.tokTurnsReqs': '{turns} 轮 · {reqs} 次请求 · {sessions} 会话',
      'an.tokDailyTitle': '按日 Token 消耗',
      'an.toolHero': '累计工具调用',
      'an.toolErrors': '失败 {n} 次',
      'an.toolSuccess': '成功率 {pct}%',
      'an.toolTime': '工具耗时 {tool} · LLM {llm}',
      'an.toolRankTitle': '工具调用排行与平均耗时',
      'an.gearTitle': '状态栏快捷开关',
      'an.gearHint': '按需勾选，保持底部简洁不拥挤；完整模板与多供应商设置见「设置 → 插件」。',
      'item.speed': '生成速度 (tok/s)',
      'item.ttft': '首字延迟 (TTFT)',
      'item.session': '本会话入/出 Token',
      'item.cache': '缓存命中率',
      'item.counts': '轮数与步数',
      'item.durations': 'LLM / 工具耗时',
      'item.today': '今日总用量',
      'item.total': '全局历史用量',
      'item.tools': '工具调用与报错',
      'sec.hideExtStats': '合并隐藏 dsh-statusbar-config 行',
      'sec.hideExtStatsHint': '关闭后将保留原 dsh-statusbar-config 统计行并排显示。',
      'dock.activityTip': '点击查看耗时与工具调用明细',

      // Settings Card
      'card.title': '用量额度与综合状态栏',
      'card.description': '按当前模型自动切换套餐用量/余量胶囊、悬浮明细、可点击速度/Token/工具仪表盘与模板状态栏，支持多供应商与自定义拓展。',
      'tab.display': '显示与模板',
      'tab.providers': '模型与供应商',
      'tab.extensions': '拓展适配器',
      'sec.enabled': '启用综合插件',
      'sec.enabledHint': '关闭后隐藏额度胶囊与自定义状态栏。',
      'sec.chipPlacement': '额度胶囊位置',
      'sec.chipPlacementHint': '推荐放在输入框右侧工具栏（紧邻模型选择器），也可放到底部状态栏或双处显示。',
      'place.composer': '输入框右侧（推荐）',
      'place.dock': '底部状态栏',
      'place.both': '两处同时显示',
      'place.hidden': '隐藏胶囊',
      'sec.displayMode': '用量 / 余量显示口径',
      'sec.displayModeHint': '一键切换显示「已用%」、「剩余%」或「双显」；颜色预警始终按实际已用压力判定。',
      'sec.speedMode': 'Token 生成速度口径',
      'sec.speedModeHint': '生成过程中先显示实时估算（带 ≈，按流式字符速率折算），每步完成后切回精确值；「最近单次」取最近一步的速度，「会话均速」取当前会话累计平均。',
      'speed.latest': '最近单次',
      'speed.average': '会话均速',
      'speed.live': '实时估算',
      'speed.thinking': '思考中',
      'speed.tool': '正在生成工具调用',
      'speed.waiting': '等待输出',
      'speed.stalled': '输出暂停',
      'sec.statusbarEnabled': '显示底部综合状态栏',
      'sec.statusbarEnabledHint': '在输入框下方显示可点击的速度、用量、工具短胶囊，点击各项展开交互明细弹窗。',
      'sec.turnRateLine': '每轮回答末尾显示速率与费用小结行',
      'sec.turnRateLineHint': '在每轮 AI 回复末尾显示本轮速度、首字延迟、输出/生成耗时、分段与峰值、会话均速及预估费用。',
      'sec.turnRateCompact': '每轮小结使用紧凑按钮',
      'sec.turnRateCompactHint': '开启后把每轮小结折叠为紧凑按钮，悬停或点击查看完整明细；关闭时保留完整行，默认关闭。',
      'sec.replaceNative': '替代 DSH 默认统计栏',
      'sec.replaceNativeHint': '开启后自动隐藏 DSH 默认统计胶囊与旧统计行，彻底消除底部拥挤。',
      'sec.showGear': '显示底栏快捷设置按钮（此浏览器）',
      'sec.livePreview': '底栏预览 · 当前会话',
      'sec.layoutPreview': '底栏布局预览 · 实际显示取决于会话数据',
      'sec.emptyDock': '当前没有可显示的底栏项目',
      'sec.quotaChip': '额度',
      'sec.dockItems': '底部默认显示项（模板留空时生效）',
      'sec.dockItemsHint': '建议保持 3–4 项最清爽，其余项可随时在底部快捷设置面板切换。',
      'sec.template': '自定义文本模板（${变量} 语法，留空使用交互胶囊栏）',
      'sec.templateHint': '填写后以单行模板展示；点击下方变量芯片插入到光标处，回车或失焦即保存。',
      'sec.templatePlaceholder': '留空=ZCode 风格可点击交互状态栏；或输入如 ${tps} tok/s | 缓存 ${cache}% | ${quota}',
      'sec.presets': '快捷预设',
      'preset.default': '交互胶囊栏（推荐）',
      'preset.zcode': 'ZCode 文本条',
      'preset.compact': '精简速率+余量',
      'preset.perf': '经典性能行',
      'sec.refreshInterval': '后台缓存周期',
      'sec.proxyUrl': '可选 HTTP 代理（用于海外额度接口）',
      'sec.proxyUrlHint': '留空直连（自动读取系统 HTTPS_PROXY）；如 Codex/Claude/OpenRouter 无法直连可填 http://127.0.0.1:10808。',
      'sec.proxyBypass': '代理直连（绕过）域名',
      'sec.proxyBypassHint': '逗号分隔的域名后缀，命中的域名不经代理直接访问（国内站点默认直连，另自动合并系统 NO_PROXY）。留空则全部走代理。',
      'interval.60': '1 分钟',
      'interval.180': '3 分钟',
      'interval.300': '5 分钟',
      'interval.600': '10 分钟',
      'interval.900': '15 分钟',
      'sec.hoverRefresh': '悬停自动拉新（默认关闭，1 分钟节流）',
      'sec.hoverRefreshHint': '默认关闭以避免悬停闪动；单击胶囊即可立即刷新，后台仍按缓存周期静默更新。',
      'sec.zcodeFallback': '允许读取 ZCode 本地 OAuth 凭据',
      'sec.zcodeFallbackHint': '当 DSH 未单独配置密钥时，只读解密 ~/.zcode/v2/credentials.json 获取套餐额度。',
      'sec.localDiscovery': '自动发现本机 CLI 凭据',
      'sec.localDiscoveryHint': '只读检测 ~/.codex、~/.claude、~/.gemini、~/.copilot、~/.workbuddy 凭据或安装目录。',
      'sec.routingMode': '数据源切换策略',
      'sec.autoFollow': '按当前会话所选模型自动切换',
      'sec.autoFollowHint': '切换模型时自动匹配对应供应商适配器（GLM→ZCode、DeepSeek→DeepSeek、Claude→Claude、Codex→Codex 等）。',
      'sec.pinnedAdapter': '固定数据源（关闭自动切换时生效）',
      'prov.test': '测试',
      'prov.testing': '测试中…',
      'prov.config': '配置',
      'prov.close': '收起',
      'prov.saveKey': '保存密钥',
      'prov.clearKey': '清除密钥',
      'prov.saveOverride': '保存覆盖项',
      'prov.apiKeyLabel': '凭据密钥（安全存入 DSH 凭据库，不写明文配置）',
      'prov.apiKeyPlaceholder': '输入 API Key 或 OAuth Token…',
      'prov.baseUrlLabel': '自定义端点 / Base URL（留空使用官方默认）',
      'prov.patternsLabel': '额外模型/供应商匹配正则（逗号分隔，留空使用内置规则）',
      'prov.patternsPlaceholder': '例：my-glm-proxy, custom-glm-.*',
      'prov.extraLabel': '附加参数（JSON 对象，可选）',
      'prov.extraPlaceholder': '例：{"userId": 12}',
      'prov.extraKeys': '可填的键',
      'prov.extraInvalid': '附加参数须是 JSON 对象，键在允许的名单内，值为字符串或数字',
      'prov.aliasLabel': '显示名称（别名）',
      'prov.aliasHint': '默认是「{name}」。保持默认则不保存；改成别的名字后，额度胶囊、悬浮卡片和下拉列表都显示别名。',
      'prov.aliasHintNewapi': '不填别名时，默认取站点自己的系统名称。',
      'prov.source': '当前数据源',
      'prov.noSource': '未检测到凭据',
      'prov.keySaved': '已安全保存',
      'ext.customTitle': '自定义中转站与网关适配器（NewAPI / Sub2API / CPA / 自定义 JSON）',
      'ext.customHint': '一键接入 NewAPI / OneAPI / Sub2API / CPA (CLIProxyAPI) / OpenRouter 或任意 JSON 接口；中转协议自动识别，无需手写路径。',
      'ext.addCustom': '添加自定义适配器',
      'ext.remove': '删除',
      'ext.dropinTitle': '本地脚本适配器目录（高级拓展）',
      'ext.dropinHint': '将导出 default { id, name, match, resolveSource, fetch } 的 .mjs 文件放入该目录即可热加载拓展任意供应商（也可覆盖内置适配器）。',
      'ext.reloadDropin': '重新加载本地适配器',
      'btn.reset': '恢复默认',
      'msg.saved': '已保存并即时生效',
      'msg.resetDone': '已恢复默认设置',
      'msg.keySaved': '凭据已安全存入 DSH 凭据库',
      'msg.keyCleared': '已清除凭据',
      'msg.reloaded': '已重新加载外部适配器',
      'tier.verified': '已实测',
      'tier.official': '官方',
      'tier.beta': 'Beta',
      'tier.extensible': '可扩展',
      'tier.custom': '自定义',
      'tier.dropin': '脚本',
      'tier.plugin': '插件',
      'var.tps': '生成速度（tok/s，跟随最近单次/会话均速设置），如 198',
      'var.tpsLatest': '最近单次生成速度（tok/s），如 198',
      'var.tpsAvg': '本会话平均生成速度（tok/s），如 164',
      'var.ttft': '首 token 平均延迟（秒），如 3.2',
      'var.cache': '缓存命中率（不含 %），如 93',
      'var.input': '计费输入 Token（紧凑格式），如 124.5K',
      'var.output': '输出 Token（紧凑格式），如 8.2K',
      'var.turns': '对话轮数',
      'var.steps': 'Agent 步数',
      'var.llm': 'LLM 累计耗时，如 2m10s',
      'var.tool': '工具调用累计耗时，如 42s',
      'var.model': '当前会话选中模型名，如 GLM-5.4',
      'var.provider': '当前供应商 ID，如 zai-coding-cn',
      'var.plan': '当前套餐名称，如 GLM Coding Max · V3',
      'var.tier': '当前账号等级，如 Max / Pro / Plus',
      'var.resetCards': '可用重置卡张数，如 2',
      'var.quota': '当前模型额度摘要（随已用/余量口径切换）',
      'var.quota5h': '5小时窗口已用%，如 36%',
      'var.quota7d': '本周窗口已用%，如 74%',
      'var.remain5h': '5小时窗口余量%，如 64%',
      'var.remain7d': '本周窗口余量%，如 26%',
      'var.balance': '账号余额（余额型供应商），如 ¥48.20',
    };

    const en = {
      '__lang': 'en',
      'chip.loading': 'Loading quota…',
      'chip.noData': 'No data',
      'chip.unsynced': 'Unsynced',
      'chip.unconfigured': 'Setup',
      'chip.stub': 'Extensible',
      'chip.connected': 'Connected',
      'chip.authFailed': 'Auth error',
      'chip.error': 'Unavailable',
      'pop.issueLog': 'Diagnostic log (ready to paste into an issue)',
      'pop.issueLogHint': 'Written automatically when a quota fetch fails; credentials and account identifiers are redacted. Paste it into the plugin repository to report the problem.',
      'pop.copyReport': 'Copy report',
      'pop.copyPath': 'Copy path',
      'pop.copied': 'Copied',
      'pop.copyFailed': 'Copy failed — please copy manually',
      'pop.issueOccurrences': 'Same error seen {n} times',
      'sec.issueReport': 'Write a diagnostic log when a quota fetch fails',
      'sec.issueReportHint': 'Writes a redacted, issue-ready Markdown file under issue-reports in the plugin data folder; the quota card shows its location.',
      'chip.ariaPrefix': 'Active plan quota (click to refresh, hover for details): ',
      'pop.planTitle': 'Plan quota',
      'pop.balanceTitle': 'Account balance',
      'pop.telemetryTitle': 'Provider usage',
      'pop.protocol': 'API protocol',
      'pop.todayUsage': 'Today usage',
      'pop.speed': 'Speed',
      'pop.validUntil': 'Valid until',
      'pop.renewsAt': 'Renews',
      'pop.used': 'Used',
      'pop.remaining': 'Remaining',
      'pop.remainShort': 'left',
      'pop.reset': 'Resets',
      'pop.expires': 'Expires',
      'pop.coverage': 'Coverage',
      'pop.peakActive': 'Peak',
      'pop.peakIdle': 'Off-peak',
      'pop.currentModel': 'Active',
      'pop.previewBadge': 'Previewing source',
      'pop.pinnedPrefix': 'Pinned',
      'pop.close': 'Close popover',
      'pop.tools': 'Tool calls',
      'pop.resetCards': 'Reset cards',
      'pop.resetAvail': '{n} available',
      'pop.resetExpire': 'Expires',
      'pop.resetRecentExp': '{n} expired (7d)',
      'pop.resetLastUsed': 'Last used',
      'pop.resetUse': 'Use reset card',
      'pop.resetUse5h': 'Use 5h card',
      'pop.resetUseWeekly': 'Use weekly card',
      'pop.resetConfirm': 'Confirm use? (irreversible)',
      'pop.resetCancel': 'Cancel',
      'pop.resetRedeeming': 'Redeeming…',
      'pop.resetSuccess': 'Reset card redeemed; quota refreshed',
      'pop.resetFailed': 'Redeem failed',
      'pop.autoRedeemBadge': 'Auto-redeem card',
      'pop.autoRedeemRuleHint': 'Auto-redeem at ≤ {pct}% left (≥ {used}% used)',
      'pop.emptyWindows': 'No quota windows reported for this account',
      'pop.cycle5h': 'Last 5h',
      'pop.cycle7d': 'Last 7d',
      'pop.cycleMonth': 'This month',
      'pop.cycleEmpty': 'No local usage in this window',
      'pop.cycleLoading': 'Loading usage…',
      'pop.cycleError': 'Failed to load window usage',
      'pop.retry': 'Retry',
      'pop.balance': 'Balance',
      'pop.updatedAt': 'Updated',
      'pop.stale': ' (cached, refresh failed)',
      'pop.refresh': 'Refresh',
      'pop.refreshing': 'Refreshing…',
      'pop.modeUsed': 'Used',
      'pop.modeRemaining': 'Left',
      'pop.modeBoth': 'Both',
      'pop.autoFollow': 'Follow model',
      'pop.defaultNote': 'Account-level pool shared by all models on this account. Click chip to refresh immediately; hover previews details.',
      'pop.settingsHint': 'Configure keys or custom adapters in Settings → Plugins → Quota & status bar.',

      'dock.speedTip': 'Click to open Generation Speed dashboard & calendar heatmap',
      'dock.sessionTip': 'Click to open Session Token usage breakdown',
      'dock.todayTip': 'Click to open Today Token usage & model distribution',
      'dock.totalTip': 'Click to open All-time Token analytics',
      'dock.toolsTip': 'Click to open Tool calls & latency breakdown',
      'dock.gearTip': 'Quick display toggles for the bottom status bar',
      'dock.todayTag': 'Today',
      'dock.totalTag': 'All',
      'dock.reqsSuffix': ' req',
      'dock.sessSuffix': ' sess',
      'dock.ttftPrefix': 'Wait',
      'dock.cachePrefix': 'Cache',

      'an.tabSpeed': 'Speed',
      'an.tabTokens': 'Tokens',
      'an.tabTools': 'Tools',
      'an.scopeLabel': 'Scope',
      'an.scopeRecent': 'Recent',
      'an.scopeSession': 'Session',
      'an.scopeProject': 'Project',
      'an.scopeAll': 'All',
      'an.rangeLabel': 'Range',
      'an.rangeRecent': '20t',
      'an.rangeToday': 'Today',
      'an.range7d': '7d',
      'an.range30d': '30d',
      'an.rangeMonth': 'Month',
      'an.rangeAll': 'All',
      'an.rangeCustom': 'Custom',
      'an.from': 'From',
      'an.to': 'To',
      'an.singleDay': 'Single day',
      'an.invalidDates': 'Check the date range',
      'an.datesUnavailable': 'Date filtering is unavailable. Restart DSH and try again.',
      'an.modelFilter': 'Models',
      'an.selectedModels': '{sel}/{total} selected',
      'an.avgSpeedHead': 'Avg speed · {models} models · {turns} turns',
      'an.tierFast': 'Fast · ≥70 t/s',
      'an.tierMid': 'Medium · 40–70 t/s',
      'an.tierSlow': 'Slow · <40 t/s',
      'an.modelDist': 'Model share by requests',
      'an.colModel': 'Model',
      'an.colSpeed': 'Avg',
      'an.colShare': 'Share',
      'an.colTokens': 'Total',
      'an.colCache': 'Cache',
      'an.colReqs': 'Reqs',
      'an.maxDaily': 'Peak day',
      'an.minDaily': 'Low day',
      'an.latestDaily': 'Latest day',
      'an.calTitle': 'Daily average speed',
      'an.trendTitle': 'Recent request speed trend',
      'an.viewCal': 'Calendar',
      'an.viewTrend': 'Trend',
      'an.noData': 'No usage recorded in the selected scope & range',
      'an.loadError': 'Failed to load analytics',
      'an.switch7d': 'Switch to 7d',
      'an.switchAll': 'Show all',
      'an.updating': 'Updating…',
      'an.cutoff': 'As of',
      'an.loading': 'Loading analytics…',
      'an.tokHero': 'Total tokens',
      'an.tokInput': 'Billed input',
      'an.tokCacheRead': 'Cache read',
      'an.tokOutput': 'Output',
      'an.tokTurnsReqs': '{turns} turns · {reqs} reqs · {sessions} sessions',
      'an.tokDailyTitle': 'Daily token usage',
      'an.toolHero': 'Total tool calls',
      'an.toolErrors': '{n} failed',
      'an.toolSuccess': '{pct}% success',
      'an.toolTime': 'Tools {tool} · LLM {llm}',
      'an.toolRankTitle': 'Tool ranking & latency',
      'an.gearTitle': 'Quick dock settings',
      'an.gearHint': 'Toggle items to keep the dock uncluttered. Full template & providers live in Settings → Plugins.',
      'item.speed': 'Generation speed (tok/s)',
      'item.ttft': 'Time to first token (TTFT)',
      'item.session': 'Session in/out tokens',
      'item.cache': 'Cache hit rate',
      'item.counts': 'Turns & steps',
      'item.durations': 'LLM / tool wall time',
      'item.today': 'Today total tokens',
      'item.total': 'All-time tokens',
      'item.tools': 'Tool calls & errors',
      'sec.hideExtStats': 'Merge & hide dsh-statusbar-config row',
      'sec.hideExtStatsHint': 'Turn off to show the standalone dsh-statusbar-config stats row alongside this bar.',
      'dock.activityTip': 'Click to inspect wall-time & tool breakdown',

      'card.title': 'Quota & status bar',
      'card.description': 'Model-following quota/remaining chip, clickable Speed/Token/Tool analytics dashboards, and template status bar with extensible multi-provider adapters.',
      'tab.display': 'Display & template',
      'tab.providers': 'Providers & routing',
      'tab.extensions': 'Extensions',
      'sec.enabled': 'Enable plugin',
      'sec.enabledHint': 'Hide the quota chip and custom status bar when disabled.',
      'sec.chipPlacement': 'Quota chip placement',
      'sec.chipPlacementHint': 'Place beside the model selector in the composer toolbar, in the bottom dock, or both.',
      'place.composer': 'Composer right (recommended)',
      'place.dock': 'Bottom dock',
      'place.both': 'Both',
      'place.hidden': 'Hidden',
      'sec.displayMode': 'Quota reading mode',
      'sec.displayModeHint': 'Toggle between used %, remaining %, or both. Severity colors always track actual usage pressure.',
      'sec.speedMode': 'Token speed mode',
      'sec.speedModeHint': 'While a step is streaming a live estimate is shown (marked ≈, derived from streamed characters); the exact value replaces it once the step finishes. "Latest" is the most recent step, "Session avg" the cumulative session average.',
      'speed.latest': 'Latest',
      'speed.average': 'Session avg',
      'speed.live': 'Live estimate',
      'speed.thinking': 'Thinking',
      'speed.tool': 'Writing a tool call',
      'speed.waiting': 'Waiting for output',
      'speed.stalled': 'Output paused',
      'sec.statusbarEnabled': 'Show bottom status bar',
      'sec.statusbarEnabledHint': 'Show clickable Speed, Token, and Tool pills below the composer.',
      'sec.turnRateLine': 'Show per-turn rate & cost footer line',
      'sec.turnRateLineHint': 'Display model, turn tok/s, TTFT, output/duration, segments, peak/avg speed, and estimated cost below each completed reply.',
      'sec.turnRateCompact': 'Use compact button for per-turn summary',
      'sec.turnRateCompactHint': 'Collapse the per-turn summary into a compact button; hover or click for the full details. Off keeps the full line and is the default.',
      'sec.replaceNative': 'Replace default DSH stats bar',
      'sec.replaceNativeHint': 'Shadow DSH default stats pills so the dock shows one clean, uncluttered bar.',
      'sec.showGear': 'Show dock quick settings button in this browser',
      'sec.livePreview': 'Dock preview · Current session',
      'sec.layoutPreview': 'Dock layout preview · Actual items depend on session data',
      'sec.emptyDock': 'No dock items to display',
      'sec.quotaChip': 'Quota',
      'sec.dockItems': 'Default dock items (when template is empty)',
      'sec.dockItemsHint': 'Keep 3–4 items enabled for an airy dock; toggle anytime from the quick settings button.',
      'sec.template': 'Custom text template (${variable} syntax, empty = interactive dock)',
      'sec.templateHint': 'Click a variable chip to insert at cursor; press Enter or blur to save.',
      'sec.templatePlaceholder': 'Empty = interactive ZCode-style pills; or e.g. ${tps} tok/s | Cache ${cache}% | ${quota}',
      'sec.presets': 'Presets',
      'preset.default': 'Interactive bar (recommended)',
      'preset.zcode': 'ZCode text bar',
      'preset.compact': 'Compact speed + left',
      'preset.perf': 'Classic stats',
      'sec.refreshInterval': 'Background cache TTL',
      'sec.proxyUrl': 'Optional HTTP proxy (for overseas endpoints)',
      'sec.proxyUrlHint': 'Leave empty for direct / HTTPS_PROXY env; e.g. http://127.0.0.1:10808 for Codex/Claude/OpenRouter.',
      'sec.proxyBypass': 'Proxy bypass hosts',
      'sec.proxyBypassHint': 'Comma-separated host suffixes that connect directly instead of via the proxy (mainland-China hosts bypass by default; system NO_PROXY is merged in). Empty = proxy everything.',
      'interval.60': '1 min',
      'interval.180': '3 min',
      'interval.300': '5 min',
      'interval.600': '10 min',
      'interval.900': '15 min',
      'sec.hoverRefresh': 'Hover refresh (off by default, 1 min throttle)',
      'sec.hoverRefreshHint': 'Off by default to prevent hover flicker; click the chip to refresh on demand while normal background polling stays active.',
      'sec.zcodeFallback': 'Read local ZCode OAuth credentials',
      'sec.zcodeFallbackHint': 'Read-only fallback to ~/.zcode/v2/credentials.json when no DSH key is set.',
      'sec.localDiscovery': 'Auto-discover local CLI auth files',
      'sec.localDiscoveryHint': 'Read-only detection of ~/.codex, ~/.claude, ~/.gemini, ~/.copilot, and ~/.workbuddy.',
      'sec.routingMode': 'Provider routing',
      'sec.autoFollow': 'Auto-switch with active session model',
      'sec.autoFollowHint': 'Automatically picks the matching provider adapter whenever you switch models.',
      'sec.pinnedAdapter': 'Pinned adapter (when auto-follow is off)',
      'prov.test': 'Test',
      'prov.testing': 'Testing…',
      'prov.config': 'Configure',
      'prov.close': 'Collapse',
      'prov.saveKey': 'Save key',
      'prov.clearKey': 'Clear key',
      'prov.saveOverride': 'Save overrides',
      'prov.apiKeyLabel': 'Credential secret (stored safely in DSH credentials store)',
      'prov.apiKeyPlaceholder': 'Paste API key or OAuth token…',
      'prov.baseUrlLabel': 'Custom endpoint / Base URL (empty = official default)',
      'prov.patternsLabel': 'Extra model/provider regex patterns (comma-separated)',
      'prov.patternsPlaceholder': 'e.g. my-glm-proxy, custom-glm-.*',
      'prov.extraLabel': 'Extra parameters (JSON object, optional)',
      'prov.extraPlaceholder': 'e.g. {"userId": 12}',
      'prov.extraKeys': 'Allowed keys',
      'prov.extraInvalid': 'Extra parameters must be a JSON object with allowed keys and string or number values',
      'prov.aliasLabel': 'Display name (alias)',
      'prov.aliasHint': 'Defaults to "{name}". Left as it is, nothing is saved; give it another name and the chip, the card and the dropdowns all show the alias.',
      'prov.aliasHintNewapi': 'Without an alias the site\'s own system name is used.',
      'prov.source': 'Detected source',
      'prov.noSource': 'No credentials found',
      'prov.keySaved': 'Saved securely',
      'ext.customTitle': 'Custom relays & gateways (NewAPI / Sub2API / CPA / Custom JSON)',
      'ext.customHint': 'Connect NewAPI, OneAPI, Sub2API, CPA (CLIProxyAPI), OpenRouter, or any JSON endpoint with zero path boilerplate for standard relays.',
      'ext.addCustom': 'Add custom adapter',
      'ext.remove': 'Remove',
      'ext.dropinTitle': 'Drop-in adapter directory (advanced)',
      'ext.dropinHint': 'Drop .mjs files default-exporting { id, name, match, resolveSource, fetch } to add or override any provider.',
      'ext.reloadDropin': 'Reload drop-in adapters',
      'btn.reset': 'Restore defaults',
      'msg.saved': 'Saved and applied live',
      'msg.resetDone': 'Restored defaults',
      'msg.keySaved': 'Credential saved to DSH store',
      'msg.keyCleared': 'Credential cleared',
      'msg.reloaded': 'Drop-in adapters reloaded',
      'tier.verified': 'Verified',
      'tier.official': 'Official',
      'tier.beta': 'Beta',
      'tier.extensible': 'Extensible',
      'tier.custom': 'Custom',
      'tier.dropin': 'Script',
      'tier.plugin': 'Plugin',
      'var.tps': 'Generation speed (tok/s, follows Latest/Session avg setting), e.g. 198',
      'var.tpsLatest': 'Latest single-step generation speed (tok/s), e.g. 198',
      'var.tpsAvg': 'Session average generation speed (tok/s), e.g. 164',
      'var.ttft': 'Average TTFT in seconds, e.g. 3.2',
      'var.cache': 'Prompt cache hit percent without %, e.g. 93',
      'var.input': 'Billed input tokens (compact), e.g. 124.5K',
      'var.output': 'Generated output tokens (compact), e.g. 8.2K',
      'var.turns': 'Completed turns',
      'var.steps': 'Completed steps',
      'var.llm': 'Cumulative LLM time, e.g. 2m10s',
      'var.tool': 'Cumulative tool time, e.g. 42s',
      'var.model': 'Active selected model, e.g. GLM-5.4',
      'var.provider': 'Active provider id, e.g. zai-coding-cn',
      'var.plan': 'Active plan title, e.g. GLM Coding Max · V3',
      'var.tier': 'Active account tier, e.g. Max / Pro / Plus',
      'var.resetCards': 'Available reset cards count, e.g. 2',
      'var.quota': 'Compact quota summary for active model',
      'var.quota5h': '5-hour window used %, e.g. 36%',
      'var.quota7d': 'Weekly window used %, e.g. 74%',
      'var.remain5h': '5-hour window remaining %, e.g. 64%',
      'var.remain7d': 'Weekly window remaining %, e.g. 26%',
      'var.balance': 'Account balance for PAYG providers, e.g. ¥48.20',
    };

    function isZhFallback() {
      const lang = (document.documentElement?.lang || navigator.language || 'zh').toLowerCase();
      return lang.startsWith('zh');
    }

    function createFallbackT(tProp) {
      return (key, vars) => {
        let str = typeof tProp === 'function' ? tProp(key, vars) : null;
        if (!str || str === key) {
          const dict = isZhFallback() ? zh : en;
          str = dict[key] ?? en[key] ?? key;
          if (vars && typeof str === 'string') {
            str = str.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : `{${k}}`));
          }
        }
        return str;
      };
    }

    function isZhLocale(t) {
      if (typeof t === 'function') {
        const lang = t('__lang');
        if (lang === 'zh') return true;
        if (lang === 'en') return false;
      }
      return isZhFallback();
    }

    /* =========================================================================
     * Same-origin HTTP API client (Desktop Electron dsh-app:// & Web Browser)
     * ======================================================================= */
    function resolveApiUrl(subPath) {
      const base = (typeof document !== 'undefined' && document.baseURI) ? document.baseURI : window.location.href;
      try {
        const u = new URL(base);
        const dir = u.pathname.endsWith('/') ? u.pathname : u.pathname.replace(/[^/]*$/, '');
        return new URL(`${dir}${API_BASE_REL}${subPath}`, u.origin).href;
      } catch {
        return `/${API_BASE_REL}${subPath}`;
      }
    }

    async function apiRequest(subPath, opts = {}) {
      const url = resolveApiUrl(subPath);
      const method = opts.method || 'GET';
      const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 15_000;
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = controller ? window.setTimeout(() => controller.abort(), timeoutMs) : null;
      const init = {
        method,
        headers: { accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
      };
      if (opts.body !== undefined || method === 'POST') {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(opts.body !== undefined ? opts.body : {});
      }
      try {
        const res = await fetch(url, init);
        const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
        if (!res.ok || json.ok === false) {
          throw new Error(json.error || `HTTP ${res.status}`);
        }
        return json;
      } catch (err) {
        if (err && err.name === 'AbortError') {
          throw new Error(isZhFallback() ? '请求超时，请点击重试' : 'Request timed out, please retry');
        }
        throw err;
      } finally {
        if (timer !== null) window.clearTimeout(timer);
      }
    }

    /* =========================================================================
     * Formatting & Metrics Utilities
     * ======================================================================= */
    const noopHook = () => undefined;

    const MODEL_COLORS = ['#f59e0b', '#3b82f6', '#10b981', '#06b6d4', '#8b5cf6', '#ec4899', '#ef4444'];
    function modelColor(name) {
      let hash = 0;
      const s = String(name || '');
      for (let i = 0; i < s.length; i++) hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
      return MODEL_COLORS[Math.abs(hash) % MODEL_COLORS.length];
    }

    /**
     * Colors for the models of one view. A model keeps its hash color unless another model of the
     * same view already has it (two names can hash to the same slot); it then takes the next free
     * palette color, so every model of a view can be told apart in lists, legends and stacked bars.
     */
    function makeModelColorMap(modelNames = []) {
      const colors = new Map();
      const taken = new Set();
      for (const raw of modelNames) {
        const name = String(raw || '');
        if (!name || colors.has(name)) continue;
        let color = modelColor(name);
        if (taken.has(color)) {
          const free = MODEL_COLORS.find((c) => !taken.has(c));
          if (free) color = free;
        }
        colors.set(name, color);
        taken.add(color);
      }
      return (name) => colors.get(String(name || '')) || modelColor(name);
    }

    /** What an adapter is called in lists: the name typed under its `displayName`, else its own. */
    const adapterLabel = (a) => (a?.override?.extra?.displayName ? String(a.override.extra.displayName) : a?.name) || '';

    function pad2(n) { return n < 10 ? `0${n}` : String(n); }

    function formatDateTime(ts) {
      if (!ts) return '';
      const d = typeof ts === 'number' ? new Date(ts) : new Date(String(ts));
      if (Number.isNaN(d.getTime())) return String(ts);
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    }

    function formatShortMonthDayTime(ts) {
      if (!ts) return '';
      const d = typeof ts === 'number' ? new Date(ts) : new Date(String(ts));
      if (Number.isNaN(d.getTime())) return String(ts);
      return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    }

    /**
     * Countdown-first reset display: returns `{ countdown, exact }` so UI shows
     * e.g. `3h12m后重置` prominently and `12/19 12:56` quietly alongside.
     */
    function formatResetCountdown(resetsAt, nowMs, zhFlag, isExpiry = false) {
      if (!resetsAt) return null;
      const ms = typeof resetsAt === 'number' ? resetsAt : Date.parse(String(resetsAt));
      if (!Number.isFinite(ms)) return { countdown: '', exact: String(resetsAt) };
      const exact = formatShortMonthDayTime(ms);
      const diff = ms - (Number(nowMs) || Date.now());
      const action = isExpiry ? (zhFlag ? '到期' : 'exp') : (zhFlag ? '重置' : 'reset');
      if (diff <= 0) {
        return { countdown: zhFlag ? (isExpiry ? '已到期' : '待刷新') : (isExpiry ? 'Expired' : 'Due'), exact };
      }
      const totalMin = Math.floor(diff / 60_000);
      if (totalMin < 1) {
        return { countdown: zhFlag ? `即将${action}` : `<1m to ${action}`, exact };
      }
      if (totalMin < 60) {
        return { countdown: zhFlag ? `${totalMin}m后${action}` : `${totalMin}m to ${action}`, exact };
      }
      const hours = Math.floor(totalMin / 60);
      const mins = totalMin % 60;
      if (hours < 24) {
        return {
          countdown: zhFlag ? `${hours}h${mins > 0 ? `${mins}m` : ''}后${action}` : `${hours}h${mins > 0 ? `${mins}m` : ''} to ${action}`,
          exact,
        };
      }
      const days = Math.floor(hours / 24);
      const remH = hours % 24;
      return {
        countdown: zhFlag ? `${days}天${remH > 0 ? `${remH}时` : ''}后${action}` : `${days}d${remH > 0 ? `${remH}h` : ''} to ${action}`,
        exact,
      };
    }

    function cacheHitTier(pct) {
      const n = Number(pct);
      if (!Number.isFinite(n)) return 'neutral';
      if (n >= 90) return 'excellent';
      if (n >= 70) return 'good';
      if (n >= 40) return 'fair';
      return 'low';
    }

    function formatCachePct2(pct) {
      const n = Number(pct);
      if (!Number.isFinite(n)) return '—';
      return `${n.toFixed(2)}%`;
    }

    function isAutoRedeemActiveForAdapter(settings, adapterId = '') {
      const rule = settings?.autoRedeem;
      if (!rule || rule.enabled !== true || !(Number(rule.confirmedAt) > 0)) return false;
      if (!Array.isArray(rule.adapterIds) || rule.adapterIds.length === 0) return true;
      return Boolean(adapterId) && rule.adapterIds.includes(adapterId);
    }

    function formatFullDateTimeSec(ts, zhFlag = true) {
      if (!ts) return '';
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) return '';
      if (zhFlag) {
        return `${d.getFullYear()}年${pad2(d.getMonth() + 1)}月${pad2(d.getDate())}日 ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
      }
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
    }

    function formatTimeSpanRange(startTs, endTs) {
      if (!startTs && !endTs) return '';
      const fmt = (ms) => {
        const d = new Date(ms);
        if (Number.isNaN(d.getTime())) return '';
        return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
      };
      if (startTs && endTs) return `${fmt(startTs)} – ${fmt(endTs)}`;
      return fmt(startTs || endTs);
    }

    function formatShortTimeSec(ts) {
      if (!ts) return '';
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) return '';
      return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
    }

    function formatShortTime(ts) {
      if (!ts) return '';
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) return '';
      return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    }

    function formatCount(n) {
      if (typeof n !== 'number' || !Number.isFinite(n)) return '';
      return Math.round(n).toLocaleString();
    }

    function formatCurrencyAmount(amount, currency) {
      const num = Number(amount);
      if (!Number.isFinite(num)) return '';
      const fixed = num >= 100 ? num.toFixed(1) : num.toFixed(2);
      if (currency === 'CNY' || currency === 'RMB') return `¥${fixed}`;
      if (currency === 'USD') return `$${fixed}`;
      if (currency === 'EUR') return `€${fixed}`;
      return `${fixed} ${currency || ''}`.trim();
    }

    function tierForUsedPercent(usedPct) {
      const n = Number(usedPct);
      if (!Number.isFinite(n)) return 'neutral';
      if (n >= 85) return 'high';
      if (n >= 60) return 'mid';
      return 'low';
    }

    function tierForBalance(amount) {
      const n = Number(amount);
      if (!Number.isFinite(n)) return 'neutral';
      if (n <= 1) return 'high';
      if (n <= 10) return 'mid';
      return 'low';
    }

    function tierForTps(tps) {
      const n = Number(tps);
      if (!Number.isFinite(n) || n <= 0) return 'neutral';
      if (n >= 70) return 'low';
      if (n >= 40) return 'mid';
      return 'high';
    }

    function formatTokens(value, zhFlag = false) {
      const v = Number(value) || 0;
      if (zhFlag) {
        if (v >= 1e8) return `${(v / 1e8).toFixed(2)}亿`;
        if (v >= 1e4) {
          const w = v / 1e4;
          return w >= 100 ? `${Math.round(w)}万` : `${(Math.round(w * 10) / 10)}万`;
        }
        if (v >= 1e3) return `${(Math.round((v / 1e3) * 10) / 10)}K`;
        return String(Math.round(v));
      }
      const scaled = (item) => (item >= 100 ? String(Math.round(item)) : String(Math.round(item * 10) / 10));
      if (v < 1000) return String(Math.round(v));
      if (v < 1e6) return `${scaled(v / 1000)}K`;
      if (v < 1e9) return `${scaled(v / 1e6)}M`;
      return `${scaled(v / 1e9)}B`;
    }

    function formatCompactDuration(ms) {
      const v = Number(ms) || 0;
      if (v <= 0) return '';
      if (v < 1000) return `${Math.round(v)}ms`;
      const sec = v / 1000;
      if (sec < 60) return `${Math.round(sec * 10) / 10}s`;
      const whole = Math.round(sec);
      if (whole < 3600) {
        const m = Math.floor(whole / 60);
        const s = whole % 60;
        return m >= 10 || s === 0 ? `${m}m` : `${m}m${s}s`;
      }
      return `${Math.floor(whole / 3600)}h${Math.floor((whole % 3600) / 60)}m`;
    }

    let FieldMenu;
    try { FieldMenu = require('@deepseek-ai/dsh-client-ui-primitives').Menu; } catch { /* older clients */ }
    const MenuField = FieldMenu ? MenuFieldButton : 'select';
    const FIELD_LIST = '.dqs-field-list';

    // Portal events reach document outside the panel. Let Menu handle the first Escape.
    function shouldDismissPanel(event) {
      return event.key === 'Escape' && !event.defaultPrevented && !document.querySelector(FIELD_LIST);
    }

    function isPanelTarget(target, anchor, panel) {
      return !!(target?.closest?.(FIELD_LIST) || anchor?.contains(target) || panel?.contains(target));
    }

    function MenuFieldButton({ children, value, disabled, onChange, onFocus, onBlur, onMouseDown, className = '', ...attrs }) {
      const anchorRef = React.useRef(null);
      const [expanded, setExpanded] = React.useState(false);
      const close = React.useCallback(() => setExpanded(false), []);
      const items = React.Children.toArray(children).filter(React.isValidElement).map(({ props }, index) => ({
        id: `field-${index}`, label: props.children, value: String(props.value ?? props.children), disabled: !!props.disabled,
      }));
      const selected = items.find(item => item.value === String(value)) ?? items[0];
      const inactive = disabled || !items.length;
      const open = expanded && !inactive;
      // Hold the hover popover while focus moves from the button into the portal.
      React.useEffect(() => {
        if (inactive) close();
        if (!open) return;
        onFocus?.();
        return () => onBlur?.();
      }, [open, inactive, close]);

      const anchor = h('button', {
        ...attrs, ref: anchorRef, type: 'button', disabled: inactive,
        className: `${className} dqs-field-button`, 'aria-haspopup': 'menu', 'aria-expanded': open,
        onClick: e => { e.stopPropagation(); setExpanded(!open); },
        onKeyDown: e => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            setExpanded(true);
          }
        },
      }, h('span', null, selected?.label));
      return h(FieldMenu, {
        open, anchor, anchorRef, items, selectedId: selected?.id, onClose: close,
        compact: true, portal: true, minWidthFromAnchor: true, maxVisibleRows: 8,
        className: 'dqs-field-wrap', listClassName: FIELD_LIST.slice(1),
        onSelect: id => {
          const item = items.find(entry => entry.id === id);
          close();
          if (inactive || !item || item.disabled || item.value === String(value)) return;
          const field = { value: item.value };
          onChange?.({ target: field, currentTarget: field });
        },
      });
    }

    function formatDuration(ms) {
      const v = Number(ms) || 0;
      if (v <= 0) return '0s';
      if (v < 1000) return `${Math.round(v)}ms`;
      const seconds = v / 1000;
      if (seconds < 60) return `${Math.round(seconds * 10) / 10}s`;
      const whole = Math.round(seconds);
      if (whole < 3600) return `${Math.floor(whole / 60)}m${whole % 60}s`;
      return `${Math.floor(whole / 3600)}h${Math.floor((whole % 3600) / 60)}m`;
    }

    function formatSecondsNumber(ms) {
      const seconds = ms / 1000;
      if (seconds < 60) return String(Math.round(seconds * 10) / 10);
      return String(Math.round(seconds));
    }

    function formatTps(value) {
      const clamped = Math.max(0, Number(value) || 0);
      return String(Math.round(clamped * 10) / 10);
    }

    function formatTpsInt(value) {
      const clamped = Math.max(0, Number(value) || 0);
      return clamped >= 10 ? String(Math.round(clamped)) : String(Math.round(clamped * 10) / 10);
    }

    function billedInputTokens(usage) {
      if (!usage) return 0;
      return (usage.uncachedInputTokens || 0) + (usage.cacheReadTokens || 0) + (usage.cacheWriteTokens || 0);
    }

    function cacheHitPercent(usage) {
      if (!usage) return null;
      const denom = billedInputTokens(usage);
      if (denom <= 0) return null;
      const pct = ((usage.cacheReadTokens || 0) / denom) * 100;
      if (pct >= 99.95 && (usage.uncachedInputTokens || 0) + (usage.cacheWriteTokens || 0) > 0) return '99.9';
      return String(Math.round(pct));
    }

    function deriveStatsFromNodes(nodes) {
      const turns = new Set();
      let steps = 0;
      let llmMs = 0;
      let toolMs = 0;
      let ttftMs = 0;
      let ttftSteps = 0;
      let decodeMs = 0;
      let decodeTokens = 0;
      let latestTps = null;
      let toolCalls = 0;
      let toolErrors = 0;
      for (const node of nodes || []) {
        if (node.kind === 'tool-result') {
          toolCalls += 1;
          if (node.isError) toolErrors += 1;
          if (node.callTime != null) toolMs += Math.max(0, node.time - node.callTime);
          continue;
        }
        if (node.kind !== 'assistant') continue;
        turns.add(node.turn);
        steps += 1;
        const timing = node.timing;
        if (timing && timing.stepStartTime != null && timing.completedTime != null) {
          llmMs += Math.max(0, timing.completedTime - timing.stepStartTime);
        }
        if (timing && timing.stepStartTime != null && timing.firstTokenTime != null) {
          ttftMs += Math.max(0, timing.firstTokenTime - timing.stepStartTime);
          ttftSteps += 1;
        }
        const outTok = typeof node.usage?.outputTokens === 'number' ? node.usage.outputTokens : null;
        if (timing && timing.firstTokenTime != null && timing.completedTime != null && outTok != null && outTok > 0) {
          const stepDecodeMs = Math.max(0, timing.completedTime - timing.firstTokenTime);
          if (stepDecodeMs >= 50) {
            const stepTps = outTok / (stepDecodeMs / 1000);
            if (Number.isFinite(stepTps) && stepTps > 0 && stepTps < 2000) {
              decodeMs += stepDecodeMs;
              decodeTokens += outTok;
              latestTps = stepTps;
            }
          }
        }
      }
      return { turns: turns.size, steps, llmMs, toolMs, ttftMs, ttftSteps, decodeMs, decodeTokens, latestTps, toolCalls, toolErrors };
    }

    function formatCompactQuota(snapshot, mode, zhFlag) {
      if (!snapshot) return '';
      if (snapshot.status === 'telemetry' && snapshot.telemetry) {
        const shortName = snapshot.shortName || snapshot.adapterName || '';
        const tok = snapshot.telemetry.todayTokens || 0;
        if (tok > 0) return `${shortName} ${zhFlag ? '今日' : 'Today'} ${formatTokens(tok, zhFlag)}`;
        return `${shortName} ${zhFlag ? '已连接' : 'Connected'}`;
      }
      if (snapshot.status !== 'ok') return '';
      if (snapshot.windows && snapshot.windows.length > 0) {
        return snapshot.windows.slice(0, 2).map((w) => {
          const lbl = zhFlag ? w.shortLabel : (w.shortLabelEn || w.shortLabel);
          const u = Math.round(w.usedPercent);
          const r = Math.round(w.remainingPercent);
          if (mode === 'remaining') return zhFlag ? `${lbl}剩 ${r}%` : `${lbl} ${r}% left`;
          if (mode === 'both') return zhFlag ? `${lbl} ${u}%/余${r}%` : `${lbl} ${u}%/${r}%`;
          return `${lbl} ${u}%`;
        }).join(' | ');
      }
      if (snapshot.balance) {
        return formatCurrencyAmount(snapshot.balance.amount, snapshot.balance.currency);
      }
      return '';
    }

    function formatPlanHeadline(snapshot) {
      if (!snapshot) return '';
      const pl = snapshot.plan;
      if (pl && (pl.productName || pl.version)) {
        return [pl.productName, pl.version].filter(Boolean).join(' · ');
      }
      return snapshot.adapterName || '';
    }

    function renderTemplateString(template, { stats, usage, modelInfo, snapshot, displayMode, speedMode, latestTps, avgTps, zhFlag }) {
      const values = {
        turns: '', steps: '', llm: '', tool: '', ttft: '',
        tps: '', tpsLatest: '', tpsAvg: '',
        cache: '', input: '', output: '',
        model: '', provider: '', plan: '', tier: '', resetCards: '', quota: '',
        quota5h: '', quota7d: '', remain5h: '', remain7d: '', balance: '',
      };
      const effAvg = avgTps ?? (stats && stats.decodeMs > 0 ? stats.decodeTokens / (stats.decodeMs / 1000) : null);
      const effLatest = latestTps ?? stats?.latestTps ?? null;
      const effPrimary = speedMode === 'average' ? (effAvg ?? effLatest) : (effLatest ?? effAvg);
      if (stats) {
        values.turns = String(stats.turns);
        values.steps = String(stats.steps);
        values.llm = stats.llmMs > 0 ? formatDuration(stats.llmMs) : '';
        values.tool = stats.toolMs > 0 ? formatDuration(stats.toolMs) : '';
        values.ttft = stats.ttftSteps > 0 ? formatSecondsNumber(stats.ttftMs / stats.ttftSteps) : '';
      }
      values.tps = effPrimary != null ? formatTpsInt(effPrimary) : '';
      values.tpsLatest = effLatest != null ? formatTpsInt(effLatest) : '';
      values.tpsAvg = effAvg != null ? formatTpsInt(effAvg) : '';
      if (usage) {
        values.cache = cacheHitPercent(usage) ?? '';
        values.input = formatTokens(billedInputTokens(usage), false);
        values.output = formatTokens(usage.outputTokens || 0, false);
      }
      values.model = modelInfo?.displayName || modelInfo?.model || snapshot?.activeModel || '';
      values.provider = modelInfo?.provider || snapshot?.activeProvider || '';
      values.plan = formatPlanHeadline(snapshot);
      values.tier = snapshot?.plan?.tierLabel || snapshot?.plan?.level || '';
      values.resetCards = snapshot?.resetCards != null ? String(snapshot.resetCards.available ?? 0) : '';
      values.quota = formatCompactQuota(snapshot, displayMode, zhFlag);

      const w5 = snapshot?.windows?.find((w) => w.id === 'fiveHour') || snapshot?.windows?.[0];
      const w7 = snapshot?.windows?.find((w) => w.id === 'weekly') || snapshot?.windows?.[1];
      values.quota5h = w5 ? `${Math.round(w5.usedPercent)}%` : '';
      values.quota7d = w7 ? `${Math.round(w7.usedPercent)}%` : '';
      values.remain5h = w5 ? `${Math.round(w5.remainingPercent)}%` : '';
      values.remain7d = w7 ? `${Math.round(w7.remainingPercent)}%` : '';
      values.balance = snapshot?.balance ? formatCurrencyAmount(snapshot.balance.amount, snapshot.balance.currency) : '';

      return template.replace(/\$\{([a-zA-Z0-9]+)\}/g, (whole, key) => (key in values ? values[key] : whole));
    }

    function shiftMonth(monthStr, delta) {
      const [y, m] = monthStr.split('-').map(Number);
      const d = new Date(y, m - 1 + delta, 1);
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
    }

    function currentMonthStr() {
      const d = new Date();
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
    }

    /* =========================================================================
     * Shared Reactive Client Store
     * ======================================================================= */
    const DEFAULT_DOCK_ITEMS = Object.freeze({
      speed: true,
      ttft: true,
      session: true,
      cache: true,
      counts: true,
      durations: true,
      today: true,
      total: false,
      tools: true,
    });

    const DEFAULT_AUTO_REDEEM = Object.freeze({
      enabled: false,
      thresholdRemainingPct: 5.0,
      minMinutesBeforeReset: 15,
      windowScope: 'fiveHour',
      cooldownSec: 300,
      maxPerDay: 3,
      adapterIds: [],
      confirmedAt: 0,
    });

    const DEFAULT_PRICING = Object.freeze({
      currency: 'CNY',
      usdToCnyRate: 7.25,
      discountMultiplier: 1.0,
      dailyBudget: 0,
      monthlyBudget: 0,
    });

    const DEFAULT_ALERTS = Object.freeze({
      enabled: true,
      lowRemainingPct: 15,
      lowBalanceAmount: 0,
      resetReadyNotice: true,
    });

    const DEFAULT_CLIENT_SETTINGS = Object.freeze({
      enabled: true,
      chipPlacement: 'composer',
      quotaDisplayMode: 'used',
      speedDisplayMode: 'latest',
      statusbarEnabled: true,
      turnRateLineEnabled: true,
      turnRateCompact: false,
      replaceNativeStats: true,
      hideExternalStatsConfig: true,
      dockItems: DEFAULT_DOCK_ITEMS,
      template: '',
      autoFollowModel: true,
      pinnedAdapterId: '',
      proxyUrl: '',
      proxyBypass: '',
      issueReportEnabled: true,
      refreshIntervalSec: 300,
      hoverRefreshEnabled: false,
      zcodeCredentialsFallback: true,
      localCliAutoDiscovery: true,
      autoRedeem: DEFAULT_AUTO_REDEEM,
      pricing: DEFAULT_PRICING,
      alerts: DEFAULT_ALERTS,
      disabledAdapters: [],
      providerOverrides: {},
      customAdapters: [],
    });

    function convertEstCost(cnyAmount, pricing) {
      const p = pricing && typeof pricing === 'object' ? pricing : DEFAULT_PRICING;
      const mult = Number.isFinite(Number(p.discountMultiplier)) && Number(p.discountMultiplier) > 0
        ? Number(p.discountMultiplier)
        : 1.0;
      const currency = p.currency === 'USD' ? 'USD' : 'CNY';
      const rate = Number.isFinite(Number(p.usdToCnyRate)) && Number(p.usdToCnyRate) > 0
        ? Number(p.usdToCnyRate)
        : 7.25;
      const raw = Math.max(0, Number(cnyAmount) || 0) * mult;
      const amount = currency === 'USD' ? raw / rate : raw;
      return { amount, currency, symbol: currency === 'USD' ? '$' : '¥' };
    }

    function formatEstCost(cnyAmount, pricing, { showSmall = false } = {}) {
      const { amount, symbol } = convertEstCost(cnyAmount, pricing);
      if (!(amount > 0)) return `${symbol}0.00`;
      if (showSmall && amount < 0.01) return `<${symbol}0.01`;
      return `${symbol}${amount.toFixed(2)}`;
    }

    function evaluateQuotaAlerts(prevSnap, nextSnap, alertsCfg, zhFlag = false, pricingCfg = DEFAULT_PRICING) {
      const cfg = alertsCfg && typeof alertsCfg === 'object' ? alertsCfg : DEFAULT_ALERTS;
      if (cfg.enabled === false || !nextSnap || nextSnap.status !== 'ok') {
        return { lowAlerts: [], resetNotices: [] };
      }
      const pCfg = pricingCfg && typeof pricingCfg === 'object' ? pricingCfg : DEFAULT_PRICING;
      const targetCur = pCfg.currency === 'USD' ? 'USD' : 'CNY';
      const fxRate = Number.isFinite(Number(pCfg.usdToCnyRate)) && Number(pCfg.usdToCnyRate) > 0
        ? Number(pCfg.usdToCnyRate)
        : 7.25;
      const lowAlerts = [];
      const resetNotices = [];
      const adapterName = nextSnap.shortName || nextSnap.adapterName || nextSnap.adapterId || 'Quota';
      const lowPct = Number(cfg.lowRemainingPct) || 0;
      const lowBal = Number(cfg.lowBalanceAmount) || 0;
      const isUnlimited = nextSnap.plan?.level === 'unlimited';

      if (!isUnlimited && lowPct > 0 && Array.isArray(nextSnap.windows)) {
        for (const w of nextSnap.windows) {
          if (!w || !Number.isFinite(w.remainingPercent)) continue;
          if (w.remainingPercent <= lowPct) {
            const wLabel = zhFlag ? (w.label || w.id || '') : (w.labelEn || w.label || w.id || '');
            lowAlerts.push({
              key: `low:${nextSnap.adapterId}:${w.id || wLabel}`,
              adapterId: nextSnap.adapterId,
              text: zhFlag
                ? `${adapterName} ${wLabel}余量仅剩 ${Math.round(w.remainingPercent)}%（低于 ${lowPct}% 预警线）`
                : `${adapterName} ${wLabel} remaining ${Math.round(w.remainingPercent)}% (below ${lowPct}% alert)`,
            });
          }
        }
      }

      if (lowBal > 0 && nextSnap.balance && Number.isFinite(nextSnap.balance.amount)) {
        const balCur = String(nextSnap.balance.currency || '').toUpperCase();
        // Convert balance into the user's configured display currency before comparing.
        let comparable = null;
        if (!balCur || balCur === targetCur) {
          comparable = nextSnap.balance.amount;
        } else if (balCur === 'USD' && targetCur === 'CNY') {
          comparable = nextSnap.balance.amount * fxRate;
        } else if ((balCur === 'CNY' || balCur === 'RMB') && targetCur === 'USD') {
          comparable = nextSnap.balance.amount / fxRate;
        }
        if (comparable !== null && comparable <= lowBal) {
          const balStr = formatCurrencyAmount(nextSnap.balance.amount, nextSnap.balance.currency);
          const threshStr = `${targetCur === 'USD' ? '$' : '¥'}${lowBal}`;
          lowAlerts.push({
            key: `lowbal:${nextSnap.adapterId}`,
            adapterId: nextSnap.adapterId,
            text: zhFlag
              ? `${adapterName} 余额偏低：${balStr}（低于阈值 ${threshStr}）`
              : `${adapterName} low balance: ${balStr} (below ${threshStr})`,
          });
        }
      }

      if (cfg.resetReadyNotice !== false && prevSnap && prevSnap.status === 'ok'
        && prevSnap.adapterId === nextSnap.adapterId
        && Array.isArray(prevSnap.windows) && Array.isArray(nextSnap.windows)) {
        for (const w of nextSnap.windows) {
          if (!w || !Number.isFinite(w.remainingPercent) || w.remainingPercent < 95) continue;
          const prevW = prevSnap.windows.find((pw) => pw && (pw.id ? pw.id === w.id : pw.label === w.label));
          if (!prevW || !Number.isFinite(prevW.remainingPercent)) continue;
          const resetChanged = prevW.resetsAt && w.resetsAt && prevW.resetsAt !== w.resetsAt;
          if (prevW.remainingPercent < 50 || (resetChanged && prevW.remainingPercent < 80)) {
            const wLabel = zhFlag ? (w.label || w.id || '') : (w.labelEn || w.label || w.id || '');
            resetNotices.push({
              key: `reset:${nextSnap.adapterId}:${w.id || wLabel}:${w.resetsAt || nextSnap.fetchedAt}`,
              adapterId: nextSnap.adapterId,
              text: zhFlag
                ? `${adapterName} ${wLabel}已重置恢复至 ${Math.round(w.remainingPercent)}%`
                : `${adapterName} ${wLabel} reset to ${Math.round(w.remainingPercent)}%`,
            });
          }
        }
      }

      return { lowAlerts, resetNotices };
    }

    function buildAnalyticsCsv(data, pricing) {
      const esc = (v) => {
        let s = String(v ?? '');
        // Neutralize spreadsheet formula injection (=, +, -, @, leading tab/CR) on text cells.
        if (typeof v === 'string' && /^[\t\r]*[=+\-@]/.test(s)) {
          s = `'${s}`;
        }
        return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const cur = pricing?.currency === 'USD' ? 'USD' : 'CNY';
      const rows = [];
      const sum = data?.summary || {};
      rows.push(['Section', 'Name', 'Requests', 'TotalTokens', 'CacheRead', 'CacheHitPct', `EstCost(${cur})`, `CacheSaved(${cur})`, 'AvgTps']);
      rows.push([
        'summary',
        `${data?.scope || 'all'}:${data?.range || 'all'}`,
        sum.requests || 0,
        sum.totalTokens || 0,
        sum.cacheRead || 0,
        sum.cacheHitPercentExact ?? sum.cacheHitPercent ?? '',
        convertEstCost(sum.estCostCny || 0, pricing).amount.toFixed(2),
        convertEstCost(sum.cacheSavedCny || 0, pricing).amount.toFixed(2),
        sum.avgTps ?? '',
      ]);
      for (const m of data?.modelsBreakdown || []) {
        rows.push([
          'model',
          m.model,
          m.requests || 0,
          m.totalTokens || 0,
          '',
          m.cacheHitPercentExact ?? m.cacheHitPercent ?? '',
          convertEstCost(m.estCostCny || 0, pricing).amount.toFixed(2),
          convertEstCost(m.cacheSavedCny || 0, pricing).amount.toFixed(2),
          m.avgTps ?? '',
        ]);
      }
      for (const p of data?.projectBreakdown || []) {
        rows.push([
          'project',
          p.cwd || p.label,
          p.requests || 0,
          p.totalTokens || 0,
          p.cacheRead || 0,
          p.cacheHitPercent ?? '',
          convertEstCost(p.estCostCny || 0, pricing).amount.toFixed(2),
          convertEstCost(p.cacheSavedCny || 0, pricing).amount.toFixed(2),
          p.avgTps ?? '',
        ]);
      }
      return '\uFEFF' + rows.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
    }

    function downloadTextFile(filename, content, mime = 'text/plain;charset=utf-8') {
      if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') return;
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    const DATA_AFFECTING_KEYS = new Set([
      'autoFollowModel',
      'pinnedAdapterId',
      'proxyUrl',
      'proxyBypass',
      'zcodeCredentialsFallback',
      'localCliAutoDiscovery',
      'autoRedeem',
      'disabledAdapters',
      'providerOverrides',
      'customAdapters',
    ]);

    // The host accepts writes only from loopback or the desktop app. Remote views
    // overlay a small set of presentation fields; never persist the full settings.
    const browserDisplayOnly=!!window.location && /^https?:$/.test(window.location.protocol) && !['localhost','127.0.0.1','[::1]'].includes(window.location.hostname);
    const dockPrefsKey='dqs.remote-display.v1';
    function displayPrefs(data){
      const result={};
      for(const key of ['statusbarEnabled','turnRateLineEnabled','turnRateCompact','replaceNativeStats','hideExternalStatsConfig'])if(typeof data?.[key]==='boolean')result[key]=data[key];
      for(const [key,values] of Object.entries({speedDisplayMode:['average','latest'],quotaDisplayMode:['used','remaining','both'],chipPlacement:['hidden','both','dock','composer']}))if(values.includes(data?.[key]))result[key]=data[key];
      if(typeof data?.template==='string')result.template=data.template.slice(0,600);
      if(data?.dockItems)result.dockItems=Object.fromEntries(Object.keys(DEFAULT_DOCK_ITEMS).filter(k=>typeof data.dockItems[k]==='boolean').map(k=>[k,data.dockItems[k]]));
      return result;
    }
    function loadDisplayPrefs(){
      try{return browserDisplayOnly?displayPrefs(JSON.parse(window.localStorage.getItem(dockPrefsKey))):{}}catch{return {}}
    }
    function displayNotice(state) {
      const zh = isZhFallback();
      if (state.dockError) return h('span', { role: 'alert' }, zh ? '底栏设置未保存，请重试' : 'Dock settings not saved. Please retry.');
      if (!browserDisplayOnly) return null;
      const text = state.displayTemporary
        ? (zh ? '仅本页生效，浏览器未能保存。' : 'Storage unavailable. Changes apply to this page only.')
        : (zh ? '显示偏好仅保存在此浏览器。' : 'Display preferences apply to this browser only.');
      return h('span', { className: 'dqs-hint' }, text);
    }

    function mergeClientSettings(raw) {
      const s = raw && typeof raw === 'object' ? raw : {};
      return {
        ...DEFAULT_CLIENT_SETTINGS,
        ...s,
        dockItems: { ...DEFAULT_DOCK_ITEMS, ...(s.dockItems && typeof s.dockItems === 'object' ? s.dockItems : {}) },
        autoRedeem: { ...DEFAULT_AUTO_REDEEM, ...(s.autoRedeem && typeof s.autoRedeem === 'object' ? s.autoRedeem : {}) },
        pricing: { ...DEFAULT_PRICING, ...(s.pricing && typeof s.pricing === 'object' ? s.pricing : {}) },
        alerts: { ...DEFAULT_ALERTS, ...(s.alerts && typeof s.alerts === 'object' ? s.alerts : {}) },
      };
    }

    function patchAffectsData(patch) {
      if (!patch || typeof patch !== 'object') return false;
      return Object.keys(patch).some((k) => DATA_AFFECTING_KEYS.has(k));
    }

    /* =========================================================================
     * Live generation speed
     *
     * While a model step is streaming the host estimates tokens/s from the
     * streamed characters (see src/host/live-speed.js) and pushes it over SSE;
     * a connection that cannot stream falls back to short polling.
     * ======================================================================= */
    const liveSpeedCache = new Map();
    const liveSpeedSubs = new Map();

    function readLiveSpeed(sessionId) {
      return liveSpeedCache.get(sessionId) || null;
    }

    function subscribeLiveSpeed(sessionId, onChange) {
      if (!sessionId) return () => {};
      let entry = liveSpeedSubs.get(sessionId);
      if (!entry) {
        entry = { listeners: new Set(), source: null, timer: null, errors: 0, close: null };
        liveSpeedSubs.set(sessionId, entry);
        const emit = (snap) => {
          if (!snap || typeof snap !== 'object' || !snap.ok) return;
          liveSpeedCache.set(sessionId, snap);
          for (const listener of [...entry.listeners]) {
            try { listener(); } catch {}
          }
        };
        const poll = async () => {
          try {
            emit(await apiRequest(`/live-speed?sessionId=${encodeURIComponent(sessionId)}`));
          } catch {}
        };
        const startPolling = () => {
          if (entry.timer !== null) return;
          entry.timer = window.setInterval(poll, 400);
          void poll();
        };
        entry.close = () => {
          if (entry.source) {
            try { entry.source.close(); } catch {}
            entry.source = null;
          }
          if (entry.timer !== null) {
            window.clearInterval(entry.timer);
            entry.timer = null;
          }
        };
        if (typeof EventSource === 'function') {
          try {
            const source = new EventSource(resolveApiUrl(`/live-speed?sessionId=${encodeURIComponent(sessionId)}&stream=1`));
            entry.source = source;
            source.onmessage = (event) => {
              entry.errors = 0;
              try { emit(JSON.parse(event.data)); } catch {}
            };
            // A proxy that buffers the stream would make EventSource reconnect forever:
            // after a few failures stop streaming and poll instead.
            source.onerror = () => {
              entry.errors += 1;
              if (entry.errors < 3) return;
              try { source.close(); } catch {}
              entry.source = null;
              startPolling();
            };
          } catch {
            startPolling();
          }
        } else {
          startPolling();
        }
      }
      entry.listeners.add(onChange);
      return () => {
        entry.listeners.delete(onChange);
        if (entry.listeners.size === 0 && liveSpeedSubs.get(sessionId) === entry) {
          liveSpeedSubs.delete(sessionId);
          liveSpeedCache.delete(sessionId);
          if (entry.close) entry.close();
        }
      };
    }

    /** Live estimate for a session while a model step is streaming; `live` is false when idle. */
    function useLiveSpeed(sessionId) {
      const subscribe = React.useCallback((onChange) => subscribeLiveSpeed(sessionId, onChange), [sessionId]);
      const getSnapshot = React.useCallback(() => readLiveSpeed(sessionId), [sessionId]);
      return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    }

    // Only the visibility flag is persisted. Never cache session readings in storage.
    function createDockDisplay() {
      const key = `${PLUGIN_ID}:showGear`;
      let gear = true;
      try { gear = window.localStorage.getItem(key) !== 'false'; } catch {}
      let value = { gear, dock: null };
      const listeners = new Set();
      function update(next) {
        value = next;
        for (const notify of listeners) notify();
      }
      return {
        getSnapshot: () => value,
        subscribe(notify) {
          listeners.add(notify);
          return () => listeners.delete(notify);
        },
        setDock(dock) {
          if (dock !== value.dock) update({ ...value, dock });
        },
        setGear(visible) {
          try { window.localStorage.setItem(key, String(visible)); } catch {}
          update({ ...value, gear: visible });
        },
      };
    }

    class ClientQuotaStore {
      constructor() {
        this.dockDisplay = createDockDisplay();
        this.listeners = new Set();
        this.state = {
          settingsLoaded: false,
          settings: DEFAULT_CLIENT_SETTINGS,
          defaultModel: null,
          adapters: [],
          adaptersLoaded: false,
          // Keys an adapter's `extra` settings accept; the host sends the list with the settings.
          extraKeys: [],
          dropinDir: '',
          dropinErrors: [],
          dshProviders: [],
          dshConfiguredProviders: [],
          thirdPartyCatalogCount: 42,
          snapshots: {},
          loading: {},
          manualPeekAdapterId: '',
          dockSummaryByKey: {},
        };
        this.inflight = new Map();
        this.reqSeq = new Map();
        this.activeKeys = new Map();
        this.activeDockKeys = new Map();
        this.pollTimer = null;
      }

      getSnapshot = () => this.state;

      subscribe = (listener) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      };

      setState(updater) {
        const next = typeof updater === 'function' ? updater(this.state) : { ...this.state, ...updater };
        if (next === this.state) return;
        this.state = next;
        for (const fn of this.listeners) {
          try { fn(); } catch {}
        }
      }

      keyFor(provider, model, adapterId = '') {
        return JSON.stringify([provider || '', model || '', adapterId || '']);
      }

      refetchAllActive(reason = 'poll') {
        for (const meta of this.activeKeys.values()) {
          void this.fetchQuota(meta.provider, meta.model, meta.adapterId, reason);
        }
      }

      refetchAllDockSummaries() {
        for (const meta of this.activeDockKeys.values()) {
          void this.fetchDockSummary(meta.sessionId, meta.cwd);
        }
      }

      start() {
        void this.loadSettings();
        this.pollTimer = window.setInterval(() => {
          if (document.visibilityState === 'hidden') return;
          if (!this.state.settings.enabled) return;
          this.refetchAllActive('poll');
          this.refetchAllDockSummaries();
        }, 30_000);
        return () => {
          if (this.pollTimer !== null) {
            window.clearInterval(this.pollTimer);
            this.pollTimer = null;
          }
        };
      }

      async loadSettings() {
        const revision = this.dockRevision;
        try {
          const res = await apiRequest('/settings');
          this.setState((prev) => ({
            ...prev,
            settingsLoaded: true,
            settings: this.acceptSettings(res.settings, revision),
            defaultModel: res.defaultModel || prev.defaultModel,
            extraKeys: Array.isArray(res.extraKeys) && res.extraKeys.length ? res.extraKeys : prev.extraKeys,
          }));
        } catch {}
      }

      async loadAdapters() {
        const revision = this.dockRevision;
        try {
          const res = await apiRequest('/adapters');
          this.setState((prev) => ({
            ...prev,
            adapters: Array.isArray(res.adapters) ? res.adapters : [],
            adaptersLoaded: true,
            dropinDir: res.dropinDir || '',
            dropinErrors: Array.isArray(res.dropinErrors) ? res.dropinErrors : [],
            dshProviders: Array.isArray(res.dshProviders) ? res.dshProviders : [],
            dshConfiguredProviders: Array.isArray(res.dshConfiguredProviders) ? res.dshConfiguredProviders : [],
            thirdPartyCatalogCount: Number(res.thirdPartyCatalogCount) || 42,
            defaultModel: res.defaultModel || prev.defaultModel,
            settings: res.settings ? this.acceptSettings(res.settings, revision) : prev.settings,
          }));
          return res;
        } catch {
          return null;
        }
      }

      // Apply clicks immediately, serialize writes, and discard stale settings from polls.
      dockRevision=0;
      dockSaving=false;
      localDisplay=loadDisplayPrefs();
      rememberDisplay(patch){
        // Re-read storage before writing so concurrent tabs do not clobber each other's changes.
        const latest=loadDisplayPrefs();
        this.localDisplay={...latest,...this.localDisplay,...patch,dockItems:{...latest.dockItems,...this.localDisplay.dockItems,...patch.dockItems}};
        let temporary=false;
        try{window.localStorage.setItem(dockPrefsKey,JSON.stringify(this.localDisplay))}catch{temporary=true}
        const current=this.state.settings;
        this.setState({settings:{...current,...this.localDisplay,dockItems:{...current.dockItems,...this.localDisplay.dockItems}},displayTemporary:temporary});
        return this.state.settings;
      }
      acceptSettings(raw,revision){
        const next=mergeClientSettings(raw);
        if(browserDisplayOnly)return {...next,...this.localDisplay,dockItems:{...next.dockItems,...this.localDisplay.dockItems}};
        if(this.dockSaving||revision!==this.dockRevision)next.dockItems=this.state.settings.dockItems;
        return next;
      }
      async setMetric(k,value){
        if(!Object.hasOwn(DEFAULT_DOCK_ITEMS,k)||!this.state.settingsLoaded)return;
        if(browserDisplayOnly)return this.rememberDisplay({dockItems:{[k]:value}});
        const prior=this.state.settings.dockItems;
        this.dockRevision++;
        this.setState({settings:{...this.state.settings,dockItems:{...prior,[k]:value}},dockError:false});
        if(this.dockSaving)return;
        this.dockSaving=true;
        let confirmed=prior;
        try{
          for(;;){
            const version=this.dockRevision, desired=this.state.settings.dockItems;
            try{
              const res=await apiRequest('/settings',{method:'POST',body:{settings:{dockItems:desired}}});
              if(!res?.settings?.dockItems)throw Error('No settings acknowledgement');
              confirmed=mergeClientSettings(res.settings).dockItems;
              if(Object.keys(desired).some(key=>desired[key]!==confirmed[key]))throw Error('Not saved');
            }catch{
              if(version===this.dockRevision){
                this.setState({settings:{...this.state.settings,dockItems:confirmed},dockError:true});
                break;
              }
            }
            if(version===this.dockRevision)break;
          }
        }finally{this.dockSaving=false;this.dockRevision++}
      }

      async updateSettings(patch, opts = {}) {
        if(browserDisplayOnly){
          const local=displayPrefs(patch);
          if(Object.keys(patch).length&&Object.keys(patch).every(k=>Object.hasOwn(local,k)))return this.rememberDisplay(local);
        }
        const revision=this.dockRevision;
        const payload = { settings: patch };
        if (opts && opts.autoRedeemConfirmed === true) {
          payload.autoRedeemConfirmed = true;
        }
        const res = await apiRequest('/settings', { method: 'POST', body: payload });
        const nextSettings = this.acceptSettings(res.settings, revision);
        this.setState((prev) => ({
          ...prev,
          settingsLoaded: true,
          settings: nextSettings,
        }));
        if (patchAffectsData(patch)) {
          this.refetchAllActive('poll');
        }
        return nextSettings;
      }

      async listAutoRedeemHistory() {
        return apiRequest('/reset-cards/auto-history');
      }

      async clearAutoRedeemHistory() {
        return apiRequest('/reset-cards/auto-history/clear', { method: 'POST', body: {} });
      }

      async resetSettings() {
        const res = await apiRequest('/settings/reset', { method: 'POST', body: {} });
        const nextSettings = mergeClientSettings(res.settings);
        this.setState((prev) => ({
          ...prev,
          settingsLoaded: true,
          settings: nextSettings,
          manualPeekAdapterId: '',
        }));
        this.refetchAllActive('poll');
        return nextSettings;
      }

      async saveCredential(ref, value, remove = false) {
        const res = await apiRequest('/credentials', { method: 'POST', body: { ref, value, remove } });
        void this.loadAdapters();
        this.refetchAllActive('manual');
        return res;
      }

      async testAdapter(adapterId, provider = '', model = '') {
        const res = await apiRequest('/adapters/test', {
          method: 'POST',
          body: { adapterId, provider, model },
        });
        void this.loadAdapters();
        return res;
      }

      async readIssueReport(name) {
        return apiRequest(`/issue-report?name=${encodeURIComponent(String(name || ''))}`);
      }

      async redeemResetCard({ adapterId = '', provider = '', model = '', cardId = '', resetType = '', grantType = '', requestId = '' }) {
        const res = await apiRequest('/reset-cards/redeem', {
          method: 'POST',
          body: {
            adapterId,
            provider,
            model,
            cardId,
            resetType,
            grantType,
            requestId,
            confirmed: true,
          },
        });
        await this.fetchQuota(provider, model, adapterId, 'manual');
        return res;
      }

      async reloadDropins() {
        const res = await apiRequest('/adapters/reload', { method: 'POST', body: {} });
        this.setState((prev) => ({
          ...prev,
          adapters: Array.isArray(res.adapters) ? res.adapters : prev.adapters,
          dropinDir: res.dropinDir || prev.dropinDir,
          dropinErrors: Array.isArray(res.dropinErrors) ? res.dropinErrors : [],
        }));
        this.refetchAllActive('poll');
        return res;
      }

      setManualPeekAdapter(adapterId) {
        this.setState((prev) => ({ ...prev, manualPeekAdapterId: adapterId || '' }));
      }

      registerActiveKey(key, meta = null) {
        const existing = this.activeKeys.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          let fallback = meta;
          if (!fallback) {
            try {
              const [provider = '', model = '', adapterId = ''] = JSON.parse(key);
              fallback = { provider, model, adapterId };
            } catch {
              fallback = { provider: '', model: '', adapterId: '' };
            }
          }
          this.activeKeys.set(key, { count: 1, ...fallback });
        }
        return () => {
          const cur = this.activeKeys.get(key);
          if (!cur) return;
          cur.count -= 1;
          if (cur.count <= 0) this.activeKeys.delete(key);
        };
      }

      registerDockKey(sessionId, cwd) {
        const key = `${sessionId || ''}|${cwd || ''}`;
        const existing = this.activeDockKeys.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          this.activeDockKeys.set(key, { count: 1, sessionId: sessionId || '', cwd: cwd || '' });
        }
        return () => {
          const cur = this.activeDockKeys.get(key);
          if (!cur) return;
          cur.count -= 1;
          if (cur.count <= 0) this.activeDockKeys.delete(key);
        };
      }

      async fetchDockSummary(sessionId = '', cwd = '', { fresh = false } = {}) {
        const key = `${sessionId || ''}|${cwd || ''}`;
        const qs = new URLSearchParams();
        if (sessionId) qs.set('sessionId', sessionId);
        if (cwd) qs.set('cwd', cwd);
        if (fresh) qs.set('fresh', '1');
        try {
          const res = await apiRequest(`/dock-summary?${qs.toString()}`);
          this.setState((prev) => ({
            ...prev,
            dockSummaryByKey: { ...prev.dockSummaryByKey, [key]: res },
          }));
          return res;
        } catch {
          return null;
        }
      }

      async fetchAnalytics({ scope = 'all', range = 'month', sessionId = '', cwd = '', month = '', models = [], sinceMs = 0 } = {}) {
        const qs = new URLSearchParams();
        qs.set('scope', scope);
        qs.set('range', range);
        if (sessionId) qs.set('sessionId', sessionId);
        if (cwd) qs.set('cwd', cwd);
        if (month) qs.set('month', month);
        if (models.length) qs.set('models', models.join(','));
        if (Number(sinceMs) > 0) qs.set('sinceMs', String(Math.round(Number(sinceMs))));
        const result = await apiRequest(`/analytics?${qs.toString()}`, { timeoutMs: 20_000 });
        // Older hosts echo unknown ranges but return all-time totals.
        if (range.startsWith('dates:') && result?.appliedDates !== range) {
          throw new Error(createFallbackT()('an.datesUnavailable'));
        }
        return result;
      }

      async fetchQuota(provider, model, adapterId = '', reason = 'poll') {
        const revision = this.dockRevision;
        const key = this.keyFor(provider, model, adapterId);
        if (this.inflight.has(key) && reason !== 'manual') {
          return this.inflight.get(key);
        }
        // Only show visible loading spinner on explicit manual click or initial empty load;
        // silent background polls & optional hover refreshes update in-place with zero flicker.
        const showLoading = reason === 'manual' || !this.state.snapshots[key];
        if (showLoading) {
          this.setState((prev) => ({
            ...prev,
            loading: { ...prev.loading, [key]: true },
          }));
        }

        const qs = new URLSearchParams();
        if (provider) qs.set('provider', provider);
        if (model) qs.set('model', model);
        if (adapterId) qs.set('adapter', adapterId);
        qs.set('reason', reason);

        const seq = (this.reqSeq.get(key) || 0) + 1;
        this.reqSeq.set(key, seq);
        const task = apiRequest(`/quota?${qs.toString()}`)
          .then((res) => {
            if (this.reqSeq.get(key) !== seq) {
              return this.state.snapshots[key] || res.snapshot;
            }
            const nextSnap = res && res.snapshot ? res.snapshot : {
              adapterId: adapterId || 'empty',
              adapterName: provider || model || 'Quota',
              shortName: provider || model || 'Quota',
              status: 'network_error',
              statusMessage: 'Empty quota snapshot returned',
              windows: [],
              fetchedAt: Date.now(),
              activeProvider: provider,
              activeModel: model,
            };
            this.setState((prev) => {
              const nextSettings = res.settings ? this.acceptSettings(res.settings, revision) : prev.settings;
              const prevSnap = prev.snapshots[key];
              const { resetNotices } = evaluateQuotaAlerts(prevSnap, nextSnap, nextSettings.alerts, isZhFallback(), nextSettings.pricing);
              let alertNotices = Array.isArray(prev.alertNotices) ? prev.alertNotices : [];
              if (resetNotices.length > 0) {
                const seen = new Set(alertNotices.map((n) => n.key));
                const added = resetNotices.filter((n) => !seen.has(n.key));
                if (added.length > 0) alertNotices = [...added, ...alertNotices].slice(0, 4);
              }
              return {
                ...prev,
                settingsLoaded: true,
                settings: nextSettings,
                defaultModel: res.defaultModel || prev.defaultModel,
                snapshots: { ...prev.snapshots, [key]: nextSnap },
                alertNotices,
                loading: { ...prev.loading, [key]: false },
              };
            });
            return nextSnap;
          })
          .catch((err) => {
            if (this.reqSeq.get(key) !== seq) return null;
            this.setState((prev) => ({
              ...prev,
              loading: { ...prev.loading, [key]: false },
              snapshots: prev.snapshots[key]
                ? prev.snapshots
                : {
                    ...prev.snapshots,
                    [key]: {
                      adapterId: adapterId || 'error',
                      adapterName: provider || model || 'Quota',
                      shortName: provider || model || 'Quota',
                      status: 'network_error',
                      statusMessage: err?.message || 'Request failed',
                      windows: [],
                      fetchedAt: Date.now(),
                      activeProvider: provider,
                      activeModel: model,
                    },
                  },
            }));
            return null;
          })
          .finally(() => {
            if (this.inflight.get(key) === task) this.inflight.delete(key);
          });

        this.inflight.set(key, task);
        return task;
      }

      dismissAlertNotice(noticeKey) {
        this.setState((prev) => ({
          ...prev,
          alertNotices: (prev.alertNotices || []).filter((n) => n.key !== noticeKey),
        }));
      }

      async fetchOverview(fresh = false) {
        return apiRequest(`/overview?fresh=${fresh ? '1' : '0'}`, { timeoutMs: 25_000 });
      }

      async fetchFxRate(fresh = false) {
        return apiRequest(`/fx-rate?fresh=${fresh ? '1' : '0'}`, { timeoutMs: 20_000 });
      }
    }

    /* =========================================================================
     * Active Session Model Hook
     * ======================================================================= */
    function useActiveModel({ sessionId, useProjection = noopHook, modelDirectories, defaultModel }) {
      const projected = useProjection('modelSelection');
      const [dirSnap, setDirSnap] = React.useState(null);

      React.useEffect(() => {
        if (!sessionId || !modelDirectories || typeof modelDirectories.directoryFor !== 'function') {
          setDirSnap(null);
          return;
        }
        let dir = null;
        try { dir = modelDirectories.directoryFor(sessionId); } catch { dir = null; }
        if (!dir || !dir.store) {
          setDirSnap(null);
          return;
        }
        const read = () => {
          try { setDirSnap(dir.store.getSnapshot()); } catch {}
        };
        read();
        if (typeof dir.store.subscribe === 'function') {
          return dir.store.subscribe(read);
        }
      }, [sessionId, modelDirectories]);

      return React.useMemo(() => {
        const chosen = projected?.next || dirSnap?.pending || dirSnap?.current || projected?.lastUsed || defaultModel || null;
        const provider = chosen?.provider ? String(chosen.provider) : '';
        const model = chosen?.model ? String(chosen.model) : '';
        let displayName = model;
        let providerName = provider;
        if (dirSnap && Array.isArray(dirSnap.groups)) {
          const grp = dirSnap.groups.find((g) => g.id === provider);
          if (grp) {
            providerName = grp.name || provider;
            const mod = Array.isArray(grp.models) ? grp.models.find((m) => m.id === model) : null;
            if (mod && mod.name) displayName = mod.name;
          }
        }
        return { provider, model, displayName: displayName || model, providerName: providerName || provider };
      }, [projected, dirSnap, defaultModel]);
    }

    /* =========================================================================
     * Shared Portal Positioning Hook
     * ======================================================================= */
    function readSafeAreaInsets() {
      if (typeof document === 'undefined' || !document.body) return { top: 0, right: 0, bottom: 0, left: 0 };
      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;visibility:hidden;pointer-events:none;'
        + 'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
      document.body.appendChild(probe);
      const cs = getComputedStyle(probe);
      const inset = {
        top: parseFloat(cs.paddingTop) || 0, right: parseFloat(cs.paddingRight) || 0,
        bottom: parseFloat(cs.paddingBottom) || 0, left: parseFloat(cs.paddingLeft) || 0,
      };
      probe.remove();
      return inset;
    }

    function useFloatingPosition(anchorEl, panelRef, desiredWidth, deps) {
      const [pos, setPos] = React.useState(null);
      React.useLayoutEffect(() => {
        if (!anchorEl) return;
        // Safe-area insets change on resize/orientation, not on scrolling. Measure
        // them once and refresh only from the resize events; scroll callbacks reuse
        // the cached values so they never create a probe and force a reflow.
        let safe = readSafeAreaInsets();
        const updatePos = () => {
          const rect = anchorEl.getBoundingClientRect();
          // On touch devices the visual viewport (keyboard, pinch, dynamic browser bars)
          // is smaller than the layout viewport; measure the visible area and keep the
          // panel clear of the safe-area insets so it is never opened clipped.
          const vv = window.visualViewport;
          const vx = vv ? vv.offsetLeft : 0;
          const vy = vv ? vv.offsetTop : 0;
          const vw = vv ? vv.width : window.innerWidth;
          const vh = vv ? vv.height : window.innerHeight;
          const minLeft = vx + safe.left + 12;
          const maxRight = vx + vw - safe.right - 12;
          const minTop = vy + safe.top + 12;
          const maxBottom = vy + vh - safe.bottom - 12;
          const width = Math.max(0, Math.min(desiredWidth, maxRight - minLeft));
          const maxHeight = Math.max(140, maxBottom - minTop);
          const height = panelRef.current ? Math.min(panelRef.current.offsetHeight || 320, maxHeight) : Math.min(320, maxHeight);
          let left = rect.left + rect.width / 2 - width / 2;
          left = Math.max(minLeft, Math.min(maxRight - width, left));
          let top = rect.top - height - 10;
          if (top < minTop) {
            const below = rect.bottom + 10;
            top = below + height <= maxBottom ? below : Math.max(minTop, maxBottom - height);
          }
          top = Math.min(Math.max(top, minTop), maxBottom - height);
          setPos({ left: Math.round(left), top: Math.round(top), width: Math.round(width), maxHeight: Math.round(maxHeight) });
        };
        const refreshSafeArea = () => {
          safe = readSafeAreaInsets();
          updatePos();
        };
        updatePos();
        let ro = null;
        if (typeof ResizeObserver !== 'undefined' && panelRef.current) {
          ro = new ResizeObserver(updatePos);
          ro.observe(panelRef.current);
        }
        window.addEventListener('resize', refreshSafeArea);
        window.addEventListener('scroll', updatePos, true);
        window.visualViewport?.addEventListener('resize', refreshSafeArea);
        window.visualViewport?.addEventListener('scroll', updatePos);
        return () => {
          if (ro) ro.disconnect();
          window.removeEventListener('resize', refreshSafeArea);
          window.removeEventListener('scroll', updatePos, true);
          window.visualViewport?.removeEventListener('resize', refreshSafeArea);
          window.visualViewport?.removeEventListener('scroll', updatePos);
        };
      }, [anchorEl, panelRef, desiredWidth, ...deps]);
      return pos;
    }

    /* =========================================================================
     * 1. Quota Portal Popover
     * ======================================================================= */
    async function copyTextToClipboard(text) {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          return true;
        }
      } catch {}
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '0';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return Boolean(ok);
      } catch {
        return false;
      }
    }

    /** Location of the issue report written for a failed quota fetch, with copy buttons. */
    function IssueReportRow({ report, store, t }) {
      const [copyStatus, setCopyStatus] = React.useState('');
      const timerRef = React.useRef(null);
      React.useEffect(() => () => { if (timerRef.current) window.clearTimeout(timerRef.current); }, []);
      if (!report || !report.path) return null;
      const flash = (ok) => {
        setCopyStatus(ok ? 'copied' : 'failed');
        if (timerRef.current) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setCopyStatus(''), 1800);
      };
      const copyReport = async () => {
        try {
          const res = await store.readIssueReport(report.fileName);
          flash(await copyTextToClipboard(String(res?.content || '')));
        } catch {
          flash(false);
        }
      };
      return h('div', { className: 'dqs-issue' },
        h('div', { className: 'dqs-issue-label' }, t('pop.issueLog')),
        h('div', { className: 'dqs-issue-path', title: report.path }, report.path),
        h('div', { className: 'dqs-issue-actions' },
          h('button', { type: 'button', className: 'dqs-issue-btn', onClick: () => { void copyReport(); } }, t('pop.copyReport')),
          h('button', { type: 'button', className: 'dqs-issue-btn', onClick: () => { void copyTextToClipboard(report.path).then(flash); } }, t('pop.copyPath')),
          copyStatus === 'copied' ? h('span', { className: 'dqs-issue-status dqs-tier-low' }, t('pop.copied')) : null,
          copyStatus === 'failed' ? h('span', { className: 'dqs-issue-status dqs-tier-high' }, t('pop.copyFailed')) : null,
          Number(report.occurrences) > 1 ? h('span', { className: 'dqs-muted' }, t('pop.issueOccurrences', { n: report.occurrences })) : null,
        ),
        h('div', { className: 'dqs-hint' }, t('pop.issueLogHint')),
      );
    }

    function makeRequestId() {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
          return crypto.randomUUID();
        }
      } catch {}
      return `dqs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }

    /** Two-click reset-card redemption controls (UI only; never exposed to Agent tools). */
    function ResetCardActions({ snapshot, modelInfo, effectiveAdapterId, store, t, onInteractLock }) {
      const [confirmId, setConfirmId] = React.useState('');
      const [busyId, setBusyId] = React.useState('');
      const [feedback, setFeedback] = React.useState(null);
      const timerRef = React.useRef(null);
      const zhFlag = isZhLocale(t);

      const clearConfirmTimer = React.useCallback(() => {
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
      }, []);

      React.useEffect(() => () => clearConfirmTimer(), [clearConfirmTimer]);
      React.useEffect(() => {
        clearConfirmTimer();
        setConfirmId('');
        setFeedback(null);
      }, [snapshot?.adapterId, clearConfirmTimer]);

      const rc = snapshot?.resetCards;
      const rawUsable = rc && rc.canRedeem && Array.isArray(rc.cards)
        ? rc.cards.filter((c) => c && c.available && (c.recordId || c.id))
        : [];
      // When the upstream endpoint selects the soonest-expiring card by resetType (ZCode/BigModel),
      // show one button per available resetType instead of misleading per-card buttons.
      const usableCards = rc?.serverSelectsCard
        ? (() => {
            const byType = new Map();
            for (const c of rawUsable) {
              const tKey = String(c.resetType || c.kind || 'FIVE_HOUR');
              const prev = byType.get(tKey);
              if (!prev || Number(c.expireAt || Infinity) < Number(prev.expireAt || Infinity)) {
                byType.set(tKey, c);
              }
            }
            return [...byType.values()];
          })()
        : rawUsable.slice(0, 3);
      if (usableCards.length === 0) return null;

      const cancelConfirm = () => {
        clearConfirmTimer();
        setConfirmId('');
        onInteractLock(false);
      };

      const startConfirm = (cardKey) => {
        clearConfirmTimer();
        setFeedback(null);
        setConfirmId(cardKey);
        onInteractLock(true);
        timerRef.current = window.setTimeout(() => {
          setConfirmId('');
          onInteractLock(false);
        }, 5000);
      };

      const executeRedeem = async (card) => {
        const cardKey = String(card.recordId || card.id);
        clearConfirmTimer();
        setConfirmId('');
        setBusyId(cardKey);
        setFeedback(null);
        onInteractLock(true);
        try {
          const res = await store.redeemResetCard({
            adapterId: effectiveAdapterId || snapshot.adapterId || '',
            provider: modelInfo?.provider || snapshot.activeProvider || '',
            model: modelInfo?.model || snapshot.activeModel || '',
            cardId: cardKey,
            resetType: card.resetType || '',
            grantType: card.grantType || '',
            requestId: makeRequestId(),
          });
          setFeedback({
            kind: 'success',
            text: zhFlag ? (res?.message || t('pop.resetSuccess')) : (res?.messageEn || t('pop.resetSuccess')),
          });
        } catch (err) {
          setFeedback({
            kind: 'error',
            text: `${t('pop.resetFailed')}: ${err?.message || String(err)}`,
          });
        } finally {
          setBusyId('');
          onInteractLock(false);
        }
      };

      return h('div', { className: 'dqs-rc-actions' },
        usableCards.map((card) => {
          const cardKey = String(card.recordId || card.id);
          const isConfirming = confirmId === cardKey;
          const isBusy = busyId === cardKey;
          const btnLabel = card.kind === 'weekly' || card.resetType === 'WEEK'
            ? t('pop.resetUseWeekly')
            : (card.kind === 'fiveHour' || card.resetType === 'FIVE_HOUR' ? t('pop.resetUse5h') : t('pop.resetUse'));
          return h('div', { key: cardKey, className: 'dqs-rc-row' },
            isConfirming
              ? h(Fragment, null,
                  h('button', {
                    type: 'button',
                    className: 'dqs-rc-btn dqs-rc-btn-confirm',
                    disabled: Boolean(busyId),
                    onClick: () => { void executeRedeem(card); },
                  }, t('pop.resetConfirm')),
                  h('button', {
                    type: 'button',
                    className: 'dqs-rc-btn',
                    disabled: Boolean(busyId),
                    onClick: cancelConfirm,
                  }, t('pop.resetCancel')),
                )
              : h('button', {
                  type: 'button',
                  className: 'dqs-rc-btn',
                  disabled: Boolean(busyId),
                  title: card.expireAt || card.expiresAt ? `${t('pop.resetExpire')} ${formatDateTime(card.expireAt || card.expiresAt)}` : '',
                  onClick: () => startConfirm(cardKey),
                }, isBusy ? t('pop.resetRedeeming') : btnLabel),
          );
        }),
        feedback
          ? h('div', {
              className: `dqs-rc-feedback ${feedback.kind === 'error' ? 'dqs-tier-high' : 'dqs-tier-low'}`,
              role: feedback.kind === 'error' ? 'alert' : 'status',
            }, feedback.text)
          : null,
      );
    }

    function hasPercentQuota(snapshot) {
      return snapshot?.status === 'ok' && snapshot.kind !== 'balance'
        && snapshot.plan?.level !== 'unlimited' && Array.isArray(snapshot.windows)
        && snapshot.windows.some(w => Number.isFinite(w?.usedPercent) && Number.isFinite(w?.remainingPercent));
    }

    function sourceHelp(source, note, zh) {
      // Keep only the named credential reference, never an arbitrary source string.
      const ref = /^(dsh|env) \(([A-Za-z0-9_.-]{1,96})\)$/.exec(source || '');
      const origin = ref ? `${zh ? '凭据来源' : 'Credential source'}: ${ref[1]} · ${ref[2]}` : '';
      return [origin, note].filter(Boolean).join('\n');
    }

    function QuotaPopover({
      anchorEl,
      panelRef,
      pinned,
      snapshot,
      loading,
      modelInfo,
      effectiveAdapterId,
      store,
      state,
      t,
      onMouseEnter,
      onMouseLeave,
      onInteractLock,
      onClose,
      onRefresh,
    }) {
      const zhFlag = isZhLocale(t);
      const [helpOpen, setHelpOpen] = React.useState(false);
      const [cycleTab, setCycleTab] = React.useState('5h');
      const cycleDates = useDates();
      const [cycleState, setCycleState] = React.useState({ loading: false, error: '', data: null, loadedKey: '' });

      React.useEffect(() => {
        if (!state.adaptersLoaded) void store.loadAdapters();
      }, [state.adaptersLoaded, store]);

      React.useEffect(() => {
        let cancelled = false;
        const nowMs = Date.now();
        let sinceMs = 0;
        let range = 'all';
        if (cycleTab === 'custom') {
          range = cycleDates.range;
          if (!range) {
            setCycleState({ loading: false, error: t('an.invalidDates'), data: null, loadedKey: '' });
            return;
          }
        } else if (cycleTab === '5h') {
          sinceMs = nowMs - 5 * 3600_000;
        } else if (cycleTab === '7d') {
          sinceMs = nowMs - 7 * 86_400_000;
        } else {
          const d = new Date(nowMs);
          d.setDate(1);
          d.setHours(0, 0, 0, 0);
          sinceMs = d.getTime();
          range = 'month';
        }
        const key = `${cycleTab}:${range}:${snapshot?.adapterId || ''}`;
        setCycleState((prev) => ({ ...prev, data: prev.loadedKey === key ? prev.data : null, loading: true, error: '' }));
        void store.fetchAnalytics({ scope: 'all', range, sinceMs }).then((res) => {
          if (cancelled) return;
          setCycleState({ loading: false, error: '', data: res, loadedKey: key });
        }).catch((err) => {
          if (cancelled) return;
          setCycleState({ loading: false, error: err?.message || t('pop.cycleError'), data: null, loadedKey: key });
        });
        return () => { cancelled = true; };
      }, [cycleTab, cycleDates.range, snapshot?.adapterId, snapshot?.fetchedAt, store, t]);

      React.useEffect(() => {
        if (pinned && panelRef.current && typeof panelRef.current.focus === 'function') {
          panelRef.current.focus({ preventScroll: true });
        }
      }, [pinned, panelRef]);

      const pos = useFloatingPosition(anchorEl, panelRef, 460, [
        snapshot,
        state.settings.quotaDisplayMode,
        state.settings.autoRedeem,
        state.adapters.length,
        cycleTab,
        cycleState.loading,
      ]);

      React.useEffect(() => {
        const onKey = (e) => {
          if (shouldDismissPanel(e)) {
            onClose();
            if (anchorEl && typeof anchorEl.focus === 'function') anchorEl.focus();
          }
        };
        const onPointerDown = (e) => {
          const target = e.target;
          if (isPanelTarget(target, anchorEl, panelRef.current)) return;
          onClose();
        };
        document.addEventListener('keydown', onKey);
        document.addEventListener('pointerdown', onPointerDown, true);
        return () => {
          document.removeEventListener('keydown', onKey);
          document.removeEventListener('pointerdown', onPointerDown, true);
        };
      }, [anchorEl, panelRef, onClose]);

      if (!anchorEl || typeof document === 'undefined' || !document.body) return null;

      const mode = state.settings.quotaDisplayMode || 'used';
      const isPeekingOther = Boolean(state.manualPeekAdapterId);
      const isBalance = snapshot?.kind === 'balance' && Boolean(snapshot?.balance);
      const isTelemetry = snapshot?.status === 'telemetry' && Boolean(snapshot?.telemetry);
      const pl = snapshot?.plan;
      const headParts = [isTelemetry ? t('pop.telemetryTitle') : (isBalance ? t('pop.balanceTitle') : t('pop.planTitle'))];
      if (pl && (pl.productName || pl.version)) {
        if (pl.productName) {
          const product = String(pl.productName);
          headParts.push(pl.level === 'unlimited'
            ? product.replace(/\s*[（(](?:无限令牌|无限额度|unlimited token)[）)]\s*$/i, '') || product
            : product);
        }
        if (pl.version) headParts.push(pl.version);
      } else if (snapshot?.adapterName) {
        headParts.push(snapshot.adapterName);
      }
      if (pl?.renewAt) headParts.push(`${t('pop.renewsAt')} ${pl.renewAt}`);
      else if (pl?.validEnd) headParts.push(`${t('pop.validUntil')} ${pl.validEnd}`);
      const headline = headParts.join(' · ');

      const activeModelLabel = modelInfo?.displayName || snapshot?.activeModel || '';
      const coverageBase = zhFlag ? (snapshot?.coverage || snapshot?.adapterName || '') : (snapshot?.coverageEn || snapshot?.coverage || snapshot?.adapterName || '');
      const statusMsg = zhFlag ? (snapshot?.statusMessage || '') : (snapshot?.statusMessageEn || snapshot?.statusMessage || '');
      const footerNote = zhFlag
        ? (snapshot?.note || t('pop.defaultNote'))
        : (snapshot?.noteEn || snapshot?.note || t('pop.defaultNote'));

      const showNote = snapshot?.stale || snapshot?.status !== 'ok';
      const help = sourceHelp(snapshot?.source, showNote ? '' : footerNote, zhFlag);
      const pinnedAdapterObj = !state.settings.autoFollowModel && state.settings.pinnedAdapterId
        ? state.adapters.find((a) => a.id === state.settings.pinnedAdapterId)
        : null;
      const defaultSelectLabel = !state.settings.autoFollowModel && state.settings.pinnedAdapterId
        ? `${t('pop.pinnedPrefix')}: ${pinnedAdapterObj?.name || state.settings.pinnedAdapterId}`
        : `${t('pop.autoFollow')}${activeModelLabel ? ` (${activeModelLabel})` : ''}`;

      const autoRedeemRule = state.settings?.autoRedeem || DEFAULT_AUTO_REDEEM;
      const autoRedeemOn = isAutoRedeemActiveForAdapter(state.settings, snapshot?.adapterId || effectiveAdapterId);
      const isUnsynced = Boolean(
        snapshot?.stale
        || (snapshot && (snapshot.status === 'network_error' || snapshot.status === 'rate_limited' || snapshot.status === 'parse_error')),
      );
      const nowMs = Date.now();
      const autoScopeLabel = autoRedeemRule.windowScope === 'weekly'
        ? (zhFlag ? '仅周窗口' : 'weekly only')
        : (autoRedeemRule.windowScope === 'both' ? (zhFlag ? '双窗口(优先5时)' : 'both (5h first)') : (zhFlag ? '仅5小时窗口' : '5h only'));

      const style = pos
        ? { left: `${pos.left}px`, top: `${pos.top}px`, width: `${pos.width}px`, maxHeight: `${pos.maxHeight}px`, visibility: 'visible' }
        : { left: '-9999px', top: '-9999px', width: '440px', visibility: 'hidden' };

      return ReactDOM.createPortal(
        h('div', {
          ref: panelRef,
          tabIndex: -1,
          className: 'dqs-popover',
          role: 'dialog',
          'aria-label': headline,
          style,
          onMouseEnter,
          onMouseLeave,
        },
          h('div', { className: 'dqs-pop-head' },
            h('div', { className: 'dqs-pop-title-wrap' },
              h('div', { className: 'dqs-pop-title' }, headline),
              pl?.tierLabel && !String(headline || '').includes(pl.tierLabel)
                ? h('span', { className: 'dqs-badge dqs-badge-tier' }, pl.tierLabel)
                : null,
              isUnsynced
                ? h('span', { className: 'dqs-badge dqs-badge-unsynced' }, t('chip.unsynced'))
                : null,
            ),
            h('div', { className: 'dqs-pop-head-right' },
              isPeekingOther ? h('span', { className: 'dqs-pop-source dqs-pop-preview-tag' }, t('pop.previewBadge')) : null,
            help ? h('button', {
              type: 'button', className: 'dqs-pop-close dqs-info',
              'aria-label': zhFlag ? '来源与刷新说明' : 'Source and refresh details',
              title: help, onClick: () => setHelpOpen(v => !v),
              'aria-expanded': helpOpen ? 'true' : 'false', 'aria-controls': 'dqs-info-panel',
              }, quotaIcon('Info', 14)) : null,
              anchorEl
                ? h('button', {
                    type: 'button',
                    className: 'dqs-pop-close',
                    'aria-label': t('pop.close'),
                    title: t('pop.close'),
                    onClick: () => {
                      onClose();
                      if (pinned && anchorEl && typeof anchorEl.focus === 'function') anchorEl.focus();
                    },
                  }, quotaIcon('Close', 14))
                : null,
            ),
          ),

          helpOpen && help ? h('div', { id: 'dqs-info-panel', className: 'dqs-info-panel', role: 'note' }, help) : null,
          autoRedeemOn
            ? h('div', { className: 'dqs-auto-banner', role: 'status' },
                h('span', { className: 'dqs-auto-pill' }, t('pop.autoRedeemBadge')),
                h('span', { className: 'dqs-auto-banner-text' },
                  `${t('pop.autoRedeemRuleHint', {
                    pct: Number(autoRedeemRule.thresholdRemainingPct).toFixed(1),
                    used: (100 - Number(autoRedeemRule.thresholdRemainingPct)).toFixed(1),
                  })} · ${autoScopeLabel}`,
                ),
              )
            : null,

          // Peak-hour line: recomputed by the host on every read, from the provider's own rule.
          snapshot?.peak
            ? h('div', {
                className: `dqs-peak-banner${snapshot.peak.active ? ' dqs-peak-on' : ''}`,
                role: 'status',
                title: zhFlag ? snapshot.peak.note : snapshot.peak.noteEn,
              },
                h('span', { className: 'dqs-peak-pill' }, snapshot.peak.active ? t('pop.peakActive') : t('pop.peakIdle')),
                h('span', { className: 'dqs-auto-banner-text' }, zhFlag ? snapshot.peak.text : snapshot.peak.textEn),
              )
            : null,

          snapshot?.autoRedeemEvent
            ? h('div', {
                className: `dqs-auto-event ${snapshot.autoRedeemEvent.ok ? 'dqs-tier-low' : 'dqs-tier-high'}`,
              },
                quotaCaption(snapshot.autoRedeemEvent.ok ? 'Check' : 'WarningTriangle', snapshot.autoRedeemEvent.message),
              )
            : null,

          (() => {
            const alertsCfg = state.settings.alerts;
            const { lowAlerts } = evaluateQuotaAlerts(null, snapshot, alertsCfg, zhFlag, state.settings.pricing);
            const resetNotices = alertsCfg?.enabled !== false && alertsCfg?.resetReadyNotice !== false
              ? (state.alertNotices || []).filter((n) => !snapshot?.adapterId || n.adapterId === snapshot.adapterId)
              : [];
            if (lowAlerts.length === 0 && resetNotices.length === 0) return null;
            return h(Fragment, null,
              lowAlerts.map((a) =>
                h('div', { key: a.key, className: 'dqs-alert-banner', role: 'alert' },
                  quotaCaption('WarningTriangle', a.text),
                ),
              ),
              resetNotices.map((n) =>
                h('div', { key: n.key, className: 'dqs-reset-banner', role: 'status' },
                  h('span', null, quotaCaption('Check', n.text)),
                  h('button', {
                    type: 'button',
                    className: 'dqs-mini-btn',
                    'aria-label': t('pop.close'),
                    onClick: () => store.dismissAlertNotice(n.key),
                  }, quotaIcon('Close', 12)),
                ),
              ),
            );
          })(),

          !snapshot
            ? h('div', { className: 'dqs-pop-notice' },
                loading ? t('chip.loading') : t('chip.noData'),
              )
            : null,

          snapshot?.status === 'ok' && snapshot.plan?.level === 'unlimited'
            ? h('div', { className: 'dqs-pop-notice' }, zhFlag ? '令牌不限额，不代表账户余额。' : 'Unlimited key, not an account balance.')
            : snapshot?.status === 'ok' && Array.isArray(snapshot.windows) && snapshot.windows.length > 0
            ? h('div', { className: 'dqs-pop-grid' },
                snapshot.windows.map((w) => {
                  const label = zhFlag ? w.label : (w.labelEn || w.label);
                  const tier = tierForUsedPercent(w.usedPercent);
                  const cd = formatResetCountdown(w.resetsAt, nowMs, zhFlag, Boolean(w.expires));
                  const linkedTab = w.id === 'weekly' ? '7d' : (w.id === 'fiveHour' ? '5h' : null);
                  const isLinked = Boolean(linkedTab && cycleTab === linkedTab);
                  const primaryText = mode === 'remaining'
                    ? `${t('pop.remaining')} ${w.remainingPercent}%`
                    : `${t('pop.used')} ${w.usedPercent}%`;
                  const secondaryText = mode === 'remaining'
                    ? `${t('pop.used')} ${w.usedPercent}%`
                    : `${t('pop.remainShort')} ${w.remainingPercent}%`;
                  const countDetail = w.used != null && w.total != null
                    ? (mode === 'remaining' && w.remaining != null
                        ? `${formatCount(w.remaining)} / ${formatCount(w.total)}`
                        : `${formatCount(w.used)} / ${formatCount(w.total)}`)
                    : '';

                  return h(Fragment, { key: w.id },
                    h('div', {
                      className: `dqs-pop-label${linkedTab ? ' dqs-pop-label-link' : ''}${isLinked ? ' dqs-pop-linked' : ''}`,
                      onClick: linkedTab ? () => setCycleTab(linkedTab) : undefined,
                    }, label),
                    h('div', {
                      className: `dqs-pop-val${isLinked ? ' dqs-pop-linked-row' : ''}`,
                      onClick: linkedTab ? () => setCycleTab(linkedTab) : undefined,
                    },
                      h('div', { className: 'dqs-pop-val-line' },
                        h('span', { className: `dqs-tier-${tier} dqs-strong` }, primaryText),
                        h('span', { className: 'dqs-muted' }, ` (${secondaryText})`),
                        cd
                          ? h('span', { className: 'dqs-reset-wrap' },
                              ' · ',
                              cd.countdown ? h('span', { className: 'dqs-reset-cd' }, cd.countdown) : null,
                              cd.countdown && cd.exact ? ' ' : null,
                              cd.exact ? h('span', { className: 'dqs-reset-at' }, cd.exact) : null,
                            )
                          : null,
                      ),
                      h('div', { className: 'dqs-pop-bar-row' },
                        h('div', { className: 'dqs-bar-track' },
                          h('div', {
                            className: `dqs-bar-fill dqs-bg-${tier}`,
                            style: { width: `${Math.max(0, Math.min(100, mode === 'remaining' ? w.remainingPercent : w.usedPercent))}%` },
                          }),
                        ),
                        countDetail ? h('span', { className: 'dqs-pop-counts' }, countDetail) : null,
                      ),
                    ),
                  );
                }),
                snapshot.tools && snapshot.tools.total != null
                  ? h(Fragment, { key: '__tools' },
                      h('div', { className: 'dqs-pop-label' }, t('pop.tools')),
                      h('div', { className: 'dqs-pop-val' },
                        `${formatCount(snapshot.tools.used ?? 0)} / ${formatCount(snapshot.tools.total)}`,
                        snapshot.tools.resetsAt ? ` · ${t('pop.reset')} ${formatDateTime(snapshot.tools.resetsAt)}` : '',
                      ),
                    )
                  : null,
                snapshot.resetCards
                  ? h(Fragment, { key: '__resetCards' },
                      h('div', { className: 'dqs-pop-label' }, t('pop.resetCards')),
                      h('div', { className: 'dqs-pop-val' },
                        (() => {
                          const rc = snapshot.resetCards;
                          const avail = Number(rc.available) || 0;
                          const parts = [];
                          if (rc.fiveHourAvailable > 0 && rc.weeklyAvailable > 0) {
                            parts.push(zhFlag ? `5时×${rc.fiveHourAvailable} · 周×${rc.weeklyAvailable}` : `5h×${rc.fiveHourAvailable} · 7d×${rc.weeklyAvailable}`);
                          }
                          return h(Fragment, null,
                            h('span', { className: avail > 0 ? 'dqs-tier-low dqs-strong' : 'dqs-muted' },
                              t('pop.resetAvail', { n: avail }),
                            ),
                            parts.length > 0 ? h('span', { className: 'dqs-muted' }, ` (${parts.join(', ')})`) : null,
                            avail > 0 && rc.nextExpireAt
                              ? h('span', { className: 'dqs-muted' }, ` · ${t('pop.resetExpire')} ${formatDateTime(rc.nextExpireAt)}`)
                              : null,
                            avail === 0 && rc.recentExpiredCount > 0
                              ? h('span', { className: 'dqs-muted' },
                                  `（${t('pop.resetRecentExp', { n: rc.recentExpiredCount })}${rc.latestExpiredAt ? ` · ${formatDateTime(rc.latestExpiredAt)}` : ''}）`,
                                )
                              : null,
                            rc.lastFiveHourReset
                              ? h('span', { className: 'dqs-muted' }, ` · ${t('pop.resetLastUsed')} ${rc.lastFiveHourReset}`)
                              : null,
                          );
                        })(),
                        h(ResetCardActions, {
                          snapshot,
                          modelInfo,
                          effectiveAdapterId,
                          store,
                          t,
                          onInteractLock,
                        }),
                      ),
                    )
                  : null,
                // Render Coverage here only when balance section won't render its own shared Coverage row
                !isBalance
                  ? h(Fragment, { key: '__coverage' },
                      h('div', { className: 'dqs-pop-label' }, t('pop.coverage')),
                      h('div', { className: 'dqs-pop-val' },
                        coverageBase || (zhFlag ? '套餐内全部模型' : 'All models in plan'),
                        activeModelLabel && !isPeekingOther
                          ? h('span', { className: 'dqs-model-inline-wrap' },
                              zhFlag ? '（当前 ' : ' (active ',
                              h('strong', { className: 'dqs-model-strong dqs-model-nowrap', title: activeModelLabel }, activeModelLabel),
                              zhFlag ? '）' : ')',
                            )
                          : null,
                      ),
                    )
                  : null,
              )
            : null,

          snapshot?.status === 'ok' && isBalance
            ? h('div', { className: 'dqs-pop-grid' },
                h('div', { className: 'dqs-pop-label' }, t('pop.balance')),
                h('div', { className: 'dqs-pop-val' },
                  h('span', { className: `dqs-tier-${tierForBalance(snapshot.balance.amount)} dqs-strong` },
                    formatCurrencyAmount(snapshot.balance.amount, snapshot.balance.currency),
                  ),
                  Array.isArray(snapshot.balance.parts) && snapshot.balance.parts.length > 0
                    ? h('span', { className: 'dqs-muted' },
                        ` (${snapshot.balance.parts.map((p) => `${zhFlag ? p.label : (p.labelEn || p.label)} ${formatCurrencyAmount(p.amount, snapshot.balance.currency)}`).join(' · ')})`,
                      )
                    : null,
                ),
                h('div', { className: 'dqs-pop-label' }, t('pop.coverage')),
                h('div', { className: 'dqs-pop-val' },
                  coverageBase,
                  activeModelLabel && !isPeekingOther
                    ? h('span', null,
                        zhFlag ? '（当前 ' : ' (active ',
                        h('strong', { className: 'dqs-model-strong' }, activeModelLabel),
                        zhFlag ? '）' : ')',
                      )
                    : null,
                ),
              )
            : null,

          isTelemetry
            ? h('div', { className: 'dqs-pop-grid' },
                h('div', { className: 'dqs-pop-label' }, t('pop.protocol')),
                h('div', { className: 'dqs-pop-val' },
                  h('span', { className: 'dqs-strong' }, snapshot.telemetry.protocolLabel || snapshot.telemetry.protocol),
                  snapshot.telemetry.baseHost ? h('span', { className: 'dqs-muted' }, ` · ${snapshot.telemetry.baseHost}`) : null,
                ),
                h('div', { className: 'dqs-pop-label' }, t('pop.todayUsage')),
                h('div', { className: 'dqs-pop-val' },
                  h('span', { className: 'dqs-strong' }, formatTokens(snapshot.telemetry.todayTokens || 0, zhFlag)),
                  h('span', { className: 'dqs-muted' }, ` · ${snapshot.telemetry.todayRequests || 0}${t('dock.reqsSuffix')}`),
                  snapshot.telemetry.cacheHitPercent != null
                    ? h('span', { className: 'dqs-tier-low' }, ` · ${t('dock.cachePrefix')} ${snapshot.telemetry.cacheHitPercent}%`)
                    : null,
                ),
                snapshot.telemetry.avgTps != null || snapshot.telemetry.avgTtftMs != null
                  ? h(Fragment, null,
                      h('div', { className: 'dqs-pop-label' }, t('pop.speed')),
                      h('div', { className: 'dqs-pop-val' },
                        snapshot.telemetry.avgTps != null
                          ? h('span', { className: `dqs-tier-${tierForTps(snapshot.telemetry.avgTps)} dqs-strong` }, `${snapshot.telemetry.avgTps} tok/s`)
                          : null,
                        snapshot.telemetry.avgTps != null && snapshot.telemetry.avgTtftMs != null
                          ? h('span', { className: 'dqs-muted' }, ' · ')
                          : null,
                        snapshot.telemetry.avgTtftMs != null
                          ? h('span', { className: 'dqs-muted' }, `${t('dock.ttftPrefix')} ${formatDuration(snapshot.telemetry.avgTtftMs)}`)
                          : null,
                      ),
                    )
                  : null,
                h('div', { className: 'dqs-pop-label' }, t('pop.coverage')),
                h('div', { className: 'dqs-pop-val' },
                  coverageBase,
                  activeModelLabel && !isPeekingOther
                    ? h('span', null,
                        zhFlag ? '（当前 ' : ' (active ',
                        h('strong', { className: 'dqs-model-strong' }, activeModelLabel),
                        zhFlag ? '）' : ')',
                      )
                    : null,
                ),
              )
            : null,

          // Details the adapter chose to show as one line each: a budget's reset, a key's expiry…
          // A local-usage snapshot can carry them too: a billing add-on lends its lines to it.
          (snapshot?.status === 'ok' || snapshot?.status === 'telemetry') && Array.isArray(snapshot.facts) && snapshot.facts.length > 0
            ? h('div', { className: 'dqs-pop-grid dqs-pop-facts' },
                snapshot.facts.map((f, i) => h(Fragment, { key: `${f.label}-${i}` },
                  h('div', { className: 'dqs-pop-label' }, zhFlag ? f.label : (f.labelEn || f.label)),
                  h('div', { className: 'dqs-pop-val' },
                    h('span', { className: `${f.tone ? `dqs-tier-${f.tone} ` : ''}dqs-strong` }, zhFlag ? f.value : (f.valueEn ?? f.value)),
                    f.sub ? h('span', { className: 'dqs-muted' }, ` ${zhFlag ? f.sub : (f.subEn ?? f.sub)}`) : null,
                  ),
                )),
              )
            : null,

          // A snapshot made of detail lines alone (a billing add-on) is not an empty one.
          snapshot?.status === 'ok' && !isBalance && (!Array.isArray(snapshot.windows) || snapshot.windows.length === 0)
            && !(Array.isArray(snapshot.facts) && snapshot.facts.length > 0)
            ? h('div', { className: 'dqs-pop-notice' }, t('pop.emptyWindows'))
            : null,

          snapshot && snapshot.status !== 'ok' && !isTelemetry
            ? h('div', { className: 'dqs-pop-notice', 'data-status': snapshot.status },
                h('div', { className: 'dqs-pop-notice-text' }, statusMsg || t('pop.settingsHint')),
                activeModelLabel
                  ? h('div', { className: 'dqs-pop-notice-sub dqs-model-nowrap', title: activeModelLabel },
                      `${t('pop.currentModel')}: ${activeModelLabel}${modelInfo?.provider ? ` (${modelInfo.provider})` : ''}`,
                    )
                  : null,
                h(IssueReportRow, { report: snapshot.issueReport, store, t }),
              )
            : null,

          // Cycle-linked local usage summary strip (never spins endlessly on zero usage)
          h('div', { className: 'dqs-cycle-box' },
            h('div', { className: 'dqs-cycle-tabs', role: 'tablist' },
              [
                ['5h', t('pop.cycle5h')],
                ['7d', t('pop.cycle7d')],
                ['month', t('pop.cycleMonth')],
                ['custom', t('an.rangeCustom')],
              ].map(([id, lbl]) =>
                h('button', {
                  key: id,
                  type: 'button',
                  role: 'tab',
                  'aria-selected': cycleTab === id ? 'true' : 'false',
                  className: 'dqs-cycle-tab',
                  'data-active': cycleTab === id ? 'true' : 'false',
                  onClick: () => setCycleTab(id),
                }, lbl),
              ),
              cycleState.loading ? h('span', { className: 'dqs-cycle-loading' }, t('pop.cycleLoading')) : null,
            ),
            cycleTab === 'custom' && h(DateRow, { dates: cycleDates, t }),
            cycleState.error
              ? h('div', { className: 'dqs-cycle-empty dqs-tier-high' }, cycleState.error)
              : (() => {
                  const cs = cycleState.data?.summary;
                  if (!cs && cycleState.loading) return null;
                  if (!cs || !(cs.requests > 0)) {
                    return h('div', { className: 'dqs-cycle-empty' }, t('pop.cycleEmpty'));
                  }
                  const cacheExact = cs.cacheHitPercentExact ?? cs.cacheHitPercent;
                  const cTier = cacheHitTier(cacheExact);
                  return h('div', { className: 'dqs-cycle-metrics' },
                    h('div', { className: 'dqs-cycle-metric' },
                      h('span', { className: 'dqs-cycle-mlbl' }, 'Token'),
                      h('span', { className: 'dqs-cycle-mval' }, formatTokens(cs.totalTokens || 0, zhFlag)),
                    ),
                    h('div', { className: 'dqs-cycle-metric' },
                      h('span', { className: 'dqs-cycle-mlbl' }, t('dock.cachePrefix')),
                      h('span', { className: `dqs-cycle-mval dqs-cache-${cTier}` }, cacheExact != null ? formatCachePct2(cacheExact) : '—'),
                    ),
                    h('div', { className: 'dqs-cycle-metric' },
                      h('span', { className: 'dqs-cycle-mlbl' }, t('pop.speed')),
                      h('span', { className: `dqs-cycle-mval dqs-tier-${tierForTps(cs.avgTps)}` }, cs.avgTps != null ? `${formatTps(cs.avgTps)} t/s` : '—'),
                    ),
                    h('div', { className: 'dqs-cycle-metric' },
                      h('span', { className: 'dqs-cycle-mlbl' }, zhFlag ? '调用/估价' : 'Reqs/Est.'),
                      h('span', { className: 'dqs-cycle-mval' },
                        `${cs.requests}${cs.estCostCny > 0 ? ` · ${formatEstCost(cs.estCostCny, state.settings.pricing, { showSmall: true })}` : ''}`,
                      ),
                    ),
                  );
                })(),
          ),

          h('div', { className: 'dqs-quota-bottom' },
          h('div', { className: 'dqs-pop-controls' },
            hasPercentQuota(snapshot) && h('div', { className: 'dqs-seg', role: 'group', 'aria-label': t('sec.displayMode') },
              [
                ['used', t('pop.modeUsed')],
                ['remaining', t('pop.modeRemaining')],
                ['both', t('pop.modeBoth')],
              ].map(([val, label]) =>
                h('button', {
                  key: val,
                  type: 'button',
                  className: 'dqs-seg-btn',
                  'aria-pressed': mode === val ? 'true' : 'false',
                  'data-active': mode === val ? 'true' : 'false',
                  onClick: () => { void store.updateSettings({ quotaDisplayMode: val }); },
                }, label),
              ),
            ),
            h(MenuField, {
              className: 'dqs-pop-select',
              value: state.manualPeekAdapterId,
              'aria-label': t('sec.routingMode'),
              title: t('sec.routingMode'),
              onFocus: () => onInteractLock(true),
              onMouseDown: () => onInteractLock(true),
              onBlur: () => onInteractLock(false),
              onChange: (e) => {
                const id = e.currentTarget.value;
                onInteractLock(false);
                store.setManualPeekAdapter(id);
                void store.fetchQuota(modelInfo.provider, modelInfo.model, id, 'poll');
              },
            },
              h('option', { value: '' }, defaultSelectLabel),
              state.adapters.map((a) =>
                h('option', { key: a.id, value: a.id }, `${adapterLabel(a)}${a.hasCredential ? (zhFlag ? '（已配置凭据）' : ' (credentials set)') : ''}`),
              ),
            ),
            h('button', {
              type: 'button',
              className: 'dqs-pop-refresh',
              disabled: loading,
              onClick: onRefresh,
            }, loading ? t('pop.refreshing') : quotaCaption('Refresh', t('pop.refresh'))),
          ),

          h('div', { className: 'dqs-pop-footer' },
            snapshot?.fetchedAt
              ? h('div', { className: 'dqs-pop-updated' },
                  `${t('pop.updatedAt')} ${formatDateTime(snapshot.fetchedAt)}`,
                  snapshot.stale ? h('span', { className: 'dqs-tier-mid' }, t('pop.stale')) : null,
                )
              : null,
            showNote && footerNote ? h('div', { className: 'dqs-pop-note dqs-help-text' }, footerNote) : null,
          ),
          ),
        ),
        document.body,
      );
    }

    /* =========================================================================
     * 2. Quota Chip
     * ======================================================================= */
    function QuotaChip({ store, modelDirectories, sessionId, useProjection, t: tProp, placement }) {
      const state = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
      const t = React.useMemo(() => createFallbackT(tProp), [tProp]);
      const zhFlag = isZhLocale(t);
      const modelInfo = useActiveModel({
        sessionId,
        useProjection,
        modelDirectories,
        defaultModel: state.defaultModel,
      });

      const settings = state.settings;
      const shouldShow = settings.enabled && (
        settings.chipPlacement === placement || settings.chipPlacement === 'both'
      );

      const effectiveAdapterId = state.manualPeekAdapterId || (!settings.autoFollowModel ? settings.pinnedAdapterId : '');
      const key = store.keyFor(modelInfo.provider, modelInfo.model, effectiveAdapterId);
      const snapshot = state.snapshots[key] || null;
      const loading = Boolean(state.loading[key]);

      React.useEffect(() => {
        if (!shouldShow) return;
        const unregister = store.registerActiveKey(key, {
          provider: modelInfo.provider,
          model: modelInfo.model,
          adapterId: effectiveAdapterId,
        });
        void store.fetchQuota(modelInfo.provider, modelInfo.model, effectiveAdapterId, 'poll');
        return unregister;
      }, [shouldShow, key, modelInfo.provider, modelInfo.model, effectiveAdapterId, store]);

      const chipRef = React.useRef(null);
      const panelRef = React.useRef(null);
      const closeTimerRef = React.useRef(null);
      const interactLockRef = React.useRef(false);
      const [open, setOpen] = React.useState(false);
      const [pinned, setPinned] = React.useState(false);

      const clearCloseTimer = React.useCallback(() => {
        if (closeTimerRef.current !== null) {
          window.clearTimeout(closeTimerRef.current);
          closeTimerRef.current = null;
        }
      }, []);

      React.useEffect(() => () => clearCloseTimer(), [clearCloseTimer]);
      React.useEffect(() => {
        if (!shouldShow) {
          clearCloseTimer();
          interactLockRef.current = false;
          setPinned(false);
          setOpen(false);
        }
      }, [shouldShow, clearCloseTimer]);

      const closePopover = React.useCallback(() => {
        clearCloseTimer();
        interactLockRef.current = false;
        setPinned(false);
        setOpen(false);
      }, [clearCloseTimer]);

      const scheduleHoverClose = React.useCallback(() => {
        clearCloseTimer();
        closeTimerRef.current = window.setTimeout(() => {
          if (pinned || interactLockRef.current) return;
          setOpen(false);
        }, 200);
      }, [clearCloseTimer, pinned]);

      const handleEnter = React.useCallback((e) => {
        // Touch taps synthesize mouse/pointer enter; only real hover opens the panel.
        if (e && e.pointerType === 'touch') return;
        clearCloseTimer();
        setOpen(true);
        if (settings.hoverRefreshEnabled) {
          void store.fetchQuota(modelInfo.provider, modelInfo.model, effectiveAdapterId, 'hover');
        }
      }, [clearCloseTimer, settings.hoverRefreshEnabled, store, modelInfo.provider, modelInfo.model, effectiveAdapterId]);

      const handleLeave = React.useCallback((e) => {
        if (e && e.pointerType === 'touch') return;
        scheduleHoverClose();
      }, [scheduleHoverClose]);

      const handleClick = React.useCallback((e) => {
        e.preventDefault();
        e.stopPropagation();
        clearCloseTimer();
        setOpen(true);
        setPinned(true);
        void store.fetchQuota(modelInfo.provider, modelInfo.model, effectiveAdapterId, 'manual');
      }, [clearCloseTimer, store, modelInfo.provider, modelInfo.model, effectiveAdapterId]);

      if (!shouldShow) return null;

      const mode = settings.quotaDisplayMode || 'used';
      let bodyNode;
      let ariaSummary = '';
      const autoRedeemChipOn = isAutoRedeemActiveForAdapter(settings, snapshot?.adapterId || effectiveAdapterId);
      const chipUnsynced = Boolean(snapshot?.stale);
      const autoTip = autoRedeemChipOn
        ? ` | ${t('pop.autoRedeemBadge')}: ${t('pop.autoRedeemRuleHint', {
            pct: Number(settings.autoRedeem.thresholdRemainingPct).toFixed(1),
            used: (100 - Number(settings.autoRedeem.thresholdRemainingPct)).toFixed(1),
          })}`
        : '';

      if (!snapshot && loading) {
        ariaSummary = t('chip.loading');
        bodyNode = h('span', { className: 'dqs-chip-muted' }, ariaSummary);
      } else if (!snapshot) {
        ariaSummary = t('chip.noData');
        bodyNode = h('span', { className: 'dqs-chip-muted' }, ariaSummary);
      } else if (snapshot && snapshot.status === 'ok' && snapshot.kind === 'balance' && snapshot.balance) {
        const tier = tierForBalance(snapshot.balance.amount);
        const shortName = snapshot.shortName || snapshot.adapterName || 'Quota';
        ariaSummary = `${shortName} ${formatCurrencyAmount(snapshot.balance.amount, snapshot.balance.currency)}`;
        bodyNode = h('span', { className: `dqs-tier-${tier}` }, ariaSummary);
      } else if (snapshot.status === 'ok' && snapshot.plan?.level === 'unlimited') {
        ariaSummary = zhFlag ? '令牌不限额' : 'Unlimited key';
        bodyNode = h('span', { className: 'dqs-chip-muted' }, ariaSummary);
      } else if (snapshot && snapshot.status === 'ok' && Array.isArray(snapshot.windows) && snapshot.windows.length > 0) {
        const partsText = [];
        const winNodes = snapshot.windows.slice(0, 2).map((w, idx) => {
          const lbl = zhFlag ? w.shortLabel : (w.shortLabelEn || w.shortLabel);
          const tier = tierForUsedPercent(w.usedPercent);
          const u = Math.round(w.usedPercent);
          const r = Math.round(w.remainingPercent);
          const text = mode === 'remaining'
            ? (zhFlag ? `${lbl}剩 ${r}%` : `${lbl} ${r}% left`)
            : mode === 'both'
              ? (zhFlag ? `${lbl} ${u}%·余${r}%` : `${lbl} ${u}%/${r}%`)
              : `${lbl} ${u}%`;
          partsText.push(text);
          return h(Fragment, { key: w.id },
            idx > 0 ? h('span', { className: 'dqs-chip-sep', 'aria-hidden': 'true' }, '|') : null,
            h('span', { className: `dqs-tier-${tier}` }, text),
          );
        });
        const availCards = Number(snapshot.resetCards?.available) || 0;
        if (availCards > 0) {
          const cardLabel = zhFlag ? `卡×${availCards}` : `R×${availCards}`;
          partsText.push(cardLabel);
          winNodes.push(
            h(Fragment, { key: '__rc' },
              h('span', { className: 'dqs-chip-sep', 'aria-hidden': 'true' }, '|'),
              h('span', { className: 'dqs-tier-low' }, cardLabel),
            ),
          );
        }
        bodyNode = winNodes;
        ariaSummary = partsText.join(' | ');
      } else if (snapshot && snapshot.status === 'ok' && snapshot.balance) {
        const tier = tierForBalance(snapshot.balance.amount);
        const shortName = snapshot.shortName || snapshot.adapterName || 'Quota';
        ariaSummary = `${shortName} ${formatCurrencyAmount(snapshot.balance.amount, snapshot.balance.currency)}`;
        bodyNode = h('span', { className: `dqs-tier-${tier}` }, ariaSummary);
      } else if (snapshot && snapshot.status === 'telemetry' && snapshot.telemetry) {
        const shortName = snapshot.shortName || snapshot.adapterName || 'Model';
        const todayTok = snapshot.telemetry.todayTokens || 0;
        ariaSummary = todayTok > 0
          ? `${shortName} · ${t('dock.todayTag')} ${formatTokens(todayTok, zhFlag)}`
          : `${shortName} · ${t('chip.connected')}`;
        bodyNode = h('span', { className: 'dqs-tier-low' }, ariaSummary);
      } else if (snapshot) {
        const shortName = snapshot.shortName || snapshot.adapterName || 'Quota';
        const statusTag = snapshot.status === 'auth_failed'
          ? t('chip.authFailed')
          : snapshot.status === 'stub' || snapshot.status === 'unsupported'
            ? t('chip.stub')
            : snapshot.status === 'unconfigured'
              ? t('chip.unconfigured')
              : t('chip.error');
        ariaSummary = `${shortName} · ${statusTag}`;
        bodyNode = h('span', { className: 'dqs-chip-muted' }, ariaSummary);
      } else {
        ariaSummary = t('chip.noData');
        bodyNode = h('span', { className: 'dqs-chip-muted' }, ariaSummary);
      }

      const chipLowAlert = evaluateQuotaAlerts(null, snapshot, settings.alerts, zhFlag, settings.pricing).lowAlerts[0] || null;
      const chipAlertTip = chipLowAlert ? ` · ${chipLowAlert.text}` : '';

      return h(Fragment, null,
        h('button', {
          ref: chipRef,
          type: 'button',
          className: `dqs-chip dqs-chip-${placement}${autoRedeemChipOn ? ' dqs-chip-has-auto' : ''}${chipLowAlert ? ' dqs-chip-alert' : ''}`,
          'data-loading': loading ? 'true' : 'false',
          'aria-expanded': open ? 'true' : 'false',
          'aria-haspopup': 'dialog',
          'aria-label': `${t('chip.ariaPrefix')}${ariaSummary}${autoTip}${chipAlertTip}`,
          title: `${ariaSummary}${chipUnsynced ? ` (${t('chip.unsynced')})` : ''}${autoTip}${chipAlertTip}`,
        onPointerEnter: handleEnter,
        onPointerLeave: handleLeave,
          onClick: handleClick,
        },
          bodyNode,
          chipUnsynced ? h('span', { className: 'dqs-chip-unsynced' }, t('chip.unsynced')) : null,
          autoRedeemChipOn
            ? h('span', { className: 'dqs-chip-auto-tag' }, t('pop.autoRedeemBadge'))
            : null,
          loading ? h('span', { className: 'dqs-spin', 'aria-hidden': 'true' }) : null,
        ),
        open
          ? h(QuotaPopover, {
              anchorEl: chipRef.current,
              panelRef,
              pinned,
              snapshot,
              loading,
              modelInfo,
              effectiveAdapterId,
              store,
              state,
              t,
              onMouseEnter: clearCloseTimer,
              onMouseLeave: scheduleHoverClose,
              onInteractLock: (locked) => {
                interactLockRef.current = locked;
                if (locked) clearCloseTimer();
              },
              onClose: closePopover,
              onRefresh: () => { void store.fetchQuota(modelInfo.provider, modelInfo.model, effectiveAdapterId, 'manual'); },
            })
          : null,
      );
    }

    /* =========================================================================
     * 3. ZCode-Style Clickable Analytics Dashboard Popover (Speed / Tokens / Tools)
     * ======================================================================= */
    /** Width of a rendered element, kept up to date while it or its content changes. */
    function useElementWidth(ref, deps) {
      const [width, setWidth] = React.useState(0);
      React.useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return undefined;
        const update = () => setWidth(el.clientWidth);
        update();
        if (typeof ResizeObserver === 'undefined') return undefined;
        const observer = new ResizeObserver(update);
        observer.observe(el);
        return () => observer.disconnect();
      }, deps);
      return width;
    }

    /**
     * How many items share one label. A label is about `labelWidth` wide, so when the items are
     * denser than that only every n-th one is labelled (see isLabelled).
     */
    function useLabelEvery(count, width, labelWidth) {
      return width > 0 && count > 0 ? Math.max(1, Math.ceil((labelWidth * count) / width)) : 1;
    }

    /** The last item is always labelled; before it, one label per `every` items. */
    function isLabelled(index, last, every) {
      return (index - last) % every === 0;
    }

    /** Hidden labels keep their place, so the bars' baseline does not move. */
    const HIDDEN_LABEL = { visibility: 'hidden' };

    /**
     * Bars layer of the speed chart. The bars always fit the available width: they shrink and the
     * gap narrows instead of overflowing the card. Once they are too narrow for one label each,
     * only every n-th speed and time label is drawn, always including the last one.
     */
    function SpeedBars({ turns, yMax, hoveredBar, setHoveredBar, colorOf }) {
      const ref = React.useRef(null);
      const width = useElementWidth(ref, [turns.length]);
      const every = useLabelEvery(turns.length, width, 34); // one speed label is about 34px
      const last = turns.length - 1;
      return h('div', { className: 'dqs-barchart-bars', ref },
        turns.map((item, idx) => {
          const pct = Math.max(4, Math.min(100, ((item.tps || 0) / yMax) * 100));
          const tier = tierForTps(item.tps);
          const isHot = hoveredBar && hoveredBar.item.key === item.key;
          const labelled = isLabelled(idx, last, every);
          return h('div', {
            key: item.key || idx,
            className: `dqs-barchart-col${isHot ? ' dqs-barchart-hot' : ''}`,
            onMouseEnter: (e) => setHoveredBar({ item, rect: e.currentTarget.getBoundingClientRect() }),
            onMouseLeave: () => setHoveredBar((prev) => (prev && prev.item.key === item.key ? null : prev)),
          },
            h('div', { className: 'dqs-barchart-bararea' },
              h('div', { className: 'dqs-barchart-barbox', style: { height: `${pct}%` } },
                h('span', { className: `dqs-barchart-val dqs-tier-${tier}`, style: labelled ? undefined : HIDDEN_LABEL }, formatTps(item.tps)),
                // Height already shows the speed, so the bar itself is colored by model.
                h('div', { className: 'dqs-barchart-bar', style: { background: colorOf(item.model) } }),
              ),
            ),
            h('span', { className: 'dqs-barchart-xlbl', style: labelled ? undefined : HIDDEN_LABEL }, formatShortTime(item.endTs)),
          );
       }),
     );
    }

    /**
     * The daily token chart: one bar per day, stacked by model. It fits the available width the
     * same way as the speed chart, and its labels thin out the same way when the days are dense.
     */
    function DailyBars({ days, colorOf, zh, reqsSuffix }) {
      const ref = React.useRef(null);
      const width = useElementWidth(ref, [days.length]);
      const every = useLabelEvery(days.length, width, 40); // a token amount such as "270.3亿" is about 40px
      const last = days.length - 1;
      const maxTok = Math.max(1, ...days.map((d) => d.totalTokens || 0));
      return h('div', { className: 'dqs-daily-bars', ref },
        days.map((d, idx) => {
          // Each day is one bar split by model. An older host that sends no breakdown gets a
          // single neutral bar for the day total.
          const parts = Array.isArray(d.byModel) && d.byModel.length > 0
            ? d.byModel.filter((p) => p && (p.totalTokens || 0) > 0)
            : ((d.totalTokens || 0) > 0 ? [{ model: '', totalTokens: d.totalTokens, requests: d.requests }] : []);
          const sum = parts.reduce((acc, p) => acc + (p.totalTokens || 0), 0);
          const tip = [
            `${d.day}: ${formatTokens(d.totalTokens, zh)} (${d.requests}${reqsSuffix})`,
            ...parts.map((p) => `${p.model || '—'}: ${formatTokens(p.totalTokens, zh)}${sum > 0 ? ` (${Math.round((p.totalTokens / sum) * 100)}%)` : ''}`),
          ].join('\n');
          const labelled = isLabelled(idx, last, every);
          return h('div', { key: d.day, className: 'dqs-trend-col', title: tip },
            h('span', { className: 'dqs-trend-val', style: labelled ? undefined : HIDDEN_LABEL }, formatTokens(d.totalTokens, zh)),
            h('div', { className: 'dqs-trend-bar-bg' },
              sum > 0
                ? h('div', {
                    className: 'dqs-trend-stack',
                    style: { height: `${Math.max(8, Math.round((sum / maxTok) * 100))}%` },
                  },
                  parts.map((p, pIdx) => h('div', {
                    key: `${p.model || 'total'}-${pIdx}`,
                    className: 'dqs-trend-seg',
                    style: {
                      height: `${((p.totalTokens || 0) / sum) * 100}%`,
                      background: p.model ? colorOf(p.model) : 'var(--dsw-alias-interactive-bg-active)',
                    },
                  })),
                )
                : null,
            ),
            h('span', { className: 'dqs-trend-lbl', style: labelled ? undefined : HIDDEN_LABEL }, d.day.slice(5)),
          );
        }),
      );
    }

    function localToday() {
      const now = new Date();
      return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    }

    function useDates() {
      const [from, setFrom] = React.useState(localToday);
      const [until, setUntil] = React.useState('');
      const today = localToday();
      const valid = !!from && from <= today && (!until || (until >= from && until <= today));
      const range = valid ? `dates:${from}:${until || from}` : '';
      return { today, from, setFrom, until, setUntil, valid, range };
    }

    function DateRow({ dates, t }) {
      const { today, from, setFrom, until, setUntil, valid } = dates;
      return h('div', { className: 'dqs-dates' },
        h('label', null, t('an.from'), h('input', {
          type: 'date', value: from, max: today, required: true, 'data-dqs-from': '',
          onChange: (e) => {
            const value = e.currentTarget.value;
            setFrom(value);
            if (until && value > until) setUntil('');
          },
        })),
        h('label', null, t('an.to'), h('input', {
          type: 'date', value: until, min: from, max: today, 'data-dqs-until': '',
          onChange: (e) => setUntil(e.currentTarget.value),
        })),
        until
          ? h('button', { type: 'button', className: 'dqs-mini-btn', onClick: () => setUntil('') }, t('an.singleDay'))
          : h('span', null, t('an.singleDay')),
        !valid ? h('span', { role: 'alert' }, t('an.invalidDates')) : null,
      );
    }

    function AnalyticsPopover({ anchorEl, initialView, initialScope, initialRange, sessionId, cwd, store, t, onClose }) {
      const panelRef = React.useRef(null);
      const zhFlag = isZhLocale(t);
      const storeState = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
      const pricing = storeState.settings?.pricing || DEFAULT_PRICING;
      const dockKey = `${sessionId || ''}|${cwd || ''}`;
      const dockSummary = storeState.dockSummaryByKey?.[dockKey] || Object.values(storeState.dockSummaryByKey || {})[0] || null;

      const [view, setView] = React.useState(initialView || 'speed');
      const [scope, setScope] = React.useState(initialScope || 'all');
      const [range, setRange] = React.useState(initialRange || 'recent');
      const dates = useDates();
      const queryRange = range === 'custom' ? dates.range : range;
      const [month, setMonth] = React.useState(currentMonthStr);
      const [speedChartMode, setSpeedChartMode] = React.useState((initialRange || 'recent') === 'month' ? 'calendar' : 'trend');
      const [hoveredBar, setHoveredBar] = React.useState(null); // { item, rect }
      const [excludedModels, setExcludedModels] = React.useState(() => new Set());
      const [data, setData] = React.useState(null);
      const [loading, setLoading] = React.useState(true);
      const [error, setError] = React.useState('');
      const [reloadNonce, setReloadNonce] = React.useState(0);
      const [overviewState, setOverviewState] = React.useState({ loading: false, error: '', items: [], totalConfigured: 0, truncated: false, loaded: false });

      const loadOverview = React.useCallback((fresh = false) => {
        setOverviewState((prev) => ({ ...prev, loading: true, error: '' }));
        void store.fetchOverview(fresh)
          .then((res) => {
            setOverviewState({
              loading: false,
              error: '',
              items: Array.isArray(res?.items) ? res.items : [],
              totalConfigured: Number(res?.totalConfigured) || (Array.isArray(res?.items) ? res.items.length : 0),
              truncated: Boolean(res?.truncated),
              loaded: true,
            });
          })
          .catch((err) => {
            setOverviewState((prev) => ({ ...prev, loading: false, error: err?.message || 'Failed to load', loaded: true }));
          });
      }, [store]);

      React.useEffect(() => {
        if (view === 'overview' && !overviewState.loaded && !overviewState.loading) {
          loadOverview(false);
        }
      }, [view, overviewState.loaded, overviewState.loading, loadOverview]);

      React.useEffect(() => {
        setView(initialView || 'speed');
        if (initialScope) setScope(initialScope);
        if (initialRange) {
          setRange(initialRange);
          setSpeedChartMode(initialRange === 'month' ? 'calendar' : 'trend');
        }
      }, [initialView, initialScope, initialRange]);

      // Reset model exclusions & bar hover whenever scope/range/month/session changes
      React.useEffect(() => {
        setExcludedModels(new Set());
        setHoveredBar(null);
      }, [scope, queryRange, month, sessionId]);

      React.useEffect(() => {
        if (range === 'custom' && dates.from) setMonth(dates.from.slice(0, 7));
      }, [range, dates.from]);

      const selectedModelList = React.useMemo(() => {
        if (!data || !Array.isArray(data.availableModels) || excludedModels.size === 0) return [];
        const kept = data.availableModels.map((m) => m.model).filter((m) => !excludedModels.has(m));
        return kept.length === data.availableModels.length ? [] : kept;
      }, [data?.availableModels, excludedModels]);

      const selectedModelsKey = selectedModelList.join(',');

      React.useEffect(() => {
        let cancelled = false;
        if (!queryRange) {
          setData(null);
          setLoading(false);
          setError(t('an.invalidDates'));
          return;
        }
        setData((prev) => prev?.range === queryRange ? prev : null);
        setLoading(true);
        setError('');
        void store.fetchAnalytics({
          scope,
          range: queryRange,
          sessionId,
          cwd,
          month,
          models: selectedModelsKey ? selectedModelsKey.split(',') : [],
        }).then((res) => {
          if (!cancelled) {
            setData(res);
            setError('');
            setLoading(false);
          }
        }).catch((err) => {
          if (!cancelled) {
            setError(err?.message || t('an.loadError'));
            setLoading(false);
          }
        });
        return () => { cancelled = true; };
      }, [store, scope, queryRange, sessionId, cwd, month, selectedModelsKey, reloadNonce, t]);

      React.useEffect(() => {
        if (panelRef.current && typeof panelRef.current.focus === 'function') {
          panelRef.current.focus({ preventScroll: true });
        }
      }, []);

      const pos = useFloatingPosition(anchorEl, panelRef, 760, [view, scope, range, month, speedChartMode, data]);

      React.useEffect(() => {
        const onKey = (e) => {
          if (shouldDismissPanel(e)) {
            onClose();
            if (anchorEl && typeof anchorEl.focus === 'function') anchorEl.focus();
          }
        };
        const onPointerDown = (e) => {
          const target = e.target;
          if (isPanelTarget(target, anchorEl, panelRef.current)) return;
          onClose();
        };
        document.addEventListener('keydown', onKey);
        document.addEventListener('pointerdown', onPointerDown, true);
        return () => {
          document.removeEventListener('keydown', onKey);
          document.removeEventListener('pointerdown', onPointerDown, true);
        };
      }, [anchorEl, onClose]);

      if (!anchorEl || typeof document === 'undefined' || !document.body) return null;

      const style = pos
        ? { left: `${pos.left}px`, top: `${pos.top}px`, width: `${pos.width}px`, maxHeight: `${pos.maxHeight}px`, visibility: 'visible' }
        : { left: '-9999px', top: '-9999px', width: '740px', visibility: 'hidden' };

      const summary = data?.summary || {};
      const modelsBreakdown = data?.modelsBreakdown || [];
      // One color per model for the whole Token view (table dots, legend and stacked daily bars).
      const availableModels = data?.availableModels || [];
      // One color per model across both dashboards (tables, legends, stacked bars, hover cards).
      const modelColorOf = makeModelColorMap([...modelsBreakdown, ...availableModels].map((m) => m.model));
      const activeCount = availableModels.filter((m) => !excludedModels.has(m.model)).length;

      const toggleModel = (modelName) => {
        setExcludedModels((prev) => {
          const next = new Set(prev);
          if (next.has(modelName)) {
            next.delete(modelName);
          } else {
            const remainingActive = availableModels.filter((m) => m.model !== modelName && !next.has(m.model)).length;
            if (remainingActive >= 1) next.add(modelName);
          }
          return next;
        });
      };

      // Build calendar grid for `month` (YYYY-MM)
      const renderSpeedCalendar = () => {
        const [y, m] = month.split('-').map(Number);
        const firstDow = new Date(y, m - 1, 1).getDay();
        const daysInMonth = new Date(y, m, 0).getDate();
        const dayMap = new Map();
        for (const d of data?.calendarDays || []) dayMap.set(d.dayNum, d);

        const weekdays = zhFlag
          ? ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
          : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const cells = [];
        for (let i = 0; i < firstDow; i++) cells.push(h('div', { key: `pad-${i}`, className: 'dqs-cal-pad' }));
        for (let day = 1; day <= daysInMonth; day++) {
          const item = dayMap.get(day);
          const tier = item?.avgTps != null ? tierForTps(item.avgTps) : 'empty';
          const isToday = data?.todayKey === `${y}-${pad2(m)}-${pad2(day)}`;
          cells.push(
            h('div', {
              key: `d-${day}`,
              className: `dqs-cal-cell dqs-cal-${tier}${isToday ? ' dqs-cal-today' : ''}`,
              title: item
                ? `${item.day}: ${item.avgTps ?? '—'} t/s · ${formatTokens(item.totalTokens, zhFlag)} · ${item.requests}${t('dock.reqsSuffix')}`
                : `${y}-${pad2(m)}-${pad2(day)}`,
            },
              h('div', { className: 'dqs-cal-top' },
                h('span', { className: 'dqs-cal-day' }, String(day)),
                item && item.models.length > 0
                  ? h('span', { className: 'dqs-cal-dots' },
                      item.models.slice(0, 3).map((mn) =>
                        h('span', { key: mn, className: 'dqs-dot', style: { background: modelColorOf(mn) } }),
                      ),
                    )
                  : null,
              ),
              item && item.avgTps != null
                ? h('div', { className: 'dqs-cal-speed' }, formatTps(item.avgTps))
                : null,
              item
                ? h('div', { className: 'dqs-cal-tok' }, formatTokens(item.totalTokens, zhFlag))
                : null,
            ),
          );
        }
        return h('div', { className: 'dqs-cal-wrap' },
          h('div', { className: 'dqs-cal-weekdays' },
            weekdays.map((w) => h('span', { key: w }, w)),
          ),
          h('div', { className: 'dqs-cal-grid' }, cells),
        );
      };

      const renderSpeedTrend = () => {
        const turns = Array.isArray(data?.recentTurns) && data.recentTurns.length > 0
          ? data.recentTurns
          : (data?.recentSteps || []).slice(-10).map((s, i) => ({
              key: `st-${s.ts}-${i}`,
              model: s.model,
              startTs: s.startTs || s.ts,
              endTs: s.ts,
              tps: s.tps,
              decodeMs: s.decodeMs || 0,
              billedInput: s.billedInput || 0,
              outputTokens: s.outputTokens || 0,
              totalTokens: s.totalTokens || 0,
              estCostCny: s.estCostCny || 0,
              isFallbackPrice: Boolean(s.isFallbackPrice),
            }));
        if (turns.length === 0) return h('div', { className: 'dqs-empty' }, t('an.noData'));

        const maxVal = Math.max(...turns.map((x) => x.tps || 0));
        const yMax = Math.max(100, Math.ceil(maxVal / 50) * 50);
        const yTicks = [yMax, Math.round(yMax * 0.75), Math.round(yMax * 0.5), Math.round(yMax * 0.25), 0];

        return h('div', { className: 'dqs-barchart-wrap' },
          // The plot box spans exactly the bar area (above the x labels and the legend), so the
          // gridlines line up with the bars: the 0 line is the bars' baseline.
          h('div', { className: 'dqs-barchart-plot' },
          // Y-axis scale + dashed gridlines
          h('div', { className: 'dqs-barchart-grid' },
            yTicks.map((tick) =>
              h('div', { key: tick, className: 'dqs-barchart-gridrow' },
                h('span', { className: 'dqs-barchart-ytick' }, String(tick)),
                h('span', { className: 'dqs-barchart-gline' }),
              ),
          ),
          ),
          // Bars layer aligned over gridlines
          h(SpeedBars, { turns, yMax, hoveredBar, setHoveredBar, colorOf: modelColorOf }),
          ),
          (() => {
            // Legend of the models drawn in this chart.
            const names = [...new Set(turns.map((x) => x.model).filter(Boolean))];
            if (names.length === 0) return null;
            const shown = names.slice(0, 8);
            return h('div', { className: 'dqs-trend-legend' },
              shown.map((name) => h('span', { key: name, className: 'dqs-trend-legend-item' },
                h('span', { className: 'dqs-dot', style: { background: modelColorOf(name) } }),
                name,
              )),
              names.length > shown.length ? h('span', { className: 'dqs-trend-legend-item dqs-muted' }, `+${names.length - shown.length}`) : null,
            );
          })(),
        );
      };

      const renderBarHoverCard = () => {
        if (!hoveredBar || !hoveredBar.item || !hoveredBar.rect) return null;
        const it = hoveredBar.item;
        const r = hoveredBar.rect;
        const cardW = 300;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        let left = r.right + 12;
        if (left + cardW > vw - 12) left = Math.max(12, r.left - cardW - 12);
        let top = Math.max(12, Math.min(vh - 220, r.top - 20));
        const timeText = it.startTs && it.endTs
          ? `${formatDateTime(it.startTs)}:${pad2(new Date(it.startTs).getSeconds())} – ${formatShortTimeSec(it.endTs)}`
          : formatDateTime(it.endTs);
        const durSec = it.decodeMs > 0 ? `${(it.decodeMs / 1000).toFixed(1)}${zhFlag ? '秒' : 's'}` : '—';
        const priceStr = it.estCostCny != null
          ? `${formatEstCost(it.estCostCny, pricing, { showSmall: true })}${it.isFallbackPrice ? (zhFlag ? ' · 含兜底估价' : ' · est.') : ''}`
          : '—';

        return ReactDOM.createPortal(
          h('div', {
            className: 'dqs-bar-tip',
            style: { left: `${Math.round(left)}px`, top: `${Math.round(top)}px`, width: `${cardW}px` },
          },
            h('div', { className: 'dqs-bar-tip-row' },
              h('span', { className: 'dqs-muted' }, zhFlag ? '时间' : 'Time'),
              h('span', { className: 'dqs-strong' }, timeText),
            ),
            h('div', { className: 'dqs-bar-tip-row' },
              h('span', { className: 'dqs-muted' }, zhFlag ? '速度' : 'Speed'),
              h('span', { className: `dqs-tier-${tierForTps(it.tps)} dqs-strong` }, `${formatTps(it.tps)} t/s`),
            ),
            h('div', { className: 'dqs-bar-tip-row' },
              h('span', { className: 'dqs-muted' }, zhFlag ? '模型型号' : 'Model'),
              h('span', { className: 'dqs-an-mname dqs-strong', title: it.model || '' },
                h('span', { className: 'dqs-dot', style: { background: modelColorOf(it.model) } }),
                h('span', { className: 'dqs-model-nowrap' }, it.model || '—'),
              ),
            ),
            h('div', { className: 'dqs-bar-tip-row' },
              h('span', { className: 'dqs-muted' }, zhFlag ? 'Token 总消耗' : 'Total tokens'),
              h('span', { className: 'dqs-bar-tip-stack' },
                h('span', { className: 'dqs-strong' }, `${formatTokens(it.totalTokens || 0, zhFlag)} token`),
                h('span', { className: 'dqs-muted dqs-bar-tip-sub' },
                  zhFlag
                    ? `(输入 ${formatTokens(it.billedInput || 0, true)} · 输出 ${formatCount(it.outputTokens || 0)})`
                    : `(in ${formatTokens(it.billedInput || 0, false)} · out ${formatCount(it.outputTokens || 0)})`,
                ),
              ),
            ),
            h('div', { className: 'dqs-bar-tip-row' },
              h('span', { className: 'dqs-muted' }, zhFlag ? '生成耗时' : 'Gen time'),
              h('span', { className: 'dqs-strong' }, durSec),
            ),
            h('div', { className: 'dqs-bar-tip-row' },
              h('span', { className: 'dqs-muted' }, zhFlag ? '预估价格' : 'Est. cost'),
              h('span', { className: 'dqs-strong' }, priceStr),
            ),
          ),
          document.body,
        );
      };

      const avgTier = tierForTps(summary.avgTps);
      const tierBadgeText = avgTier === 'low' ? t('an.tierFast') : avgTier === 'mid' ? t('an.tierMid') : avgTier === 'high' ? t('an.tierSlow') : '—';
      const monthTitle = zhFlag ? `${month.slice(0, 4)}年${Number(month.slice(5, 7))}月` : month;

      return ReactDOM.createPortal(
        h('div', {
          ref: panelRef,
          tabIndex: -1,
          className: 'dqs-analytics-pop',
          role: 'dialog',
          'aria-label': view === 'overview' ? (zhFlag ? '全供应商总览' : 'All providers') : t(view === 'speed' ? 'an.tabSpeed' : view === 'tokens' ? 'an.tabTokens' : 'an.tabTools'),
          style,
        },
          // Top header bar: View tabs + Scope + Time Range + Close
          h('div', { className: 'dqs-an-header' },
            h('div', { className: 'dqs-an-views', role: 'tablist' },
              [
                ['speed', 'Gauge', t('an.tabSpeed')],
                ['tokens', 'Data', t('an.tabTokens')],
                ['tools', 'Wrench', t('an.tabTools')],
                ['overview', 'FolderOpen', zhFlag ? '全供应商' : 'Providers'],
              ].map(([id, icon, lbl]) =>
                h('button', {
                  key: id,
                  type: 'button',
                  role: 'tab',
                  'aria-selected': view === id ? 'true' : 'false',
                  className: 'dqs-an-view-btn',
                  'data-active': view === id ? 'true' : 'false',
                  onClick: () => setView(id),
                }, quotaCaption(icon, lbl)),
              ),
            ),
            view !== 'overview' ? h('div', { className: 'dqs-an-filters' },
              h('span', { className: 'dqs-an-flabel' }, t('an.scopeLabel')),
              h('div', { className: 'dqs-seg' },
                [
                  ['recent', t('an.scopeRecent')],
                  ['session', t('an.scopeSession')],
                  ['project', t('an.scopeProject')],
                  ['all', t('an.scopeAll')],
                ].map(([sc, lbl]) =>
                  h('button', {
                    key: sc,
                    type: 'button',
                    className: 'dqs-seg-btn',
                    'aria-pressed': scope === sc ? 'true' : 'false',
                    'data-active': scope === sc ? 'true' : 'false',
                    onClick: () => setScope(sc),
                  }, lbl),
                ),
              ),
              h('span', { className: 'dqs-an-flabel' }, t('an.rangeLabel')),
              h('div', { className: 'dqs-seg' },
                [
                  ['recent', t('an.rangeRecent')],
                  ['today', t('an.rangeToday')],
                  ['7d', t('an.range7d')],
                  ['30d', t('an.range30d')],
                  ['month', t('an.rangeMonth')],
                  ['all', t('an.rangeAll')],
                  ['custom', t('an.rangeCustom')],
                ].map(([rg, lbl]) =>
                  h('button', {
                    key: rg,
                    type: 'button',
                    className: 'dqs-seg-btn',
                    'aria-pressed': range === rg ? 'true' : 'false',
                    'data-active': range === rg ? 'true' : 'false',
                    onClick: () => {
                      setRange(rg);
                      if (range === 'custom' && rg !== 'custom') setMonth(currentMonthStr());
                      if (rg === 'month') setSpeedChartMode('calendar');
                      else if (rg === 'recent' || rg === 'today' || rg === '7d' || rg === '30d' || rg === 'custom') setSpeedChartMode('trend');
                    },
                  }, lbl),
                ),
              ),
              h('button', {
                type: 'button',
                className: 'dqs-pop-close',
                'aria-label': t('pop.close'),
                onClick: () => {
                  onClose();
                  if (anchorEl && typeof anchorEl.focus === 'function') anchorEl.focus();
                },
              }, quotaIcon('Close', 14)),
            ) : h('div', { className: 'dqs-an-filters' },
              h('button', {
                type: 'button',
                className: 'dqs-mini-btn',
                disabled: overviewState.loading,
                onClick: () => loadOverview(true),
              }, overviewState.loading ? t('pop.refreshing') : quotaCaption('Refresh', zhFlag ? '刷新全部' : 'Refresh all')),
              h('button', {
                type: 'button',
                className: 'dqs-pop-close',
                'aria-label': t('pop.close'),
                onClick: () => {
                  onClose();
                  if (anchorEl && typeof anchorEl.focus === 'function') anchorEl.focus();
                },
              }, quotaIcon('Close', 14)),
            ),
          ),

          view !== 'overview' && range === 'custom' && h(DateRow, { dates, t }),

          // Model Filter Pills Row (for Speed & Token views)
          view !== 'tools' && view !== 'overview' && availableModels.length > 0
            ? h('div', { className: 'dqs-an-modelbar' },
                h('span', { className: 'dqs-an-flabel' }, t('an.modelFilter')),
                h('div', { className: 'dqs-an-pills' },
                  availableModels.map((m, idx) => {
                    const active = !excludedModels.has(m.model);
                    return h('button', {
                      key: m.model,
                      type: 'button',
                      className: 'dqs-model-pill',
                      'data-active': active ? 'true' : 'false',
                      'aria-pressed': active ? 'true' : 'false',
                      onClick: () => toggleModel(m.model),
                    },
                      h('span', { className: 'dqs-dot', style: { background: modelColorOf(m.model, idx) } }),
                      h('span', null, m.model),
                    );
                  }),
                ),
                h('span', { className: 'dqs-an-selected' },
                  t('an.selectedModels', { sel: activeCount, total: availableModels.length }),
                ),
              )
            : null,

          // Main Content Area
          h('div', { role: 'tabpanel' },
          view !== 'overview' && error && !data
            ? h('div', { className: 'dqs-empty-box' },
                h('div', { className: 'dqs-tier-high' }, `${t('an.loadError')}: ${error}`),
                h('div', { className: 'dqs-empty-actions' },
                  h('button', {
                    type: 'button',
                    className: 'dqs-mini-btn',
                    onClick: () => setReloadNonce((n) => n + 1),
                  }, t('pop.retry')),
                ),
              )
            : view !== 'overview' && loading && !data
              ? h('div', { className: 'dqs-empty' }, t('an.loading'))
              : view !== 'tools' && view !== 'overview' && data && !(summary.requests > 0) && !(speedChartMode === 'calendar' && (data.calendarDays || []).length > 0)
                ? h('div', { className: 'dqs-empty-box' },
                    h('div', { className: 'dqs-muted' }, t('an.noData')),
                    h('div', { className: 'dqs-empty-actions' },
                      range !== '7d'
                        ? h('button', { type: 'button', className: 'dqs-mini-btn', onClick: () => { setScope('all'); setRange('7d'); } }, t('an.switch7d'))
                        : null,
                      range !== 'all' || scope !== 'all'
                        ? h('button', { type: 'button', className: 'dqs-mini-btn', onClick: () => { setScope('all'); setRange('all'); } }, t('an.switchAll'))
                        : null,
                      h('button', { type: 'button', className: 'dqs-mini-btn', onClick: () => setReloadNonce((n) => n + 1) }, t('pop.refresh')),
                    ),
                  )
              : view === 'speed'
              /* ---------- SPEED DASHBOARD ---------- */
              ? h('div', { className: 'dqs-an-split' },
                  h('div', { className: 'dqs-an-left' },
                    h('div', { className: 'dqs-an-subhead-row' },
                      h('div', { className: 'dqs-an-subhead' },
                        t('an.avgSpeedHead', { models: modelsBreakdown.length, turns: summary.turns || 0 }),
                      ),
                      h('span', { className: `dqs-tier-pill-inline dqs-tier-${avgTier}` }, tierBadgeText),
                    ),
                    h('div', { className: `dqs-an-hero dqs-tier-${avgTier}` },
                      summary.avgTps != null ? `${formatTps(summary.avgTps)}` : '—',
                      h('span', { className: 'dqs-an-hero-unit' }, ' t/s'),
                    ),
                    data?.updatedAt
                      ? h('div', { className: 'dqs-an-cutoff' },
                          `${t('an.cutoff')} ${formatShortTimeSec(data.updatedAt)}`,
                          loading ? ` · ${t('an.updating')}` : '',
                        )
                      : null,

                    modelsBreakdown.length > 0
                      ? h(Fragment, null,
                          h('div', { className: 'dqs-an-sec-lbl' }, t('an.modelDist')),
                          h('div', { className: 'dqs-stack-bar' },
                            modelsBreakdown.map((m, i) =>
                              h('div', {
                                key: m.model,
                                className: 'dqs-stack-seg',
                                style: { width: `${Math.max(2, m.sharePercent)}%`, background: modelColorOf(m.model, i) },
                                title: `${m.model}: ${m.sharePercent}%`,
                              }),
                            ),
                          ),
                          h('div', { className: 'dqs-an-table' },
                            h('div', { className: 'dqs-an-tr dqs-an-th' },
                              h('span', null, t('an.colModel')),
                              h('span', { className: 'dqs-num' }, t('an.colSpeed')),
                              h('span', { className: 'dqs-num' }, t('an.colShare')),
                            ),
                            modelsBreakdown.slice(0, 6).map((m, i) =>
                              h('div', { key: m.model, className: 'dqs-an-tr' },
                                h('span', { className: 'dqs-an-mname' },
                                  h('span', { className: 'dqs-dot', style: { background: modelColorOf(m.model, i) } }),
                                  h('span', { className: 'dqs-trunc' }, m.model),
                                ),
                                h('span', { className: 'dqs-num' }, m.avgTps != null ? `${m.avgTps} t/s` : '—'),
                                h('span', { className: 'dqs-num dqs-muted' }, `${m.sharePercent}%`),
                              ),
                            ),
                          ),
                        )
                      : h('div', { className: 'dqs-empty-sm' }, t('an.noData')),

                    h('div', { className: 'dqs-kpi-strip' },
                      speedChartMode === 'trend'
                        ? h(Fragment, null,
                            h('div', { className: 'dqs-kpi' },
                              h('span', { className: 'dqs-kpi-lbl' }, zhFlag ? '峰值' : 'Peak'),
                              h('span', { className: 'dqs-kpi-val dqs-tier-low' }, summary.peakTurnTps != null ? formatTps(summary.peakTurnTps) : '—'),
                            ),
                            h('div', { className: 'dqs-kpi' },
                              h('span', { className: 'dqs-kpi-lbl' }, zhFlag ? '最低' : 'Low'),
                              h('span', { className: 'dqs-kpi-val dqs-tier-mid' }, summary.minTurnTps != null ? formatTps(summary.minTurnTps) : '—'),
                            ),
                            h('div', { className: 'dqs-kpi' },
                              h('span', { className: 'dqs-kpi-lbl' }, zhFlag ? '最新' : 'Latest'),
                              h('span', { className: `dqs-kpi-val dqs-tier-${tierForTps(summary.latestTurnTps)}` },
                                summary.latestTurnTps != null ? formatTps(summary.latestTurnTps) : '—',
                              ),
                            ),
                          )
                        : h(Fragment, null,
                            h('div', { className: 'dqs-kpi' },
                              h('span', { className: 'dqs-kpi-lbl' }, t('an.maxDaily')),
                              h('span', { className: 'dqs-kpi-val dqs-tier-low' }, summary.maxDailyTps != null ? formatTps(summary.maxDailyTps) : '—'),
                            ),
                            h('div', { className: 'dqs-kpi' },
                              h('span', { className: 'dqs-kpi-lbl' }, t('an.minDaily')),
                              h('span', { className: 'dqs-kpi-val dqs-tier-high' }, summary.minDailyTps != null ? formatTps(summary.minDailyTps) : '—'),
                            ),
                            h('div', { className: 'dqs-kpi' },
                              h('span', { className: 'dqs-kpi-lbl' }, t('an.latestDaily')),
                              h('span', { className: `dqs-kpi-val dqs-tier-${tierForTps(summary.latestDailyTps)}` },
                                summary.latestDailyTps != null ? formatTps(summary.latestDailyTps) : '—',
                              ),
                            ),
                          ),
                    ),
                  ),

                  h('div', { className: 'dqs-an-right' },
                    h('div', { className: 'dqs-an-right-head' },
                      h('span', { className: 'dqs-an-rtitle' },
                        speedChartMode === 'calendar'
                          ? t('an.calTitle')
                          : (zhFlag ? `最近 ${(data?.recentTurns || []).length || 10} 轮 · 生成速度` : `Last ${(data?.recentTurns || []).length || 10} turns · Speed`),
                      ),
                      h('div', { className: 'dqs-an-rctrls' },
                        h('div', { className: 'dqs-seg' },
                          h('button', {
                            type: 'button',
                            className: 'dqs-seg-btn',
                            'data-active': speedChartMode === 'trend' ? 'true' : 'false',
                            onClick: () => setSpeedChartMode('trend'),
                          }, zhFlag ? '柱图' : 'Bars'),
                          h('button', {
                            type: 'button',
                            className: 'dqs-seg-btn',
                            'data-active': speedChartMode === 'calendar' ? 'true' : 'false',
                            onClick: () => setSpeedChartMode('calendar'),
                          }, t('an.viewCal')),
                        ),
                        speedChartMode === 'calendar'
                          ? h('div', { className: 'dqs-month-nav' },
                              h('button', { type: 'button', className: 'dqs-mini-btn', 'aria-label': zhFlag ? '上个月' : 'Previous month', onClick: () => setMonth((m) => shiftMonth(m, -1)) }, quotaIcon('ChevronLeft')),
                              h('span', { className: 'dqs-month-lbl' }, monthTitle),
                              h('button', { type: 'button', className: 'dqs-mini-btn', 'aria-label': zhFlag ? '下个月' : 'Next month', onClick: () => setMonth((m) => shiftMonth(m, 1)) }, quotaIcon('ChevronRight')),
                            )
                          : (summary.spanStartTs
                              ? h('span', { className: 'dqs-muted dqs-span-lbl' }, formatTimeSpanRange(summary.spanStartTs, summary.spanEndTs))
                              : null),
                      ),
                    ),
                    speedChartMode === 'calendar' ? renderSpeedCalendar() : renderSpeedTrend(),
                  ),
                )
              : view === 'tokens'
                /* ---------- TOKEN USAGE DASHBOARD ---------- */
                ? h('div', { className: 'dqs-an-split' },
                    h('div', { className: 'dqs-an-left' },
                      h('div', { className: 'dqs-an-subhead' }, t('an.tokHero')),
                      h('div', { className: 'dqs-an-hero' }, formatTokens(summary.totalTokens || 0, zhFlag)),
                      h('div', { className: 'dqs-muted dqs-an-subline' },
                        t('an.tokTurnsReqs', {
                          turns: summary.turns || 0,
                          reqs: summary.requests || 0,
                          sessions: summary.sessions || 0,
                        }),
                      ),
                      h('div', { className: 'dqs-pop-grid dqs-tok-grid' },
                        h('div', { className: 'dqs-pop-label' }, t('an.tokInput')),
                        h('div', { className: 'dqs-pop-val dqs-strong' }, formatTokens(summary.billedInput || 0, zhFlag)),
                        h('div', { className: 'dqs-pop-label' }, t('an.tokCacheRead')),
                        h('div', { className: 'dqs-pop-val' },
                          (() => {
                            const exact = summary.cacheHitPercentExact ?? summary.cacheHitPercent;
                            const cTier = cacheHitTier(exact);
                            return h(Fragment, null,
                              h('span', { className: 'dqs-strong' }, formatTokens(summary.cacheRead || 0, zhFlag)),
                              exact != null
                                ? h('span', { className: `dqs-cache-hero dqs-cache-${cTier}` }, ` ${formatCachePct2(exact)}`)
                                : null,
                            );
                          })(),
                        ),
                        h('div', { className: 'dqs-pop-label' }, t('an.tokOutput')),
                        h('div', { className: 'dqs-pop-val dqs-strong' }, formatTokens(summary.outputTokens || 0, zhFlag)),
                        h('div', { className: 'dqs-pop-label' }, t('dock.ttftPrefix')),
                        h('div', { className: 'dqs-pop-val' }, summary.avgTtftMs != null ? formatDuration(summary.avgTtftMs) : '—'),
                        summary.estCostCny > 0 ? h(Fragment, null,
                          h('div', { className: 'dqs-pop-label' }, zhFlag ? '预估费用' : 'Est. cost'),
                          h('div', { className: 'dqs-pop-val dqs-strong' }, formatEstCost(summary.estCostCny, pricing, { showSmall: true })),
                        ) : null,
                        summary.cacheSavedCny > 0 ? h(Fragment, null,
                          h('div', { className: 'dqs-pop-label' }, zhFlag ? '缓存节省' : 'Cache saved'),
                          h('div', { className: 'dqs-pop-val dqs-tier-low dqs-strong' }, formatEstCost(summary.cacheSavedCny, pricing, { showSmall: true })),
                        ) : null,
                      ),
                      // Local daily / monthly budget progress bars
                      (pricing.dailyBudget > 0 || pricing.monthlyBudget > 0) ? h('div', { className: 'dqs-budget-box' },
                        pricing.dailyBudget > 0 ? (() => {
                          const spent = convertEstCost(dockSummary?.today?.estCostCny || 0, pricing);
                          const pct = Math.min(100, Math.round((spent.amount / pricing.dailyBudget) * 100));
                          const bTier = pct >= 90 ? 'high' : (pct >= 70 ? 'mid' : 'low');
                          return h('div', { className: 'dqs-budget-row' },
                            h('div', { className: 'dqs-budget-head' },
                              h('span', null, zhFlag ? '今日预算' : 'Daily budget'),
                              h('span', { className: `dqs-tier-${bTier}` }, `${spent.symbol}${spent.amount.toFixed(2)} / ${spent.symbol}${pricing.dailyBudget} (${pct}%)`),
                            ),
                            h('div', { className: 'dqs-bar-track' },
                              h('div', { className: `dqs-bar-fill dqs-bg-${bTier}`, style: { width: `${Math.max(2, pct)}%` } }),
                            ),
                          );
                        })() : null,
                        pricing.monthlyBudget > 0 ? (() => {
                          const spent = convertEstCost(dockSummary?.month?.estCostCny || 0, pricing);
                          const pct = Math.min(100, Math.round((spent.amount / pricing.monthlyBudget) * 100));
                          const bTier = pct >= 90 ? 'high' : (pct >= 70 ? 'mid' : 'low');
                          return h('div', { className: 'dqs-budget-row' },
                            h('div', { className: 'dqs-budget-head' },
                              h('span', null, zhFlag ? '本月预算' : 'Monthly budget'),
                              h('span', { className: `dqs-tier-${bTier}` }, `${spent.symbol}${spent.amount.toFixed(2)} / ${spent.symbol}${pricing.monthlyBudget} (${pct}%)`),
                            ),
                            h('div', { className: 'dqs-bar-track' },
                              h('div', { className: `dqs-bar-fill dqs-bg-${bTier}`, style: { width: `${Math.max(2, pct)}%` } }),
                            ),
                          );
                        })() : null,
                      ) : null,
                      data ? h('div', { className: 'dqs-export-row' },
                        h('button', {
                          type: 'button',
                          className: 'dqs-mini-btn',
                          onClick: () => downloadTextFile(`dsh-usage-${data.range || 'all'}.csv`, buildAnalyticsCsv(data, pricing), 'text/csv;charset=utf-8'),
                        }, zhFlag ? '导出 CSV' : 'Export CSV'),
                        h('button', {
                          type: 'button',
                          className: 'dqs-mini-btn',
                          onClick: () => downloadTextFile(`dsh-usage-${data.range || 'all'}.json`, JSON.stringify(data, null, 2), 'application/json;charset=utf-8'),
                        }, zhFlag ? '导出 JSON' : 'Export JSON'),
                      ) : null,
                    ),
                    h('div', { className: 'dqs-an-right' },
                      h('div', { className: 'dqs-an-right-head' },
                        h('span', { className: 'dqs-an-rtitle' }, t('an.tokDailyTitle')),
                      ),
                      modelsBreakdown.length > 0
                        ? h('div', { className: 'dqs-an-table dqs-an-table-4' },
                            h('div', { className: 'dqs-an-tr4 dqs-an-th' },
                              h('span', null, t('an.colModel')),
                              h('span', { className: 'dqs-num' }, t('an.colTokens')),
                              h('span', { className: 'dqs-num' }, t('an.colCache')),
                              h('span', { className: 'dqs-num' }, t('an.colReqs')),
                            ),
                            modelsBreakdown.slice(0, 8).map((m, i) =>
                              h('div', { key: m.model, className: 'dqs-an-tr4' },
                                h('span', { className: 'dqs-an-mname' },
                                  h('span', { className: 'dqs-dot', style: { background: modelColorOf(m.model) } }),
                                  h('span', { className: 'dqs-trunc' }, m.model),
                                ),
                                h('span', { className: 'dqs-num dqs-strong' }, formatTokens(m.totalTokens, zhFlag)),
                                (() => {
                                  const mExact = m.cacheHitPercentExact ?? m.cacheHitPercent;
                                  return h('span', { className: `dqs-num dqs-cache-${cacheHitTier(mExact)}` }, mExact != null ? formatCachePct2(mExact) : '—');
                                })(),
                                h('span', { className: 'dqs-num dqs-muted' }, String(m.requests)),
                              ),
                            ),
                          )
                        : h('div', { className: 'dqs-empty' }, t('an.noData')),
                      (data?.dailySeries || []).length > 0
                        ? h(Fragment, null,
                          h(DailyBars, { days: (data.dailySeries || []).slice(-14), colorOf: modelColorOf, zh: zhFlag, reqsSuffix: t('dock.reqsSuffix') }),
                          (() => {
                            // Legend of the models that actually appear in the displayed days.
                            const totals = new Map();
                            for (const d of (data.dailySeries || []).slice(-14)) {
                              for (const p of d.byModel || []) {
                                if (!p || !p.model) continue;
                                totals.set(p.model, (totals.get(p.model) || 0) + (p.totalTokens || 0));
                              }
                            }
                            const names = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
                            if (names.length === 0) return null;
                            const shown = names.slice(0, 8);
                            return h('div', { className: 'dqs-trend-legend' },
                              shown.map((name) => h('span', { key: name, className: 'dqs-trend-legend-item', title: `${name}: ${formatTokens(totals.get(name), zhFlag)}` },
                                h('span', { className: 'dqs-dot', style: { background: modelColorOf(name) } }),
                                name,
                              )),
                              names.length > shown.length
                                ? h('span', { className: 'dqs-trend-legend-item dqs-muted' }, `+${names.length - shown.length}`)
                                : null,
                            );
                          })(),
                        )
                        : null,
                      (data?.projectBreakdown || []).length > 0
                        ? h('div', { className: 'dqs-proj-section' },
                            h('div', { className: 'dqs-an-right-head', style: { marginTop: '10px' } },
                              h('span', { className: 'dqs-an-rtitle' }, zhFlag ? '按项目目录（cwd）消耗排行' : 'Usage by project (cwd)'),
                            ),
                            h('div', { className: 'dqs-an-table dqs-an-table-4' },
                              h('div', { className: 'dqs-an-tr4 dqs-an-th' },
                                h('span', null, zhFlag ? '项目' : 'Project'),
                                h('span', { className: 'dqs-num' }, t('an.colTokens')),
                                h('span', { className: 'dqs-num' }, zhFlag ? '估价' : 'Est.'),
                                h('span', { className: 'dqs-num' }, t('an.colCache')),
                              ),
                              data.projectBreakdown.slice(0, 8).map((p) =>
                                h('div', { key: p.cwd, className: 'dqs-an-tr4', title: `${p.cwd} · ${p.sessions} ${zhFlag ? '会话' : 'sessions'} · ${p.requests} ${zhFlag ? '请求' : 'reqs'}` },
                                  h('span', { className: 'dqs-trunc' }, p.label),
                                  h('span', { className: 'dqs-num dqs-strong' }, formatTokens(p.totalTokens, zhFlag)),
                                  h('span', { className: 'dqs-num' }, p.estCostCny > 0 ? formatEstCost(p.estCostCny, pricing, { showSmall: true }) : '—'),
                                  h('span', { className: `dqs-num dqs-cache-${cacheHitTier(p.cacheHitPercent)}` }, p.cacheHitPercent != null ? `${p.cacheHitPercent}%` : '—'),
                                ),
                              ),
                            ),
                          )
                        : null,
                    ),
                  )
                : view === 'overview'
                  /* ---------- ALL CONFIGURED PROVIDERS OVERVIEW ---------- */
                  ? h('div', { className: 'dqs-overview-wrap' },
                      overviewState.error
                        ? h('div', { className: 'dqs-empty dqs-tier-high' }, overviewState.error)
                        : overviewState.loading && overviewState.items.length === 0
                          ? h('div', { className: 'dqs-empty' }, t('chip.loading'))
                          : overviewState.items.length === 0
                            ? h('div', { className: 'dqs-empty' }, zhFlag ? '暂无已配置凭据的供应商' : 'No configured providers yet')
                            : h(Fragment, null,
                              overviewState.truncated
                                ? h('div', { className: 'dqs-hint', style: { marginBottom: '8px' } },
                                    zhFlag
                                      ? `已显示前 ${overviewState.items.length} / ${overviewState.totalConfigured} 个已配置供应商`
                                      : `Showing first ${overviewState.items.length} of ${overviewState.totalConfigured} configured providers`,
                                  )
                                : null,
                              h('div', { className: 'dqs-overview-grid' },
                                overviewState.items.map((item) => {
                                  const isBal = item.kind === 'balance' && item.balance;
                                  const isUnlim = item.plan?.level === 'unlimited';
                                  const wins = Array.isArray(item.windows) ? item.windows.slice(0, 2) : [];
                                  const lowItemAlert = evaluateQuotaAlerts(null, item, storeState.settings?.alerts, zhFlag, pricing).lowAlerts[0];
                                  return h('div', { key: item.adapterId, className: `dqs-overview-card${lowItemAlert ? ' dqs-overview-alert' : ''}` },
                                    h('div', { className: 'dqs-overview-head' },
                                      h('strong', { className: 'dqs-trunc' }, item.shortName || item.adapterName || item.adapterId),
                                      h('span', { className: 'dqs-inline' },
                                        item.stale ? h('span', { className: 'dqs-tier-mid dqs-overview-reset' }, t('pop.stale')) : null,
                                        item.peak?.active ? h('span', { className: 'dqs-peak-pill' }, t('pop.peakActive')) : null,
                                      ),
                                    ),
                                    item.status !== 'ok'
                                      ? h('div', { className: 'dqs-muted dqs-trunc' }, zhFlag ? (item.statusMessage || item.status) : (item.statusMessageEn || item.statusMessage || item.status))
                                      : isUnlim
                                        ? h('div', { className: 'dqs-muted' }, zhFlag ? '令牌不限额' : 'Unlimited key')
                                        : isBal
                                          ? h('div', { className: 'dqs-strong' }, formatCurrencyAmount(item.balance.amount, item.balance.currency))
                                          : wins.length > 0
                                            ? wins.map((w) => {
                                                const rem = Number.isFinite(w.remainingPercent) ? Math.round(w.remainingPercent) : null;
                                                const wTier = rem != null ? (rem <= 15 ? 'high' : (rem <= 40 ? 'mid' : 'low')) : 'neutral';
                                                const cd = w.resetsAt ? formatResetCountdown(w.resetsAt, Date.now(), zhFlag, Boolean(w.expires)) : null;
                                                const resetStr = cd ? [cd.countdown, cd.exact].filter(Boolean).join(' · ') : '';
                                                return h('div', { key: w.id || w.label, className: 'dqs-overview-win' },
                                                  h('div', { className: 'dqs-overview-wrow' },
                                                    h('span', { className: 'dqs-muted' }, zhFlag ? w.label : (w.labelEn || w.label)),
                                                    h('span', { className: `dqs-tier-${wTier} dqs-strong` }, rem != null ? `${zhFlag ? '余' : 'Left'} ${rem}%` : '—'),
                                                  ),
                                                  rem != null ? h('div', { className: 'dqs-bar-track' },
                                                    h('div', { className: `dqs-bar-fill dqs-bg-${wTier}`, style: { width: `${Math.max(2, Math.min(100, rem))}%` } }),
                                                  ) : null,
                                                  resetStr ? h('div', { className: 'dqs-overview-reset' }, resetStr) : null,
                                                );
                                              })
                                            : h('div', { className: 'dqs-muted' }, formatPlanHeadline(item)),
                                  );
                                }),
                              ),
                            ),
                    )
                /* ---------- TOOL CALLS & LATENCY DASHBOARD ---------- */
                : h('div', { className: 'dqs-an-split' },
                    h('div', { className: 'dqs-an-left' },
                      h('div', { className: 'dqs-an-subhead' }, t('an.toolHero')),
                      h('div', { className: 'dqs-an-hero' }, formatCount(summary.toolCalls || 0)),
                      h('div', { className: 'dqs-tool-badges' },
                        summary.toolErrors > 0
                          ? h('span', { className: 'dqs-tier-pill dqs-tier-high' }, t('an.toolErrors', { n: summary.toolErrors }))
                          : null,
                        summary.toolCalls > 0
                          ? h('span', { className: 'dqs-tier-pill dqs-tier-low' },
                              t('an.toolSuccess', { pct: Math.round(((summary.toolCalls - (summary.toolErrors || 0)) / summary.toolCalls) * 100) }),
                            )
                          : null,
                      ),
                      h('div', { className: 'dqs-muted dqs-an-subline' },
                        t('an.toolTime', {
                          tool: formatDuration(summary.toolMs || 0),
                          llm: formatDuration(summary.llmMs || 0),
                        }),
                      ),
                    ),
                    h('div', { className: 'dqs-an-right' },
                      h('div', { className: 'dqs-an-right-head' },
                        h('span', { className: 'dqs-an-rtitle' }, t('an.toolRankTitle')),
                      ),
                      (data?.toolBreakdown || []).length > 0
                        ? h('div', { className: 'dqs-tool-list' },
                            data.toolBreakdown.slice(0, 10).map((item) =>
                              h('div', { key: item.name, className: 'dqs-tool-row' },
                                h('div', { className: 'dqs-tool-row-top' },
                                  h('code', { className: 'dqs-tool-name', title: item.name }, item.name),
                                  h('span', { className: 'dqs-tool-meta' },
                                    h('strong', null, String(item.calls)),
                                    item.errors > 0 ? h('span', { className: 'dqs-tier-high' }, ` ⊘${item.errors}`) : null,
                                    h('span', { className: 'dqs-muted' }, ` · ${formatDuration(item.totalMs)} (${formatDuration(item.avgMs)}${zhFlag ? '/次' : '/call'})`),
                                  ),
                                ),
                                h('div', { className: 'dqs-bar-track' },
                                  h('div', { className: 'dqs-bar-fill dqs-bg-brand', style: { width: `${Math.max(3, item.sharePercent)}%` } }),
                                ),
                              ),
                            ),
                          )
                        : h('div', { className: 'dqs-empty' }, t('an.noData')),
                    ),
                  ),
          ),
          renderBarHoverCard(),
        ),
        document.body,
      );
    }

    /* =========================================================================
     * 4. Quick Settings Gear Popover (right above settings on bottom dock)
     * ======================================================================= */
    function QuickGearPopover({ anchorEl, store, state, snapshot, t, onClose }) {
      const panelRef = React.useRef(null);
      const settings = state.settings;
      const items = settings.dockItems || DEFAULT_DOCK_ITEMS;

      const pos = useFloatingPosition(anchorEl, panelRef, 300, [settings]);

      React.useEffect(() => {
        if (panelRef.current && typeof panelRef.current.focus === 'function') {
          panelRef.current.focus({ preventScroll: true });
        }
      }, []);

      React.useEffect(() => {
        const onKey = (e) => {
          if (shouldDismissPanel(e)) {
            onClose();
            if (anchorEl && typeof anchorEl.focus === 'function') anchorEl.focus();
          }
        };
        const onPointerDown = (e) => {
          const target = e.target;
          if (isPanelTarget(target, anchorEl, panelRef.current)) return;
          onClose();
        };
        document.addEventListener('keydown', onKey);
        document.addEventListener('pointerdown', onPointerDown, true);
        return () => {
          document.removeEventListener('keydown', onKey);
          document.removeEventListener('pointerdown', onPointerDown, true);
        };
      }, [anchorEl, onClose]);

      if (!anchorEl || typeof document === 'undefined' || !document.body) return null;

      const style = pos
        ? { left: `${pos.left}px`, top: `${pos.top}px`, width: `${pos.width}px`, maxHeight: `${pos.maxHeight}px`, visibility: 'visible' }
        : { left: '-9999px', top: '-9999px', width: '290px', visibility: 'hidden' };

      const toggleItem = (key, checked) => {
        void store.setMetric(key, checked);
      };

      return ReactDOM.createPortal(
        h('div', {
          ref: panelRef,
          tabIndex: -1,
          className: 'dqs-popover dqs-gear-pop',
          role: 'dialog',
          'aria-label': t('an.gearTitle'),
          style,
        },
          h('div', { className: 'dqs-pop-head' },
            h('div', { className: 'dqs-pop-title' }, quotaCaption('Settings', t('an.gearTitle'))),
            h('button', {
              type: 'button',
              className: 'dqs-pop-close',
              'aria-label': t('pop.close'),
              onClick: onClose,
            }, quotaIcon('Close', 14)),
          ),
          displayNotice(state),
          h('div', { className: 'dqs-gear-list' },
            ['speed', 'ttft', 'session', 'cache', 'counts', 'durations', 'today', 'total', 'tools'].map((k) =>
              h('label', { key: k, className: 'dqs-gear-item' },
                h('input', {
                  type: 'checkbox',
                  checked: Boolean(items[k]),
                  disabled: !state.settingsLoaded,
                  onChange: (e) => toggleItem(k, e.currentTarget.checked),
                }),
                quotaIcon(metricIcons[k]), h('span', null, t(`item.${k}`)),
              ),
            ),
            h('div', { className: 'dqs-gear-sep' }),
            h('label', { className: 'dqs-gear-item' },
              h('input', {
                type: 'checkbox',
                checked: Boolean(settings.turnRateLineEnabled),
                onChange: (e) => { void store.updateSettings({ turnRateLineEnabled: e.currentTarget.checked }); },
              }),
              h('span', null, t('sec.turnRateLine')),
            ),
            h('label', { className: 'dqs-gear-item' },
              h('input', {
                type: 'checkbox',
                checked: settings.turnRateCompact === true,
                onChange: (e) => { void store.updateSettings({ turnRateCompact: e.currentTarget.checked }); },
              }),
              h('span', null, t('sec.turnRateCompact')),
            ),
            h('label', { className: 'dqs-gear-item' },
              h('input', {
                type: 'checkbox',
                checked: Boolean(settings.replaceNativeStats),
                onChange: (e) => { void store.updateSettings({ replaceNativeStats: e.currentTarget.checked }); },
              }),
              h('span', null, t('sec.replaceNative')),
            ),
            h('label', { className: 'dqs-gear-item' },
              h('input', {
                type: 'checkbox',
                checked: Boolean(settings.hideExternalStatsConfig),
                onChange: (e) => { void store.updateSettings({ hideExternalStatsConfig: e.currentTarget.checked }); },
              }),
              h('span', null, t('sec.hideExtStats')),
            ),
          ),
          hasPercentQuota(snapshot) && h('div', { className: 'dqs-gear-row' },
            h('span', { className: 'dqs-hint' }, t('sec.displayMode')),
            h('div', { className: 'dqs-seg' },
              [
                ['used', t('pop.modeUsed')],
                ['remaining', t('pop.modeRemaining')],
                ['both', t('pop.modeBoth')],
              ].map(([val, lbl]) =>
                h('button', {
                  key: val,
                  type: 'button',
                  className: 'dqs-seg-btn',
                  'aria-pressed': settings.quotaDisplayMode === val ? 'true' : 'false',
                  'data-active': settings.quotaDisplayMode === val ? 'true' : 'false',
                  onClick: () => { void store.updateSettings({ quotaDisplayMode: val }); },
                }, lbl),
              ),
            ),
          ),
          h('div', { className: 'dqs-gear-row', style: { marginTop: '6px' } },
            h('span', { className: 'dqs-hint' }, t('sec.speedMode')),
            h('div', { className: 'dqs-seg' },
              [
                ['latest', t('speed.latest')],
                ['average', t('speed.average')],
              ].map(([val, lbl]) =>
                h('button', {
                  key: val,
                  type: 'button',
                  className: 'dqs-seg-btn',
                  'aria-pressed': (settings.speedDisplayMode || 'latest') === val ? 'true' : 'false',
                  'data-active': (settings.speedDisplayMode || 'latest') === val ? 'true' : 'false',
                  onClick: () => { void store.updateSettings({ speedDisplayMode: val }); },
                }, lbl),
              ),
            ),
          ),
          h('div', { className: 'dqs-pop-footer' },
            h('div', { className: 'dqs-pop-note' }, t('an.gearHint')),
          ),
        ),
        document.body,
      );
    }

    /* =========================================================================
     * 5. Uncluttered, Clickable Bottom Statusbar (conversation.composer.dock)
     * ======================================================================= */
    function DockStatusbar({
      store,
      modelDirectories,
      sessionId,
      useChat = noopHook,
      useProjection = noopHook,
      useSessions = noopHook,
      t: tProp,
    }) {
      const state = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
      const t = React.useMemo(() => createFallbackT(tProp), [tProp]);
      const zhFlag = isZhLocale(t);
      const settings = state.settings;
      const items = settings.dockItems || DEFAULT_DOCK_ITEMS;

      const display = React.useMemo(() => store.dockDisplay ?? createDockDisplay(), [store]);
      const { gear } = React.useSyncExternalStore(display.subscribe, display.getSnapshot, display.getSnapshot);
      const settledNodes = useChat((s) => s?.legacy?.nodes);
      const usage = useProjection('tokenUsage');
      const projectedStats = useProjection('sessionStats');
      const liveSpeed = useLiveSpeed(sessionId);
      const cwd = useSessions((s) => (sessionId ? s?.byId?.[sessionId]?.cwd : '')) || '';

      const stats = React.useMemo(() => projectedStats ?? deriveStatsFromNodes(settledNodes || []), [projectedStats, settledNodes]);
      const derivedTools = React.useMemo(() => deriveStatsFromNodes(settledNodes || []), [settledNodes]);

      const modelInfo = useActiveModel({
        sessionId,
        useProjection,
        modelDirectories,
        defaultModel: state.defaultModel,
      });

      const effectiveAdapterId = state.manualPeekAdapterId || (!settings.autoFollowModel ? settings.pinnedAdapterId : '');
      const quotaKey = store.keyFor(modelInfo.provider, modelInfo.model, effectiveAdapterId);
      const snapshot = state.snapshots[quotaKey] || null;

      const dockKey = `${sessionId || ''}|${cwd || ''}`;
      const dockSummary = state.dockSummaryByKey[dockKey] || null;

      React.useEffect(() => {
        if (!settings.enabled || !settings.statusbarEnabled) return;
        const unregQuota = store.registerActiveKey(quotaKey, {
          provider: modelInfo.provider,
          model: modelInfo.model,
          adapterId: effectiveAdapterId,
        });
        const unregDock = store.registerDockKey(sessionId, cwd);
        void store.fetchQuota(modelInfo.provider, modelInfo.model, effectiveAdapterId, 'poll');
        void store.fetchDockSummary(sessionId, cwd);
        return () => {
          unregQuota();
          unregDock();
        };
      }, [settings.enabled, settings.statusbarEnabled, quotaKey, sessionId, cwd, modelInfo.provider, modelInfo.model, effectiveAdapterId, store]);

      // Refresh dock summary immediately (bypassing 3s scan debounce) whenever a new step settles,
      // plus one short deferred re-check for async zstd log flush.
      const stepCount = stats?.steps || 0;
      React.useEffect(() => {
        if (!settings.enabled || !settings.statusbarEnabled || stepCount === 0) return;
        void store.fetchDockSummary(sessionId, cwd, { fresh: true });
        const timer = window.setTimeout(() => {
          void store.fetchDockSummary(sessionId, cwd, { fresh: true });
        }, 450);
        return () => window.clearTimeout(timer);
      }, [settings.enabled, settings.statusbarEnabled, stepCount, sessionId, cwd, store]);

      // Active analytics or gear popover state (close cleanly on session switch or anchor detach)
      const [activeModal, setActiveModal] = React.useState(null); // { kind: 'analytics'|'gear', view, scope, range, anchor }
      const closeActiveModal = React.useCallback(() => setActiveModal(null), []);
      React.useEffect(() => { setActiveModal(null); }, [sessionId]);
      React.useEffect(() => {
        if (activeModal && activeModal.anchor && !activeModal.anchor.isConnected) {
          setActiveModal(null);
        }
      });
      const toggleAnalytics = (view, scope, range, e) => {
        const el = e.currentTarget;
        setActiveModal((prev) =>
          prev && prev.kind === 'analytics' && prev.view === view && prev.anchor === el
            ? null
            : { kind: 'analytics', view, scope, range, anchor: el },
        );
      };
      const toggleGear = (e) => {
        const el = e.currentTarget;
        setActiveModal((prev) => (prev && prev.kind === 'gear' ? null : { kind: 'gear', anchor: el }));
      };

      if (!settings.enabled) return null;
      const showDockChip = settings.chipPlacement === 'dock' || settings.chipPlacement === 'both';
      const showStats = settings.statusbarEnabled;
      if (!showDockChip && !showStats) return null;

      const tpl = (settings.template || '').trim();

      // Compute clean live readings: support both Latest single-step speed (default) and Session Average speed!
      const speedMode = settings.speedDisplayMode || 'latest';
      const sessionAvgTps = stats.decodeMs > 0
        ? stats.decodeTokens / (stats.decodeMs / 1000)
        : (dockSummary?.session?.avgTps ?? dockSummary?.today?.avgTps ?? null);
      const latestStepTps = derivedTools.latestTps ?? dockSummary?.session?.latestTps ?? dockSummary?.today?.latestTps ?? null;
      // While a model step is streaming the host estimates the speed from the streamed
      // characters; it replaces the settled reading until the step finishes.
      const liveEstimate = liveSpeed && liveSpeed.live && Number.isFinite(liveSpeed.tps) && liveSpeed.tps > 0 && liveSpeed.tps < 2000
        ? liveSpeed.tps
        : null;
      const liveTps = liveEstimate ?? (speedMode === 'average'
        ? (sessionAvgTps ?? latestStepTps)
        : (latestStepTps ?? sessionAvgTps));
      const billedIn = usage ? billedInputTokens(usage) : (dockSummary?.session?.billedInput || 0);
      const outTok = usage ? (usage.outputTokens || 0) : (dockSummary?.session?.outputTokens || 0);
      const sessTokens = billedIn + outTok;
      const sessTurns = stats.turns || dockSummary?.session?.turns || 0;
      const sessSteps = stats.steps || dockSummary?.session?.steps || 0;
      const llmMs = stats.llmMs || dockSummary?.session?.llmMs || 0;
      const toolMs = stats.toolMs || dockSummary?.session?.toolMs || 0;
      const todayTokens = dockSummary?.today?.totalTokens || 0;
      const allTokens = dockSummary?.all?.totalTokens || 0;
      const allSessions = dockSummary?.all?.sessions || 0;
      const toolCalls = Math.max(derivedTools.toolCalls || 0, dockSummary?.session?.toolCalls || 0);
      const toolErrors = Math.max(derivedTools.toolErrors || 0, dockSummary?.session?.toolErrors || 0);
      const ttftAvgMs = stats.ttftSteps > 0 ? (stats.ttftMs / stats.ttftSteps) : (dockSummary?.session?.avgTtftMs ?? null);
      const cachePct = cacheHitPercent(usage) ?? (dockSummary?.session?.cacheHitPercent != null ? String(dockSummary.session.cacheHitPercent) : null);

      const pillNodes = [];
      if (showStats && tpl !== '') {
        const rendered = renderTemplateString(tpl, {
          stats,
          usage,
          modelInfo,
          snapshot,
          displayMode: settings.quotaDisplayMode,
          speedMode,
          latestTps: liveEstimate ?? latestStepTps,
          avgTps: sessionAvgTps,
          zhFlag,
        }).trim();
        if (rendered) {
          pillNodes.push(
            h('button', {
              key: 'tpl',
              type: 'button',
              className: 'dqs-dock-btn dqs-dock-tpl',
              title: `${rendered} (${t('dock.speedTip')})`,
              'aria-label': rendered,
              onClick: (e) => toggleAnalytics('speed', 'all', 'month', e),
            }, h('span', { className: 'dqs-dock-text' }, rendered)),
          );
        }
      } else if (showStats) {
        // One target per toggle; missing readings do not suppress their neighbours.
        const addMetric = (key, value, detail, view, className = '') => {
          if (!items[key]) return;
          const label = `${t(`item.${key}`)} · ${detail}`;
          const Tooltip = quotaPrimitives?.Tooltip;
          const button = h('button', {
            key, type: 'button', className: 'dqs-dock-btn', 'data-dqs-metric': key,
            'aria-label': label, title: Tooltip ? undefined : label,
            'aria-expanded': activeModal?.kind === 'analytics' && activeModal.anchor?.dataset?.dqsMetric === key,
            onClick: e => view === 'speed'
              ? toggleAnalytics(view, 'recent', 'recent', e)
              : toggleAnalytics(view, 'session', 'all', e),
          }, quotaIcon(metricIcons[key], 14), h('span', { className }, value));
          pillNodes.push(Tooltip ? h(Tooltip, { key, label, side: 'top', delayMs: 350, portal: true }, button) : button);
        };
        if (sessTurns || sessSteps) {
          const text = zhFlag ? `${sessTurns}轮 ${sessSteps}步` : `${sessTurns} turns ${sessSteps} steps`;
          addMetric('counts', text, text, 'tools');
        }
        if (liveTps != null) {
          const detail = [];
          if (liveEstimate != null) detail.push(`${t('speed.live')} ≈${formatTps(liveEstimate)} tok/s`);
          else if (liveSpeed?.live) detail.push(t(liveSpeed.stalled ? 'speed.stalled'
            : liveSpeed.phase === 'thinking' ? 'speed.thinking' : liveSpeed.phase === 'tool' ? 'speed.tool' : 'speed.waiting'));
          if (latestStepTps != null) detail.push(`${t('speed.latest')} ${formatTps(latestStepTps)} tok/s`);
          if (sessionAvgTps != null) detail.push(`${t('speed.average')} ${formatTps(sessionAvgTps)} tok/s`);
          addMetric('speed', `${liveEstimate != null ? '≈' : ''}${formatTpsInt(liveTps)} tok/s`,
            detail.join(' · '), 'speed', `dqs-tier-${tierForTps(liveTps)}${liveEstimate != null ? ' dqs-live' : ''}`);
        }
        if (ttftAvgMs != null) {
          const value = formatDuration(ttftAvgMs);
          addMetric('ttft', value, (zhFlag ? '平均 ' : 'Average ') + value, 'speed');
        }
        if (sessTokens || sessSteps) {
          addMetric('session', `${formatTokens(billedIn)}/${formatTokens(outTok)} tok`,
            zhFlag ? `输入 ${billedIn}，输出 ${outTok}` : `In ${billedIn}, out ${outTok}`, 'tokens');
        }
        if (cachePct != null) addMetric('cache', `${cachePct}%`, `${cachePct}%`, 'tokens');
        if (llmMs > 0 || toolMs > 0) {
          const llm = formatCompactDuration(llmMs) || '—';
          const tool = formatCompactDuration(toolMs) || '—';
          addMetric('durations', `${llm}/${tool}`, zhFlag ? `模型 ${llm}，工具 ${tool}` : `LLM ${llm}, tools ${tool}`, 'tools');
        }

        // 4. Today total tokens (ZCode style)
        if (items.today && todayTokens > 0) {
          pillNodes.push(
            h('button', {
              key: 'today',
              type: 'button',
              className: 'dqs-dock-btn',
              title: t('dock.todayTip'),
              onClick: (e) => toggleAnalytics('tokens', 'all', 'today', e),
            },
              h('span', { className: 'dqs-dock-icon', 'aria-hidden': 'true' }, quotaIcon('Calendar')),
              h('span', { className: 'dqs-muted' }, t('dock.todayTag')),
              h('span', { className: 'dqs-strong' }, formatTokens(todayTokens, zhFlag)),
            ),
          );
        }

        // 5. All-time total tokens (optional)
        if (items.total && allTokens > 0) {
          pillNodes.push(
            h('button', {
              key: 'total',
              type: 'button',
              className: 'dqs-dock-btn',
              title: t('dock.totalTip'),
              onClick: (e) => toggleAnalytics('tokens', 'all', 'all', e),
            },
              h('span', { className: 'dqs-dock-icon', 'aria-hidden': 'true' }, quotaIcon('FolderOpen')),
              h('span', { className: 'dqs-strong' }, formatTokens(allTokens, zhFlag)),
              allSessions > 0 ? h('span', { className: 'dqs-muted' }, `${allSessions}${t('dock.sessSuffix')}`) : null,
            ),
          );
        }

        // 6. Tool calls & errors (ZCode style)
        if (items.tools && toolCalls > 0) {
          pillNodes.push(
            h('button', {
              key: 'tools',
              type: 'button',
              className: 'dqs-dock-btn',
              title: t('dock.toolsTip'),
              'aria-expanded': activeModal?.kind === 'analytics' && activeModal.view === 'tools' ? 'true' : 'false',
              onClick: (e) => toggleAnalytics('tools', 'session', 'all', e),
            },
              h('span', { className: 'dqs-dock-icon', 'aria-hidden': 'true' }, quotaIcon('Wrench')),
              h('span', { className: 'dqs-strong' }, String(toolCalls)),
              toolErrors > 0 ? h('span', { className: 'dqs-tier-high' }, `⊘${toolErrors}`) : null,
            ),
          );
        }
      }

      if (!showDockChip && pillNodes.length === 0 && !(showStats && gear)) return null;

      return h(Fragment, null,
        h('div', { ref: display.setDock, className: 'dqs-dock-wrap', 'data-dsh-quota-statusbar': 'true' },
          showDockChip
            ? h(QuotaChip, { store, modelDirectories, sessionId, useProjection, t: tProp, placement: 'dock' })
            : null,
          pillNodes,
          showStats
            ? gear && h('button', {
                type: 'button',
                className: 'dqs-dock-btn dqs-dock-gear',
                title: t('dock.gearTip'),
                'aria-label': t('an.gearTitle'),
                'aria-expanded': activeModal?.kind === 'gear' ? 'true' : 'false',
                onClick: toggleGear,
              }, quotaIcon('Settings'))
            : null,
        ),
        activeModal?.kind === 'analytics' && activeModal.anchor?.isConnected
          ? h(AnalyticsPopover, {
              anchorEl: activeModal.anchor,
              initialView: activeModal.view,
              initialScope: activeModal.scope,
              initialRange: activeModal.range,
              sessionId,
              cwd,
              store,
              t,
              onClose: closeActiveModal,
            })
          : null,
        gear && activeModal?.kind === 'gear' && activeModal.anchor?.isConnected
          ? h(QuickGearPopover, {
              snapshot,
              anchorEl: activeModal.anchor,
              store,
              state,
              t,
              onClose: closeActiveModal,
            })
          : null,
      );
    }

    function ShadowedNativePill() {
      return null;
    }

    /* =========================================================================
     * 5b. Per-Turn Answer Footer Rate & Cost Line (conversation.chat.turnTail)
     * ======================================================================= */
    function TurnRateFooter({ store, turn: location, sessionId, useChat = noopHook, useProjection = noopHook, useSessions = noopHook, t: tProp }) {
      // DSH passes a TurnLocation; both the summary and settled nodes use its numeric turn.
      const turn = typeof location === 'object' ? location?.turn : location;
      const state = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
      const t = React.useMemo(() => createFallbackT(tProp), [tProp]);
      const zhFlag = isZhLocale(t);
      const settings = state.settings;

      const settledNodes = useChat((s) => s?.legacy?.nodes);
      const projectedStats = useProjection('sessionStats');
      const usage = useProjection('tokenUsage');
      const cwd = useSessions((s) => (sessionId ? s?.byId?.[sessionId]?.cwd : '')) || '';

      const dockKey = `${sessionId || ''}|${cwd || ''}`;
      const dockSummary = state.dockSummaryByKey[dockKey] || null;
      const hostTurn = dockSummary?.sessionTurns?.[String(turn)] || null;

      // Live fallback from settledNodes for the active turn right when it finishes
      const liveTurn = React.useMemo(() => {
        if (!Array.isArray(settledNodes) || turn == null) return null;
        let segments = 0;
        let decodeMs = 0;
        let decodeTokens = 0;
        let ttftMs = null;
        let peakTps = null;
        let endTs = 0;
        for (const n of settledNodes) {
          if (n.kind !== 'assistant' || n.turn !== turn) continue;
          segments += 1;
          const timing = n.timing;
          if (timing?.completedTime && timing.completedTime > endTs) endTs = timing.completedTime;
          if (ttftMs === null && timing?.stepStartTime != null && timing?.firstTokenTime != null) {
            ttftMs = Math.max(0, timing.firstTokenTime - timing.stepStartTime);
          }
          const outTok = typeof n.usage?.outputTokens === 'number' ? n.usage.outputTokens : 0;
          if (timing?.firstTokenTime != null && timing?.completedTime != null && outTok > 0) {
            const dms = Math.max(0, timing.completedTime - timing.firstTokenTime);
            if (dms >= 50) {
              const stps = outTok / (dms / 1000);
              if (Number.isFinite(stps) && stps > 0 && stps < 2000) {
                decodeMs += dms;
                decodeTokens += outTok;
                if (peakTps === null || stps > peakTps) peakTps = stps;
              }
            }
          }
        }
        if (segments === 0) return null;
        return {
          segments,
          decodeMs,
          outputTokens: decodeTokens,
          ttftMs,
          avgTps: decodeMs > 0 ? Math.round((decodeTokens / (decodeMs / 1000)) * 10) / 10 : null,
          peakTps: peakTps != null ? Math.round(peakTps * 10) / 10 : null,
          endTs,
        };
      }, [settledNodes, turn]);

      if (!settings.enabled || !settings.turnRateLineEnabled) return null;

      const avgTps = hostTurn?.avgTps ?? liveTurn?.avgTps ?? null;
      const peakTps = hostTurn?.peakTps ?? liveTurn?.peakTps ?? null;
      const ttftMs = hostTurn?.ttftMs ?? liveTurn?.ttftMs ?? null;
      const outTok = hostTurn?.outputTokens ?? liveTurn?.outputTokens ?? 0;
      const decodeMs = hostTurn?.decodeMs ?? liveTurn?.decodeMs ?? 0;
      const segments = hostTurn?.segments ?? liveTurn?.segments ?? 0;
      const endTs = hostTurn?.endTs ?? liveTurn?.endTs ?? 0;
      const modelName = hostTurn?.model || '';
      const turnTotalTokens = hostTurn?.totalTokens ?? 0;
      const estCost = hostTurn?.estCostCny;

      if (avgTps == null && outTok === 0 && segments === 0) return null;

      const sessAvgTps = projectedStats && projectedStats.decodeMs > 0
        ? Math.round((projectedStats.decodeTokens / (projectedStats.decodeMs / 1000)) * 10) / 10
        : (dockSummary?.session?.avgTps ?? null);
      const cumTokens = turnTotalTokens || 0;

      const metrics = { turn, modelName, avgTps, ttftMs, outTok, decodeMs, segments,
        peakTps, sessAvgTps, cumTokens, estCost, endTs, pricing: settings.pricing, zhFlag };
      const footer = legacyTurnRate(metrics);
      return settings.turnRateCompact === true
        ? compactTurnRate({ ...metrics, sessionId, footer, hostTurn })
        : footer;
    }

    function legacyTurnRate({ turn, modelName, avgTps, ttftMs, outTok, decodeMs, segments,
      peakTps, sessAvgTps, cumTokens, estCost, endTs, pricing, zhFlag }) {
      const parts = [];
      if (modelName || avgTps != null) {
        parts.push(
          `${modelName ? `${modelName} ` : ''}${avgTps != null ? `${formatTps(avgTps)} token/s${zhFlag ? '(本轮)' : ' (turn)'}` : ''}`.trim(),
        );
      }
      parts.push(zhFlag
        ? `出字前等待 ${ttftMs != null ? formatDuration(ttftMs) : '-s'}`
        : `Wait ${ttftMs != null ? formatDuration(ttftMs) : '-s'}`);
      if (outTok > 0 && decodeMs > 0) {
        parts.push(zhFlag
          ? `输出 ${formatCount(outTok)} token / 生成 ${(decodeMs / 1000).toFixed(1)}s`
          : `Out ${formatCount(outTok)} tok / ${(decodeMs / 1000).toFixed(1)}s`);
      }
      if (segments > 0) {
        const segTxt = zhFlag ? `${segments} 段` : `${segments} steps`;
        parts.push(peakTps != null ? `${segTxt} / ${zhFlag ? '峰' : 'peak'} ${formatTps(peakTps)} token/s` : segTxt);
      }
      if (sessAvgTps != null) {
        parts.push(zhFlag ? `会话均 ${formatTps(sessAvgTps)} token/s` : `Sess avg ${formatTps(sessAvgTps)} tok/s`);
      }
      if (cumTokens > 0) {
        parts.push(zhFlag ? `累计 ${formatTokens(cumTokens, true)} token` : `Total ${formatTokens(cumTokens, false)} tok`);
      }
      if (typeof estCost === 'number' && Number.isFinite(estCost) && estCost > 0) {
        const formatted = formatEstCost(estCost, pricing);
        parts.push(zhFlag ? `预估费用 ${formatted}` : `Est. ${formatted}`);
      }

      return h('div', { className: 'dqs-turn-rate', 'data-dsh-turn-rate': String(turn) },
        h('span', { className: `dqs-turn-bolt dqs-tier-${tierForTps(avgTps)}` }, quotaIcon('Gauge')),
        h('span', null, parts.join(' · '),
          endTs > 0 ? h(Fragment, null, ' · ', quotaCaption('Clock', formatFullDateTimeSec(endTs, zhFlag))) : null,
        ),
      );
    }

    function compactTurnRate({ turn, sessionId, footer, modelName, avgTps, ttftMs, outTok, decodeMs,
      segments, peakTps, sessAvgTps, cumTokens, estCost, endTs, hostTurn, pricing, zhFlag }) {
      const cost = Number.isFinite(estCost) && estCost > 0
        ? `${zhFlag ? '预估' : 'Est.'} ${formatEstCost(estCost, pricing, { showSmall: true })}` : '';
      const speed = value => Number.isFinite(value) ? `${formatTps(value)} tok/s` : '';
      const rows = [
        [zhFlag ? '模型' : 'Model', modelName],
        [zhFlag ? '本轮均速' : 'Turn speed', speed(avgTps)],
        [zhFlag ? '首字延迟' : 'TTFT', ttftMs != null && formatDuration(ttftMs)],
        [zhFlag ? '输出' : 'Output', outTok > 0 && `${formatCount(outTok)} tok`],
        [zhFlag ? '生成耗时' : 'Generation time', decodeMs > 0 && formatDuration(decodeMs)],
        [zhFlag ? '生成段数' : 'Segments', segments],
        [zhFlag ? '峰值速度' : 'Peak speed', speed(peakTps)],
        [zhFlag ? '会话均速' : 'Session speed', speed(sessAvgTps)],
        [zhFlag ? '总计' : 'Total', cumTokens > 0 && `${formatTokens(cumTokens, zhFlag)} tok`],
        [zhFlag ? '时间' : 'Time', endTs > 0 && formatFullDateTimeSec(endTs, zhFlag)],
      ];
      if (cost && typeof hostTurn?.isFallbackPrice === 'boolean') {
        rows.push([zhFlag ? '计价依据' : 'Pricing', hostTurn.isFallbackPrice
          ? (zhFlag ? '通用参考价' : 'Fallback rates') : (zhFlag ? '模型参考价' : 'Model rates')]);
      }
      return h(CompactTurnRate, { key: `${sessionId}:${turn}`, turn, footer, rows, cost, speed: speed(avgTps), zhFlag });
    }

    // Only the tail knows the turn; the action slot receives a message ID. Pair
    // our own elements within one tail, never move or modify native controls.
    function TurnRateSeat() {
      return h('span', { className: 'dqs-turn-seat' });
    }

    function CompactTurnRate({ turn, footer, rows, cost, speed, zhFlag }) {
      const marker = React.useRef(null);
      const [seat, setSeat] = React.useState(null);
      React.useLayoutEffect(() => {
        const tail = marker.current?.closest('[data-turn-tail]');
        if (!tail || !ReactDOM.createPortal) return;
        const sync = () => {
          const target = tail.querySelector('.dqs-turn-seat');
          setSeat(target?.closest('[data-turn-tail]') === tail ? target : null);
        };
        sync();
        if (typeof MutationObserver === 'undefined') return;
        const observer = new MutationObserver(sync);
        observer.observe(tail, { childList: true, subtree: true });
        return () => observer.disconnect();
      }, []);
      return h(React.Fragment, null, h('span', { hidden: true, ref: marker }),
        seat ? ReactDOM.createPortal(h(TurnRateButton, { turn, rows, cost, speed, zhFlag }), seat) : footer);
    }

    function TurnRateButton({ turn, rows, cost, speed, zhFlag }) {
      const anchor = React.useRef(null);
      const panel = React.useRef(null);
      const timer = React.useRef(null);
      const [mode, setMode] = React.useState('');
      const clear = () => clearTimeout(timer.current);
      const close = () => { clear(); setMode(''); };
      const leave = () => { clear(); timer.current = setTimeout(() => setMode(m => m === 'pinned' ? m : ''), 160); };
      React.useEffect(() => clear, []);
      React.useEffect(() => {
        if (!mode) return;
        const doc = anchor.current.ownerDocument;
        const outside = e => { if (!anchor.current?.contains(e.target) && !panel.current?.contains(e.target)) close(); };
        const escape = e => { if (e.key === 'Escape') close(); };
        doc.addEventListener('pointerdown', outside, true);
        doc.addEventListener('keydown', escape, true);
        return () => {
          doc.removeEventListener('pointerdown', outside, true);
          doc.removeEventListener('keydown', escape, true);
        };
      }, [mode]);
      const label = zhFlag ? '本轮性能' : 'Turn performance';
      const summary = cost || speed || label;
      const pos = useFloatingPosition(mode ? anchor.current : null, panel, 288, [summary, rows.length]);
      return h(React.Fragment, null,
        h('button', {
          type: 'button', className: 'dqs-turn-chip', ref: anchor, 'data-dsh-turn-rate': String(turn),
          'aria-expanded': !!mode, 'aria-haspopup': 'dialog', 'data-action-ongoing': mode ? '' : undefined,
          onPointerEnter: e => {
            if (e.pointerType === 'touch') return;
            clear(); timer.current = setTimeout(() => setMode(m => m || 'hover'), 220);
          },
          onPointerLeave: leave, onBlur: close,
          onFocus: e => { if (e.currentTarget.matches(':focus-visible')) { clear(); setMode('focus'); } },
          onClick: e => { e.stopPropagation(); clear(); setMode(m => m === 'pinned' ? '' : 'pinned'); },
        }, summary),
        mode && ReactDOM.createPortal(h('div', {
          className: 'dqs-popover dqs-turn-details', ref: panel, role: 'dialog', 'aria-label': label,
          style: pos || { visibility: 'hidden', width: 288 },
          onPointerEnter: clear, onPointerLeave: leave, onMouseDown: e => e.preventDefault(),
        }, h('strong', null, cost || label),
        ...rows.filter(([, value]) => value).map(([key, value]) =>
          h('div', { key }, h('span', null, key), h('span', null, value))),
        cost && h('small', null, zhFlag ? '仅供参考，非实际扣费' : 'Estimate only, not a charge')),
        anchor.current.ownerDocument.body));
    }

    /* =========================================================================
     * 6. Settings Card (Settings → Plugins → Quota & status bar)
     * ======================================================================= */
    const TEMPLATE_VARS = [
      'tps', 'tpsLatest', 'tpsAvg', 'ttft', 'cache', 'input', 'output', 'turns', 'steps', 'llm', 'tool',
      'model', 'provider', 'plan', 'tier', 'resetCards', 'quota', 'quota5h', 'quota7d', 'remain5h', 'remain7d', 'balance',
    ];

    const PRESET_TEMPLATES = {
      default: '',
      zcode: '${tps} tok/s · 首字 ${ttft}s | 缓存 ${cache}% | 入 ${input} 出 ${output} | ${quota}',
      compact: '${tps} tok/s | ${model} | 5时剩 ${remain5h} · 7天剩 ${remain7d}',
      perf: '首字 ${ttft}s · ${tps} tok/s | 缓存 ${cache}% | 输入 ${input} · 输出 ${output} | ${turns}轮/${steps}步',
    };

    const PRESET_TEMPLATES_EN = {
      default: '',
      zcode: '${tps} tok/s · TTFT ${ttft}s | Cache ${cache}% | In ${input} Out ${output} | ${quota}',
      compact: '${tps} tok/s | ${model} | 5h left ${remain5h} · 7d left ${remain7d}',
      perf: 'TTFT ${ttft}s · ${tps} tok/s | Cache ${cache}% | In ${input} · Out ${output} | ${turns}t/${steps}s',
    };

    function dockLayout(settings, gear, t) {
      const labels = [];
      if (!settings.enabled) return labels;
      if (['dock', 'both'].includes(settings.chipPlacement)) labels.push(t('sec.quotaChip'));
      if (settings.statusbarEnabled) {
        const template = (settings.template || '').trim();
        if (template) labels.push(template);
        else for (const key of ['counts', 'speed', 'ttft', 'session', 'cache', 'durations', 'today', 'total', 'tools']) {
          if (settings.dockItems[key]) labels.push(t(`item.${key}`));
        }
        if (gear) labels.push(t('an.gearTitle'));
      }
      return labels;
    }

    function DockPreview({ display, settings, t }) {
      const { dock, gear } = React.useSyncExternalStore(display.subscribe, display.getSnapshot, display.getSnapshot);
      const [live, setLive] = React.useState(null);
      React.useEffect(() => {
        if (!dock) {
          setLive(null);
          return;
        }
        // Mirror only our own top-level controls, not popovers, IDs or click targets.
        const read = () => {
          const labels = Array.from(dock.children)
            .filter(el => el.matches('.dqs-chip-dock,.dqs-dock-btn'))
            .map(el => el.textContent.trim() || el.getAttribute('aria-label')).filter(Boolean);
          setLive({ dock, labels });
        };
        const observer = new MutationObserver(read);
        observer.observe(dock, { childList: true, subtree: true, characterData: true });
        read();
        return () => observer.disconnect();
      }, [dock]);
      const current = dock && live?.dock === dock;
      const labels = current ? live.labels : dockLayout(settings, gear, t);
      return h(Fragment, null,
        h('label', { className: 'dqs-gear-item' },
          h('input', { type: 'checkbox', checked: gear, onChange: e => display.setGear(e.currentTarget.checked) }),
          t('sec.showGear')),
        h('div', { className: 'dqs-dock-preview' },
          h('div', { className: 'dqs-hint' }, t(current ? 'sec.livePreview' : 'sec.layoutPreview')),
          h('div', { className: 'dqs-dock-wrap' }, labels.length ? labels.join('  |  ') : t('sec.emptyDock'))));
    }

    function BundleConfigCard(props) {
      return props.view === 'summary' ? null : h(SettingsCard, props);
    }

    function AutoRedeemSettingsSection({ settings, busy, store, zhFlag, setNotice, setBusy }) {
      const rule = settings.autoRedeem || DEFAULT_AUTO_REDEEM;
      const [thresholdDraft, setThresholdDraft] = React.useState(String(rule.thresholdRemainingPct ?? 5.0));
      const [minResetDraft, setMinResetDraft] = React.useState(String(rule.minMinutesBeforeReset ?? 15));
      const [scopeDraft, setScopeDraft] = React.useState(rule.windowScope || 'fiveHour');
      const [cooldownDraft, setCooldownDraft] = React.useState(String(rule.cooldownSec ?? 300));
      const [maxPerDayDraft, setMaxPerDayDraft] = React.useState(String(rule.maxPerDay ?? 3));
      const [pendingConfirm, setPendingConfirm] = React.useState(null); // { nextEnabled, patch }
      const [history, setHistory] = React.useState([]);
      const [historyOpen, setHistoryOpen] = React.useState(false);

      React.useEffect(() => {
        setThresholdDraft(String(rule.thresholdRemainingPct ?? 5.0));
        setMinResetDraft(String(rule.minMinutesBeforeReset ?? 15));
        setScopeDraft(rule.windowScope || 'fiveHour');
        setCooldownDraft(String(rule.cooldownSec ?? 300));
        setMaxPerDayDraft(String(rule.maxPerDay ?? 3));
      }, [rule.thresholdRemainingPct, rule.minMinutesBeforeReset, rule.windowScope, rule.cooldownSec, rule.maxPerDay]);

      const loadHistory = React.useCallback(async () => {
        try {
          const res = await store.listAutoRedeemHistory();
          setHistory(Array.isArray(res?.history) ? res.history : []);
        } catch {}
      }, [store]);

      React.useEffect(() => {
        if (historyOpen) void loadHistory();
      }, [historyOpen, loadHistory]);

      const buildDraftRule = (enabledVal) => {
        const parsedThr = Number(thresholdDraft);
        const thresholdRemainingPct = Number.isFinite(parsedThr)
          ? Math.max(0.1, Math.min(99.9, Math.round(parsedThr * 10) / 10))
          : 5.0;
        const parsedMin = Number(minResetDraft);
        const minMinutesBeforeReset = Number.isFinite(parsedMin) ? Math.max(0, Math.min(1440, Math.round(parsedMin))) : 15;
        const parsedCd = Number(cooldownDraft);
        const cooldownSec = Number.isFinite(parsedCd) ? Math.max(60, Math.min(86400, Math.round(parsedCd))) : 300;
        const parsedMax = Number(maxPerDayDraft);
        const maxPerDay = Number.isFinite(parsedMax) ? Math.max(1, Math.min(20, Math.round(parsedMax))) : 3;
        return {
          enabled: Boolean(enabledVal),
          thresholdRemainingPct,
          minMinutesBeforeReset,
          windowScope: scopeDraft,
          cooldownSec,
          maxPerDay,
          adapterIds: Array.isArray(rule.adapterIds) ? rule.adapterIds : [],
        };
      };

      const parsedPreview = (() => {
        const n = Number(thresholdDraft);
        return Number.isFinite(n) ? Math.max(0.1, Math.min(99.9, Math.round(n * 10) / 10)) : 5.0;
      })();

      const handleDisableNow = async () => {
        setPendingConfirm(null);
        setBusy(true);
        setNotice(null);
        try {
          await store.updateSettings({ autoRedeem: { ...buildDraftRule(false) } });
          setNotice({ kind: 'success', text: zhFlag ? '已关闭自动使用重置卡' : 'Auto-redeem disabled' });
        } catch (err) {
          setNotice({ kind: 'error', text: err?.message || String(err) });
        } finally {
          setBusy(false);
        }
      };

      const commitConfirmed = async () => {
        if (!pendingConfirm) return;
        const patchRule = pendingConfirm.patch;
        setPendingConfirm(null);
        setBusy(true);
        setNotice(null);
        try {
          await store.updateSettings({ autoRedeem: patchRule }, { autoRedeemConfirmed: true });
          setNotice({
            kind: 'success',
            text: zhFlag
              ? `已确认启用自动使用重置卡（剩余 ≤ ${patchRule.thresholdRemainingPct.toFixed(1)}% 触发）`
              : `Auto-redeem confirmed (≤ ${patchRule.thresholdRemainingPct.toFixed(1)}% remaining)`,
          });
          if (historyOpen) void loadHistory();
        } catch (err) {
          setNotice({ kind: 'error', text: err?.message || String(err) });
        } finally {
          setBusy(false);
        }
      };

      const isActive = rule.enabled === true && Number(rule.confirmedAt) > 0;
      const scopeText = (sc) => sc === 'weekly'
        ? (zhFlag ? '仅本周窗口' : 'Weekly only')
        : (sc === 'both' ? (zhFlag ? '双窗口（优先 5 小时）' : 'Both (5h first)') : (zhFlag ? '仅 5 小时窗口' : '5h only'));

      return h('div', { className: 'dqs-row dqs-row-block dqs-auto-sec' },
        h('div', { className: 'dqs-auto-sec-head' },
          h('div', { className: 'dqs-copy' },
            h('span', { className: 'dqs-label dqs-auto-sec-title' },
              zhFlag ? '自动使用重置卡（规则驱动）' : 'Auto-redeem reset cards (rule-driven)',
              isActive
                ? h('span', { className: 'dqs-auto-pill', style: { marginLeft: '6px' } }, zhFlag ? '已开启' : 'ON')
                : h('span', { className: 'dqs-badge', style: { marginLeft: '6px' } }, zhFlag ? '未开启' : 'OFF'),
            ),
            h('span', { className: 'dqs-hint' },
              zhFlag
                ? '阈值支持低至 0.1%（避免浪费额度），启用或修改启用中规则需二次点击确认；开启后会在配额胶囊与浮层显著标注「自动使用重置卡」。仅在界面可用，Agent 工具无权限操作。'
                : 'Supports thresholds down to 0.1% remaining. Requires secondary confirmation when enabling or changing active rules. Prominently marked on quota displays. UI-only (blocked from Agent tools).',
            ),
          ),
        ),

        h('div', { className: 'dqs-form-grid', style: { marginTop: '8px' } },
          h('div', { className: 'dqs-field' },
            h('label', { className: 'dqs-field-label' },
              zhFlag
                ? `触发剩余百分比（≤ ${parsedPreview.toFixed(1)}%，即已用 ≥ ${(100 - parsedPreview).toFixed(1)}%）`
                : `Trigger remaining % (≤ ${parsedPreview.toFixed(1)}%, used ≥ ${(100 - parsedPreview).toFixed(1)}%)`,
            ),
            h('div', { className: 'dqs-inline' },
              h('input', {
                type: 'number',
                className: 'dqs-input',
                min: '0.1',
                max: '99.9',
                step: '0.1',
                disabled: busy,
                value: thresholdDraft,
                onChange: (e) => setThresholdDraft(e.currentTarget.value),
              }),
              h('span', { className: 'dqs-muted' }, '%'),
            ),
            h('div', { className: 'dqs-preset-row', style: { marginTop: '4px' } },
              ['0.1', '0.5', '1.0', '5.0', '10.0'].map((presetVal) =>
                h('button', {
                  key: presetVal,
                  type: 'button',
                  className: 'dqs-mini-btn',
                  disabled: busy,
                  onClick: () => setThresholdDraft(presetVal),
                }, `${presetVal}%`),
              ),
            ),
          ),
          h('div', { className: 'dqs-field' },
            h('label', { className: 'dqs-field-label' }, zhFlag ? '适用额度窗口' : 'Eligible window'),
            h(MenuField, {
              className: 'dqs-select',
              disabled: busy,
              value: scopeDraft,
              onChange: (e) => setScopeDraft(e.currentTarget.value),
            },
              h('option', { value: 'fiveHour' }, scopeText('fiveHour')),
              h('option', { value: 'weekly' }, scopeText('weekly')),
              h('option', { value: 'both' }, scopeText('both')),
            ),
          ),
          h('div', { className: 'dqs-field' },
            h('label', { className: 'dqs-field-label' }, zhFlag ? '距自然重置至少保留（分钟）' : 'Min minutes before natural reset'),
            h('input', {
              type: 'number',
              className: 'dqs-input',
              min: '0',
              max: '1440',
              step: '1',
              disabled: busy,
              value: minResetDraft,
              onChange: (e) => setMinResetDraft(e.currentTarget.value),
            }),
          ),
          h('div', { className: 'dqs-field' },
            h('label', { className: 'dqs-field-label' }, zhFlag ? '冷却时间（秒）' : 'Cooldown (sec)'),
            h('input', {
              type: 'number',
              className: 'dqs-input',
              min: '60',
              max: '86400',
              step: '30',
              disabled: busy,
              value: cooldownDraft,
              onChange: (e) => setCooldownDraft(e.currentTarget.value),
            }),
          ),
          h('div', { className: 'dqs-field' },
            h('label', { className: 'dqs-field-label' }, zhFlag ? '每日上限（张）' : 'Max cards per day'),
            h('input', {
              type: 'number',
              className: 'dqs-input',
              min: '1',
              max: '20',
              step: '1',
              disabled: busy,
              value: maxPerDayDraft,
              onChange: (e) => setMaxPerDayDraft(e.currentTarget.value),
            }),
          ),
        ),

        pendingConfirm
          ? h('div', { className: 'dqs-auto-confirm', role: 'alertdialog' },
              h('div', { className: 'dqs-auto-confirm-title' },
                quotaCaption('WarningTriangle', zhFlag ? '二次确认：即将开启/更新自动使用重置卡' : 'Confirm auto-redeem rule'),
              ),
              h('div', { className: 'dqs-hint' },
                zhFlag
                  ? `当 ${scopeText(pendingConfirm.patch.windowScope)} 剩余额度 ≤ ${pendingConfirm.patch.thresholdRemainingPct.toFixed(1)}%（已用 ≥ ${(100 - pendingConfirm.patch.thresholdRemainingPct).toFixed(1)}%），且距自然重置 ≥ ${pendingConfirm.patch.minMinutesBeforeReset} 分钟时，插件将自动消耗 1 张可用重置卡（不可撤销；每日最多 ${pendingConfirm.patch.maxPerDay} 张，冷却 ${pendingConfirm.patch.cooldownSec} 秒）。`
                  : `When ${scopeText(pendingConfirm.patch.windowScope)} has ≤ ${pendingConfirm.patch.thresholdRemainingPct.toFixed(1)}% left and ≥ ${pendingConfirm.patch.minMinutesBeforeReset}m until reset, 1 reset card will be redeemed automatically (irreversible; max ${pendingConfirm.patch.maxPerDay}/day, ${pendingConfirm.patch.cooldownSec}s cooldown).`,
              ),
              h('div', { className: 'dqs-drawer-actions' },
                h('button', {
                  type: 'button',
                  className: 'dqs-rc-btn dqs-rc-btn-confirm',
                  disabled: busy,
                  onClick: () => { void commitConfirmed(); },
                }, zhFlag ? '确认启用自动核销' : 'Confirm & enable'),
                h('button', {
                  type: 'button',
                  className: 'dqs-mini-btn',
                  disabled: busy,
                  onClick: () => setPendingConfirm(null),
                }, zhFlag ? '取消' : 'Cancel'),
              ),
            )
          : h('div', { className: 'dqs-drawer-actions', style: { marginTop: '10px', justifyContent: 'space-between', flexWrap: 'wrap' } },
              h('button', {
                type: 'button',
                className: 'dqs-mini-btn',
                onClick: () => setHistoryOpen((v) => !v),
              }, historyOpen ? (zhFlag ? '收起核销记录' : 'Hide history') : (zhFlag ? '查看核销记录' : 'View history')),
              h('div', { className: 'dqs-inline' },
                isActive
                  ? h('button', {
                      type: 'button',
                      className: 'dqs-mini-btn',
                      disabled: busy,
                      onClick: () => { void handleDisableNow(); },
                    }, zhFlag ? '关闭自动核销' : 'Disable')
                  : null,
                h('button', {
                  type: 'button',
                  className: 'dqs-btn',
                  disabled: busy,
                  onClick: () => setPendingConfirm({ patch: buildDraftRule(true) }),
                }, isActive ? (zhFlag ? '保存并确认规则' : 'Review & save rule') : (zhFlag ? '启用自动使用重置卡…' : 'Enable auto-redeem…')),
              ),
            ),

        historyOpen
          ? h('div', { className: 'dqs-auto-history' },
              history.length === 0
                ? h('div', { className: 'dqs-hint' }, zhFlag ? '暂无自动核销记录' : 'No auto-redeem records yet')
                : h(Fragment, null,
                    history.slice(0, 12).map((item) =>
                      h('div', { key: item.id, className: 'dqs-auto-hist-row' },
                        h('span', {
                          className: item.ok ? 'dqs-tier-low' : 'dqs-tier-high',
                          role: 'img',
                          'aria-label': item.ok ? (zhFlag ? '成功' : 'Success') : (zhFlag ? '失败' : 'Failed'),
                        }, quotaIcon(item.ok ? 'Check' : 'Close')),
                        h('span', { className: 'dqs-muted' }, formatDateTime(item.ts)),
                        h('span', { className: 'dqs-trunc' }, `${item.adapterName} · ${item.windowLabel} (${item.remainingPercent ?? '—'}% ≤ ${item.thresholdRemainingPct ?? '—'}%)`),
                        // The provider's reason, so a failing loop can be diagnosed from the list itself
                        item.message
                          ? h('span', { className: `dqs-auto-hist-msg${item.ok ? '' : ' dqs-tier-high'}`, title: item.message }, item.message)
                          : null,
                      ),
                    ),
                    h('div', { className: 'dqs-drawer-actions', style: { marginTop: '6px' } },
                      h('button', {
                        type: 'button',
                        className: 'dqs-mini-btn',
                        onClick: async () => {
                          await store.clearAutoRedeemHistory();
                          setHistory([]);
                        },
                      }, zhFlag ? '清空记录' : 'Clear history'),
                    ),
                  ),
            )
          : null,
      );
    }

    function SettingsCard({ store, t: tProp }) {
      const state = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
      const t = React.useMemo(() => createFallbackT(tProp), [tProp]);
      const zhFlag = isZhLocale(t);
      const settings = state.settings;
      const dockItems = settings.dockItems || DEFAULT_DOCK_ITEMS;

      const [open, setOpen] = React.useState(false);
      const [tab, setTab] = React.useState('display');
      const [busy, setBusy] = React.useState(false);
      const [fxBusy, setFxBusy] = React.useState(false);
      const [fxInfo, setFxInfo] = React.useState('');
      const [notice, setNotice] = React.useState(null);
      const [tplDraft, setTplDraft] = React.useState(null);
      const [proxyDraft, setProxyDraft] = React.useState(null);
      const [bypassDraft, setBypassDraft] = React.useState(null);
      const tplRef = React.useRef(null);

      const [expandedProv, setExpandedProv] = React.useState('');
      const [showAllExtensible, setShowAllExtensible] = React.useState(false);
      const [keyDrafts, setKeyDrafts] = React.useState({});
      const [urlDrafts, setUrlDrafts] = React.useState({});
      const [patternDrafts, setPatternDrafts] = React.useState({});
      const [extraDrafts, setExtraDrafts] = React.useState({});
      const [extraErrors, setExtraErrors] = React.useState({});
      const [aliasDrafts, setAliasDrafts] = React.useState({});
      // Keys an adapter's `extra` settings accept; the host sends the list with the settings.
      const extraKeys = Array.isArray(state.extraKeys) ? state.extraKeys : [];
      const [testResults, setTestResults] = React.useState({});
      const [testingId, setTestingId] = React.useState('');

      const [customForm, setCustomForm] = React.useState({
        id: '',
        name: '',
        protocol: 'auto',
        kind: 'balance',
        matchPattern: '',
        url: '',
        method: 'GET',
        authHeader: 'Authorization',
        authPrefix: 'Bearer ',
        credentialRef: '',
        apiKey: '',
        fiveHourUsed: '',
        fiveHourRemain: '',
        weeklyUsed: '',
        balance: '',
        currency: '',
        planName: '',
      });

      React.useEffect(() => {
        if (open) void store.loadAdapters();
      }, [open, store]);

      const savePatch = async (patch, msgKey = 'msg.saved') => {
        setBusy(true);
        setNotice(null);
        try {
          await store.updateSettings(patch);
          setNotice({ kind: 'success', text: t(msgKey) });
        } catch (err) {
          setNotice({ kind: 'error', text: err?.message || String(err) });
        } finally {
          setBusy(false);
        }
      };

      const commitTemplate = async () => {
        if (tplDraft === null) return;
        const val = tplDraft;
        setTplDraft(null);
        if (val === settings.template) return;
        await savePatch({ template: val });
      };

      const insertVar = (varName) => {
        const token = '${' + varName + '}';
        const input = tplRef.current;
        const base = tplDraft ?? settings.template;
        if (!input) {
          setTplDraft(base + token);
          return;
        }
        const start = input.selectionStart ?? base.length;
        const end = input.selectionEnd ?? base.length;
        const next = base.slice(0, start) + token + base.slice(end);
        setTplDraft(next);
        requestAnimationFrame(() => {
          input.focus();
          const caret = start + token.length;
          input.setSelectionRange(caret, caret);
        });
      };

      const toggleAdapterEnabled = async (adapterId, enabled) => {
        const cur = new Set(settings.disabledAdapters || []);
        if (enabled) cur.delete(adapterId);
        else cur.add(adapterId);
        await savePatch({ disabledAdapters: [...cur] });
        void store.loadAdapters();
      };

      const saveProviderKey = async (adapter, remove = false) => {
        const ref = adapter.override?.credentialRef || adapter.credentialRef;
        if (!ref) return;
        setBusy(true);
        setNotice(null);
        try {
          await store.saveCredential(ref, remove ? '' : (keyDrafts[adapter.id] || ''), remove);
          setKeyDrafts((prev) => ({ ...prev, [adapter.id]: '' }));
          setNotice({ kind: 'success', text: t(remove ? 'msg.keyCleared' : 'msg.keySaved') });
        } catch (err) {
          setNotice({ kind: 'error', text: err?.message || String(err) });
        } finally {
          setBusy(false);
        }
      };

      // An adapter's `extra` settings, typed as one JSON object such as {"userId": 12}. The host
      // keeps only the keys it allows, so the list it sent with the settings is checked here first.
      // The alias has a field of its own below, so it is not accepted here.
      const jsonKeys = extraKeys.filter((k) => k !== 'displayName');
      const parseExtra = (adapter) => {
        const stored = Object.fromEntries(Object.entries(adapter.override?.extra || {}).filter(([k]) => k !== 'displayName'));
        const raw = (extraDrafts[adapter.id] ?? (Object.keys(stored).length > 0 ? JSON.stringify(stored) : '')).trim();
        if (!raw) return { extra: {} };
        const invalid = () => ({ error: `${t('prov.extraInvalid')}（${t('prov.extraKeys')}：${jsonKeys.join(', ')}）` });
        try {
          const parsed = JSON.parse(raw);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return invalid();
          const entries = Object.entries(parsed);
          const usable = entries.every(([k, v]) => jsonKeys.includes(k) && (typeof v === 'string' || typeof v === 'number') && String(v).trim());
          if (!usable) return invalid();
          return { extra: Object.fromEntries(entries.map(([k, v]) => [k, String(v).trim()])) };
        } catch {
          return invalid();
        }
      };

      // The alias field starts out holding the adapter's own name. Left as it is, nothing is
      // stored and the adapter keeps answering to its name (or, for NewAPI, to its site's name).
      const aliasOf = (adapter) => (aliasDrafts[adapter.id] ?? (adapter.override?.extra?.displayName ?? adapter.name) ?? '')
        .replace(/\s+/g, ' ').trim();

      const saveProviderOverride = async (adapter) => {
        const nextOverrides = { ...(settings.providerOverrides || {}) };
        const baseUrl = (urlDrafts[adapter.id] ?? adapter.override?.baseUrl ?? '').trim();
        const rawPatterns = (patternDrafts[adapter.id] ?? (adapter.override?.modelPatterns || []).join(', ')).trim();
        const modelPatterns = rawPatterns ? rawPatterns.split(',').map((s) => s.trim()).filter(Boolean) : [];
        const parsedExtra = parseExtra(adapter);
        if (parsedExtra.error) {
          setExtraErrors((prev) => ({ ...prev, [adapter.id]: parsedExtra.error }));
          return;
        }
        setExtraErrors((prev) => ({ ...prev, [adapter.id]: '' }));
        const alias = aliasOf(adapter);
        const extra = { ...parsedExtra.extra };
        if (alias && alias !== adapter.name) extra.displayName = alias.slice(0, 40);
        else delete extra.displayName;
        const entry = { ...(nextOverrides[adapter.id] || {}) };
        if (baseUrl) entry.baseUrl = baseUrl; else delete entry.baseUrl;
        if (modelPatterns.length) entry.modelPatterns = modelPatterns; else delete entry.modelPatterns;
        if (Object.keys(extra).length > 0) entry.extra = extra; else delete entry.extra;
        if (Object.keys(entry).length > 0) nextOverrides[adapter.id] = entry;
        else delete nextOverrides[adapter.id];
        await savePatch({ providerOverrides: nextOverrides });
        void store.loadAdapters();
      };

      const runAdapterTest = async (adapterId) => {
        setTestingId(adapterId);
        try {
          const res = await store.testAdapter(adapterId);
          setTestResults((prev) => ({ ...prev, [adapterId]: res.snapshot }));
        } catch (err) {
          setTestResults((prev) => ({
            ...prev,
            [adapterId]: { status: 'network_error', statusMessage: err?.message || String(err) },
          }));
        } finally {
          setTestingId('');
        }
      };

      const addCustomAdapter = async () => {
        const id = customForm.id.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
        const rawUrl = customForm.url.trim();
        let urlValid = false;
        try {
          const parsed = new URL(rawUrl);
          urlValid = (parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password;
        } catch {}
        if (!id || !urlValid) {
          setNotice({
            kind: 'error',
            text: zhFlag
              ? '请填写有效的适配器 ID 与 http(s):// 地址（不可包含账号密码）'
              : 'Please enter a valid adapter ID and http(s):// URL (no embedded credentials)',
          });
          return;
        }
        const rawRef = (customForm.credentialRef.trim() || `QUOTA_CUSTOM_${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_KEY`).toUpperCase().replace(/[^A-Z0-9_]/g, '_');
        const credRef = rawRef.startsWith('QUOTA_') ? rawRef : `QUOTA_CUSTOM_${rawRef}`;
        const newDef = {
          id,
          name: customForm.name.trim() || id,
          protocol: customForm.protocol || 'auto',
          kind: customForm.kind,
          matchPattern: customForm.matchPattern.trim(),
          url: rawUrl,
          method: customForm.method,
          authHeader: customForm.authHeader.trim() || 'Authorization',
          authPrefix: customForm.authPrefix,
          credentialRef: credRef,
          paths: customForm.protocol === 'json'
            ? {
                fiveHourUsed: customForm.fiveHourUsed.trim(),
                fiveHourRemain: customForm.fiveHourRemain.trim(),
                weeklyUsed: customForm.weeklyUsed.trim(),
                balance: customForm.balance.trim(),
                currency: customForm.currency.trim(),
                planName: customForm.planName.trim(),
              }
            : {},
        };
        const list = (settings.customAdapters || []).filter((x) => x.id !== id);
        list.push(newDef);
        setBusy(true);
        setNotice(null);
        try {
          // Persist adapter definition FIRST so an invalid/rejected entry never leaves an orphaned secret
          const saved = await store.updateSettings({ customAdapters: list });
          const confirmed = (saved.customAdapters || []).some((x) => x.id === id);
          if (!confirmed) {
            throw new Error(zhFlag ? '适配器配置未通过安全校验（请检查地址是否合法）' : 'Adapter rejected by validation (check URL)');
          }
          if (customForm.apiKey.trim()) {
            await store.saveCredential(credRef, customForm.apiKey.trim(), false);
          }
          await store.loadAdapters();
          setCustomForm({
            id: '', name: '', protocol: 'auto', kind: 'balance', matchPattern: '', url: '', method: 'GET',
            authHeader: 'Authorization', authPrefix: 'Bearer ', credentialRef: '', apiKey: '',
            fiveHourUsed: '', fiveHourRemain: '', weeklyUsed: '', balance: '', currency: '', planName: '',
          });
          setNotice({ kind: 'success', text: t('msg.saved') });
        } catch (err) {
          setNotice({ kind: 'error', text: err?.message || String(err) });
        } finally {
          setBusy(false);
        }
      };

      const removeCustomAdapter = async (customId) => {
        const list = (settings.customAdapters || []).filter((x) => x.id !== customId);
        await savePatch({ customAdapters: list });
        void store.loadAdapters();
      };

      const presets = zhFlag ? PRESET_TEMPLATES : PRESET_TEMPLATES_EN;

      return h('li', { className: 'dqs-card', 'data-open': open ? 'true' : 'false' },
        h('button', {
          type: 'button',
          className: 'dqs-card-header',
          'aria-expanded': open ? 'true' : 'false',
          onClick: () => setOpen((v) => !v),
        },
          h('span', { className: 'dqs-card-heading' },
            h('span', { className: 'dqs-card-title' }, t('card.title')),
            h('span', { className: 'dqs-card-desc' }, t('card.description')),
          ),
          h('svg', { className: 'dqs-chevron', viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
            h('path', { d: 'm4 6 4 4 4-4', stroke: 'currentColor', strokeWidth: '1.5', strokeLinecap: 'round', strokeLinejoin: 'round' }),
          ),
        ),

        open
          ? h('div', { className: 'dqs-card-body' },
              h('div', { className: 'dqs-tabs', role: 'tablist' },
                [
                  ['display', t('tab.display')],
                  ['providers', state.adaptersLoaded ? `${t('tab.providers')} (${state.adapters.length})` : t('tab.providers')],
                  ['extensions', t('tab.extensions')],
                ].map(([id, label]) =>
                  h('button', {
                    key: id,
                    type: 'button',
                    role: 'tab',
                    'aria-selected': tab === id ? 'true' : 'false',
                    className: 'dqs-tab',
                    'data-active': tab === id ? 'true' : 'false',
                    onClick: () => setTab(id),
                  }, label),
                ),
              ),

              /* ==================== TAB 1: DISPLAY & TEMPLATE ==================== */
              tab === 'display'
                ? h('div', { className: 'dqs-tab-panel', role: 'tabpanel' },
                    h('div', { className: 'dqs-row' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.enabled')),
                        h('span', { className: 'dqs-hint' }, t('sec.enabledHint')),
                      ),
                      h('label', { className: 'dqs-toggle' },
                        h('input', {
                          type: 'checkbox',
                          'aria-label': t('sec.enabled'),
                          checked: settings.enabled,
                          disabled: busy,
                          onChange: (e) => { void savePatch({ enabled: e.currentTarget.checked }); },
                        }),
                        h('span', { className: 'dqs-switch', 'aria-hidden': 'true' }),
                      ),
                    ),

                    h('div', { className: 'dqs-row' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.chipPlacement')),
                        h('span', { className: 'dqs-hint' }, t('sec.chipPlacementHint')),
                      ),
                      h(MenuField, {
                        className: 'dqs-select',
                        'aria-label': t('sec.chipPlacement'),
                        value: settings.chipPlacement,
                        disabled: busy,
                        onChange: (e) => { void savePatch({ chipPlacement: e.currentTarget.value }); },
                      },
                        h('option', { value: 'composer' }, t('place.composer')),
                        h('option', { value: 'dock' }, t('place.dock')),
                        h('option', { value: 'both' }, t('place.both')),
                        h('option', { value: 'hidden' }, t('place.hidden')),
                      ),
                    ),

                    h('div', { className: 'dqs-row' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.displayMode')),
                        h('span', { className: 'dqs-hint' }, t('sec.displayModeHint')),
                      ),
                      h('div', { className: 'dqs-seg', role: 'group', 'aria-label': t('sec.displayMode') },
                        [
                          ['used', t('pop.modeUsed')],
                          ['remaining', t('pop.modeRemaining')],
                          ['both', t('pop.modeBoth')],
                        ].map(([val, lbl]) =>
                          h('button', {
                            key: val,
                            type: 'button',
                            className: 'dqs-seg-btn',
                            disabled: busy,
                            'aria-pressed': settings.quotaDisplayMode === val ? 'true' : 'false',
                            'data-active': settings.quotaDisplayMode === val ? 'true' : 'false',
                            onClick: () => { void savePatch({ quotaDisplayMode: val }); },
                          }, lbl),
                        ),
                      ),
                    ),

                    h('div', { className: 'dqs-row' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.speedMode')),
                        h('span', { className: 'dqs-hint' }, t('sec.speedModeHint')),
                      ),
                      h('div', { className: 'dqs-seg', role: 'group', 'aria-label': t('sec.speedMode') },
                        [
                          ['latest', t('speed.latest')],
                          ['average', t('speed.average')],
                        ].map(([val, lbl]) =>
                          h('button', {
                            key: val,
                            type: 'button',
                            className: 'dqs-seg-btn',
                            disabled: busy,
                            'aria-pressed': (settings.speedDisplayMode || 'latest') === val ? 'true' : 'false',
                            'data-active': (settings.speedDisplayMode || 'latest') === val ? 'true' : 'false',
                            onClick: () => { void savePatch({ speedDisplayMode: val }); },
                          }, lbl),
                        ),
                      ),
                    ),

                    h('div', { className: 'dqs-row' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.statusbarEnabled')),
                        h('span', { className: 'dqs-hint' }, t('sec.statusbarEnabledHint')),
                      ),
                      h('label', { className: 'dqs-toggle' },
                        h('input', {
                          type: 'checkbox',
                          'aria-label': t('sec.statusbarEnabled'),
                          checked: settings.statusbarEnabled,
                          disabled: busy,
                          onChange: (e) => { void savePatch({ statusbarEnabled: e.currentTarget.checked }); },
                        }),
                        h('span', { className: 'dqs-switch', 'aria-hidden': 'true' }),
                      ),
                    ),

                    h('div', { className: 'dqs-row' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.turnRateLine')),
                        h('span', { className: 'dqs-hint' }, t('sec.turnRateLineHint')),
                      ),
                      h('label', { className: 'dqs-toggle' },
                        h('input', {
                          type: 'checkbox',
                          'aria-label': t('sec.turnRateLine'),
                          checked: settings.turnRateLineEnabled !== false,
                          disabled: busy,
                          onChange: (e) => { void savePatch({ turnRateLineEnabled: e.currentTarget.checked }); },
                        }),
                        h('span', { className: 'dqs-switch', 'aria-hidden': 'true' }),
                      ),
                    ),

                    h('div', { className: 'dqs-row' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.turnRateCompact')),
                        h('span', { className: 'dqs-hint' }, t('sec.turnRateCompactHint')),
                      ),
                      h('label', { className: 'dqs-toggle' },
                        h('input', {
                          type: 'checkbox',
                          'aria-label': t('sec.turnRateCompact'),
                          checked: settings.turnRateCompact === true,
                          disabled: busy,
                          onChange: (e) => { void savePatch({ turnRateCompact: e.currentTarget.checked }); },
                        }),
                        h('span', { className: 'dqs-switch', 'aria-hidden': 'true' }),
                      ),
                    ),

                    h('div', { className: 'dqs-row dqs-row-block' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, zhFlag ? '费用估算与本地预算' : 'Cost estimation & local budgets'),
                        h('span', { className: 'dqs-hint' }, zhFlag ? '支持切换展示币种、中转站折扣倍率（如 0.3 表示 3 折），以及本地日/月消费预算进度条（0 表示不限）。' : 'Display currency, relay price multiplier (e.g. 0.3), and optional local daily/monthly budget bars (0 = off).'),
                      ),
                      h('div', { className: 'dqs-form-grid' },
                        h('div', { className: 'dqs-field' },
                          h('label', { className: 'dqs-field-label' }, zhFlag ? '显示币种' : 'Currency'),
                          h(MenuField, {
                            className: 'dqs-select',
                            'aria-label': zhFlag ? '显示币种' : 'Currency',
                            value: settings.pricing?.currency || 'CNY',
                            disabled: busy,
                            onChange: (e) => { void savePatch({ pricing: { ...settings.pricing, currency: e.currentTarget.value } }); },
                          },
                            h('option', { value: 'CNY' }, 'CNY (¥)'),
                            h('option', { value: 'USD' }, 'USD ($)'),
                          ),
                        ),
                        h('div', { className: 'dqs-field' },
                          h('label', { className: 'dqs-field-label' }, zhFlag ? 'USD → CNY 汇率' : 'USD to CNY rate'),
                          h('div', { className: 'dqs-inline' },
                            h('input', {
                              key: `rate-${settings.pricing?.usdToCnyRate ?? 7.25}`,
                              type: 'number', step: '0.0001', min: '0.1', max: '100', className: 'dqs-input',
                              defaultValue: String(settings.pricing?.usdToCnyRate ?? 7.25),
                              disabled: busy || fxBusy,
                              onBlur: (e) => {
                                const v = Number(e.currentTarget.value);
                                if (Number.isFinite(v) && v > 0) void savePatch({ pricing: { ...settings.pricing, usdToCnyRate: v } });
                              },
                            }),
                            h('button', {
                              type: 'button',
                              className: 'dqs-mini-btn',
                              disabled: busy || fxBusy,
                              onClick: async () => {
                                setFxBusy(true);
                                setFxInfo('');
                                try {
                                  const res = await store.fetchFxRate(true);
                                  if (res && Number.isFinite(res.rate) && res.rate > 0) {
                                    const rounded = Math.round(res.rate * 10000) / 10000;
                                    await savePatch({ pricing: { ...settings.pricing, usdToCnyRate: rounded } });
                                    setFxInfo(`${rounded} · ${res.source}${res.date ? ` ${res.date}` : ''}`);
                                  }
                                } catch (err) {
                                  const msg = /404|not found|unknown/i.test(String(err?.message || ''))
                                    ? (zhFlag ? '汇率接口尚未加载，请重启 DSH 宿主后再试。' : 'FX rate endpoint unavailable. Restart DSH host and try again.')
                                    : (err?.message || (zhFlag ? '获取汇率失败' : 'Failed to fetch FX rate'));
                                  setFxInfo(msg);
                                  setNotice({ kind: 'error', text: msg });
                                } finally {
                                  setFxBusy(false);
                                }
                              },
                            }, fxBusy ? t('pop.refreshing') : (zhFlag ? '获取官方汇率' : 'Fetch official rate')),
                          ),
                          fxInfo ? h('span', { className: 'dqs-hint' }, fxInfo) : null,
                        ),
                        h('div', { className: 'dqs-field' },
                          h('label', { className: 'dqs-field-label' }, zhFlag ? '价格折扣倍率' : 'Discount multiplier'),
                          h('input', {
                            key: `mult-${settings.pricing?.discountMultiplier ?? 1}`,
                            type: 'number', step: '0.05', min: '0.01', max: '10', className: 'dqs-input',
                            defaultValue: String(settings.pricing?.discountMultiplier ?? 1),
                            disabled: busy,
                            onBlur: (e) => {
                              const v = Number(e.currentTarget.value);
                              if (Number.isFinite(v) && v > 0) void savePatch({ pricing: { ...settings.pricing, discountMultiplier: v } });
                            },
                          }),
                        ),
                        h('div', { className: 'dqs-field' },
                          h('label', { className: 'dqs-field-label' }, zhFlag ? '每日预算上限 (0=关闭)' : 'Daily budget (0=off)'),
                          h('input', {
                            key: `dbudget-${settings.pricing?.dailyBudget ?? 0}`,
                            type: 'number', step: '1', min: '0', className: 'dqs-input',
                            defaultValue: String(settings.pricing?.dailyBudget ?? 0),
                            disabled: busy,
                            onBlur: (e) => {
                              const v = Math.max(0, Number(e.currentTarget.value) || 0);
                              void savePatch({ pricing: { ...settings.pricing, dailyBudget: v } });
                            },
                          }),
                        ),
                        h('div', { className: 'dqs-field' },
                          h('label', { className: 'dqs-field-label' }, zhFlag ? '每月预算上限 (0=关闭)' : 'Monthly budget (0=off)'),
                          h('input', {
                            key: `mbudget-${settings.pricing?.monthlyBudget ?? 0}`,
                            type: 'number', step: '10', min: '0', className: 'dqs-input',
                            defaultValue: String(settings.pricing?.monthlyBudget ?? 0),
                            disabled: busy,
                            onBlur: (e) => {
                              const v = Math.max(0, Number(e.currentTarget.value) || 0);
                              void savePatch({ pricing: { ...settings.pricing, monthlyBudget: v } });
                            },
                          }),
                        ),
                      ),
                    ),

                    h('div', { className: 'dqs-row dqs-row-block' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, zhFlag ? '低余量预警与窗口重置提示' : 'Low-quota alerts & reset recovery notices'),
                        h('span', { className: 'dqs-hint' }, zhFlag ? '余量或余额低于阈值时高亮胶囊并提示；滚动窗口刷新恢复后给出轻提示。' : 'Highlight chip when remaining quota or balance drops below threshold, and notify when a window resets.'),
                      ),
                      h('div', { className: 'dqs-form-grid' },
                        h('label', { className: 'dqs-gear-item' },
                          h('input', {
                            type: 'checkbox',
                            checked: settings.alerts?.enabled !== false,
                            disabled: busy,
                            onChange: (e) => { void savePatch({ alerts: { ...settings.alerts, enabled: e.currentTarget.checked } }); },
                          }),
                          h('span', null, zhFlag ? '启用预警提醒' : 'Enable alerts'),
                        ),
                        h('label', { className: 'dqs-gear-item' },
                          h('input', {
                            type: 'checkbox',
                            checked: settings.alerts?.resetReadyNotice !== false,
                            disabled: busy || settings.alerts?.enabled === false,
                            onChange: (e) => { void savePatch({ alerts: { ...settings.alerts, resetReadyNotice: e.currentTarget.checked } }); },
                          }),
                          h('span', null, zhFlag ? '窗口重置恢复提示' : 'Window reset notice'),
                        ),
                        h('div', { className: 'dqs-field' },
                          h('label', { className: 'dqs-field-label' }, zhFlag ? '低余量预警百分比 (0=关闭)' : 'Low remaining % (0=off)'),
                          h('input', {
                            key: `lowpct-${settings.alerts?.lowRemainingPct ?? 15}`,
                            type: 'number', step: '5', min: '0', max: '99', className: 'dqs-input',
                            defaultValue: String(settings.alerts?.lowRemainingPct ?? 15),
                            disabled: busy || settings.alerts?.enabled === false,
                            onBlur: (e) => {
                              const v = Math.min(99, Math.max(0, Math.round(Number(e.currentTarget.value) || 0)));
                              void savePatch({ alerts: { ...settings.alerts, lowRemainingPct: v } });
                            },
                          }),
                        ),
                        h('div', { className: 'dqs-field' },
                          h('label', { className: 'dqs-field-label' }, zhFlag ? '低余额预警阈值 (按显示币种，0=关闭)' : 'Low balance threshold (display currency, 0=off)'),
                          h('input', {
                            key: `lowbal-${settings.alerts?.lowBalanceAmount ?? 0}`,
                            type: 'number', step: '1', min: '0', className: 'dqs-input',
                            defaultValue: String(settings.alerts?.lowBalanceAmount ?? 0),
                            disabled: busy || settings.alerts?.enabled === false,
                            onBlur: (e) => {
                              const v = Math.max(0, Number(e.currentTarget.value) || 0);
                              void savePatch({ alerts: { ...settings.alerts, lowBalanceAmount: v } });
                            },
                          }),
                        ),
                      ),
                    ),

                    h('div', { className: 'dqs-row' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.replaceNative')),
                        h('span', { className: 'dqs-hint' }, t('sec.replaceNativeHint')),
                      ),
                      h('label', { className: 'dqs-toggle' },
                        h('input', {
                          type: 'checkbox',
                          'aria-label': t('sec.replaceNative'),
                          checked: settings.replaceNativeStats,
                          disabled: busy,
                          onChange: (e) => { void savePatch({ replaceNativeStats: e.currentTarget.checked }); },
                        }),
                        h('span', { className: 'dqs-switch', 'aria-hidden': 'true' }),
                      ),
                    ),

                    h('div', { className: 'dqs-row' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.hideExtStats')),
                        h('span', { className: 'dqs-hint' }, t('sec.hideExtStatsHint')),
                      ),
                      h('label', { className: 'dqs-toggle' },
                        h('input', {
                          type: 'checkbox',
                          'aria-label': t('sec.hideExtStats'),
                          checked: settings.hideExternalStatsConfig,
                          disabled: busy,
                          onChange: (e) => { void savePatch({ hideExternalStatsConfig: e.currentTarget.checked }); },
                        }),
                        h('span', { className: 'dqs-switch', 'aria-hidden': 'true' }),
                      ),
                    ),

                    // Dock items grid
                    h('div', { className: 'dqs-row dqs-row-block' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.dockItems')),
                        h('span', { className: 'dqs-hint' }, t('sec.dockItemsHint')),
                        displayNotice(state),
                        h(DockPreview, { display: store.dockDisplay, settings, t }),
                        h('div', { className: 'dqs-check-grid' },
                          ['speed', 'ttft', 'session', 'cache', 'counts', 'durations', 'today', 'total', 'tools'].map((k) =>
                            h('label', { key: k, className: 'dqs-gear-item' },
                              h('input', {
                                type: 'checkbox',
                                checked: Boolean(dockItems[k]),
                                disabled: !state.settingsLoaded,
                                onChange: (e) => { void store.setMetric(k, e.currentTarget.checked); },
                              }),
                              quotaIcon(metricIcons[k]), h('span', null, t(`item.${k}`)),
                            ),
                          ),
                        ),
                      ),
                    ),

                    // Template editor + variable chips (with onMouseDown preventDefault!)
                    h('div', { className: 'dqs-row dqs-row-block' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.template')),
                        h('span', { className: 'dqs-hint' }, t('sec.templateHint')),
                        h('input', {
                          ref: tplRef,
                          type: 'text',
                          className: 'dqs-input',
                          'aria-label': t('sec.template'),
                          value: tplDraft ?? settings.template,
                          placeholder: t('sec.templatePlaceholder'),
                          spellCheck: false,
                          disabled: busy,
                          onChange: (e) => setTplDraft(e.currentTarget.value),
                          onBlur: () => { void commitTemplate(); },
                          onKeyDown: (e) => { if (e.key === 'Enter') e.currentTarget.blur(); },
                        }),
                        h('div', { className: 'dqs-preset-row' },
                          h('span', { className: 'dqs-hint' }, `${t('sec.presets')}:`),
                          [
                            ['default', t('preset.default')],
                            ['zcode', t('preset.zcode')],
                            ['compact', t('preset.compact')],
                            ['perf', t('preset.perf')],
                          ].map(([pk, plbl]) =>
                            h('button', {
                              key: pk,
                              type: 'button',
                              className: 'dqs-mini-btn',
                              disabled: busy,
                              onClick: () => {
                                setTplDraft(null);
                                void savePatch({ template: presets[pk] });
                              },
                            }, plbl),
                          ),
                        ),
                        h('div', { className: 'dqs-var-chips' },
                          TEMPLATE_VARS.map((v) =>
                            h('button', {
                              key: v,
                              type: 'button',
                              className: 'dqs-var-chip',
                              title: t(`var.${v}`),
                              disabled: busy,
                              onMouseDown: (e) => e.preventDefault(),
                              onClick: () => insertVar(v),
                            }, `\${${v}}`),
                          ),
                        ),
                      ),
                    ),

                    h('div', { className: 'dqs-row' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.refreshInterval')),
                      ),
                      h(MenuField, {
                        className: 'dqs-select',
                        'aria-label': t('sec.refreshInterval'),
                        value: String(settings.refreshIntervalSec),
                        disabled: busy,
                        onChange: (e) => { void savePatch({ refreshIntervalSec: Number(e.currentTarget.value) }); },
                      },
                        ['60', '180', '300', '600', '900'].map((sec) =>
                          h('option', { key: sec, value: sec }, t(`interval.${sec}`)),
                        ),
                      ),
                    ),
                    h('div', { className: 'dqs-row dqs-row-block' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.proxyUrl')),
                        h('span', { className: 'dqs-hint' }, t('sec.proxyUrlHint')),
                        h('div', { className: 'dqs-inline', style: { marginTop: '4px' } },
                          h('input', {
                            type: 'text',
                            className: 'dqs-input',
                            'aria-label': t('sec.proxyUrl'),
                            value: proxyDraft ?? settings.proxyUrl ?? '',
                            placeholder: 'http://127.0.0.1:10808',
                            spellCheck: false,
                            disabled: busy,
                            onChange: (e) => setProxyDraft(e.currentTarget.value),
                            onBlur: () => {
                              if (proxyDraft === null) return;
                              const next = proxyDraft.trim();
                              setProxyDraft(null);
                              if (next !== (settings.proxyUrl || '')) void savePatch({ proxyUrl: next });
                            },
                            onKeyDown: (e) => { if (e.key === 'Enter') e.currentTarget.blur(); },
                          }),
                        ),
                      ),
                    ),
                    h('div', { className: 'dqs-row dqs-row-block' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.proxyBypass')),
                        h('span', { className: 'dqs-hint' }, t('sec.proxyBypassHint')),
                        h('div', { className: 'dqs-inline', style: { marginTop: '4px' } },
                          h('input', {
                            type: 'text',
                            className: 'dqs-input',
                            'aria-label': t('sec.proxyBypass'),
                            value: bypassDraft ?? settings.proxyBypass ?? '',
                            placeholder: '.cn, kimi.com, api.example.com',
                            spellCheck: false,
                            disabled: busy,
                            onChange: (e) => setBypassDraft(e.currentTarget.value),
                            onBlur: () => {
                              if (bypassDraft === null) return;
                              const next = bypassDraft.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean).join(',').slice(0, 600);
                              setBypassDraft(null);
                              if (next !== (settings.proxyBypass || '')) void savePatch({ proxyBypass: next });
                            },
                            onKeyDown: (e) => { if (e.key === 'Enter') e.currentTarget.blur(); },
                          }),
                        ),
                      ),
                    ),
                    h('div', { className: 'dqs-row' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.issueReport')),
                        h('span', { className: 'dqs-hint' }, t('sec.issueReportHint')),
                      ),
                      h('label', { className: 'dqs-toggle' },
                        h('input', {
                          type: 'checkbox',
                          'aria-label': t('sec.issueReport'),
                          checked: settings.issueReportEnabled !== false,
                          disabled: busy,
                          onChange: (e) => { void savePatch({ issueReportEnabled: e.currentTarget.checked }); },
                        }),
                        h('span', { className: 'dqs-switch', 'aria-hidden': 'true' }),
                      ),
                    ),

                    h('div', { className: 'dqs-row' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.hoverRefresh')),
                        h('span', { className: 'dqs-hint' }, t('sec.hoverRefreshHint')),
                      ),
                      h('label', { className: 'dqs-toggle' },
                        h('input', {
                          type: 'checkbox',
                          'aria-label': t('sec.hoverRefresh'),
                          checked: settings.hoverRefreshEnabled,
                          disabled: busy,
                          onChange: (e) => { void savePatch({ hoverRefreshEnabled: e.currentTarget.checked }); },
                        }),
                        h('span', { className: 'dqs-switch', 'aria-hidden': 'true' }),
                      ),
                    ),
                    h('div', { className: 'dqs-row' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.zcodeFallback')),
                        h('span', { className: 'dqs-hint' }, t('sec.zcodeFallbackHint')),
                      ),
                      h('label', { className: 'dqs-toggle' },
                        h('input', {
                          type: 'checkbox',
                          'aria-label': t('sec.zcodeFallback'),
                          checked: settings.zcodeCredentialsFallback,
                          disabled: busy,
                          onChange: (e) => { void savePatch({ zcodeCredentialsFallback: e.currentTarget.checked }); },
                        }),
                        h('span', { className: 'dqs-switch', 'aria-hidden': 'true' }),
                      ),
                    ),
                    h(AutoRedeemSettingsSection, {
                      settings,
                      busy,
                      store,
                      zhFlag,
                      setNotice,
                      setBusy,
                    }),

                    h('div', { className: 'dqs-row' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.localDiscovery')),
                        h('span', { className: 'dqs-hint' }, t('sec.localDiscoveryHint')),
                      ),
                      h('label', { className: 'dqs-toggle' },
                        h('input', {
                          type: 'checkbox',
                          'aria-label': t('sec.localDiscovery'),
                          checked: settings.localCliAutoDiscovery,
                          disabled: busy,
                          onChange: (e) => { void savePatch({ localCliAutoDiscovery: e.currentTarget.checked }); },
                        }),
                        h('span', { className: 'dqs-switch', 'aria-hidden': 'true' }),
                      ),
                    ),
                  )
                : null,

              /* ==================== TAB 2: PROVIDERS & ROUTING ==================== */
              tab === 'providers'
                ? h('div', { className: 'dqs-tab-panel', role: 'tabpanel' },
                    h('div', { className: 'dqs-row' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('sec.autoFollow')),
                        h('span', { className: 'dqs-hint' }, t('sec.autoFollowHint')),
                      ),
                      h('label', { className: 'dqs-toggle' },
                        h('input', {
                          type: 'checkbox',
                          'aria-label': t('sec.autoFollow'),
                          checked: settings.autoFollowModel,
                          disabled: busy,
                          onChange: (e) => { void savePatch({ autoFollowModel: e.currentTarget.checked }); },
                        }),
                        h('span', { className: 'dqs-switch', 'aria-hidden': 'true' }),
                      ),
                    ),
                    !settings.autoFollowModel
                      ? h('div', { className: 'dqs-row' },
                          h('div', { className: 'dqs-copy' },
                            h('span', { className: 'dqs-label' }, t('sec.pinnedAdapter')),
                          ),
                          h(MenuField, {
                            className: 'dqs-select',
                            'aria-label': t('sec.pinnedAdapter'),
                            value: settings.pinnedAdapterId || '',
                            disabled: busy,
                            onChange: (e) => { void savePatch({ pinnedAdapterId: e.currentTarget.value }); },
                          },
                            h('option', { value: '' }, '—'),
                            state.adapters.map((a) => h('option', { key: a.id, value: a.id }, adapterLabel(a))),
                          ),
                        )
                      : null,

                    h('div', { className: 'dqs-dsh-sync-banner' },
                      h('div', { className: 'dqs-dsh-sync-title' },
                        zhFlag
                          ? quotaCaption('Check', `已全量对接 DSH「设置 → 模型」（支持全部 ${state.thirdPartyCatalogCount} 个内置第三方提供商 + 4 种自定义模型 API 协议）`)
                          : quotaCaption('Check', `Synced with DSH Settings → Models (all ${state.thirdPartyCatalogCount} built-in third-party providers + all 4 custom API protocols)`),
                      ),
                      h('div', { className: 'dqs-hint' },
                        zhFlag
                          ? 'OpenAI Chat Completions · OpenAI Responses · Anthropic Messages · Google Gemini — 在 DSH 添加任意供应商或中转 API 后自动复用其地址与密钥（NewAPI / Sub2API / CPA 自动探测，纯推理接口展示实时用量）。'
                          : 'OpenAI Chat Completions · OpenAI Responses · Anthropic Messages · Google Gemini — automatically reuses DSH Base URL & API key with relay auto-probing and local telemetry fallback.',
                      ),
                      state.dshConfiguredProviders.length > 0
                        ? h('div', { className: 'dqs-dsh-sync-chips' },
                            state.dshConfiguredProviders.map((dp) =>
                              h('span', { key: dp.provider, className: 'dqs-badge dqs-badge-ready' },
                                `${dp.displayName}${dp.api ? ` (${dp.api})` : ''}`,
                              ),
                            ),
                          )
                        : null,
                    ),

                    (() => {
                      const activeAdapters = state.adapters.filter((a) => a.hasCredential || a.isDshDynamic || a.isCustom || a.isDropin);
                      const extensibleAdapters = state.adapters.filter((a) => !a.hasCredential && !a.isDshDynamic && !a.isCustom && !a.isDropin);

                      const renderAdapterCard = (a, isDetectedActive) => {
                        const isExpanded = expandedProv === a.id;
                        const testSnap = testResults[a.id];
                        const tierText = t(`tier.${a.tier}`);
                        const managedByDshOrLocal = isDetectedActive && !a.storedCredential?.configured && !a.isCustom;
                        return h('div', { key: a.id, className: 'dqs-prov-item', 'data-enabled': a.enabled ? 'true' : 'false' },
                          h('div', { className: 'dqs-prov-head' },
                            h('div', { className: 'dqs-prov-meta' },
                              h('div', { className: 'dqs-prov-title-row' },
                                h('span', { className: 'dqs-prov-name' },
                                  a.override?.extra?.displayName
                                    ? h(Fragment, null,
                                        a.override.extra.displayName,
                                        h('span', { className: 'dqs-muted', title: a.name }, `（${a.name}）`),
                                      )
                                    : a.name,
                                ),
                                h('span', { className: `dqs-badge dqs-badge-${a.tier}` }, tierText),
                                a.hasCredential
                                  ? h('span', { className: 'dqs-badge dqs-badge-ready' }, zhFlag ? '已就绪' : 'Ready')
                                  : null,
                              ),
                              h('div', { className: 'dqs-hint' }, zhFlag ? a.description : a.descriptionEn),
                              a.billingAddon
                                ? h('div', { className: 'dqs-hint' },
                                    zhFlag
                                      ? '填入密钥后，对应供应商的额度卡片会自动追加这些账单明细；也可在「跟随模型」下拉里单独查看。'
                                      : 'Once the key is set, these lines are added to the matching providers; the follow-model dropdown shows them on their own.',
                                  )
                                : null,
                              h('div', { className: 'dqs-prov-src' },
                                `${t('prov.source')}: `,
                                h('code', null, a.detectedSource || t('prov.noSource')),
                              ),
                            ),
                            h('div', { className: 'dqs-prov-actions' },
                              h('button', {
                                type: 'button',
                                className: 'dqs-mini-btn',
                                disabled: testingId === a.id,
                                onClick: () => { void runAdapterTest(a.id); },
                              }, testingId === a.id ? t('prov.testing') : t('prov.test')),
                              h('button', {
                                type: 'button',
                                className: 'dqs-mini-btn',
                                onClick: () => setExpandedProv(isExpanded ? '' : a.id),
                              }, isExpanded
                                ? t('prov.close')
                                : (managedByDshOrLocal ? (zhFlag ? '高级覆盖' : 'Overrides') : t('prov.config'))),
                              h('label', { className: 'dqs-toggle' },
                                h('input', {
                                  type: 'checkbox',
                                  'aria-label': a.name,
                                  checked: a.enabled,
                                  disabled: busy,
                                  onChange: (e) => { void toggleAdapterEnabled(a.id, e.currentTarget.checked); },
                                }),
                                h('span', { className: 'dqs-switch', 'aria-hidden': 'true' }),
                              ),
                            ),
                          ),

                          testSnap
                            ? h(Fragment, null,
                                h('div', { className: 'dqs-test-out', 'data-ok': (testSnap.status === 'ok' || testSnap.status === 'telemetry') ? 'true' : 'false' },
                                  testSnap.status === 'ok'
                                    ? quotaCaption('Check', `${formatPlanHeadline(testSnap)} — ${formatCompactQuota(testSnap, settings.quotaDisplayMode, zhFlag) || 'OK'}`)
                                    : testSnap.status === 'telemetry'
                                      ? quotaCaption('Check', `${formatPlanHeadline(testSnap)} — ${zhFlag ? '已连接（无公开余额接口，展示本机 DSH 实时用量）' : 'Connected (local DSH telemetry)'}`)
                                      : quotaCaption('WarningTriangle', `[${testSnap.status}] ${zhFlag ? (testSnap.statusMessage || '') : (testSnap.statusMessageEn || testSnap.statusMessage || '')}`),
                                ),
                                testSnap.issueReport ? h(IssueReportRow, { report: testSnap.issueReport, store, t }) : null,
                              )
                            : null,

                          isExpanded
                            ? h('div', { className: 'dqs-prov-drawer' },
                                managedByDshOrLocal
                                  ? h('div', { className: 'dqs-hint' },
                                      zhFlag
                                        ? `当前已自动复用 ${a.detectedSource}，无需重复填写密钥；仅在需改用自定义代理端点或额外模型正则时才填写下方覆盖项。`
                                        : `Automatically reusing ${a.detectedSource} — no duplicate key needed. Use fields below only for custom endpoint or regex overrides.`,
                                    )
                                  : (a.credentialRef && a.credentialRef.startsWith('QUOTA_')
                                      ? h('div', { className: 'dqs-field' },
                                          h('label', { className: 'dqs-field-label' },
                                            `${t('prov.apiKeyLabel')} (${a.credentialRef})`,
                                            a.storedCredential?.configured
                                              ? h('span', { className: 'dqs-tier-low' }, ` · ${t('prov.keySaved')} (${a.storedCredential.preview})`)
                                              : null,
                                          ),
                                          h('div', { className: 'dqs-inline' },
                                            h('input', {
                                              type: 'password',
                                              className: 'dqs-input',
                                              value: keyDrafts[a.id] || '',
                                              placeholder: t('prov.apiKeyPlaceholder'),
                                              onChange: (e) => setKeyDrafts((p) => ({ ...p, [a.id]: e.currentTarget.value })),
                                            }),
                                            h('button', {
                                              type: 'button',
                                              className: 'dqs-mini-btn',
                                              disabled: busy || !(keyDrafts[a.id] || '').trim(),
                                              onClick: () => { void saveProviderKey(a, false); },
                                            }, t('prov.saveKey')),
                                            a.storedCredential?.configured
                                              ? h('button', {
                                                  type: 'button',
                                                  className: 'dqs-mini-btn',
                                                  disabled: busy,
                                                  onClick: () => { void saveProviderKey(a, true); },
                                                }, t('prov.clearKey'))
                                              : null,
                                          ),
                                        )
                                      : (a.credentialRef
                                          ? h('div', { className: 'dqs-hint' },
                                              zhFlag
                                                ? `凭据 ${a.credentialRef} 由 DSH「设置 → 模型」统一管理，插件只读复用。`
                                                : `Credential ${a.credentialRef} is managed in DSH Settings → Models (read-only here).`,
                                            )
                                          : null)),
                                h('div', { className: 'dqs-field' },
                                  h('label', { className: 'dqs-field-label' }, t('prov.aliasLabel')),
                                  h('input', {
                                    type: 'text',
                                    className: 'dqs-input',
                                    'data-dqs-alias': a.id,
                                    value: aliasDrafts[a.id] ?? (a.override?.extra?.displayName ?? a.name),
                                    placeholder: a.name,
                                    onChange: (e) => setAliasDrafts((p) => ({ ...p, [a.id]: e.currentTarget.value })),
                                  }),
                                  h('div', { className: 'dqs-hint' },
                                    `${t('prov.aliasHint', { name: a.name })}${a.id === 'newapi' ? ` ${t('prov.aliasHintNewapi')}` : ''}`,
                                  ),
                                ),
                                h('div', { className: 'dqs-field' },
                                  h('label', { className: 'dqs-field-label' }, t('prov.baseUrlLabel')),
                                  h('input', {
                                    type: 'text',
                                    className: 'dqs-input',
                                    value: urlDrafts[a.id] ?? a.override?.baseUrl ?? '',
                                    placeholder: 'https://...',
                                    onChange: (e) => setUrlDrafts((p) => ({ ...p, [a.id]: e.currentTarget.value })),
                                  }),
                                ),
                                h('div', { className: 'dqs-field' },
                                  h('label', { className: 'dqs-field-label' }, t('prov.patternsLabel')),
                                  h('input', {
                                    type: 'text',
                                    className: 'dqs-input',
                                    value: patternDrafts[a.id] ?? (a.override?.modelPatterns || []).join(', '),
                                    placeholder: t('prov.patternsPlaceholder'),
                                    onChange: (e) => setPatternDrafts((p) => ({ ...p, [a.id]: e.currentTarget.value })),
                                  }),
                                ),
                                h('div', { className: 'dqs-field' },
                                  h('label', { className: 'dqs-field-label' }, t('prov.extraLabel')),
                                  h('input', {
                                    type: 'text',
                                    className: 'dqs-input',
                                    value: extraDrafts[a.id] ?? (a.override?.extra ? JSON.stringify(a.override.extra) : ''),
                                    placeholder: a.extraHint || t('prov.extraPlaceholder'),
                                    onChange: (e) => {
                                      const value = e.currentTarget.value;
                                      setExtraDrafts((p) => ({ ...p, [a.id]: value }));
                                      if (extraErrors[a.id]) setExtraErrors((p) => ({ ...p, [a.id]: '' }));
                                    },
                                  }),
                                  h('div', {
                                    className: 'dqs-hint',
                                    style: extraErrors[a.id] ? { color: 'var(--dsw-alias-state-error-primary)' } : undefined,
                                  }, extraErrors[a.id] || `${t('prov.extraKeys')}：${jsonKeys.join(', ')}`),
                                ),
                                h('div', { className: 'dqs-drawer-actions' },
                                  h('button', {
                                    type: 'button',
                                    className: 'dqs-btn',
                                    disabled: busy,
                                    onClick: () => { void saveProviderOverride(a); },
                                  }, t('prov.saveOverride')),
                                ),
                              )
                            : null,
                        );
                      };

                      return h(Fragment, null,
                        h('div', { className: 'dqs-prov-sec-title' },
                          zhFlag
                            ? `当前已接入数据源（来自 DSH 配置与本机自动发现 · ${activeAdapters.length}）`
                            : `Active sources (synced from DSH & local CLI · ${activeAdapters.length})`,
                        ),
                        h('div', { className: 'dqs-prov-list' },
                          activeAdapters.map((a) => renderAdapterCard(a, true)),
                        ),
                        extensibleAdapters.length > 0
                          ? h('div', { className: 'dqs-ext-group' },
                              h('button', {
                                type: 'button',
                                className: 'dqs-ext-toggle',
                                'aria-expanded': showAllExtensible ? 'true' : 'false',
                                onClick: () => setShowAllExtensible((v) => !v),
                              },
                                quotaIcon(showAllExtensible ? 'ChevronDown' : 'ChevronRight'), ' ',
                                zhFlag
                                  ? `其他内置可扩展供应商（${extensibleAdapters.length} 个未在 DSH 配置，按需展开）`
                                  : `Other built-in extensible providers (${extensibleAdapters.length} unconfigured)`,
                              ),
                              showAllExtensible
                                ? h('div', { className: 'dqs-prov-list' },
                                    extensibleAdapters.map((a) => renderAdapterCard(a, false)),
                                  )
                                : null,
                            )
                          : null,
                      );
                    })(),
                  )
                : null,

              /* ==================== TAB 3: EXTENSIONS ==================== */
              tab === 'extensions'
                ? h('div', { className: 'dqs-tab-panel', role: 'tabpanel' },
                    h('div', { className: 'dqs-row dqs-row-block' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('ext.customTitle')),
                        h('span', { className: 'dqs-hint' }, t('ext.customHint')),
                      ),
                      (settings.customAdapters || []).length > 0
                        ? h('div', { className: 'dqs-custom-list' },
                            settings.customAdapters.map((c) =>
                              h('div', { key: c.id, className: 'dqs-custom-row' },
                                h('div', null,
                                  h('strong', null, c.name),
                                  h('span', { className: 'dqs-badge', style: { marginLeft: '6px' } }, c.protocol || 'auto'),
                                  h('span', { className: 'dqs-hint' }, ` (${c.id}) · ${c.url}`),
                                  c.matchPattern ? h('div', { className: 'dqs-hint' }, `regex: ${c.matchPattern}`) : null,
                                ),
                                h('button', {
                                  type: 'button',
                                  className: 'dqs-mini-btn',
                                  disabled: busy,
                                  onClick: () => { void removeCustomAdapter(c.id); },
                                }, t('ext.remove')),
                              ),
                            ),
                          )
                        : null,

                      // One-click relay protocol presets (NewAPI / Sub2API / CPA / Auto / Custom JSON)
                      h('div', { className: 'dqs-preset-row' },
                        h('span', { className: 'dqs-hint' }, zhFlag ? '快速填充模板:' : 'Relay presets:'),
                        [
                          {
                            label: 'NewAPI / OneAPI',
                            patch: { id: 'newapi', name: 'NewAPI', protocol: 'newapi', kind: 'balance', matchPattern: 'newapi|oneapi', url: 'https://your-newapi.example.com', authHeader: 'Authorization', authPrefix: 'Bearer ' },
                          },
                          {
                            label: 'Sub2API',
                            patch: { id: 'sub2api', name: 'Sub2API', protocol: 'sub2api', kind: 'plan', matchPattern: 'sub2api', url: 'https://your-sub2api.example.com', authHeader: 'Authorization', authPrefix: 'Bearer ' },
                          },
                          {
                            label: 'CPA (CLIProxyAPI)',
                            patch: { id: 'cpa', name: 'CLIProxyAPI (CPA)', protocol: 'cpa', kind: 'plan', matchPattern: 'cpa|cliproxy', url: 'http://127.0.0.1:8317', authHeader: 'Authorization', authPrefix: 'Bearer ' },
                          },
                          {
                            label: zhFlag ? '自动探测中转' : 'Auto relay',
                            patch: { id: 'relay', name: 'My Relay', protocol: 'auto', kind: 'balance', matchPattern: 'relay', url: 'https://api.example.com', authHeader: 'Authorization', authPrefix: 'Bearer ' },
                          },
                          {
                            label: zhFlag ? '自定义 JSON' : 'Custom JSON',
                            patch: { protocol: 'json', kind: 'plan' },
                          },
                        ].map((p) =>
                          h('button', {
                            key: p.label,
                            type: 'button',
                            className: 'dqs-mini-btn',
                            disabled: busy,
                            onClick: () => setCustomForm((prev) => ({ ...prev, ...p.patch })),
                          }, quotaCaption('Plus', p.label)),
                        ),
                      ),

                      h('div', { className: 'dqs-form-grid' },
                        h('div', { className: 'dqs-field' },
                          h('label', { className: 'dqs-field-label' }, zhFlag ? '网关协议类型' : 'Gateway protocol'),
                          h(MenuField, {
                            className: 'dqs-select',
                            'aria-label': zhFlag ? '网关协议类型' : 'Gateway protocol',
                            value: customForm.protocol,
                            onChange: (e) => setCustomForm((p) => ({ ...p, protocol: e.currentTarget.value })),
                          },
                            h('option', { value: 'auto' }, zhFlag ? '自动探测 (NewAPI / Sub2API / CPA)' : 'Auto (NewAPI / Sub2API / CPA)'),
                            h('option', { value: 'newapi' }, 'NewAPI / OneAPI'),
                            h('option', { value: 'sub2api' }, 'Sub2API (/v1/usage)'),
                            h('option', { value: 'cpa' }, 'CPA / CLIProxyAPI'),
                            h('option', { value: 'json' }, zhFlag ? '自定义 JSON 路径' : 'Custom JSON paths'),
                          ),
                        ),
                        h('div', { className: 'dqs-field' },
                          h('label', { className: 'dqs-field-label' }, zhFlag ? '适配器 ID' : 'Adapter ID'),
                          h('input', {
                            type: 'text',
                            className: 'dqs-input',
                            placeholder: 'newapi / cpa / openrouter',
                            value: customForm.id,
                            onChange: (e) => setCustomForm((p) => ({ ...p, id: e.currentTarget.value })),
                          }),
                        ),
                        h('div', { className: 'dqs-field' },
                          h('label', { className: 'dqs-field-label' }, zhFlag ? '显示名称' : 'Display name'),
                          h('input', {
                            type: 'text',
                            className: 'dqs-input',
                            placeholder: 'My NewAPI / CPA',
                            value: customForm.name,
                            onChange: (e) => setCustomForm((p) => ({ ...p, name: e.currentTarget.value })),
                          }),
                        ),
                        h('div', { className: 'dqs-field' },
                          h('label', { className: 'dqs-field-label' }, zhFlag ? '模型/供应商匹配正则' : 'Model/provider regex'),
                          h('input', {
                            type: 'text',
                            className: 'dqs-input',
                            placeholder: 'newapi|cpa|my-provider',
                            value: customForm.matchPattern,
                            onChange: (e) => setCustomForm((p) => ({ ...p, matchPattern: e.currentTarget.value })),
                          }),
                        ),
                        h('div', { className: 'dqs-field dqs-span-2' },
                          h('label', { className: 'dqs-field-label' },
                            customForm.protocol === 'json'
                              ? (zhFlag ? '查询接口地址 (HTTPS/HTTP)' : 'Endpoint URL')
                              : (zhFlag ? '中转站 Base URL（如 https://newapi.xxx.com 或 http://127.0.0.1:8317）' : 'Relay Base URL (e.g. https://newapi.example.com or http://127.0.0.1:8317)'),
                          ),
                          h('input', {
                            type: 'text',
                            className: 'dqs-input',
                            placeholder: customForm.protocol === 'cpa' ? 'http://127.0.0.1:8317' : 'https://api.example.com',
                            value: customForm.url,
                            onChange: (e) => setCustomForm((p) => ({ ...p, url: e.currentTarget.value })),
                          }),
                        ),
                        h('div', { className: 'dqs-field dqs-span-2' },
                          h('label', { className: 'dqs-field-label' },
                            customForm.protocol === 'cpa'
                              ? (zhFlag ? 'Management Key / API Key（存入 DSH 凭据库，本地无鉴权可留空）' : 'Management key / API key (stored in DSH credentials; optional if local no-auth)')
                              : (zhFlag ? 'API Key（sk-...，安全存入 DSH 凭据库）' : 'API key (sk-..., stored safely in DSH credentials)'),
                          ),
                          h('input', {
                            type: 'password',
                            className: 'dqs-input',
                            placeholder: t('prov.apiKeyPlaceholder'),
                            value: customForm.apiKey,
                            onChange: (e) => setCustomForm((p) => ({ ...p, apiKey: e.currentTarget.value })),
                          }),
                        ),
                        customForm.protocol === 'json'
                          ? h(Fragment, null,
                              h('div', { className: 'dqs-field' },
                                h('label', { className: 'dqs-field-label' }, zhFlag ? '数据类型 / 方法' : 'Kind / Method'),
                                h('div', { className: 'dqs-inline' },
                                  h(MenuField, {
                                    className: 'dqs-select',
                                    'aria-label': zhFlag ? '数据类型' : 'Kind',
                                    value: customForm.kind,
                                    onChange: (e) => setCustomForm((p) => ({ ...p, kind: e.currentTarget.value })),
                                  },
                                    h('option', { value: 'plan' }, zhFlag ? '套餐窗口' : 'Plan'),
                                    h('option', { value: 'balance' }, zhFlag ? '余额型' : 'Balance'),
                                  ),
                                  h(MenuField, {
                                    className: 'dqs-select dqs-select-sm',
                                    'aria-label': 'HTTP method',
                                    value: customForm.method,
                                    onChange: (e) => setCustomForm((p) => ({ ...p, method: e.currentTarget.value })),
                                  },
                                    h('option', { value: 'GET' }, 'GET'),
                                    h('option', { value: 'POST' }, 'POST'),
                                  ),
                                ),
                              ),
                              h('div', { className: 'dqs-field' },
                                h('label', { className: 'dqs-field-label' }, zhFlag ? '认证头 / 前缀' : 'Auth header / prefix'),
                                h('div', { className: 'dqs-inline' },
                                  h('input', {
                                    type: 'text',
                                    className: 'dqs-input',
                                    value: customForm.authHeader,
                                    onChange: (e) => setCustomForm((p) => ({ ...p, authHeader: e.currentTarget.value })),
                                  }),
                                  h('input', {
                                    type: 'text',
                                    className: 'dqs-input',
                                    value: customForm.authPrefix,
                                    onChange: (e) => setCustomForm((p) => ({ ...p, authPrefix: e.currentTarget.value })),
                                  }),
                                ),
                              ),
                              customForm.kind === 'plan'
                                ? h(Fragment, null,
                                    h('div', { className: 'dqs-field' },
                                      h('label', { className: 'dqs-field-label' }, zhFlag ? '5小时已用% 路径' : '5h used % path'),
                                      h('input', {
                                        type: 'text',
                                        className: 'dqs-input',
                                        placeholder: 'data.five_hour',
                                        value: customForm.fiveHourUsed,
                                        onChange: (e) => setCustomForm((p) => ({ ...p, fiveHourUsed: e.currentTarget.value })),
                                      }),
                                    ),
                                    h('div', { className: 'dqs-field' },
                                      h('label', { className: 'dqs-field-label' }, zhFlag ? '5小时余量% 路径（可选）' : '5h remaining % path'),
                                      h('input', {
                                        type: 'text',
                                        className: 'dqs-input',
                                        placeholder: 'data.five_hour_remaining',
                                        value: customForm.fiveHourRemain,
                                        onChange: (e) => setCustomForm((p) => ({ ...p, fiveHourRemain: e.currentTarget.value })),
                                      }),
                                    ),
                                    h('div', { className: 'dqs-field' },
                                      h('label', { className: 'dqs-field-label' }, zhFlag ? '本周已用% 路径' : 'Weekly used % path'),
                                      h('input', {
                                        type: 'text',
                                        className: 'dqs-input',
                                        placeholder: 'data.weekly',
                                        value: customForm.weeklyUsed,
                                        onChange: (e) => setCustomForm((p) => ({ ...p, weeklyUsed: e.currentTarget.value })),
                                      }),
                                    ),
                                    h('div', { className: 'dqs-field' },
                                      h('label', { className: 'dqs-field-label' }, zhFlag ? '套餐名称路径（可选）' : 'Plan name path'),
                                      h('input', {
                                        type: 'text',
                                        className: 'dqs-input',
                                        placeholder: 'data.plan_name',
                                        value: customForm.planName,
                                        onChange: (e) => setCustomForm((p) => ({ ...p, planName: e.currentTarget.value })),
                                      }),
                                    ),
                                  )
                                : h(Fragment, null,
                                    h('div', { className: 'dqs-field' },
                                      h('label', { className: 'dqs-field-label' }, zhFlag ? '余额 JSON 路径' : 'Balance JSON path'),
                                      h('input', {
                                        type: 'text',
                                        className: 'dqs-input',
                                        placeholder: 'data.total_credits',
                                        value: customForm.balance,
                                        onChange: (e) => setCustomForm((p) => ({ ...p, balance: e.currentTarget.value })),
                                      }),
                                    ),
                                    h('div', { className: 'dqs-field' },
                                      h('label', { className: 'dqs-field-label' }, zhFlag ? '币种路径（默认 USD）' : 'Currency path (default USD)'),
                                      h('input', {
                                        type: 'text',
                                        className: 'dqs-input',
                                        placeholder: 'data.currency',
                                        value: customForm.currency,
                                        onChange: (e) => setCustomForm((p) => ({ ...p, currency: e.currentTarget.value })),
                                      }),
                                    ),
                                  ),
                            )
                          : null,
                      ),
                      h('div', { className: 'dqs-drawer-actions' },
                        h('button', {
                          type: 'button',
                          className: 'dqs-btn',
                          disabled: busy,
                          onClick: () => { void addCustomAdapter(); },
                        }, t('ext.addCustom')),
                      ),
                    ),

                    h('div', { className: 'dqs-row dqs-row-block' },
                      h('div', { className: 'dqs-copy' },
                        h('span', { className: 'dqs-label' }, t('ext.dropinTitle')),
                        h('span', { className: 'dqs-hint' }, t('ext.dropinHint')),
                        state.dropinDir ? h('code', { className: 'dqs-code-line' }, state.dropinDir) : null,
                        state.dropinErrors.length > 0
                          ? h('div', { className: 'dqs-test-out', 'data-ok': 'false' },
                              state.dropinErrors.map((e) => `${e.file}: ${e.error}`).join(' ; '),
                            )
                          : null,
                      ),
                      h('div', { className: 'dqs-drawer-actions' },
                        h('button', {
                          type: 'button',
                          className: 'dqs-btn',
                          disabled: busy,
                          onClick: async () => {
                            setBusy(true);
                            try {
                              await store.reloadDropins();
                              setNotice({ kind: 'success', text: t('msg.reloaded') });
                            } catch (err) {
                              setNotice({ kind: 'error', text: err?.message || String(err) });
                            } finally {
                              setBusy(false);
                            }
                          },
                        }, t('ext.reloadDropin')),
                      ),
                    ),
                  )
                : null,

              h('div', { className: 'dqs-footer' },
                h('span', {
                  className: 'dqs-status',
                  'data-kind': notice?.kind || '',
                  role: notice?.kind === 'error' ? 'alert' : 'status',
                  'aria-live': notice?.kind === 'error' ? 'assertive' : 'polite',
                }, notice?.text || ''),
                h('button', {
                  type: 'button',
                  className: 'dqs-btn',
                  disabled: busy,
                  onClick: async () => {
                    setBusy(true);
                    setNotice(null);
                    setTplDraft(null);
                    try {
                      await store.resetSettings();
                      setNotice({ kind: 'success', text: t('msg.resetDone') });
                    } catch (err) {
                      setNotice({ kind: 'error', text: err?.message || String(err) });
                    } finally {
                      setBusy(false);
                    }
                  },
                }, t('btn.reset')),
              ),
            )
          : null,
      );
    }

    /* =========================================================================
     * Theme-Adaptive Styles (Pure DSH --dsw-* tokens + accessible focus rings)
     * ======================================================================= */
    const CSS = `
.dqs-tier-low{color:var(--dsw-alias-state-success-primary)}
.dqs-tier-mid{color:var(--dsw-alias-state-warn-primary)}
.dqs-tier-high{color:var(--dsw-alias-state-error-primary,var(--dsw-alias-label-error))}
.dqs-tier-neutral{color:var(--dsw-alias-label-secondary)}
.dqs-bg-low{background:var(--dsw-alias-state-success-primary)}
.dqs-bg-mid{background:var(--dsw-alias-state-warn-primary)}
.dqs-bg-high{background:var(--dsw-alias-state-error-primary,var(--dsw-alias-label-error))}
.dqs-bg-brand{background:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary))}
.dqs-bg-neutral{background:var(--dsw-alias-label-tertiary)}
.dqs-strong{font-weight:600}
.dqs-muted{color:var(--dsw-alias-label-tertiary)}
.dqs-trunc{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dqs-num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}

/* Shared focus ring across all plugin interactive controls */
.dqs-chip:focus-visible,.dqs-dock-btn:focus-visible,.dqs-card-header:focus-visible,
.dqs-tab:focus-visible,.dqs-seg-btn:focus-visible,.dqs-pop-refresh:focus-visible,
.dqs-pop-close:focus-visible,.dqs-mini-btn:focus-visible,.dqs-btn:focus-visible,
.dqs-var-chip:focus-visible,.dqs-an-view-btn:focus-visible,.dqs-model-pill:focus-visible,
.dqs-input:focus-visible,.dqs-select:focus-visible,.dqs-pop-select:focus-visible,
.dqs-toggle input:focus-visible+.dqs-switch,.dqs-gear-item input:focus-visible{
  outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;
}

/* Quota chip — borderless transparent resting chrome matching DSH ModelSelect */
.dqs-chip{
  display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;
  height:28px;max-width:380px;padding:0 8px;border:none;
  border-radius:var(--dsw-radius-sm,8px);overflow:hidden;
  background:transparent;
  color:var(--dsw-alias-label-secondary);font:inherit;font-size:12.5px;font-weight:500;
  line-height:20px;font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer;
  transition:background .15s;
}
.dqs-chip.dqs-chip-dock{height:22px;padding:0 6px;font-size:11.5px}
.dqs-chip:hover,.dqs-chip[aria-expanded="true"]{
  background:var(--dsw-alias-interactive-bg-hover);
}
.dqs-chip-sep{color:var(--dsw-alias-separator-primary);font-weight:400;margin:0 1px}
.dqs-chip-muted{color:var(--dsw-alias-label-tertiary);font-weight:500;overflow:hidden;text-overflow:ellipsis}
.dqs-chip-unsynced{
  flex:none;font-size:10px;line-height:1.2;padding:1px 5px;border-radius:999px;
  border:1px solid var(--dsw-alias-state-warn-primary);
  color:var(--dsw-alias-state-warn-primary);font-weight:600;
}
.dqs-chip-auto-tag,.dqs-auto-pill{
  flex:none;display:inline-flex;align-items:center;
  font-size:10.5px;line-height:1.2;padding:2px 6px;border-radius:999px;
  border:1px solid var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary));
  color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary));
  background:var(--dsw-alias-interactive-bg-hover);font-weight:600;white-space:nowrap;
}
.dqs-auto-banner{
  display:flex;align-items:center;gap:8px;flex-wrap:wrap;
  margin-bottom:10px;padding:7px 9px;border-radius:9px;
  border:1px solid var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary));
  background:var(--dsw-alias-interactive-bg-hover);font-size:11.5px;line-height:1.4;
}
.dqs-auto-banner-text{color:var(--dsw-alias-label-secondary)}
.dqs-peak-banner{
  display:flex;align-items:center;gap:8px;flex-wrap:wrap;
  margin-bottom:10px;padding:6px 9px;border-radius:9px;
  background:var(--dsw-alias-interactive-bg-hover);font-size:11.5px;line-height:1.4;
}
.dqs-peak-on{background:var(--dsw-alias-state-warn-tertiary,var(--dsw-alias-interactive-bg-hover))}
.dqs-peak-pill{
  flex:none;display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;
  border:1px solid currentColor;font-size:10.5px;line-height:1.2;font-weight:600;
  color:var(--dsw-alias-state-success-primary);
}
.dqs-peak-on .dqs-peak-pill{color:var(--dsw-alias-state-warn-primary)}
.dqs-pop-facts .dqs-pop-val{font-size:12px}
.dqs-auto-event{
  margin-bottom:8px;padding:5px 8px;border-radius:7px;font-size:11.5px;
  background:var(--dsw-alias-interactive-bg-hover);
}
.dqs-auto-sec{
  border-radius:10px;padding:10px 12px !important;margin:6px 0;
  border:1px solid var(--dsw-alias-border-l2) !important;
  background:var(--dsw-alias-bg-layer-3,transparent);
}
.dqs-auto-confirm{
  margin-top:10px;padding:10px 12px;border-radius:8px;
  border:1px solid var(--dsw-alias-state-warn-primary);
  background:var(--dsw-alias-interactive-bg-hover);
  display:flex;flex-direction:column;gap:6px;
}
.dqs-auto-confirm-title{font-size:12.5px;font-weight:700;color:var(--dsw-alias-state-warn-primary)}
.dqs-auto-history{
  margin-top:8px;padding-top:8px;border-top:1px dashed var(--dsw-alias-border-l2);
  display:flex;flex-direction:column;gap:4px;
}
.dqs-auto-hist-row{
  display:grid;grid-template-columns:14px max-content minmax(0,1fr);gap:8px;
  align-items:center;font-size:11px;font-variant-numeric:tabular-nums;
}
.dqs-auto-hist-msg{
  grid-column:1 / -1;color:var(--dsw-alias-label-secondary);
  font-size:11px;line-height:1.45;word-break:break-word;
}
.dqs-badge-unsynced{
  color:var(--dsw-alias-state-warn-primary);
  border-color:var(--dsw-alias-state-warn-primary);
  font-weight:600;
}
.dqs-reset-wrap{white-space:nowrap}
.dqs-reset-cd{color:var(--dsw-alias-label-secondary);font-weight:600}
.dqs-reset-at{color:var(--dsw-alias-label-tertiary);font-size:11px}
.dqs-pop-label-link{cursor:pointer}
.dqs-pop-label-link:hover{color:var(--dsw-alias-label-primary)}
.dqs-pop-linked{color:var(--dsw-alias-label-primary);font-weight:600}
.dqs-pop-linked-row{cursor:pointer}
.dqs-model-inline-wrap{display:inline-flex;align-items:baseline;max-width:100%;vertical-align:bottom}
.dqs-model-nowrap{display:inline-block;max-width:210px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom}
.dqs-cycle-box{
  margin-top:10px;padding:8px 10px;border-radius:9px;
  border:1px solid var(--dsw-alias-border-l2);
  background:var(--dsw-alias-bg-layer-3,transparent);
}
.dqs-cycle-tabs{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.dqs-dates{display:flex;flex:1 0 100%;align-items:center;flex-wrap:wrap;gap:6px 9px;font-size:12px;color:var(--dsw-alias-label-secondary);margin:6px 0}
.dqs-dates label{display:inline-flex;align-items:center;gap:5px}
.dqs-dates input{background:transparent;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;color:inherit;font:inherit;padding:3px 5px;max-width:135px}
.dqs-dates [role=alert]{color:var(--dsw-alias-state-error-primary)}
.dqs-cycle-tab{
  appearance:none;border:1px solid transparent;border-radius:6px;background:transparent;
  color:var(--dsw-alias-label-tertiary);font:inherit;font-size:11px;padding:2px 8px;cursor:pointer;
}
.dqs-cycle-tab[data-active="true"]{
  border-color:var(--dsw-alias-border-l2);
  background:var(--dsw-alias-interactive-bg-hover);
  color:var(--dsw-alias-label-primary);font-weight:600;
}
.dqs-cycle-loading{margin-left:auto;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.dqs-cycle-empty{margin-top:6px;font-size:11.5px;color:var(--dsw-alias-label-tertiary)}
.dqs-cycle-metrics{
  display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:8px;
}
.dqs-cycle-metric{display:flex;flex-direction:column;gap:1px;min-width:0}
.dqs-cycle-mlbl{font-size:10.5px;color:var(--dsw-alias-label-tertiary)}
.dqs-cycle-mval{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* 4-tier cache hit rate colors */
.dqs-cache-excellent{color:var(--dsw-alias-state-success-primary);font-weight:700}
.dqs-cache-good{color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary));font-weight:600}
.dqs-cache-fair{color:var(--dsw-alias-state-warn-primary);font-weight:600}
.dqs-cache-low{color:var(--dsw-alias-state-error-primary,var(--dsw-alias-label-error));font-weight:600}
.dqs-cache-neutral{color:var(--dsw-alias-label-tertiary)}
.dqs-cache-hero{font-size:14px;font-variant-numeric:tabular-nums}
.dqs-an-subhead-row{display:flex;align-items:flex-start;justify-content:space-between;gap:6px}
.dqs-tier-pill-inline{
  flex:none;padding:1px 7px;border-radius:999px;border:1px solid currentColor;
  font-size:10.5px;font-weight:600;white-space:nowrap;
}
.dqs-an-cutoff{font-size:11px;color:var(--dsw-alias-label-tertiary);margin-top:2px;font-variant-numeric:tabular-nums}
.dqs-empty-box{
  padding:26px 14px;text-align:center;border:1px dashed var(--dsw-alias-border-l2);
  border-radius:10px;margin-top:10px;display:flex;flex-direction:column;align-items:center;gap:10px;
  font-size:12.5px;
}
.dqs-empty-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:center}
.dqs-spin{
  width:10px;height:10px;border-radius:50%;
  border:1.5px solid var(--dsw-alias-border-l1);
  border-top-color:var(--dsw-alias-brand-primary);
  animation:dqs-rot .75s linear infinite;flex:none;
}
@keyframes dqs-rot{to{transform:rotate(360deg)}}

/* Portal Popover base */
.dqs-popover,.dqs-analytics-pop{
  position:fixed;z-index:1200;box-sizing:border-box;
  max-height:calc(100vh - 24px);overflow-y:auto;
  border-radius:var(--dsw-radius-lg,14px);
  border:1px solid var(--dsw-alias-border-l1);
  background:var(--dsw-specific-menu,var(--dsw-alias-bg-layer-2));
  backdrop-filter:var(--dsw-menu-backdrop-filter,none);
  box-shadow:var(--dsw-elevation-prominent,var(--dsw-shadow-lv3));
  color:var(--dsw-alias-label-primary);
  font-family:var(--dsw-font-family,inherit);font-size:12.5px;line-height:1.5;
  font-variant-numeric:tabular-nums;outline:none;
}
.dqs-popover{padding:14px 16px 12px}
.dqs-chip-alert{border-color:var(--dsw-alias-state-error-primary,var(--dsw-alias-label-error)) !important;box-shadow:0 0 0 1px var(--dsw-alias-state-error-primary,var(--dsw-alias-label-error))}
.dqs-alert-banner,.dqs-reset-banner{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-radius:8px;font-size:12px;margin-bottom:8px}
.dqs-alert-banner{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent);color:var(--dsw-alias-state-error-primary)}
.dqs-reset-banner{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent);color:var(--dsw-alias-state-success-primary)}
.dqs-budget-box{display:flex;flex-direction:column;gap:8px;margin-top:10px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2)}
.dqs-budget-row{display:flex;flex-direction:column;gap:4px}
.dqs-budget-head{display:flex;align-items:center;justify-content:space-between;font-size:11.5px;gap:6px}
.dqs-export-row{display:flex;align-items:center;gap:6px;margin-top:10px;flex-wrap:wrap}
.dqs-overview-wrap{padding:6px 0}
.dqs-overview-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px}
.dqs-overview-card{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:6px;background:var(--dsw-alias-bg-layer-3,transparent)}
.dqs-overview-alert{border-color:var(--dsw-alias-state-error-primary)}
.dqs-overview-head{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:12.5px}
.dqs-overview-win{display:flex;flex-direction:column;gap:3px}
.dqs-overview-wrow{display:flex;align-items:center;justify-content:space-between;font-size:11.5px}
.dqs-overview-reset{font-size:10.5px;color:var(--dsw-alias-label-tertiary)}
.dqs-turn-seat:empty{display:none}
.dqs-turn-chip{background:transparent;border:0;color:inherit;cursor:pointer;font:inherit;font-size:12px;white-space:nowrap;padding:3px 5px;border-radius:6px}
.dqs-turn-chip:hover,.dqs-turn-chip[aria-expanded=true]{background:var(--dsw-alias-bg-layer-2)}
.dqs-turn-details>div{display:flex;justify-content:space-between;gap:12px;margin:5px 0}
.dqs-turn-details>div>span:last-child{text-align:right;overflow-wrap:anywhere}
.dqs-turn-details small{color:var(--dsw-alias-label-secondary)}
.dqs-analytics-pop{padding:14px 16px 14px}
.dqs-pop-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}
.dqs-pop-title-wrap{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.dqs-pop-head-right{display:flex;align-items:center;gap:6px;flex:none}
.dqs-pop-title{font-size:13.5px;font-weight:700;color:var(--dsw-alias-label-primary);line-height:1.4}
.dqs-badge-tier{
  color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary));
  border-color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary));
  font-weight:600;
}
.dqs-pop-source{
  flex:none;font-size:11px;color:var(--dsw-alias-label-tertiary);
  padding:1px 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);
  background:var(--dsw-alias-bg-layer-3,transparent);
}
.dqs-pop-preview-tag{
  color:var(--dsw-alias-state-warn-primary);
  border-color:var(--dsw-alias-state-warn-primary);
}
.dqs-pop-close{
  appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-tertiary);
  width:22px;height:22px;border-radius:6px;font-size:16px;line-height:1;
  display:inline-flex;align-items:center;justify-content:center;cursor:pointer;
}
.dqs-pop-close:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dqs-pop-grid{
  display:grid;grid-template-columns:max-content minmax(0,1fr);column-gap:12px;row-gap:8px;
  align-items:start;
}
.dqs-pop-label{color:var(--dsw-alias-label-tertiary);font-size:12.5px;line-height:1.5;white-space:nowrap}
.dqs-pop-val{color:var(--dsw-alias-label-primary);min-width:0}
.dqs-pop-val-line{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px}
.dqs-pop-bar-row{display:flex;align-items:center;gap:8px;margin-top:4px}
.dqs-bar-track{flex:1;height:4px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);overflow:hidden}
.dqs-bar-fill{height:100%;border-radius:999px;transition:width .2s ease}
.dqs-pop-counts{font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.dqs-model-strong{font-weight:700;color:var(--dsw-alias-label-primary)}
.dqs-pop-notice{
  padding:8px 10px;border-radius:8px;
  background:var(--dsw-alias-interactive-bg-hover);
  color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5;
}
.dqs-pop-notice[data-status="auth_failed"]{color:var(--dsw-alias-state-error-primary,var(--dsw-alias-label-error))}
.dqs-pop-notice-sub{margin-top:4px;font-size:11.5px;color:var(--dsw-alias-label-tertiary)}
.dqs-issue{margin-top:8px;padding-top:8px;border-top:1px dashed var(--dsw-alias-border-l2)}
.dqs-issue-label{font-size:12px;font-weight:700;color:var(--dsw-alias-label-primary)}
.dqs-issue-path{
  margin-top:2px;font-size:11px;line-height:1.45;color:var(--dsw-alias-label-secondary);
  word-break:break-all;user-select:text;
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
}
.dqs-issue-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:6px}
.dqs-issue-btn{
  appearance:none;padding:2px 9px;border-radius:6px;cursor:pointer;
  border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-primary);font:inherit;font-size:11.5px;line-height:1.4;white-space:nowrap;
}
.dqs-issue-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dqs-issue-status{font-size:11.5px}
.dqs-rc-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:6px}
.dqs-rc-row{display:inline-flex;align-items:center;gap:4px}
.dqs-rc-btn{
  appearance:none;padding:2px 8px;border-radius:6px;cursor:pointer;
  border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;line-height:1.4;white-space:nowrap;
}
.dqs-rc-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dqs-rc-btn:disabled{opacity:.5;cursor:default}
.dqs-rc-btn-confirm{
  border-color:var(--dsw-alias-state-warn-primary);
  color:var(--dsw-alias-state-warn-primary);font-weight:600;
}
.dqs-rc-feedback{flex-basis:100%;font-size:11px;line-height:1.4}
.dqs-pop-controls{
  display:flex;align-items:center;gap:6px;flex-wrap:wrap;
  margin-top:11px;padding-top:9px;border-top:1px solid var(--dsw-alias-border-l2);
}
.dqs-seg{
  display:inline-flex;border:1px solid var(--dsw-alias-border-l2);
  border-radius:7px;overflow:hidden;background:var(--dsw-alias-bg-layer-1,transparent);
}
.dqs-seg-btn{
  appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-tertiary);
  font:inherit;font-size:11.5px;padding:3px 8px;cursor:pointer;line-height:1.3;white-space:nowrap;
}
.dqs-seg-btn[data-active="true"]{
  background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-weight:600;
}
.dqs-pop-select{
  flex:1;min-width:110px;max-width:195px;height:24px;padding:0 6px;
  border:1px solid var(--dsw-alias-border-l2);border-radius:7px;
  background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);
  font:inherit;font-size:11.5px;cursor:pointer;
}
.dqs-pop-select option,.dqs-select option{
  background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);
}
.dqs-pop-refresh{
  appearance:none;height:24px;padding:0 9px;border:1px solid var(--dsw-alias-border-l2);
  border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);
  font:inherit;font-size:11.5px;cursor:pointer;white-space:nowrap;
}
.dqs-pop-refresh:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dqs-pop-refresh:disabled{opacity:.5;cursor:default}
.dqs-pop-footer{
  margin-top:9px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-tertiary);font-size:11.5px;line-height:1.5;
}
.dqs-quota-bottom{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:11px;padding-top:9px;border-top:1px solid var(--dsw-alias-border-l2)}
.dqs-quota-bottom .dqs-pop-controls,.dqs-quota-bottom .dqs-pop-footer{display:contents}
.dqs-pop-updated{order:1;margin-left:auto;font-size:11.5px;white-space:nowrap;color:var(--dsw-alias-label-tertiary)}
.dqs-help-text{order:2;white-space:pre-line;overflow-wrap:anywhere;flex-basis:100%;font-size:12px}
.dqs-info{cursor:help}
.dqs-info[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dqs-info-panel{
  margin:0 0 10px;padding:8px 10px;border-radius:8px;
  background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);
  font-size:12px;line-height:1.55;overflow-wrap:anywhere;white-space:pre-wrap;
  max-height:170px;overflow-y:auto;overscroll-behavior:contain;
}
@media (pointer:coarse){
  .dqs-popover{overscroll-behavior:contain;-webkit-overflow-scrolling:touch}
  .dqs-pop-close{width:32px;height:32px}
  .dqs-seg-btn{min-height:32px}
  .dqs-pop-refresh{min-height:36px}
}
.dqs-pop-controls .dqs-pop-select{max-width:none;flex:1 1 130px;min-width:0}
.dqs-pop-controls .dqs-field-button.dqs-pop-select{max-width:none}
.dqs-pop-note{opacity:.92}

/* Uncluttered, clickable Dock Statusbar */
.dqs-dock-preview{margin:5px 0;padding:8px 10px;border-radius:8px;overflow-wrap:anywhere;background:var(--dsw-alias-interactive-bg-hover)}
.dqs-dock-wrap{
  display:inline-flex;align-items:center;flex-wrap:wrap;justify-content:center;
  gap:2px 3px;min-width:0;max-width:100%;
  font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1.5px);
  line-height:calc(19px + var(--dsh-content-font-delta-secondary,0px));
  font-variant-numeric:tabular-nums;
}
.dqs-dock-btn{
  appearance:none;border:0;background:transparent;border-radius:var(--dsw-radius-sm,6px);
  padding:1px 5px;display:inline-flex;align-items:center;gap:3px;min-width:0;
  color:var(--dsw-alias-label-tertiary);font:inherit;line-height:inherit;
  white-space:nowrap;cursor:pointer;transition:background .12s,color .12s;
}
.dqs-dock-btn:hover,.dqs-dock-btn[aria-expanded="true"]{
  background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);
}
.dqs-dock-tpl{max-width:100%;overflow:hidden}
.dqs-dock-text{
  display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
}
.dqs-icon{display:inline-block;vertical-align:-.16em;flex:none;pointer-events:none}
.dqs-dock-icon{font-size:11px;opacity:.85}
.dqs-dock-dot{opacity:.55;margin:0 1px}
.dqs-live{animation:dqs-live-pulse 1.2s ease-in-out infinite}
@keyframes dqs-live-pulse{0%,100%{opacity:1}50%{opacity:.6}}
@media (prefers-reduced-motion: reduce){.dqs-live{animation:none}}
/* Only collapse the dock for the composer whose voice controls are expanded. */
[data-composer-card]:has([data-voice-activity]:not([data-voice-activity="idle"])) ~ [data-composer-dock] .dqs-dock-wrap{display:none}
.dqs-dock-wrap .dqs-dock-btn{gap:4px;padding-inline:4px}
.dqs-dock-wrap .dqs-chip-dock{padding-inline:4px;font-size:inherit}
.dqs-dock-wrap{column-gap:4px;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px))}
.dqs-dock-gear{padding:1px 4px;font-size:12px}

/* Interactive Analytics Dashboard Popover */
.dqs-an-header{position:relative;padding-right:32px}
.dqs-an-header .dqs-pop-close{position:absolute;top:0;right:0}
.dqs-an-header .dqs-an-views,.dqs-an-header .dqs-seg{flex-wrap:wrap}
.dqs-an-header{
  display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;
  gap:8px;padding-bottom:10px;border-bottom:1px solid var(--dsw-alias-border-l2);
}
.dqs-an-views{display:flex;align-items:center;gap:4px}
.dqs-an-view-btn{
  appearance:none;border:1px solid transparent;border-radius:8px;background:transparent;
  color:var(--dsw-alias-label-tertiary);font:inherit;font-size:13px;font-weight:600;
  padding:4px 10px;cursor:pointer;white-space:nowrap;
}
.dqs-an-view-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dqs-an-view-btn[data-active="true"]{
  background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-primary);
}
.dqs-an-filters{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dqs-an-filters .dqs-seg{flex-wrap:wrap}
.dqs-an-flabel{font-size:11.5px;color:var(--dsw-alias-label-tertiary)}
.dqs-an-modelbar{
  display:flex;align-items:center;gap:8px;flex-wrap:wrap;
  padding:8px 0;border-bottom:1px solid var(--dsw-alias-border-l2);
}
.dqs-an-pills{display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:1;min-width:0}
.dqs-model-pill{
  appearance:none;display:inline-flex;align-items:center;gap:5px;
  border:1px solid var(--dsw-alias-border-l2);border-radius:999px;
  background:var(--dsw-alias-bg-layer-3,transparent);color:var(--dsw-alias-label-primary);
  font:inherit;font-size:11.5px;padding:2px 9px;cursor:pointer;
}
.dqs-model-pill[data-active="false"]{opacity:.42}
.dqs-dot{display:inline-block;width:7px;height:7px;border-radius:50%;flex:none}
.dqs-an-selected{font-size:11.5px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.dqs-an-split{
  display:grid;grid-template-columns:230px minmax(0,1fr);gap:12px;margin-top:12px;
}
@media (max-width:680px){.dqs-an-split{grid-template-columns:1fr}}
.dqs-an-left,.dqs-an-right{
  border:1px solid var(--dsw-alias-border-l2);border-radius:12px;
  background:var(--dsw-alias-bg-layer-3,transparent);padding:12px;min-width:0;
}
.dqs-an-left{display:flex;flex-direction:column}
.dqs-an-subhead{font-size:12px;color:var(--dsw-alias-label-secondary);font-weight:600}
.dqs-an-subline{font-size:11.5px;margin-top:4px}
.dqs-an-hero{font-size:30px;font-weight:700;line-height:1.15;margin-top:6px;letter-spacing:-0.02em}
.dqs-an-hero-unit{font-size:15px;font-weight:600}
.dqs-tier-pill{
  display:inline-flex;align-self:flex-start;margin-top:6px;padding:2px 9px;
  border-radius:999px;border:1px solid currentColor;font-size:11px;font-weight:600;
}
.dqs-an-sec-lbl{font-size:11.5px;color:var(--dsw-alias-label-tertiary);margin-top:12px;margin-bottom:5px}
.dqs-stack-bar{display:flex;gap:1px;height:6px;border-radius:999px;overflow:hidden;background:var(--dsw-alias-interactive-bg-hover)}
.dqs-stack-seg{height:100%}
.dqs-an-table{display:flex;flex-direction:column;gap:5px;margin-top:8px;font-size:11.5px}
.dqs-an-tr{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:8px;align-items:center}
.dqs-an-tr4{display:grid;grid-template-columns:minmax(0,1fr) auto auto auto;gap:10px;align-items:center}
.dqs-an-th{color:var(--dsw-alias-label-tertiary);font-size:11px;padding-bottom:2px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.dqs-an-mname{display:inline-flex;align-items:center;gap:5px;min-width:0}
.dqs-kpi-strip{
  margin-top:auto;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l2);
  display:grid;grid-template-columns:repeat(3,1fr);gap:6px;
}
.dqs-kpi{display:flex;flex-direction:column;gap:2px}
.dqs-kpi-lbl{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.dqs-kpi-val{font-size:14px;font-weight:700}
.dqs-an-right-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px}
.dqs-an-rtitle{font-size:13px;font-weight:700;color:var(--dsw-alias-label-primary)}
.dqs-an-rctrls{display:flex;align-items:center;gap:6px}
.dqs-month-nav{display:inline-flex;align-items:center;gap:5px}
.dqs-month-lbl{font-size:12px;font-weight:600;min-width:74px;text-align:center}

/* Calendar Heatmap */
.dqs-cal-weekdays{
  display:grid;grid-template-columns:repeat(7,1fr);gap:5px;margin-bottom:5px;
  text-align:center;font-size:11px;color:var(--dsw-alias-label-tertiary);
}
.dqs-cal-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:5px}
.dqs-cal-pad{min-height:54px}
.dqs-cal-cell{
  box-sizing:border-box;min-height:54px;padding:4px 5px;border-radius:8px;
  border:1px solid var(--dsw-alias-border-l2);
  background:var(--dsw-alias-bg-layer-1,transparent);
  display:flex;flex-direction:column;justify-content:space-between;
}
.dqs-cal-empty{opacity:.55}
.dqs-cal-low{border-color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-state-success-tertiary,var(--dsw-alias-interactive-bg-hover))}
.dqs-cal-mid{border-color:var(--dsw-alias-state-warn-primary);background:var(--dsw-alias-state-warn-tertiary,var(--dsw-alias-interactive-bg-hover))}
.dqs-cal-high{border-color:var(--dsw-alias-state-error-primary,var(--dsw-alias-label-error));background:var(--dsw-alias-interactive-bg-hover-danger,var(--dsw-alias-interactive-bg-hover))}
.dqs-cal-today{box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary)}
.dqs-cal-top{display:flex;align-items:center;justify-content:space-between;gap:2px}
.dqs-cal-day{font-size:10.5px;color:var(--dsw-alias-label-tertiary);line-height:1}
.dqs-cal-dots{display:inline-flex;gap:2px}
.dqs-cal-dots .dqs-dot{width:5px;height:5px}
.dqs-cal-speed{font-size:13px;font-weight:700;text-align:right;color:var(--dsw-alias-label-primary);line-height:1.15}
.dqs-cal-tok{font-size:10px;text-align:right;color:var(--dsw-alias-label-tertiary);line-height:1.1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* Trend & Daily Bar Charts */
/* The days share the available width: they shrink instead of scrolling or spilling over. */
.dqs-daily-bars{
  display:flex;align-items:flex-end;gap:5px;height:175px;padding-top:16px;
}
.dqs-daily-bars{height:125px;margin-top:12px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l2)}
.dqs-trend-col{
  flex:1 1 0;min-width:0;height:100%;display:flex;flex-direction:column;
  align-items:center;justify-content:flex-end;gap:3px;
}
.dqs-trend-val{font-size:9.5px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.dqs-trend-bar-bg{
  width:100%;max-width:24px;flex:1;display:flex;align-items:flex-end;
  border-radius:4px;background:var(--dsw-alias-interactive-bg-hover);overflow:hidden;
}
.dqs-trend-bar{width:100%;border-radius:4px 4px 0 0;transition:height .2s ease}
.dqs-trend-lbl{font-size:9.5px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.dqs-trend-stack{width:100%;display:flex;flex-direction:column;justify-content:flex-end;overflow:hidden;border-radius:4px 4px 0 0;transition:height .2s ease}
.dqs-trend-seg{width:100%;flex:0 0 auto;min-height:0}
/* A hairline in the track's own color separates neighbouring models. */
.dqs-trend-seg + .dqs-trend-seg{box-shadow:inset 0 1px 0 var(--dsw-alias-interactive-bg-hover)}
.dqs-trend-legend{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:6px;font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.dqs-trend-legend-item{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dqs-tok-grid{margin-top:12px}
.dqs-tool-badges{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
.dqs-tool-list{display:flex;flex-direction:column;gap:8px}
.dqs-tool-row{display:flex;flex-direction:column;gap:4px}
.dqs-tool-row-top{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px}
/* A long tool name (MCP tools especially) is cut with an ellipsis; the full name is its title. */
.dqs-tool-name{
  flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;color:var(--dsw-alias-label-primary);
}
.dqs-tool-meta{white-space:nowrap;font-size:11.5px}
.dqs-empty,.dqs-empty-sm{padding:28px 12px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:12px}
.dqs-empty-sm{padding:12px 4px}

/* Quick Gear Popover */
@media (pointer:coarse){
  .dqs-gear-list .dqs-gear-item,.dqs-check-grid .dqs-gear-item{min-height:34px;touch-action:manipulation}
  .dqs-gear-pop .dqs-gear-list{gap:2px}
}
.dqs-gear-list{display:flex;flex-direction:column;gap:7px;margin-bottom:10px}
.dqs-gear-item{display:flex;align-items:center;gap:7px;font-size:12.5px;color:var(--dsw-alias-label-primary);cursor:pointer}
.dqs-gear-sep{height:1px;background:var(--dsw-alias-border-l2);margin:3px 0}
.dqs-gear-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dqs-check-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:6px 12px;margin-top:6px}

/* Settings Card */
.dqs-card{
  box-sizing:border-box;width:100%;list-style:none;
  border:1px solid var(--dsw-alias-border-l2);border-radius:12px;
  background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);
  transition:border-color .16s,background .16s;
}
.dqs-card:hover,.dqs-card[data-open="true"]{border-color:var(--dsw-alias-label-dimmed)}
.dqs-card[data-open="true"]{background:var(--dsw-alias-bg-layer-2)}
.dqs-card-header{
  appearance:none;box-sizing:border-box;width:100%;border:0;border-radius:12px;
  background:transparent;color:inherit;display:flex;align-items:center;gap:12px;
  padding:14px 16px;text-align:left;font:inherit;cursor:pointer;
}
.dqs-card-heading{display:flex;min-width:0;flex:1;flex-direction:column;gap:4px}
.dqs-card-title{font-size:15px;line-height:1.4;font-weight:600}
.dqs-card-desc{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:1.5}
.dqs-chevron{width:16px;height:16px;color:var(--dsw-alias-label-tertiary);flex:none;transition:transform .16s}
.dqs-card[data-open="true"] .dqs-chevron{transform:rotate(180deg)}
.dqs-card-body{border-top:1px solid var(--dsw-alias-border-l2);margin:0 16px;padding:10px 0 10px}
.dqs-tabs{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;border-bottom:1px solid var(--dsw-alias-border-l2);padding-bottom:8px}
.dqs-tab{
  appearance:none;border:1px solid transparent;border-radius:8px;background:transparent;
  color:var(--dsw-alias-label-tertiary);font:inherit;font-size:13px;font-weight:500;
  padding:5px 12px;cursor:pointer;
}
.dqs-tab:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.dqs-tab[data-active="true"]{
  color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover);
  border-color:var(--dsw-alias-border-l2);font-weight:600;
}
.dqs-row{display:flex;align-items:center;gap:14px;padding:10px 0}
.dqs-row+.dqs-row{border-top:1px solid var(--dsw-alias-border-l2)}
.dqs-row-block{display:block}
.dqs-copy{display:flex;min-width:0;flex:1;flex-direction:column;gap:3px}
.dqs-label{font-size:13px;line-height:1.5;font-weight:500}
.dqs-hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.45}
.dqs-toggle{position:relative;display:inline-flex;flex:none;cursor:pointer}
.dqs-toggle input{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}
.dqs-switch{
  box-sizing:border-box;width:34px;height:20px;border-radius:999px;
  background:var(--dsw-alias-border-l1);padding:2px;transition:background .16s;
}
.dqs-switch::after{
  content:'';display:block;width:16px;height:16px;border-radius:50%;
  background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-shadow-lv1);transition:transform .16s;
}
.dqs-toggle input:checked+.dqs-switch{background:var(--dsw-alias-brand-primary)}
.dqs-toggle input:checked+.dqs-switch::after{transform:translateX(14px)}
.dqs-input,.dqs-select{
  box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;
  background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);
  font:inherit;font-size:12.5px;line-height:1.5;padding:6px 9px;
}
.dqs-input{width:100%}
.dqs-select{min-width:130px;cursor:pointer}
.dqs-select-sm{min-width:74px}
.dqs-field-wrap{min-width:0;max-width:100%}
.dqs-field-button{display:flex;align-items:center;justify-content:space-between;gap:6px;max-width:100%}
.dqs-field-button.dqs-pop-select{max-width:195px}
.dqs-field-button>span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.dqs-field-button::after{content:'';flex:none;width:5px;height:5px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:translateY(-1px) rotate(45deg)}
.dqs-field-button:disabled{cursor:default;opacity:.55}
/* DSH's Menu portal carries z-index:1100; keep the list above our 1200 popover
   regardless of which stylesheet the host injects last. */
.dqs-field-list{max-width:calc(100vw - 24px);z-index:1301 !important}
.dqs-preset-row{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-top:8px}
.dqs-var-chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}
.dqs-var-chip{
  appearance:none;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;
  background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;
  padding:4px 9px;cursor:pointer;line-height:1;
}
.dqs-var-chip:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary)}
.dqs-mini-btn,.dqs-btn{
  appearance:none;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;
  background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;cursor:pointer;
}
.dqs-mini-btn{font-size:11.5px;padding:3px 9px;line-height:1.4;white-space:nowrap}
.dqs-btn{font-size:12.5px;padding:5px 13px;line-height:1.45}
.dqs-mini-btn:hover:not(:disabled),.dqs-btn:hover:not(:disabled){
  background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);
}
.dqs-mini-btn:disabled,.dqs-btn:disabled{opacity:.45;cursor:default}

/* Y-axis Speed Bar Chart & Floating Hover Detail Card (Screenshot 1) */
.dqs-span-lbl{font-size:11px;white-space:nowrap}
.dqs-barchart-wrap{
  position:relative;height:286px;margin-top:8px;padding:12px 6px 12px 36px;box-sizing:border-box;
  display:flex;flex-direction:column;
}
/* The plot box: gridlines and bars share it, so the 0 line is the bars' baseline. */
.dqs-barchart-plot{position:relative;flex:1 1 auto;min-height:0;display:flex}
.dqs-barchart-grid{
  position:absolute;left:-30px;right:6px;top:0;bottom:21px;
  display:flex;flex-direction:column;justify-content:space-between;pointer-events:none;
}
.dqs-barchart-gridrow{display:flex;align-items:center;gap:8px;height:0}
.dqs-barchart-ytick{width:28px;text-align:right;font-size:10.5px;color:var(--dsw-alias-label-tertiary)}
.dqs-barchart-gline{flex:1;border-top:1px dashed var(--dsw-alias-border-l2)}
/* Bars share the available width and never overflow the card: they shrink and the gap narrows. */
.dqs-barchart-bars{
  position:relative;z-index:1;flex:1 1 auto;min-width:0;height:100%;display:flex;align-items:stretch;
  gap:clamp(2px,1.5%,8px);
}
.dqs-barchart-col{
  flex:1 1 0;min-width:0;display:flex;flex-direction:column;align-items:center;cursor:pointer;
}
.dqs-barchart-bararea{
  flex:1;width:100%;display:flex;align-items:flex-end;justify-content:center;
}
.dqs-barchart-barbox{
  position:relative;width:min(16px,100%);display:flex;flex-direction:column;align-items:center;justify-content:flex-end;
  transition:transform .12s ease;
}
.dqs-barchart-col.dqs-barchart-hot .dqs-barchart-barbox{transform:scaleX(1.16)}
.dqs-barchart-val{
  position:absolute;bottom:100%;margin-bottom:4px;font-size:10.5px;font-weight:600;
  color:var(--dsw-alias-label-secondary);white-space:nowrap;
}
.dqs-barchart-bar{width:100%;height:100%;min-height:4px;border-radius:5px 5px 2px 2px}
.dqs-barchart-xlbl{
  margin-top:6px;font-size:10px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;
}
.dqs-bar-tip{
  position:fixed;z-index:1300;box-sizing:border-box;padding:10px 13px;pointer-events:none;
  border-radius:var(--dsw-radius-md,10px);border:1px solid var(--dsw-alias-border-l1);
  background:var(--dsw-specific-menu,var(--dsw-alias-bg-layer-2));
  box-shadow:var(--dsw-elevation-prominent,var(--dsw-shadow-lv3));
  color:var(--dsw-alias-label-primary);font-size:12px;line-height:1.5;
  display:flex;flex-direction:column;gap:5px;font-variant-numeric:tabular-nums;
}
.dqs-bar-tip-row{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.dqs-bar-tip-stack{display:flex;flex-direction:column;align-items:flex-end}
.dqs-bar-tip-sub{font-size:11px}

/* Per-turn answer footer rate line (conversation.chat.turnTail) */
.dqs-turn-rate{
  display:flex;align-items:baseline;gap:5px;flex-wrap:wrap;
  margin:4px 0 2px;font-size:12px;line-height:1.55;
  color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;
}
.dqs-turn-bolt{font-size:12px;flex:none}

/* Providers section grouping */
.dqs-prov-sec-title{
  margin-top:12px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);
}
.dqs-ext-group{margin-top:12px}
.dqs-ext-toggle{
  appearance:none;width:100%;text-align:left;padding:8px 10px;border-radius:8px;
  border:1px dashed var(--dsw-alias-border-l2);background:transparent;
  color:var(--dsw-alias-label-secondary);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;
}
.dqs-ext-toggle:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}

/* Providers list */
.dqs-dsh-sync-banner{
  margin-top:8px;padding:10px 12px;border-radius:10px;
  border:1px solid var(--dsw-alias-border-l2);
  background:var(--dsw-alias-interactive-bg-hover);
  display:flex;flex-direction:column;gap:5px;
}
.dqs-dsh-sync-title{font-size:12.5px;font-weight:600;color:var(--dsw-alias-state-success-primary)}
.dqs-dsh-sync-chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:2px}
.dqs-prov-list{display:flex;flex-direction:column;gap:8px;margin-top:8px}
.dqs-prov-item{
  border:1px solid var(--dsw-alias-border-l2);border-radius:10px;
  background:var(--dsw-alias-bg-layer-3);padding:10px 12px;
}
.dqs-prov-item[data-enabled="false"]{opacity:.62}
.dqs-prov-head{display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:10px}
.dqs-prov-meta{display:flex;flex-direction:column;gap:3px;min-width:180px;flex:1}
.dqs-prov-title-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dqs-prov-name{font-size:13.5px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dqs-prov-src{font-size:11.5px;color:var(--dsw-alias-label-tertiary)}
.dqs-prov-src code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px}
.dqs-prov-actions{display:flex;align-items:center;gap:6px;flex:none}
.dqs-badge{
  font-size:10.5px;line-height:1.2;padding:2px 6px;border-radius:999px;
  border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary);
}
.dqs-badge-verified,.dqs-badge-official,.dqs-badge-ready{
  color:var(--dsw-alias-state-success-primary);
  border-color:var(--dsw-alias-state-success-primary);
}
.dqs-prov-drawer{
  margin-top:10px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l2);
  display:flex;flex-direction:column;gap:8px;
}
.dqs-field{display:flex;flex-direction:column;gap:4px}
.dqs-field-label{font-size:12px;color:var(--dsw-alias-label-secondary);font-weight:500}
.dqs-inline{display:flex;align-items:center;gap:6px}
.dqs-drawer-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:6px}
.dqs-test-out{
  margin-top:8px;padding:6px 9px;border-radius:7px;font-size:12px;
  background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);
}
.dqs-test-out[data-ok="true"]{color:var(--dsw-alias-state-success-primary)}
.dqs-test-out[data-ok="false"]{color:var(--dsw-alias-state-warn-primary)}
.dqs-custom-list{display:flex;flex-direction:column;gap:6px;margin:8px 0}
.dqs-custom-row{
  display:flex;align-items:center;justify-content:space-between;gap:10px;
  padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;font-size:12.5px;
}
.dqs-form-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px;margin-top:10px}
.dqs-span-2{grid-column:1 / -1}
.dqs-code-line{
  display:inline-block;margin-top:6px;padding:4px 8px;border-radius:6px;
  background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;word-break:break-all;
}
.dqs-footer{
  margin-top:10px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l2);
  display:flex;align-items:center;justify-content:space-between;gap:10px;
}
.dqs-status{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dqs-status[data-kind="success"]{color:var(--dsw-alias-state-success-primary)}
.dqs-status[data-kind="error"]{color:var(--dsw-alias-state-error-primary,var(--dsw-alias-label-error))}
`;

    function installStyles() {
      document.querySelector(`style[data-plugin-css="${STYLE_ID}"]`)?.remove();
      const tag = document.createElement('style');
      tag.dataset.plugin = PLUGIN_ID;
      tag.dataset.pluginCss = STYLE_ID;
      tag.textContent = CSS;
      document.head.append(tag);
      return () => tag.remove();
    }

    /* =========================================================================
     * Cordis Client Plugin Activation
     * ======================================================================= */
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(installStyles, 'dsh-quota-statusbar: styles');
        ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh, en }), 'dsh-quota-statusbar: locale');

        const store = new ClientQuotaStore();
        ctx.effect(() => store.start(), 'dsh-quota-statusbar: store-poll');

        const getModelDirectories = () => {
          try { return ctx.get?.('modelDirectories'); } catch { return undefined; }
        };

        // 1. Settings Card in Settings → Plugins
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: PLUGIN_ID,
          locale: LOCALE_NS,
          inject: () => ({ store }),
        }, BundleConfigCard));

        // 2. Quota Chip in Composer Right Toolbar (beside model selector)
        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'quota-chip',
          order: 0,
          locale: LOCALE_NS,
          inject: () => ({ store, modelDirectories: getModelDirectories(), placement: 'composer' }),
        }, QuotaChip));

        // 3. Uncluttered Interactive Statusbar (and optional dock Quota Chip)
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'quota-statusbar',
          order: 2,
          locale: LOCALE_NS,
          inject: () => ({ store, modelDirectories: getModelDirectories() }),
        }, DockStatusbar));

        // 3b. Per-Turn Answer Footer Rate & Cost Line below completed assistant turns
        ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
          name: 'conversation.chat.turnTail',
          id: 'quota-turn-rate',
          order: 10,
          locale: LOCALE_NS,
          inject: () => ({ store }),
        }, TurnRateFooter));
        ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
          name: 'conversation.chat.assistant-actions', id: 'quota-turn-rate-seat', order: 30,
        }, TurnRateSeat));

        // 4. Shadow DSH native activity/usage (priority 0) and optionally co-installed
        //    dsh-statusbar-config stats (priority -1) independently with priority -10.
        ctx.effect(() => {
          let shadowDisposers = [];
          let activeKey = '';
          const syncShadow = () => {
            const s = store.getSnapshot().settings;
            const wantNative = Boolean(s.enabled && s.statusbarEnabled && s.replaceNativeStats);
            const wantExt = Boolean(s.enabled && s.statusbarEnabled && s.hideExternalStatsConfig);
            const nextKey = `${wantNative}|${wantExt}`;
            if (nextKey === activeKey) return;
            for (const d of shadowDisposers) { try { d(); } catch {} }
            shadowDisposers = [];
            activeKey = nextKey;
            if (wantNative) {
              shadowDisposers.push(
                ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
                  name: 'conversation.composer.dock',
                  id: 'activity',
                  order: 0,
                  priority: -10,
                }, ShadowedNativePill)),
                ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
                  name: 'conversation.composer.dock',
                  id: 'usage',
                  order: 1,
                  priority: -10,
                }, ShadowedNativePill)),
              );
            }
            if (wantExt) {
              shadowDisposers.push(
                ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
                  name: 'conversation.composer.dock',
                  id: 'stats',
                  order: 0,
                  priority: -10,
                }, ShadowedNativePill)),
              );
            }
          };
          syncShadow();
          const unsub = store.subscribe(syncShadow);
          return () => {
            unsub();
            for (const d of shadowDisposers) { try { d(); } catch {} }
          };
        }, 'dsh-quota-statusbar: native-stats-shadow');
      },
    };
  },
});
