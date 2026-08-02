/**
 * BR i18n Manager — 多语言支持模块
 * 
 * 用法：
 *   import { t, setLanguage, getLanguage } from './i18n-manager.js';
 *   setLanguage('en');  // 切换到英文
 *   t('appTitle');    // 获取翻译
 */

// ============ 翻译数据 ============
const translations = {
    zh: {
        appTitle: '寰宇听风', appDesc: '倾听世界的声音', brandLeft: '', brandRight: '', miniBrand: '寰宇听风，畅听世界', nowPlaying: '倾听世界：', noStation: '未选择电台',
        searchPlaceholder: '搜索电台名称、国家或语言...', searchClear: '✕',
        filterAll: '全部', filterChinese: '中文', filterEnglish: '英文', filterMore: '语言 ▾',
        moreLanguages: '语言',
        langJapanese: '日语', langKorean: '韩语', langFrench: '法语', langGerman: '德语',
        langRussian: '俄语', langSpanish: '西班牙语', langPortuguese: '葡萄牙语', langItalian: '意大利语',
        langDutch: '荷兰语', langArabic: '阿拉伯语', langHindi: '印地语', langThai: '泰语', langVietnamese: '越南语',
        loading: '正在加载电台列表...', loadingFilter: '加载中...', loadingSearch: '搜索中...',
        noStations: '未找到电台', filterFailed: '筛选失败：', searchFailed: '搜索失败：',
        timeout: '请求超时，请检查网络连接', networkError: '⚠️ 无法连接到电台服务，请检查网络',
        favoritesTitle: '我的收藏', langSwitch: 'EN', myFilter: '收藏', prefSort: '推荐', quickLogin: '快速登录',
        navHome: '主页', navSearch: '搜索', navRecording: '下载', navMine: '我的', navMineIcon: '👤',
        resumePlay: '恢复播放', pause: '暂停', pausedMsg: '已暂停：', resumeMsg: '恢复播放：',
        viewToggle: '视图', noMoreStations: '未找到更多相关电台',
        download: '下载电台', downloadDuration: '下载时长：', confirmDownload: '开始下载', cancel: '取消', close: '关闭',
        playCached: '▶ 播放', refreshCache: '🔄 重新下载', deleteCache: '🗑 删除下载',
        noCache: '📭 暂无下载的音频片段', noCacheHint: '点击电台卡片上的 ⬇️ 按钮开始下载',
        segments: '段', cached: '已下载',
        dur1: '1 分钟', dur5: '5 分钟', dur10: '10 分钟', dur30: '30 分钟', dur60: '60 分钟',
        dur1Desc: '<1 MB', dur5Desc: '~3 MB', dur10Desc: '~6 MB', dur30Desc: '~15 MB', dur60Desc: '~30 MB',
        mb: 'MB',
        unknownStation: '未知电台',
        confirmDeletePrefix: '确定要删除「',
        confirmDeleteSuffix: '」的下载吗？',
        deleteWarning: '删除后需重新下载，无法恢复。',
        deleteBtn: '删除',
        stopBtn: '停止',
        confirmStopPrefix: '确定要停止下载「',
        batchManage: '批量管理',
        exitBatch: '退出批量',
        selectAll: '全选',
        deselectAll: '取消全选',
        deleteSelected: '删除选中',
        selectedCount: '已选 {0} 项',
        confirmBatchDelete: '确定要删除选中的 {0} 个下载吗？',
        batchDeleteWarning: '删除后需重新下载，无法恢复。',
        filterByDate: '按日期',
        filterByStation: '按电台',
        exportSelected: '批量导出',
        exportAll: '导出全部',
        shareSelected: '批量分享',
        shareMP3: '分享MP3',
        shareSuccess: '分享成功',
        shareFailed: '分享失败',
        shareNotSupported: '当前浏览器不支持分享功能',
        preparingShare: '正在准备分享...',
        shareText: '来自寰宇听风的电台录音：',
        shareTitle: '寰宇听风电台录音',
        noShareableFiles: '没有可分享的音频文件',
        batchShareText: '来自寰宇听风的 {0} 个电台录音',
        cacheNotFound: '缓存数据未找到',
        cacheEmpty: '缓存数据为空',
        exportingProgress: '正在导出 {0}/{1}...',
        confirmStopSuffix: '」吗？',
        deleteDownloadedData: '已下载的数据将被删除。',
        cacheManagerTitle: '音频管理',
        stationCount: '{0} 个电台',
        totalSize: '共 {0} MB',
        cannotDownload: '此电台无法下载（无可用播放地址）',
        selectDuration: '选择下载时长',
        startDownload: '开始下载',
        segmentCount: '连续下载',
        segmentUnit: '段',
        segmentDownloading: '正在下载第 {n}/{total} 段...',
        segmentFailed: '第 {n}/{total} 段下载失败',
        downloadingPrefix: '⬇️ 下载「',
        downloadingSuffix: '」',
        downloadedPrefix: '⬇️ 已下载「',
        downloadedSuffix: '」',
        downloadedTitle: '⬇️ 已下载「{0}」',
        reDownload: '🔄 重新下载',
        reDownloadDesc: '重新下载此电台',
        deleteDownload: '🗑 删除',
        cacheManager: '下载',
        cacheManagerSub: '共 {0} 个已下载音频',
        playBtn: '▶ 播放',
        cacheNotFound: '⚠️ 未找到该缓存',
        networkTimeout: '⚠️ 网络超时，请检查连接',
        networkOffline: '网络已断开，连接恢复后可再次登录',
        networkSlow: '网络连接不稳定，已离线进入',
        hlsCannotDownload: '此电台为 HLS 流，无法直接下载',
        downloadDataError: '⚠️ 下载数据异常，可能不是音频流',
        downloadFailed: '下载失败: ',
        downloadStopped: '⏹ 已停止下载',
        downloadComplete: '✅ 已下载: ',
        downloadTooFast: '⚠️ 下载过快或数据量异常，可能不是音频流',
        saveFailed: '保存到 IndexedDB 失败',
        hlsSublistFailed: '⚠️ HLS 子列表获取失败',
        hlsPlaylistEmpty: '⚠️ HLS 播放列表为空',
        saveDownloadFailed: '保存下载失败',
        clickToStop: '点击停止下载',
        downloadingTimeRange: '下载时间范围',
        exportFile: '导出文件',
        recLoopNone: '顺序播放',
        recLoopSingle: '单曲循环',
        recLoopList: '列表循环',
        stationDefaultName: '电台',
        readingCache: '⏳ 正在读取缓存数据...',
        readCacheFailed: '⚠️ 读取缓存失败',
        cacheInvalid: '⚠️ 缓存数据无效，请重新下载',
        cachePlaying: '▶ 缓存播放: ',
        playFailed: '⚠️ 播放失败: ',
        networkErrorWithRetry: '⚠️ 无法连接电台服务器（{0}），当前显示备用电台。',
        retry: '重试',
        noCacheShort: '暂无下载',
        cacheManagerDisabledTip: '请点击电台列表右侧的下载箭头图标开始电台录音',
        tenThousand: '万',
        cachedManage: '已下载，点击管理',
        downloadStationTitle: '下载此电台',
        downloadedLabel: '已下载',
        noFavorites: '暂无收藏',
        noFavoritesHint: '还没有收藏电台，长按电台可添加收藏',
        unfavorite: '取消收藏',
        cannotConnectRadio: '⚠️ 无法连接到电台服务，请检查网络',
        stationNotPlayable: '⚠️ 该电台暂时无法播放，可能是服务器连接问题',
        connRestrictedBackup: '⚠️ 连接受限，已启用备用播放方案',
        gotIt: '知道了',
        searchTitle: '搜索',
        fuzzySearch: '🔍模糊',
        aiSearch: '🔍AI',
        aiSearching: 'AI搜索中...',
        appIconAlt: '寰宇听风图标',
        fileProtocolWarning: '⚠️ 请用 HTTP 服务器打开此应用（如 http://localhost:8080）\n\n直接双击 HTML 文件会导致 CORS 错误和功能异常。',
        cacheManagerActive: '正在下载',
        cacheManagerCompleted: '已下载',
        cancelBtn: '取消',
        pauseBtn: '暂停',
        resumeBtn: '恢复播放',
        progressPct: '{0}%',
        noActiveDownloads: '暂无正在下载的任务',
        helpTitle: '帮助',
        helpPlay: '点击电台即可播放，再次点击暂停',
        helpDoubleTap: '双击页面顶部，列表滚动回到顶端',
        helpFavorite: '点击⭐可收藏和取消收藏；长按收藏栏上的电台可取消收藏',
        helpSearch: '支持按名称、国家、语言、类型等模糊搜索电台',
        helpCache: '点击 ⬇️ 可将电台缓存到本地离线收听',
        helpViewToggle: '切换列表视图与卡片视图',
        helpLanguage: '按语言筛选电台，同时切换界面中英文',
        helpApk: '📲 下载安卓 App，随时随地收听',
        helpClose: '关闭',
        sceneMorning: '晨间唤醒',
        sceneAfternoon: '专注工作',
        sceneEvening: '傍晚放松',
        sceneNight: '睡前放松',
        sceneWeekendMorning: '周末赖床',
        sceneWeekendAfternoon: '周末休闲',
        mineHelpTitle: '📖 使用帮助',

        showMore: '显示更多',
        helpGuideTitle: '使用指南',
        helpGuideSubtitle: '全球电台聚合收听工具，完全免费无广告',
        helpSec1: '一、基础操作',
        helpQ1: '1. 如何注册/登录？',
        helpA1: '输入邮箱和昵称，点击"开始畅听"。',
        helpQ2: '2. 如何跳过登录直接听？',
        helpA2: '点击"跳过，先听听看"。',
        helpQ3: '3. 如何切换语言？',
        helpA3: '在"我的"页面点击语言开关。',
        helpSec2: '二、电台播放',
        helpQ4: '4. 如何搜索电台？',
        helpA4: '点击底部"搜索"，输入关键词。',
        helpQ5: '5. 如何播放电台？',
        helpA5: '点击任意电台卡片。',
        helpQ6: '6. 如何暂停/继续？',
        helpA6: '点击顶部播放条上的暂停/播放按钮。',
        helpQ7: '7. 如何查看电台详情？',
        helpA7: '点击播放条底部箭头展开浮动页。',
        helpQ8: '8. 圆点颜色代表什么？',
        helpA8: '🟢低延迟  🟠中延迟  🔴高延迟  ⚪无数据',
        helpSec3: '三、收藏管理',
        helpQ9: '9. 如何收藏/取消？',
        helpA9: '播放时点击播放条上的 ☆/★ 按钮。',
        helpQ10: '10. 如何查看收藏？',
        helpA10: '首页顶部切换至"收藏"标签页。',
        helpSec4: '四、录音与文件',
        helpQ11: '11. 如何录制？',
        helpA11: '电台详情页点击下载按钮选时长。',
        helpQ12: '12. 如何播放？',
        helpA12: '进入"录音"页，点击 ▶。',
        helpQ13: '13. 如何导出？',
        helpA13: '点击 💾，系统自动下载。',
        helpQ14: '14. 如何删除？',
        helpA14: '点击 🗑 确认删除。',
        helpSec5: '五、推荐与历史',
        helpQ15: '15. 如何获取推荐？',
        helpA15: '多收听收藏，"猜你喜欢"逐步匹配。',
        helpQ16: '16. 如何查看排行？',
        helpA16: '首页"推荐"页查看热播榜。',
        helpQ17: '17. 如何查看历史？',
        helpA17: '"我的"页向下滚动查看。',
        helpSec6: '六、界面操作',
        helpQ18: '18. 边缘滑动效果？',
        helpA18: '左右边缘滑动可关闭浮动页或返回。',
        helpQ19: '19. 如何关闭浮动页？',
        helpA19: '向上滑动或点击关闭按钮。',
        helpQ20: '20. 如何返回？',
        helpA20: '系统返回键或边缘滑动。',
        helpSec7: '七、设置',
        helpQ21: '21. 如何退出登录？',
        helpA21: '"我的"页顶部点击退出。',
        helpQ22: '22. 如何检查更新？',
        helpA22: '"我的"页点击"版本更新"。',
        helpQ23: '23. 如何下载 APK？',
        helpA23: '"我的"页点击"下载安卓 App"。',
        helpUpdated: '更新日期：2026-07-17',
        settingsTitle: '设置',
        settingsVolStab: '音量稳定',
        settingsVolStabDesc: '自动平衡不同电台音量差异',
        settingsAISearch: 'AI 搜索',
        settingsAISearchDesc: 'AI智能搜索电台（无限制）',
        settingsAISearchOff: '已切换为模糊搜索',
        settingsAutoPlay: '自动播放',
        settingsAutoPlayDesc: '启动时自动播放电台（老用户播最常听的）',
        settingsDataSaver: '省流量模式',
        settingsDataSaverDesc: '弱网时降低码率、减少动画，节省流量',
        dataSaverAutoHint: '检测到网络较慢，已开启省流量模式（可在设置中关闭）',
        settingsClose: '关闭',
        vipRequired: '需要 VIP 会员',
        buyVip: '开通会员',
        aiSearchNoCredits: 'AI 搜索已关闭，已切换为模糊搜索',
        settingsAbout: '关于',
        settingsHelpDesc: '功能介绍和使用说明',
        settingsApkDesc: '下载 Android App，随时随地收听',
        settingsCheckUpdate: '检查更新',
        settingsCheckUpdateDesc: '检测新版本',
        settingsCheckUpdateChecking: '正在检查...',
        settingsCheckUpdateUpToDate: '已是最新版本',
        settingsCheckUpdateAvailable: '发现新版本 v{0}',
        settingsCheckUpdateError: '检查失败',
        aboutTitle: '关于',
        aboutDesc: '寰宇听风 (BreezeRadio) 是一款全球网络电台收听工具，让你随时随地聆听世界的声音。',
        aboutVersion: '版本 {0}',
        aboutDownloadApk: '📲 下载安卓 App',
        aboutFeedback: '意见反馈',
        aboutFeedbackDesc: '如果您有意见或建议，请发邮件到：',
        aboutEmail: 'philip.guorj@gmail.com',
        // === Login / Auth ===
        authSubtitle: '倾听世界',
        authFeatGlobal: '畅听保证',
        authFeatGlobalDesc: '全球4万多个电台，每日进行连通性检测',
        authFeatOffline: '边听边录',
        authFeatOfflineDesc: '下载电台到本地，无网也能畅听',
        authFeatVolStab: '音量稳定',
        authFeatVolStabDesc: '自动平衡不同电台音量差异，听感更舒适',
        authFeatRecommend: '智能推荐',
        authFeatRecommendDesc: 'AI接入，研究收听习惯，推荐喜欢的电台',
        authHowTo: '如何开始',
        authStepName: '填写昵称',
        authStepEmail: '输入邮箱',
        authStepDone: '开始畅听',
        authNameLabel: '你的昵称',
        authNamePlaceholder: '给自己取一个喜欢的名字',
        authEmailLabel: '邮箱地址',
        authEmailPlaceholder: '用于多端同步收藏电台和个性化推荐',
        authStart: '开始畅听',
        authSkip: '跳过，先听听看',
        authLoggingIn: '登录中...',
        authSuccess: '登录成功！',
        authSuccessMsg: '欢迎 {0}！收藏夹已同步',
        settingsError: '错误',
        // === Settings Account ===
        settingsAccount: '账号',
        settingsAccountLogin: '登录',
        settingsAccountDesc: '登录后可同步收藏',
        settingsAccountLoggedIn: '已登录',
        settingsAccountLogout: '退出登录',
        settingsAccountDelete: '删除账号',
        settingsAccountDeleteConfirm: '确定删除账号？所有数据将被清除',
        settingsNoAccount: '无账号登录',
        settingsAccountEmail: '邮箱',
        settingsAccountNickname: '昵称',
        settingsAccountFirstLogin: '首次登录',
        settingsAccountLastLogin: '上次登录',
        settingsNicknameEdit: '修改',
        settingsNicknameSave: '保存',
        settingsNicknameCancel: '取消',
        settingsNicknamePlaceholder: '输入新昵称',
        settingsNicknameSaved: '昵称已更新',
        settingsNicknameSaveError: '更新失败',
        settingsAILocalModel: '本地模型',
        settingsAILocalModelDesc: '使用自有 API 进行 AI 搜索',
        settingsAILocalEndpoint: 'API 地址',
        settingsAILocalEndpointPlaceholder: 'https://api.openai.com/v1',
        settingsAILocalKey: 'API Key',
        settingsAILocalKeyPlaceholder: 'sk-...',
        settingsAILocalVerify: '验证',
        settingsAILocalVerifying: '验证中...',
        settingsAILocalVerified: '验证通过 ✓',
        settingsAILocalFailed: '验证失败，请检查配置',
        settingsLoginRequired: '请先登录',
        authLoggedInAs: '当前登录账号',
        authSyncDesc: '收藏列表已同步至云端，更换设备登录后自动恢复',
        // === Sync Mode ===
        settingsSyncModeTitle: '同步模式',
        settingsSyncModeUpload: '☁️ 上传至云端',
        settingsSyncModeUploadDesc: '本地收藏覆盖云端',
        settingsSyncModeDownload: '💻 下载至本地',
        settingsSyncModeDownloadDesc: '云端收藏合并到本地',
        settingsSyncModeBoth: '🔄 双向合并',
        settingsSyncModeBothDesc: '上传本地后下载合并，双向同步',
        settingsSyncFav: '同步收藏',
        settingsSyncFavProgress: '同步中...',
        settingsSyncFavUpload: '正在上传收藏夹...',
        settingsSyncFavUploaded: '已上传 {0} 个',
        settingsSyncFavMerged: '合并了 {0} 个',
        settingsSyncFavUpToDate: '已是最新',
        settingsSyncFavError: '同步失败，请稍后重试',
        // === Welcome Page ===
        welcomeBack: '欢迎回来，{0}',
        welcomeAutoEnter: '自动进入',
        // === My Listening ===
        historyTitle: '常听电台',
        historySubtitle: '累计收听最多的电台',
        historyNoData: '暂无收听记录',
        historyLoading: '加载中...',
        historyLoadError: '加载失败',
        historyTotalDuration: '累计收听 {0}',
        listeningRanking: '收听排行',
        bottomRanking: '热门',
        bottomRecommend: '推荐',
        bottomFavorites: '收藏',
        noRecommendData: '暂无推荐，请先收听和收藏更多电台',
        noStationPlaying: '请先播放一个电台，获取相似推荐',
        // === Recommend ===
        recommendTitle: '为你推荐',
        recommendNearby: '附近热门',
        recommendPersonal: '猜你喜欢',
        viewAll: '查看全部',
        allScenePlaylists: '🎵 全部场景歌单',
        searchDiscoverMore: '🔍 搜索发现更多',
        // 场景歌单标签翻译
        plLabel: {
            morning: '晨间唤醒',
            morningDesc: '清新轻音乐，助你开启元气满满的一天',
            work: '专注工作',
            workDesc: '无歌词电子乐，帮助集中注意力',
            commute: '通勤路上',
            commuteDesc: '节奏明快的流行乐，让通勤不无聊',
            afternoon: '午后小憩',
            afternoonDesc: '爵士与轻音乐，午休充电必备',
            relax: '居家放松',
            relaxDesc: '舒缓的氛围音乐，营造温馨居家感',
            evening: '傍晚微醺',
            eveningDesc: 'R&B与灵魂乐，适合傍晚慢节奏',
            reading: '静心阅读',
            readingDesc: '古典与钢琴，沉浸式阅读伴侣',
            cooking: '厨房时光',
            cookingDesc: '轻快民谣，让烹饪更有乐趣',
            nightWalk: '夜间散步',
            nightWalkDesc: 'Lo-fi与环境电子乐，适合夜间独行',
            moonlight: '月光独酌',
            moonlightDesc: '深夜爵士与钢琴，一人独享静谧',
            deepNight: '深夜陪伴',
            deepNightDesc: '舒缓电台，失眠者的温暖陪伴',
            shopping: '逛街购物',
            shoppingDesc: '活力流行乐，逛街扫货BGM',
            dining: '好友聚餐',
            diningDesc: '爵士与流行混搭，聚餐气氛组',
            sunny: '晴天出行',
            sunnyDesc: '阳光流行乐，好天气好心情',
            rainy: '雨天听雨',
            rainyDesc: '钢琴与民谣，听雨声放空思绪',
            train: '火车旅行',
            trainDesc: '民谣与蓝调，窗外风景BGM',
            stargazing: '星空仰望',
            stargazingDesc: '太空氛围音乐，仰望星空时沉浸其中',
            camping: '山野露营',
            campingDesc: '民谣吉他，篝火旁的音乐伴侣',
            dateNight: '约会之夜',
            dateNightDesc: '浪漫R&B，约会氛围感满满',
            night: '午夜电台',
            nightDesc: '安静氛围音乐',
            weekend_morning: '周末清晨',
            weekend_morningDesc: '懒懒的周末早晨',
            weekend_afternoon: '周末午后',
            weekend_afternoonDesc: '轻松愉快的周末下午',
        },
        // === Station Register Page ===
        stationRegisterPageTitle: '电台登记 - 寰宇听风',
        stationRegisterCancel: '取消',
        stationRegisterTitlePrefix: '电台信息',
        stationRegisterName: '电台名称',
        stationRegisterUrl: '直播流地址',
        stationRegisterUrlHint: '可直接播放的音频流 URL（MP3/AAC/OGG 等）',
        stationRegisterHomepage: '电台官网',
        stationRegisterFavicon: '电台图标 URL',
        stationRegisterSubmit: '提交',
        stationRegisterNameRequired: '请填写电台名称',
        stationRegisterUrlRequired: '请填写直播流地址',
        stationRegisterUrlInvalid: '直播流地址必须以 http:// 或 https:// 开头',
        stationRegisterChecking: '检测中...',
        stationRegisterUrlStatusChecking: '⏳ 检测中...',
        stationRegisterUrlStatusOk: '流地址可用',
        stationRegisterUrlStatusError: '无法连接此流地址，请确认 URL 正确',
        stationRegisterUrlStatusErrorTimeout: '检测超时，请确认 URL 正确后仍可提交',
        stationRegisterSubmitError: '提交失败，请稍后重试',
        stationRegisterNetworkError: '网络错误',
        stationRegisterSubmitBtn: '提交登记',
        stationRegisterSubmitSuccessTitle: '提交成功！',
        stationRegisterSubmitSuccess: '感谢您的贡献，电台信息已提交审核。',
        stationRegisterSubmissionId: '提交编号:',
        stationRegisterResultHint: '审核通过后将正式收录到寰宇听风数据库中。',
        stationRegisterBackHome: '返回首页',
        stationRegisterContinue: '继续登记',
        stationRegisterCountry: '国家/地区',
        stationRegisterLanguage: '语言',
        stationRegisterTimezone: '时区',
        stationRegisterTimezoneHint: '电台所在地的时区，用于计算播出时间',
        stationRegisterCodec: '编码格式',
        stationRegisterBitrate: '码率 (kbps)',
        stationRegisterTags: '标签',
        stationRegisterDescription: '电台简介',
        stationRegisterSubmitter: '您的称呼',
        stationRegisterSubmitterHint: '仅用于通知审核结果',
        stationRegisterSubmitterNamePlaceholder: '匿名',
        stationRegisterSubmitterEmail: '联系邮箱',
        stationRegisterNamePlaceholder: '例: BBC World Service',
        stationRegisterUrlPlaceholder: 'https://stream.example.com/live.mp3',
        stationRegisterHomepagePlaceholder: 'https://www.example.com',
        stationRegisterFaviconPlaceholder: 'https://www.example.com/logo.png',
        stationRegisterTagsPlaceholder: 'news, talk, music, rock, jazz',
        stationRegisterDescriptionPlaceholder: '简单描述一下这个电台的特色、节目内容等...',
        stationRegisterInfo: '感谢您为寰宇听风推荐电台！请填写电台信息，我们将核实后录入数据库。带 <span style="color:#ff6b6b">*</span> 的为必填项。',
        stationRegisterBroadcastTime: '播出时间',
        stationRegisterExtraInfo: '补充信息',
        stationRegisterBroadcastStart: '开播时间',
        stationRegisterBroadcastEnd: '下播时间',
        stationRegisterBroadcastStartHint: '每日开播时间（当地时区）',
        stationRegisterBroadcastEndHint: '每日下播时间（当地时区）',
        stationRegisterTagsHint: '多个标签用英文逗号分隔',
        // === Station Register ===
        stationRegister: '新台登记',
        stationRegisterTitle: '新台登记',
        stationRegisterDesc: '提交你想添加的电台信息',
        selectPlaceholder: '-- 请选择 --',
        selectAutoDetect: '-- 自动检测 --',
        optional: '(选填)',
        // === Timer ===
        timer1: '1 分钟',
        timer15: '15 分钟',
        timer30: '30 分钟',
        timer45: '45 分钟',
        timer60: '60 分钟',
        selectTimer: '延时关闭',
        startTimer: '设定时长',
        timerStarted: '已设置 {0} 分钟后自动停止播放',
        timerComplete: 'mm:ss后停止',
        timerTriggered: '定时关闭已触发，播放已停止',
        settingsTimer: '定时',
        settingsTimerDesc: '定时后自动停止播放',
        // === View Toggle ===
        settingsViewToggle: '卡片视图',
        settingsViewToggleDesc: '切换卡片/列表视图',
        // === About Description ===
        aboutDescFull: '寰宇听风是一款简单易用的全球网络广播收听应用，让您随时随地聆听世界的声音。',
        aboutFeaturesTitle: '🌍 主要功能',
        aboutFeature1: '全球电台：收录全球50+国家、15+种语言，4万多个在线电台',
        aboutFeature2: '高清音质：支持 HLS 和 MP3 流媒体协议',
        aboutFeature3: '后台播放：支持锁屏播放和通知栏控制',
        aboutFeature4: '收藏管理：一键收藏喜爱的电台',
        aboutFeature5: '音量稳定：智能音量均衡技术',
        aboutFeature6: '自动增益控制（AGC）：智能调节音量，保护听力',
        aboutFeature7: '多语言搜索：按语言/地区筛选电台',
        aboutUITitle: '🎨 界面特点',
        aboutUI1: 'Material Design 风格界面，简洁直观',
        aboutUI2: '深蓝色主题，夜间使用更舒适',
        aboutUI3: '支持中英文双语界面',
        aboutUI4: '离线缓存：服务器失联时自动使用内置电台',
        aboutReliabilityTitle: '🛡 可靠性',
        aboutReliability1: '服务器健康监测：自动检测服务器状态',
        aboutReliability2: '离线壳缓存：Service Worker 缓存应用界面',
        aboutReliability3: '智能降级：服务器不可用时自动切换至浏览器语言检测',
        // === Exit Confirm ===
        exitConfirmTitle: '不听了？',
        exitConfirmDesc: '再次滑动退出寰宇听风',
        exitConfirmHint: '滑动确认退出',
        // === Station Player Page (浮动播放详情页) ===
        sppInfo: '信息',
        sppNow: '正在播放',
        sppDesc: '简介',
        sppSimilar: '相似电台推荐',
        sppPlay: '播放',
        sppPause: '暂停',
        sppRecord: '录音',
        sppRecording: '录音中',
        sppRecorded: '已录',
        sppDownload: '下载',
        sppStopDownload: '停止下载',
        sppCached: '已缓存',
        sppShare: '分享',
        sppFav: '收藏',
        sppLoading: '加载中…',
        sppNoSimilar: '暂无相似电台',
        sppUnknown: '电台',
        // === EPG 规则合成标签 ===
        epgMorningNews: '晨间新闻',
        epgNoonNews: '午间新闻',
        epgEveningNews: '晚间新闻',
        epgNewsStation: '新闻台',
        epgMorningMusic: '早间音乐',
        epgEveningMusic: '晚间音乐',
        epgNightMusic: '深夜音乐',
        epgMusicStation: '音乐台',
        epgSportsStation: '体育台',
        epgMorningReligious: '早间宗教',
        epgReligiousStation: '宗教台',
        epgMorningEducation: '早间教育',
        epgEducationStation: '教育台',
        epgTrafficStation: '交通台',
        epgFinanceStation: '财经台',
        epgCultureStation: '文艺台',
        epgGeneralStation: '综合台',
        epgMorningProgram: '上午节目',
        epgAfternoonProgram: '下午节目',
        epgEveningProgram: '晚间节目',
        epgNightProgram: '深夜节目',
        epgRadioStation: '电台',
        // === Share ===
        shareTextZh: '分享一个很棒的电台给你：【',
        shareTextEn: 'Share a great station with you: 【',
        shareLinkCopied: '电台链接已复制，赶快去粘贴分享吧',
        shareNoStation: '没有正在播放的电台',
        // === New UI: Tab & Category Labels ===
        tabRecommend: '推荐',
        tabFavorites: '收藏',
        tabNews: '新闻',
        tabMusic: '音乐',
        tabOthers: '其他',
        tabDiscover: '全球',
        tabExplore: '更多',
        noNewsStation: '暂无新闻电台',
        noMusicStation: '暂无音乐电台',
        speechRateSlow: '慢速',
        speechRateMedium: '中速',
        speechRateFast: '快速',
        speechRateUnknown: '语速未知',
        speechRateTitle: '语速（音节/分钟）',
        exploreRegion: '地区',
        exploreLanguage: '语言',
        exploreCategory: '类别',
        exploreKeyword: '关键词',
        exploreSelectCountry: '选择国家',
        exploreSelectState: '选择省/州',
        exploreSearch: '搜索',
        exploreAll: '全部',
        exploreNews: '新闻',
        exploreTalk: '谈话',
        exploreMusic: '音乐',
        exploreEconomy: '财经',
        exploreTech: '科技',
        exploreCulture: '文化',
        exploreSports: '体育',
        exploreEntertainment: '娱乐',
        exploreReligious: '宗教',
        exploreGeneral: '综合',
        explorePlaceholder: '电台名称或标签...',
        exploreLoading: '搜索中...',
        exploreNoResults: '未找到匹配的电台，试试其他条件',
        exploreFailed: '搜索失败，请重试',
        exploreResultCount: '共 {0} 个结果',
        exploreStateUnlimited: '省/州（不限）',
        stationUnit: '台',
        catLocalHot: '本地热播',
        catHot: '全球热播',
        newStations: '新增电台',
        catNews: '新闻资讯',
        catPop: '流行音乐',
        catClassical: '古典音乐',
        catJazz: '爵士蓝调',
        catRock: '摇滚音乐',
        catElectronic: '电子舞曲',
        catAmbient: '轻松氛围',
        catOldies: '经典怀旧',
        genrePop: '流行',
        genreRock: '摇滚',
        genreJazz: '爵士',
        genreClassical: '古典',
        genreElectronic: '电子',
        genreAmbient: '氛围',
        genreCountry: '乡村',
        genreLatin: '拉丁',
        genreHiphop: '嘻哈',
        genreOtherMusic: '其他音乐',
        viewAll: '查看全部 ›',
        noFavStation: '暂无收藏电台',
        favMusic: '音乐',
        favNews: '新闻',
        favOther: '其他',
        noNewsStation: '暂无新闻电台',
        noOthersStation: '暂无其他电台',
        noLocalStation: '暂无本地电台',
        grpNews: '📰 新闻',
        grpTalk: '💬 谈话',
        grpMusicAll: '🎵 音乐',
        grpEconomy: '💰 财经',
        grpTechnology: '💻 科技',
        grpCulture: '🎭 文化',
        grpSports: '⚽ 体育',
        grpEntertainment: '🎬 娱乐',
        grpReligious: '🙏 宗教',
        grpGeneral: '📡 综合',
        stationUnit: '台',
        recTitle: '录音文件',
        recCount: '{0} 个文件',
        recEmpty: '暂无录音文件',
        recConfirmDelete: '确定删除此录音？',
        recConfirmDeleteCache: '确定删除此下载缓存？',
        recDeleted: '录音已删除',
        recCacheDeleted: '缓存已删除',
        recDeleteFailed: '删除失败',
        recExportFile: '导出文件',
        recSaveToFile: '保存到文件',
        recDeleteBtn: '删除',
        recPlayPauseBtn: '播放/暂停',
        recUnknownStation: '未知电台',
        recBadgeCache: '缓存',
        allDates: '全部日期',
        allStations: '全部电台',
        clear: '清除筛选',
        clearSelection: '清除选择',
        batchPlay: '批量播放',
        recCacheDataUnavailable: '缓存数据不可用',
        recExportNotSupported: '该缓存暂不支持导出',
        recReadCacheFailed: '读取缓存失败',
        recReadCacheError: '无法读取缓存',
        recDbOpenFailed: '打开数据库失败',
        minePgTitle: '我的',
        mineAccount: '账号信息',
        mineLang: '语言选择',
        mineSync: '☁️ 同步收藏',
        mineHistory: '📋 收听历史',
        mineTimer: '⏱ 定时关闭',
        mineTheme: '🎨 配色方案',
        mineUpdate: '🔄 版本更新',
        mineDownload: '📲 下载安卓App',
        mineAbout: 'ℹ️ 关于',
        checkUpdate: '检查更新',
        mineAccountUser: '用户',
        mineAccountLogout: '退出登录',
        mineAccountNicknameLabel: '昵称:',
        mineAccountFirstLogin: '📅 首次登录: ',
        mineAccountLastLogin: '📅 上次登录: ',
        mineAccountNotLoggedIn: '未登录',
        mineAccountLoginRegister: '登录 / 注册',
        mineSyncMode: '同步模式',
        mineSyncUpload: '上传',
        mineSyncUploadDesc: '本地上传至云端',
        mineSyncDownload: '下载',
        mineSyncDownloadDesc: '云端下载至本地',
        mineSyncBoth: '双向',
        mineSyncBothDesc: '双向合并同步',
        mineSyncImmediately: '立即同步',
        mineListeningLoading: '加载中...',
        mineListeningNone: '暂无收听记录',
        mineListeningFailed: '加载失败',
        mineListeningUnknownStation: '未知电台',
        mineTimer15: '15分钟',
        mineTimer30: '30分钟',
        mineTimer45: '45分钟',
        mineTimer60: '60分钟',
        checkUpdateHint: '点击检查新版本',
        downloadAppName: '下载寰宇听风',
        downloadAppDesc: '下载 Android App，随时随地收听',
        aboutVersionStr: '寰宇听风 v{0}',
        syncNow: '立即同步',
        // mine page 补漏
        mineUpdateChecking: '正在检查...',
        mineUpdateDownloading: '正在下载 v{0}...',
        mineUpdateLatest: '已是最新版本',
        mineUpdateFailed: '检查失败',
        mineUpdateNewVer: '新版本 v{0}',
        mineInstallNewVer: '📲 安装新版本 v{0}',
        mineInstallClick: '点击安装最新版本',
        mineThemeLight: '浅色方案',
        mineThemeDark: '深色方案',
        mineThemeSystem: '跟随系统',
        mineSyncLoginFirst: '请先登录',
        mineSyncUnavailable: '同步功能暂不可用',
        mineSyncInProgress: '同步中...',
        mineSyncUploaded: '上传 {0} 个',
        mineSyncMerged: '合并 {0} 个',
        mineSyncUpToDate: '已是最新',
        mineSyncFailed: '同步失败',
        localSearching: '本地搜索中...',
        aiSearching: 'AI 智能搜索中...',
        allLocalTitle: '全部本地电台',
        noSearchResults: '没有搜索到匹配电台，请试试其它词组',
        searchLocalNoMatch: '本地没有匹配电台，请点击"搜索"按钮启动查询服务器数据库',
        searchServerSearching: '正在联网搜索，请稍候......',
        searchBtn: '全库搜索',
        searchHotTags: '热门搜索',
        searchCategories: '分类浏览',
        searchStationCount: '{0}个电台',
        searchEmptyHint: '尝试其他关键词或浏览分类',
        searchResults: '搜索结果',
        countryNames: {
            CN: '中国', US: '美国', GB: '英国', JP: '日本', KR: '韩国', FR: '法国',
            DE: '德国', RU: '俄罗斯', ES: '西班牙', PT: '葡萄牙', IT: '意大利',
            NL: '荷兰', AR: '阿根廷', BR: '巴西', MX: '墨西哥', CA: '加拿大',
            AU: '澳大利亚', NZ: '新西兰', IN: '印度', TH: '泰国', VN: '越南',
            ID: '印度尼西亚', PH: '菲律宾', MY: '马来西亚', SG: '新加坡',
            TW: '中国台湾', HK: '中国香港', MO: '中国澳门', SE: '瑞典', NO: '挪威',
            DK: '丹麦', FI: '芬兰', PL: '波兰', CZ: '捷克', AT: '奥地利',
            CH: '瑞士', BE: '比利时', IE: '爱尔兰', IL: '以色列', TR: '土耳其',
            GR: '希腊', ZA: '南非', EG: '埃及', NG: '尼日利亚', KE: '肯尼亚',
            UA: '乌克兰', RO: '罗马尼亚', HU: '匈牙利', CL: '智利', CO: '哥伦比亚',
            PE: '秘鲁', VE: '委内瑞拉', AE: '阿联酋', SA: '沙特阿拉伯',
            PK: '巴基斯坦', BD: '孟加拉国', LK: '斯里兰卡', MM: '缅甸',
            KH: '柬埔寨', LA: '老挝', MN: '蒙古', NP: '尼泊尔', KZ: '哈萨克斯坦',
            UZ: '乌兹别克斯坦', IR: '伊朗', IQ: '伊拉克', JO: '约旦',
            LB: '黎巴嫩', MA: '摩洛哥', TN: '突尼斯', DZ: '阿尔及利亚',
            HR: '克罗地亚', RS: '塞尔维亚', BG: '保加利亚', SK: '斯洛伐克',
            SI: '斯洛文尼亚', LT: '立陶宛', LV: '拉脱维亚', EE: '爱沙尼亚',
            IS: '冰岛', LU: '卢森堡', MT: '马耳他', CY: '塞浦路斯',
            XX: '其他'
        },
        stateNames: {
            'Alabama': '阿拉巴马', 'Alaska': '阿拉斯加', 'Arizona': '亚利桑那',
            'Arkansas': '阿肯色', 'California': '加利福尼亚', 'Colorado': '科罗拉多',
            'Connecticut': '康涅狄格', 'Delaware': '特拉华', 'Florida': '佛罗里达',
            'Georgia': '佐治亚', 'Hawaii': '夏威夷', 'Idaho': '爱达荷',
            'Illinois': '伊利诺伊', 'Indiana': '印第安纳', 'Iowa': '爱荷华',
            'Kansas': '堪萨斯', 'Kentucky': '肯塔基', 'Louisiana': '路易斯安那',
            'Maine': '缅因', 'Maryland': '马里兰', 'Massachusetts': '马萨诸塞',
            'Michigan': '密歇根', 'Minnesota': '明尼苏达', 'Mississippi': '密西西比',
            'Missouri': '密苏里', 'Montana': '蒙大拿', 'Nebraska': '内布拉斯加',
            'Nevada': '内华达', 'New Hampshire': '新罕布什尔', 'New Jersey': '新泽西',
            'New Mexico': '新墨西哥', 'New York': '纽约', 'North Carolina': '北卡罗来纳',
            'North Dakota': '北达科他', 'Ohio': '俄亥俄', 'Oklahoma': '俄克拉荷马',
            'Oregon': '俄勒冈', 'Pennsylvania': '宾夕法尼亚', 'Rhode Island': '罗德岛',
            'South Carolina': '南卡罗来纳', 'South Dakota': '南达科他',
            'Tennessee': '田纳西', 'Texas': '得克萨斯', 'Utah': '犹他',
            'Vermont': '佛蒙特', 'Virginia': '弗吉尼亚', 'Washington': '华盛顿',
            'West Virginia': '西弗吉尼亚', 'Wisconsin': '威斯康星', 'Wyoming': '怀俄明',
            'Ontario': '安大略', 'Quebec': '魁北克', 'British Columbia': '不列颠哥伦比亚',
            'Alberta': '艾伯塔', 'Manitoba': '马尼托巴', 'Saskatchewan': '萨斯喀彻温',
            'Nova Scotia': '新斯科舍', 'New Brunswick': '新不伦瑞克',
            'England': '英格兰', 'Scotland': '苏格兰', 'Wales': '威尔士',
            'Northern Ireland': '北爱尔兰', 'Tokyo': '东京', 'Osaka': '大阪',
            'Beijing': '北京', 'Shanghai': '上海', 'Guangdong': '广东',
            'Sichuan': '四川', 'Jiangsu': '江苏', 'Zhejiang': '浙江',
            'Tianjin': '天津', 'Chongqing': '重庆', 'Hebei': '河北',
            'Shanxi': '山西', 'Liaoning': '辽宁', 'Jilin': '吉林',
            'Heilongjiang': '黑龙江', 'Anhui': '安徽', 'Fujian': '福建',
            'Jiangxi': '江西', 'Shandong': '山东', 'Henan': '河南',
            'Hubei': '湖北', 'Hunan': '湖南', 'Hainan': '海南',
            'Guizhou': '贵州', 'Yunnan': '云南', 'Shaanxi': '陕西',
            'Gansu': '甘肃', 'Qinghai': '青海', 'Taiwan': '台湾',
            'Inner Mongolia': '内蒙古', 'Guangxi': '广西', 'Tibet': '西藏',
            'Ningxia': '宁夏', 'Xinjiang': '新疆', 'Hong Kong': '香港',
            'Macau': '澳门',
            'National': '国家级',
            'CCTV': 'CCTV',
            'CETV': 'CETV',
            'Others': '其他',
            'Victoria': '维多利亚', 'New South Wales': '新南威尔士',
            'Queensland': '昆士兰', 'Bavaria': '巴伐利亚', 'Berlin': '柏林',
            'Kiangsi': '江西', 'Kiangsu': '江苏', 'Chekiang': '浙江',
            'Szechuan': '四川', 'Fukien': '福建', 'Hupeh': '湖北',
            'Shantung': '山东', 'Shensi': '陕西', 'Kansu': '甘肃',
            'Kwangtung': '广东', 'Kwangsi': '广西', 'Kweichow': '贵州',
            'Sinkiang': '新疆', 'Ningsia': '宁夏', 'Tsinghai': '青海',
            'Chahar': '河北', 'Jehol': '河北', 'Suiyuan': '内蒙古',
            'Tibet': '西藏', 'Kokonor': '青海', 'Hejiang': '黑龙江'
        },
    },
    en: {
        appTitle: 'BreezeRadio', appDesc: 'Hear the World', brandLeft: '', brandRight: '', miniBrand: 'Breeze Radio Hear the World', nowPlaying: 'HEAR THE WORLD: ',
        noStation: 'No station selected', searchPlaceholder: 'Search station name, country or language...',
        searchClear: '✕', filterAll: 'All', filterChinese: 'Chinese', filterEnglish: 'English',
        filterMore: 'Lang ▾', moreLanguages: 'Lang',
        langJapanese: 'Japanese', langKorean: 'Korean', langFrench: 'French', langGerman: 'German',
        langRussian: 'Russian', langSpanish: 'Spanish', langPortuguese: 'Portuguese', langItalian: 'Italian',
        langDutch: 'Dutch', langArabic: 'Arabic', langHindi: 'Hindi', langThai: 'Thai', langVietnamese: 'Vietnamese',
        loading: 'Loading station list...', loadingFilter: 'Loading...', loadingSearch: 'Searching...',
        noStations: 'No stations found', filterFailed: 'Filter failed: ', searchFailed: 'Search failed: ',
        timeout: 'Request timeout, please check network connection', networkError: '⚠️ Cannot connect to radio service, please check network',
        favoritesTitle: 'My Favorites', langSwitch: '中文', myFilter: 'Fav', prefSort: 'Sug', quickLogin: 'Quick Login',
        navHome: 'Home', navSearch: 'Search', navRecording: 'Downloads', navMine: 'Profile', navMineIcon: '👤',
        resumePlay: 'Resume Play', pause: 'Pause', pausedMsg: 'Paused: ', resumeMsg: 'Resume: ',
        viewToggle: 'View', noMoreStations: 'No more related stations found',
        download: 'Download Station', downloadDuration: 'Download duration: ', confirmDownload: 'Start Download', cancel: 'Cancel', close: 'Close',
        playCached: '▶ Play', refreshCache: '🔄 Refresh', deleteCache: '🗑 Delete',
        noCache: '📭 No cached audio', noCacheHint: 'Click ⬇️ on station card to download',
        segments: 'seg', cached: 'Cached',
        dur1: '1 min', dur5: '5 min', dur10: '10 min', dur30: '30 min', dur60: '60 min',
        dur1Desc: '<1 MB', dur5Desc: '~3 MB', dur10Desc: '~6 MB', dur30Desc: '~15 MB', dur60Desc: '~30 MB',
        mb: 'MB',
        unknownStation: 'Unknown Station',
        confirmDeletePrefix: 'Confirm delete download for "',
        confirmDeleteSuffix: '"?',
        deleteWarning: 'After deletion, re-download is required and cannot be recovered.',
        deleteBtn: 'Delete',
        stopBtn: 'Stop',
        confirmStopPrefix: 'Stop downloading "',
        batchManage: 'Batch',
        exitBatch: 'Exit Batch',
        selectAll: 'Select All',
        deselectAll: 'Deselect All',
        deleteSelected: 'Delete Selected',
        selectedCount: '{0} selected',
        confirmBatchDelete: 'Delete {0} selected downloads?',
        batchDeleteWarning: 'Re-download required after deletion, cannot be recovered.',
        filterByDate: 'By Date',
        filterByStation: 'By Station',
        exportSelected: 'Export Selected',
        exportAll: 'Export All',
        shareSelected: 'Batch Share',
        shareMP3: 'Share MP3',
        shareSuccess: 'Share successful',
        shareFailed: 'Share failed',
        shareNotSupported: 'Share not supported in this browser',
        preparingShare: 'Preparing to share...',
        shareText: 'Radio recording from Breeze Radio: ',
        shareTitle: 'Breeze Radio Recording',
        noShareableFiles: 'No shareable audio files',
        batchShareText: '{0} radio recordings from Breeze Radio',
        cacheNotFound: 'Cache data not found',
        cacheEmpty: 'Cache data is empty',
        exportingProgress: 'Exporting {0}/{1}...',
        confirmStopSuffix: '"?',
        deleteDownloadedData: 'Downloaded data will be deleted.',
        cacheManagerTitle: 'Audio Manager',
        stationCount: '{0} stations',
        totalSize: '{0} MB total',
        cannotDownload: 'This station cannot be downloaded (no available playback address)',
        selectDuration: 'Select download duration',
        startDownload: 'Start Download',
        segmentCount: 'Segments',
        segmentUnit: '',
        segmentDownloading: 'Downloading segment {n}/{total}...',
        segmentFailed: 'Segment {n}/{total} failed',
        downloadingPrefix: '⬇️ Downloading "',
        downloadingSuffix: '"',
        downloadedPrefix: '⬇️ Downloaded "',
        downloadedSuffix: '"',
        downloadedTitle: '⬇️ Downloaded "{0}"',
        reDownload: '🔄 Re-download',
        reDownloadDesc: 'Re-download this station',
        deleteDownload: '🗑 Delete',
        cacheManager: 'DL',
        cacheManagerSub: '{0} downloaded audio(s) in total',
        playBtn: '▶ Play',
        cacheNotFound: '⚠️ Cache not found',
        networkTimeout: '⚠️ Network timeout, please check connection',
        networkOffline: 'Network disconnected, please login again when connection restored',
        networkSlow: 'Network unstable, entering offline mode',
        hlsCannotDownload: 'This station is HLS stream, cannot be downloaded directly',
        downloadDataError: '⚠️ Download data abnormal, may not be audio stream',
        downloadFailed: 'Download failed: ',
        downloadStopped: '⏹ Download stopped',
        downloadComplete: '✅ Downloaded: ',
        downloadTooFast: '⚠️ Download too fast or data abnormal, may not be audio stream',
        saveFailed: 'Failed to save to IndexedDB',
        hlsSublistFailed: '⚠️ HLS sublist fetch failed',
        hlsPlaylistEmpty: '⚠️ HLS playlist is empty',
        saveDownloadFailed: 'Save download failed',
        clickToStop: 'Click to stop download',
        downloadingTimeRange: 'Download time range',
        exportFile: 'Export file',
        recLoopNone: 'Play in order',
        recLoopSingle: 'Loop single',
        recLoopList: 'Loop list',
        stationDefaultName: 'Station',
        readingCache: '⏳ Reading cache data...',
        readCacheFailed: '⚠️ Read cache failed',
        cacheInvalid: '⚠️ Cache data invalid, please re-download',
        cachePlaying: '▶ Cache playing: ',
        playFailed: '⚠️ Play failed: ',
        networkErrorWithRetry: '⚠️ Cannot connect to radio server ({0}), showing fallback stations.',
        retry: 'Retry',
        noCacheShort: 'No downloads',
        cacheManagerDisabledTip: 'Please click the download arrow icon on the right side of the station list to start downloading',
        tenThousand: 'w',
        cachedManage: 'Downloaded, click to manage',
        downloadStationTitle: 'Download this station',
        downloadedLabel: 'Downloaded',
        noFavorites: 'No favorites',
        noFavoritesHint: 'No favorite stations yet. Long press a station to add.',
        unfavorite: 'Unfavorite',
        cannotConnectRadio: '⚠️ Cannot connect to radio service, please check network',
        stationNotPlayable: '⚠️ Station unavailable, likely a server connection issue',
        connRestrictedBackup: '⚠️ Connection restricted, backup playback activated',
        gotIt: 'Got it',
        searchTitle: 'Search',
        fuzzySearch: '🔍Fuzzy',
        aiSearch: '🔍AI',
        aiSearching: 'AI Searching...',
        appIconAlt: 'BreezeRadio icon',
        fileProtocolWarning: '⚠️ Please open this app via HTTP server (e.g. http://localhost:8080)\n\nOpening HTML file directly will cause CORS errors.',
        cacheManagerActive: 'Active Downloads',
        cacheManagerCompleted: 'Completed',
        cancelBtn: 'Cancel',
        pauseBtn: 'Pause',
        resumeBtn: 'Resume',
        progressPct: '{0}%',
        noActiveDownloads: 'No active downloads',
        helpTitle: 'Help',
        helpPlay: 'Click a station to play, click again to pause',
        helpDoubleTap: 'Double-tap the page top to scroll back to top',
        helpFavorite: 'Click ⭐ to add/remove favorites; long press favorites bar to unfavorite',
        helpSearch: 'Search by name, country, language or genre',
        helpCache: 'Click ⬇️ to cache a station for offline listening',
        helpViewToggle: 'Toggle between list and card views',
        helpLanguage: 'Filter by language, also switches the UI language',
        helpApk: '📲 Download Android app to listen anytime',
        helpClose: 'Close',
        sceneMorning: 'Morning Wake-up',
        sceneAfternoon: 'Focus Mode',
        sceneEvening: 'Evening Relax',
        sceneNight: 'Night Listening',
        sceneWeekendMorning: 'Weekend Sleep-in',
        sceneWeekendAfternoon: 'Weekend Chill',
        mineHelpTitle: '📖 Help Guide',

        showMore: 'Show More',
        helpGuideTitle: 'Help Guide',
        helpGuideSubtitle: 'Global radio aggregation tool, completely free & ad-free',
        helpSec1: '1. Getting Started',
        helpQ1: '1. How to register/login?',
        helpA1: 'Enter email and nickname, click "Start Listening".',
        helpQ2: '2. How to skip login?',
        helpA2: 'Click "Skip, just listen".',
        helpQ3: '3. How to switch language?',
        helpA3: 'Go to "Profile" page and toggle the language switch.',
        helpSec2: '2. Playing Stations',
        helpQ4: '4. How to search for stations?',
        helpA4: 'Tap "Search" at the bottom, enter keywords.',
        helpQ5: '5. How to play a station?',
        helpA5: 'Tap any station card.',
        helpQ6: '6. How to pause/resume?',
        helpA6: 'Tap the play/pause button on the top player bar.',
        helpQ7: '7. How to view station details?',
        helpA7: 'Tap the arrow at the bottom of the player bar to expand the floating page.',
        helpQ8: '8. What do the dot colors mean?',
        helpA8: '🟢Low latency  🟠Medium latency  🔴High latency  ⚪No data',
        helpSec3: '3. Managing Favorites',
        helpQ9: '9. How to add/remove favorites?',
        helpA9: 'Tap the ☆/★ button on the player bar while playing.',
        helpQ10: '10. How to view favorites?',
        helpA10: 'Switch to the "Favorites" tab at the top of the home page.',
        helpSec4: '4. Recording & Files',
        helpQ11: '11. How to record?',
        helpA11: 'Tap the download button on the station detail page and select duration.',
        helpQ12: '12. How to play recordings?',
        helpA12: 'Go to the "Record" page, tap ▶.',
        helpQ13: '13. How to export?',
        helpA13: 'Tap 💾, the system will download automatically.',
        helpQ14: '14. How to delete?',
        helpA14: 'Tap 🗑 and confirm deletion.',
        helpSec5: '5. Recommendations & History',
        helpQ15: '15. How to get recommendations?',
        helpA15: 'Listen and favorite more stations, recommendations will improve over time.',
        helpQ16: '16. How to view rankings?',
        helpA16: 'Check the top chart on the "Recommend" tab.',
        helpQ17: '17. How to view history?',
        helpA17: 'Scroll down on the "Profile" page.',
        helpSec6: '6. Interface',
        helpQ18: '18. Edge swipe effects?',
        helpA18: 'Swipe from left/right edges to close floating page or go back.',
        helpQ19: '19. How to close floating page?',
        helpA19: 'Swipe up or tap the close button.',
        helpQ20: '20. How to go back?',
        helpA20: 'System back button or edge swipe.',
        helpSec7: '7. Settings',
        helpQ21: '21. How to logout?',
        helpA21: 'Tap "Logout" at the top of the "Profile" page.',
        helpQ22: '22. How to check for updates?',
        helpA22: 'Tap "Update" on the "Profile" page.',
        helpQ23: '23. How to download APK?',
        helpA23: 'Tap "Download Android App" on the "Profile" page.',
        helpUpdated: 'Updated: 2026-07-17',
        settingsTitle: 'Settings',
        settingsVolStab: 'Volume Stabilization',
        settingsVolStabDesc: 'Auto-balance volume across stations',
        settingsAISearch: 'AI Search',
        settingsAISearchDesc: 'AI-powered station search (unlimited)',
        settingsAISearchOff: 'Switched to fuzzy search',
        settingsAutoPlay: 'Auto Play',
        settingsAutoPlayDesc: 'Auto-play on launch (returning users: most listened)',
        settingsDataSaver: 'Data Saver',
        settingsDataSaverDesc: 'Lower bitrate & animations on slow networks to save data',
        dataSaverAutoHint: 'Slow network detected. Data Saver enabled (disable in settings)',
        settingsClose: 'Close',
        vipRequired: 'VIP membership required',
        buyVip: 'Upgrade to VIP',
        aiSearchNoCredits: 'AI search disabled, switched to fuzzy search',
        settingsAbout: 'About',
        settingsHelpDesc: 'Features and usage guide',
        settingsApkDesc: 'Download Android App, listen anytime',
        settingsCheckUpdate: 'Check for Updates',
        settingsCheckUpdateDesc: 'Check for new version',
        settingsCheckUpdateChecking: 'Checking...',
        settingsCheckUpdateUpToDate: 'You\'re up to date',
        settingsCheckUpdateAvailable: 'New version v{0} available',
        settingsCheckUpdateError: 'Check failed',

        aboutTitle: 'About',
        aboutDesc: 'BreezeRadio is a global internet radio app that lets you hear the world anytime, anywhere.',
        aboutVersion: 'Version {0}',
        aboutDownloadApk: '📲 Download Android App',
        aboutFeedback: 'Feedback',
        aboutFeedbackDesc: 'If you have any feedback, email us at:',
        aboutEmail: 'philip.guorj@gmail.com',
        // === Login / Auth ===
        authSubtitle: 'HEAR THE WORLD',
        authFeatGlobal: 'Smooth Listening',
        authFeatGlobalDesc: '40,000+ stations, daily connectivity checks',
        authFeatOffline: 'Record & Play',
        authFeatOfflineDesc: 'Download stations for offline listening',
        authFeatVolStab: 'Volume Stabilization',
        authFeatVolStabDesc: 'Auto-balance volume across stations for a smoother listen',
        authFeatRecommend: 'Smart Recommendations',
        authFeatRecommendDesc: 'AI learns your habits, recommends stations you\'ll love',
        authHowTo: 'Get Started',
        authStepName: 'Enter Name',
        authStepEmail: 'Enter Email',
        authStepDone: 'Start Listening',
        authNameLabel: 'Your Name',
        authNamePlaceholder: 'Choose a name you like',
        authEmailLabel: 'Email',
        authEmailPlaceholder: 'Sync favorites & personalized recommendations across devices',
        authStart: 'Start Listening',
        authSkip: 'Skip, let me listen first',
        authLoggingIn: 'Logging in...',
        authSuccess: 'Logged in!',
        authSuccessMsg: 'Welcome {0}! Favorites synced',
        settingsAccount: 'Account',
        settingsAccountLogin: 'Login',
        settingsAccountDesc: 'Sync favorites across devices',
        settingsAccountLoggedIn: 'Logged in',
        settingsAccountLogout: 'Logout',
        settingsAccountDelete: 'Delete Account',
        settingsAccountDeleteConfirm: 'Delete account? All data will be removed',
        settingsNoAccount: 'Not logged in',
        settingsAccountEmail: 'Email',
        settingsAccountNickname: 'Nickname',
        settingsAccountFirstLogin: 'First login',
        settingsAccountLastLogin: 'Last login',
        settingsNicknameEdit: 'Edit',
        settingsNicknameSave: 'Save',
        settingsNicknameCancel: 'Cancel',
        settingsNicknamePlaceholder: 'Enter new nickname',
        settingsNicknameSaved: 'Nickname updated',
        settingsNicknameSaveError: 'Update failed',
        settingsAILocalModel: 'Local Model',
        settingsAILocalModelDesc: 'Use your own API for AI search',
        settingsAILocalEndpoint: 'API Endpoint',
        settingsAILocalEndpointPlaceholder: 'https://api.openai.com/v1',
        settingsAILocalKey: 'API Key',
        settingsAILocalKeyPlaceholder: 'sk-...',
        settingsAILocalVerify: 'Verify',
        settingsAILocalVerifying: 'Verifying...',
        settingsAILocalVerified: 'Verified ✓',
        settingsAILocalFailed: 'Verification failed, check config',
        settingsLoginRequired: 'Please login first',
        authLoggedInAs: 'Logged in as',
        authSyncDesc: 'Favorites are synced to the cloud — restored when logging in on another device',
        settingsSyncModeTitle: 'Sync Mode',
        settingsSyncModeUpload: '☁️ Upload to Cloud',
        settingsSyncModeUploadDesc: 'Replace cloud favorites with local',
        settingsSyncModeDownload: '💻 Download to Local',
        settingsSyncModeDownloadDesc: 'Merge cloud favorites into local',
        settingsSyncModeBoth: '🔄 Bidirectional Merge',
        settingsSyncModeBothDesc: 'Upload then download & merge',
        settingsSyncFav: 'Sync Favorites',
        settingsSyncFavProgress: 'Syncing...',
        settingsSyncFavUpload: 'Uploading favorites...',
        settingsSyncFavUploaded: 'Uploaded {0}',
        settingsSyncFavMerged: 'Merged {0}',
        settingsSyncFavUpToDate: 'Up to date',
        settingsSyncFavError: 'Sync failed, please retry later',
        welcomeBack: 'Welcome back, {0}',
        welcomeAutoEnter: 'Entering',
        historyTitle: 'My Listening',
        historySubtitle: 'Most listened stations',
        historyNoData: 'No listening history yet',
        historyLoading: 'Loading...',
        historyLoadError: 'Load failed',
        historyTotalDuration: 'Total {0}',
        listeningRanking: 'Most Listened',
        bottomRanking: 'Hot',
        bottomRecommend: 'Sug',
        bottomFavorites: 'Fav',
        noRecommendData: 'No recommendations yet, listen and favorite more stations',
        noStationPlaying: 'Play a station first to get similar recommendations',
        recommendTitle: 'Recommended',
        recommendNearby: 'Popular Nearby',
        recommendPersonal: 'For You',
        viewAll: 'View All',
        allScenePlaylists: '🎵 All Scene Playlists',
        searchDiscoverMore: '🔍 Search to discover more',
        // Scene playlist label translations
        plLabel: {
            morning: 'Morning Boost',
            morningDesc: 'Fresh light music to start your energized day',
            work: 'Deep Focus',
            workDesc: 'Instrumental electronic music for concentration',
            commute: 'Commute Vibes',
            commuteDesc: 'Upbeat pop to make commuting fun',
            afternoon: 'Afternoon Break',
            afternoonDesc: 'Jazz & light music for a midday recharge',
            relax: 'Home Relaxation',
            relaxDesc: 'Soothing ambient music for a cozy home',
            evening: 'Evening Chill',
            eveningDesc: 'R&B & soul for a slow-paced evening',
            reading: 'Reading Companion',
            readingDesc: 'Classical & piano for immersive reading',
            cooking: 'Kitchen Time',
            cookingDesc: 'Cheerful folk to make cooking more fun',
            nightWalk: 'Night Walk',
            nightWalkDesc: 'Lo-fi & ambient electronic for solo night walks',
            moonlight: 'Moonlight Sip',
            moonlightDesc: 'Late-night jazz & piano, enjoy solitude under the moon',
            deepNight: 'Late Night Companion',
            deepNightDesc: 'Soothing radio for those who can\'t sleep',
            shopping: 'Shopping Spree',
            shoppingDesc: 'Energetic pop for your shopping soundtrack',
            dining: 'Dinner with Friends',
            diningDesc: 'Jazz & pop mix for a lively dinner gathering',
            sunny: 'Sunny Day Out',
            sunnyDesc: 'Sunny pop for a beautiful day',
            rainy: 'Rainy Day Listen',
            rainyDesc: 'Piano & folk, listen to the rain and relax',
            train: 'Train Journey',
            trainDesc: 'Folk & blues, the perfect train window soundtrack',
            stargazing: 'Stargazing',
            stargazingDesc: 'Space ambient music for gazing at the stars',
            camping: 'Camping Night',
            campingDesc: 'Folk guitar, the perfect campfire companion',
            dateNight: 'Date Night',
            dateNightDesc: 'Romantic R&B for a perfect date atmosphere',
            night: 'Midnight Radio',
            nightDesc: 'Quiet ambient music',
            weekend_morning: 'Weekend Morning',
            weekend_morningDesc: 'Lazy weekend morning vibes',
            weekend_afternoon: 'Weekend Afternoon',
            weekend_afternoonDesc: 'Relaxed weekend afternoon',
        },
        // === Station Register ===
        stationRegister: 'Register',
        stationRegisterTitle: 'Register',
        stationRegisterDesc: 'Submit info for stations you want to add',
        // === Station Register Page ===
        stationRegisterPageTitle: 'Station Registration - BreezeRadio',
        stationRegisterCancel: 'Cancel',
        stationRegisterTitlePrefix: 'Station Information',
        stationRegisterName: 'Station Name',
        stationRegisterUrl: 'Stream URL',
        stationRegisterUrlHint: 'Directly playable audio stream URL (MP3/AAC/OGG, etc.)',
        stationRegisterHomepage: 'Homepage URL',
        stationRegisterFavicon: 'Favicon URL',
        stationRegisterSubmit: 'Submit',
        stationRegisterNameRequired: 'Please fill in the station name',
        stationRegisterUrlRequired: 'Please fill in the stream URL',
        stationRegisterUrlInvalid: 'The stream URL must start with http:// or https://',
        stationRegisterChecking: 'Checking...',
        stationRegisterUrlStatusChecking: '⏳ Checking...',
        stationRegisterUrlStatusOk: 'Stream URL is available',
        stationRegisterUrlStatusError: 'Unable to connect to this stream URL, please confirm the URL is correct',
        stationRegisterUrlStatusErrorTimeout: 'Check timed out, please confirm the URL is correct',
        stationRegisterSubmitError: 'Submission failed, please try again later',
        stationRegisterNetworkError: 'Network error',
        stationRegisterSubmitBtn: 'Submit Registration',
        stationRegisterSubmitSuccessTitle: 'Submission Successful!',
        stationRegisterSubmitSuccess: 'Thank you for your contribution, the station information has been submitted for review.',
        stationRegisterSubmissionId: 'Submission ID:',
        stationRegisterResultHint: 'After approval, it will be officially included in the BreezeRadio database.',
        stationRegisterBackHome: 'Back to Home',
        stationRegisterContinue: 'Continue Registration',
        stationRegisterCountry: 'Country/Region',
        stationRegisterLanguage: 'Language',
        stationRegisterTimezone: 'Timezone',
        stationRegisterTimezoneHint: 'Timezone of the station for calculating broadcast time',
        stationRegisterCodec: 'Codec',
        stationRegisterBitrate: 'Bitrate (kbps)',
        stationRegisterTags: 'Tags',
        stationRegisterDescription: 'Description',
        stationRegisterSubmitter: 'Your Name',
        stationRegisterSubmitterHint: 'For notification of review results only',
        stationRegisterSubmitterNamePlaceholder: 'Anonymous',
        stationRegisterSubmitterEmail: 'Email',
        stationRegisterNamePlaceholder: 'e.g. BBC World Service',
        stationRegisterUrlPlaceholder: 'https://stream.example.com/live.mp3',
        stationRegisterHomepagePlaceholder: 'https://www.example.com',
        stationRegisterFaviconPlaceholder: 'https://www.example.com/logo.png',
        stationRegisterTagsPlaceholder: 'news, talk, music, rock, jazz',
        stationRegisterDescriptionPlaceholder: 'Briefly describe the characteristics and programs of this station...',
        stationRegisterInfo: 'Thank you for recommending a station to BreezeRadio! Please fill in the station information, and we will verify and include it in the database. Fields with  are required.',
        stationRegisterBroadcastTime: 'Broadcast Time',
        stationRegisterExtraInfo: 'Additional Information',
        stationRegisterBroadcastStart: 'Broadcast Start Time',
        stationRegisterBroadcastEnd: 'Broadcast End Time',
        stationRegisterBroadcastStartHint: 'Daily broadcast start time (local timezone)',
        stationRegisterBroadcastEndHint: 'Daily broadcast end time (local timezone)',
        stationRegisterTagsHint: 'Multiple tags separated by commas',
        selectPlaceholder: '-- Please select --',
        selectAutoDetect: '-- Auto detect --',
        optional: '(optional)',
        // === Timer ===
        timer1: '1 min',
        timer15: '15 min',
        timer30: '30 min',
        timer45: '45 min',
        timer60: '60 min',
        selectTimer: 'Delay Stop',
        startTimer: 'Set Duration',
        timerStarted: 'Auto stop after {0} minutes',
        timerComplete: 'mm:ss to stop',
        timerTriggered: 'Sleep timer ended, playback stopped',
        settingsTimer: 'Timer',
        settingsTimerDesc: 'Auto stop playback on timer',
        // === View Toggle ===
        settingsViewToggle: 'Card View',
        settingsViewToggleDesc: 'Toggle card/list view',
        // === About Description ===
        aboutDescFull: 'BreezeRadio is an easy-to-use global internet radio app that lets you listen to the world anytime, anywhere.',
        aboutFeaturesTitle: '🌍 Key Features',
        aboutFeature1: 'Global Radio: 40,000+ stations from 50+ countries, 15+ languages',
        aboutFeature2: 'High Quality Audio: Supports HLS and MP3 streaming',
        aboutFeature3: 'Background Playback: Lock screen and notification controls',
        aboutFeature4: 'Favorites: One-click to save your favorite stations',
        aboutFeature5: 'Volume Stabilization: Smart volume equalization',
        aboutFeature6: 'Auto Gain Control (AGC): Smart volume adjustment, protects hearing',
        aboutFeature7: 'Multi-language Search: Filter by language/region',
        aboutUITitle: '🎨 Interface',
        aboutUI1: 'Material Design style, clean and intuitive',
        aboutUI2: 'Dark blue theme, comfortable for night use',
        aboutUI3: 'Bilingual UI (Chinese & English)',
        aboutUI4: 'Offline Cache: Auto-use built-in stations when server is down',
        aboutReliabilityTitle: '🛡 Reliability',
        aboutReliability1: 'Server Health Monitoring: Auto-detect server status',
        aboutReliability2: 'Offline Shell Cache: Service Worker caches app interface',
        aboutReliability3: 'Smart Fallback: Auto-switch to browser language detection when server unavailable',
        // === Share ===
        shareTextZh: '分享一个很棒的电台给你：【',
        shareTextEn: 'Share a great station with you: 【',
        shareLinkCopied: 'Link copied, share it with your friends!',
        shareNoStation: 'No station playing',
        // === Exit Confirm ===
        exitConfirmTitle: 'Stop Listening?',
        exitConfirmDesc: 'Swipe again to exit BreezeRadio',
        exitConfirmHint: 'Swipe to confirm exit',
        // === Station Player Page (浮动播放详情页) ===
        sppInfo: 'Info',
        sppNow: 'Now Playing',
        sppDesc: 'Description',
        sppSimilar: 'Similar Stations',
        sppPlay: 'Play',
        sppPause: 'Pause',
        sppRecord: 'Record',
        sppRecording: 'Recording',
        sppRecorded: 'Recorded',
        sppDownload: 'Download',
        sppStopDownload: 'Stop Download',
        sppCached: 'Cached',
        sppShare: 'Share',
        sppFav: 'Favorite',
        sppLoading: 'Loading…',
        sppNoSimilar: 'No similar stations',
        sppUnknown: 'Station',
        // === EPG 规则合成标签 ===
        epgMorningNews: 'Morning News',
        epgNoonNews: 'Noon News',
        epgEveningNews: 'Evening News',
        epgNewsStation: 'News Station',
        epgMorningMusic: 'Morning Music',
        epgEveningMusic: 'Evening Music',
        epgNightMusic: 'Night Music',
        epgMusicStation: 'Music Station',
        epgSportsStation: 'Sports Station',
        epgMorningReligious: 'Morning Worship',
        epgReligiousStation: 'Religious Station',
        epgMorningEducation: 'Morning Learning',
        epgEducationStation: 'Education Station',
        epgTrafficStation: 'Traffic Station',
        epgFinanceStation: 'Finance Station',
        epgCultureStation: 'Culture Station',
        epgGeneralStation: 'General Station',
        epgMorningProgram: 'Morning Program',
        epgAfternoonProgram: 'Afternoon Program',
        epgEveningProgram: 'Evening Program',
        epgNightProgram: 'Night Program',
        epgRadioStation: 'Radio Station',
        // === New UI: Tab & Category Labels ===
        tabRecommend: 'Recomm',
        tabFavorites: 'Favor',
        tabNews: 'News',
        tabMusic: 'Music',
        tabOthers: 'Others',
        tabDiscover: 'World',
        tabExplore: 'Explore',
        noNewsStation: 'No news stations',
        noMusicStation: 'No music stations',
        speechRateSlow: 'Slow',
        speechRateMedium: 'Med.',
        speechRateFast: 'Fast',
        speechRateUnknown: 'Rate unknown',
        speechRateTitle: 'Speech rate (syllables/min)',
        exploreRegion: 'Region',
        exploreLanguage: 'Language',
        exploreCategory: 'Category',
        exploreKeyword: 'Keyword',
        exploreSelectCountry: 'Select Country',
        exploreSelectState: 'Select State',
        exploreSearch: 'Search',
        exploreAll: 'All',
        exploreNews: 'News',
        exploreTalk: 'Talk',
        exploreMusic: 'Music',
        exploreEconomy: 'Economy',
        exploreTech: 'Tech',
        exploreCulture: 'Culture',
        exploreSports: 'Sports',
        exploreEntertainment: 'Entertainment',
        exploreReligious: 'Religious',
        exploreGeneral: 'General',
        explorePlaceholder: 'Station name or tag...',
        exploreLoading: 'Searching...',
        exploreNoResults: 'No stations found, try different filters',
        exploreFailed: 'Search failed, please retry',
        exploreResultCount: '{0} results',
        exploreStateUnlimited: 'All states',
        catHot: 'Global Hot',
        catLocalHot: 'Local Hot',
        newStations: 'New Stations',
        catNews: 'News',
        catPop: 'Pop',
        catClassical: 'Classical',
        catJazz: 'Jazz & Blues',
        catRock: 'Rock',
        catElectronic: 'Electronic',
        catAmbient: 'Ambient',
        catOldies: 'Oldies',
        genrePop: 'Pop',
        genreRock: 'Rock',
        genreJazz: 'Jazz',
        genreClassical: 'Classical',
        genreElectronic: 'Electronic',
        genreAmbient: 'Ambient',
        genreCountry: 'Country',
        genreLatin: 'Latin',
        genreHiphop: 'Hip Hop',
        genreOtherMusic: 'Other Music',
        viewAll: 'View All ›',
        noFavStation: 'No favorite stations yet',
        favMusic: 'Music',
        favNews: 'News',
        favOther: 'Other',
        noNewsStation: 'No news stations found',
        noOthersStation: 'No other stations',
        noLocalStation: 'No local stations found',
        grpNews: '📰 News',
        grpTalk: '💬 Talk',
        grpMusicAll: '🎵 Music',
        grpEconomy: '💰 Economy',
        grpTechnology: '💻 Tech',
        grpCulture: '🎭 Culture',
        grpSports: '⚽ Sports',
        grpEntertainment: '🎬 Entertainment',
        grpReligious: '🙏 Religious',
        grpGeneral: '📡 Miscellaneous',
        stationUnit: ' stn',
        recTitle: 'Recordings',
        recCount: '{0} files',
        recEmpty: 'No recordings yet',
        recConfirmDelete: 'Are you sure you want to delete this recording?',
        recConfirmDeleteCache: 'Are you sure you want to delete this download cache?',
        recDeleted: 'Recording deleted',
        recCacheDeleted: 'Cache deleted',
        recDeleteFailed: 'Delete failed',
        recExportFile: 'Export file',
        recSaveToFile: 'Save to file',
        recDeleteBtn: 'Delete',
        recPlayPauseBtn: 'Play/Pause',
        recUnknownStation: 'Unknown Station',
        recBadgeCache: 'Cache',
        allDates: 'All Dates',
        allStations: 'All Stations',
        clear: 'No Filter',
        clearSelection: 'Clear Selection',
        batchPlay: 'Batch Play',
        recCacheDataUnavailable: 'Cache data unavailable',
        recExportNotSupported: 'This cache is not supported for export',
        recReadCacheFailed: 'Failed to read cache',
        recReadCacheError: 'Cannot read cache',
        recDbOpenFailed: 'Failed to open database',
        minePgTitle: 'My Profile',
        mineAccount: 'Account',
        mineLang: 'Language',
        mineSync: '☁️ Sync Favorites',
        mineHistory: '📋 Listening History',
        mineTimer: '⏱ Sleep Timer',
        mineTheme: '🎨 Theme',
        mineUpdate: '🔄 Update',
        mineDownload: '📲 Download Android App',
        mineAbout: 'ℹ️ About',
        checkUpdate: 'Check for Updates',
        mineAccountUser: 'User',
        mineAccountLogout: 'Logout',
        mineAccountNicknameLabel: 'Nickname:',
        mineAccountFirstLogin: '📅 First login: ',
        mineAccountLastLogin: '📅 Last login: ',
        mineAccountNotLoggedIn: 'Not logged in',
        mineAccountLoginRegister: 'Login / Register',
        mineSyncMode: 'Sync Mode',
        mineSyncUpload: 'Upload',
        mineSyncUploadDesc: 'Upload local to cloud',
        mineSyncDownload: 'Download',
        mineSyncDownloadDesc: 'Download cloud to local',
        mineSyncBoth: 'Both',
        mineSyncBothDesc: 'Bidirectional merge sync',
        mineSyncImmediately: 'Sync Now',
        mineListeningLoading: 'Loading...',
        mineListeningNone: 'No listening history',
        mineListeningFailed: 'Load failed',
        mineListeningUnknownStation: 'Unknown Station',
        mineTimer15: '15 Min',
        mineTimer30: '30 Min',
        mineTimer45: '45 Min',
        mineTimer60: '60 Min',
        checkUpdateHint: 'Click to check for new version',
        downloadAppName: 'Download BreezeRadio',
        downloadAppDesc: 'Download the Android app to listen anytime',
        aboutVersionStr: 'BreezeRadio v{0}',
        syncNow: 'Sync Now',
        // mine page missing en
        mineUpdateChecking: 'Checking...',
        mineUpdateDownloading: 'Downloading v{0}...',
        mineUpdateLatest: 'Up to date',
        mineUpdateFailed: 'Check failed',
        mineUpdateNewVer: 'New version v{0}',
        mineInstallNewVer: '📲 Install v{0}',
        mineInstallClick: 'Click to install',
        mineThemeLight: 'Light',
        mineThemeDark: 'Dark',
        mineThemeSystem: 'System',
        mineSyncLoginFirst: 'Please log in first',
        mineSyncUnavailable: 'Sync unavailable',
        mineSyncInProgress: 'Syncing...',
        mineSyncUploaded: 'Uploaded {0}',
        mineSyncMerged: 'Merged {0}',
        mineSyncUpToDate: 'Up to date',
        mineSyncFailed: 'Sync failed',
        localSearching: 'Local search in progress...',
        aiSearching: 'AI smart search in progress...',
        allLocalTitle: 'All Local Stations',
        noSearchResults: 'No matching stations found, try different keywords',
        searchLocalNoMatch: 'No local matches, click the "Search" button to search server database',
        searchServerSearching: 'Searching online, please wait......',
        searchBtn: 'Full DB Search',
        searchHotTags: 'Hot Tags',
        searchCategories: 'Browse Categories',
        searchStationCount: '{0} stations',
        searchEmptyHint: 'Try different keywords or browse categories',
        searchResults: 'Search Results',
        countryNames: {
            CN: 'China', US: 'United States', GB: 'United Kingdom', JP: 'Japan', KR: 'South Korea',
            FR: 'France', DE: 'Germany', RU: 'Russia', ES: 'Spain', PT: 'Portugal',
            IT: 'Italy', NL: 'Netherlands', AR: 'Argentina', BR: 'Brazil', MX: 'Mexico',
            CA: 'Canada', AU: 'Australia', NZ: 'New Zealand', IN: 'India', TH: 'Thailand',
            VN: 'Vietnam', ID: 'Indonesia', PH: 'Philippines', MY: 'Malaysia', SG: 'Singapore',
            TW: 'Taiwan', HK: 'Hong Kong', MO: 'Macau', SE: 'Sweden', NO: 'Norway',
            DK: 'Denmark', FI: 'Finland', PL: 'Poland', CZ: 'Czech Republic', AT: 'Austria',
            CH: 'Switzerland', BE: 'Belgium', IE: 'Ireland', IL: 'Israel', TR: 'Turkey',
            GR: 'Greece', ZA: 'South Africa', EG: 'Egypt', NG: 'Nigeria', KE: 'Kenya',
            UA: 'Ukraine', RO: 'Romania', HU: 'Hungary', CL: 'Chile', CO: 'Colombia',
            PE: 'Peru', VE: 'Venezuela', AE: 'UAE', SA: 'Saudi Arabia',
            PK: 'Pakistan', BD: 'Bangladesh', LK: 'Sri Lanka', MM: 'Myanmar',
            KH: 'Cambodia', LA: 'Laos', MN: 'Mongolia', NP: 'Nepal', KZ: 'Kazakhstan',
            UZ: 'Uzbekistan', IR: 'Iran', IQ: 'Iraq', JO: 'Jordan',
            LB: 'Lebanon', MA: 'Morocco', TN: 'Tunisia', DZ: 'Algeria',
            HR: 'Croatia', RS: 'Serbia', BG: 'Bulgaria', SK: 'Slovakia',
            SI: 'Slovenia', LT: 'Lithuania', LV: 'Latvia', EE: 'Estonia',
            IS: 'Iceland', LU: 'Luxembourg', MT: 'Malta', CY: 'Cyprus',
            XX: 'Other'
        },
    }
};

// ============ 语言管理 ============

function getLanguage() {
    var stored = localStorage.getItem('radioLanguage');
    if (stored) return stored;
    // 首次访问 → 自动检测浏览器语言
    var lang = navigator.language || navigator.userLanguage || 'zh';
    lang = lang.toLowerCase().replace(/-.+$/, '');
    if (lang === 'zh' || lang === 'zh-cn' || lang === 'zh-hans') return 'zh';
    return 'en';
}

/**
 * 使用服务端 Geo 推荐语言（异步）
 * 仅在没有用户保存的语言偏好时调用
 * @param {function} callback - 回调函数，传入 'zh' 或 'en'
 */
function getGeoUiLanguage(callback) {
    if (typeof callback !== 'function') return;
    // 如果有本地保存的偏好，直接用
    var stored = localStorage.getItem('radioLanguage');
    if (stored) { callback(stored); return; }

    var apiBase = (typeof window.API_BASE_URL !== 'undefined' ? window.API_BASE_URL : '') + '/api/v1/geo/language';
    var xhr = new XMLHttpRequest();
    xhr.open('GET', apiBase, true);
    xhr.timeout = 3000;
    xhr.onload = function() {
        try {
            var data = JSON.parse(xhr.responseText);
            if (data && data.language_code) {
                // language_code 是电台字段（如 'zh', 'ja'），映射到 UI 语言
                var uiLang = (data.language_code === 'zh') ? 'zh' : 'en';
                callback(uiLang);
                return;
            }
        } catch(e) {}
        callback('en');
    };
    xhr.onerror = function() { callback('en'); };
    xhr.ontimeout = function() { callback('en'); };
    xhr.send();
}

function setLanguage(lang) {
    localStorage.setItem('radioLanguage', lang);
    applyTranslations(lang);
    // 通知原生端（如果有的话）
    if (window.RadioPlayer) {
        window.RadioPlayer.setAppName(t('appTitle'));
    }
    // 发射语言切换事件
    if (window.eventBus) {
        window.eventBus.emit('language-changed', lang);
    }
}

function toggleLanguage() {
    const current = getLanguage();
    const next = current === 'zh' ? 'en' : 'zh';
    setLanguage(next);
    // 更新按钮文字为"切换到某语言"
    const btn = document.getElementById('langSwitchBtn');
    if (btn) btn.textContent = t('langSwitch');
}

function t(key) {
    const lang = getLanguage();
    let text = (translations[lang] && translations[lang][key]) || translations['zh'][key] || key;
    // 支持占位符：t('key', arg1, arg2) → 替换 {0}, {1} ...
    for (let i = 1; i < arguments.length; i++) {
        text = text.replace('{' + (i-1) + '}', arguments[i]);
    }
    return text;
}

// 翻译场景歌单标签：tPlaylist('morning') → '晨间唤醒'，tPlaylist('morning', 'Desc') → '清新轻音乐...'
function tPlaylist(key, suffix) {
    suffix = suffix || '';
    const lang = getLanguage();
    const map = (translations[lang] && translations[lang].plLabel) || translations['zh'].plLabel || {};
    return map[key + suffix] || key;
}

// ============ 应用翻译到 UI ============

function applyTranslations(lang) {
    const t = translations[lang] || translations['zh'];
    let el;
    
    // 应用标题
    el = document.querySelector('.header-title');
    if (el) { el.textContent = t.appTitle; el.style.fontSize = lang === 'en' ? '21px' : ''; }
    
    // 页面标题
    document.title = t.appTitle;

    // Meta 描述
    var metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) metaDesc.content = t.appTitle + ' - ' + t.appDesc;
    
    // 搜索框占位符
    el = document.getElementById('searchInput');
    if (el) el.placeholder = t.searchPlaceholder;
    
    // 底部语言溢出菜单"全部"按钮（随界面语言翻译）
    el = document.querySelector('#bottomFilterOverflowMenu .filter-btn[data-lang="all"]');
    if (el) el.textContent = t.filterAll;

    // 底部滚动文字
    el = document.getElementById('stationMarquee');
    if (el) {
        if (el.classList.contains('stopped')) {
            el.textContent = t.nowPlaying + t.noStation;
        } else if (window.currentStationIndex >= 0 && window.stations && window.stations[window.currentStationIndex]) {
            // 重启滚动字幕，立即更新翻译并重新开始滚动动画
            if (window.startMarquee) {
                window.startMarquee(window.stations[window.currentStationIndex].name);
            }
        }
    }

    // 顶部搜索框占位文字
    el = document.getElementById('topSearchInput');
    if (el) el.placeholder = t.searchPlaceholder;

    // 品牌横幅
    el = document.getElementById('brandBanner');
    if (el) {
        var leftEl = el.querySelector('.brand-left');
        var rightEl = el.querySelector('.brand-right');
        if (leftEl) leftEl.textContent = t.brandLeft;
        if (rightEl) rightEl.textContent = t.brandRight;
    }

    // 迷你播放条空闲文案（未播放时）
    el = document.getElementById('sppMiniText');
    if (el && !document.getElementById('playIcon').classList.contains('playing')) {
        el.textContent = t.miniBrand || (lang === 'en' ? 'Breeze Radio Hear the World' : '寰宇听风，畅听世界');
    }

    el = document.getElementById('bottomSearchBtn');
    if (el) el.title = t.searchTitle;



    // 底部语言按钮：由 updateLangFilterButton 根据当前筛选状态动态更新
    if (typeof window.updateLangFilterButton === 'function') {
        window.updateLangFilterButton();
    } else {
        el = document.getElementById('bottomFilterOverflowBtn');
        if (el) el.textContent = t.moreLanguages + ' ▾';
    }

    el = document.getElementById('bottomViewToggleBtn');
    if (el) el.textContent = t.viewToggle;

    el = document.getElementById('bottomCacheManagerBtn');
    if (el) el.title = t.cacheManager;

    el = document.getElementById('bottomStationRegisterBtn');
    if (el) el.textContent = t.stationRegister;

    el = document.getElementById('bottomFavFilterBtn');
    if (el) el.textContent = t.myFilter;

    el = document.getElementById('bottomPrefSortBtn');
    if (el) el.textContent = t.prefSort;

    el = document.querySelector('#bottomFilterOverflowMenu .filter-overflow-header');
    if (el) el.textContent = t.moreLanguages;

    // 加载状态文字
    el = document.querySelector('#stationList .loading p');
    if (el) el.textContent = t.loading;

    // 帮助按钮 title
    el = document.getElementById('helpBtn');
    if (el) el.title = t.helpTitle;

    // 设置按钮
    el = document.getElementById('settingsBtn');
    if (el) { el.textContent = (t.settingsTitle || '设置'); el.title = t.settingsTitle; }

    // 排行按钮
    el = document.getElementById('bottomRankingBtn');
    if (el) el.textContent = t.bottomRanking || '热门';

    // 推荐按钮
    el = document.getElementById('bottomRecommendBtn');
    if (el) el.textContent = t.bottomRecommend || '推荐';

    // 收藏按钮
    el = document.getElementById('bottomFavBtn');
    if (el) el.textContent = t.bottomFavorites || '收藏';

    // 底部导航栏按钮
    el = document.getElementById('navHome');
    if (el) el.querySelector('.nav-label').textContent = t.navHome || '主页';
    el = document.getElementById('navSearch');
    if (el) el.querySelector('.nav-label').textContent = t.navSearch || '搜索';
    el = document.getElementById('navRecording');
    if (el) el.querySelector('.nav-label').textContent = t.navRecording || '下载';
    el = document.getElementById('navMine');
    if (el) el.querySelector('.nav-label').textContent = t.navMine || '设置';
    el = document.getElementById('navMine');
    if (el) el.querySelector('.nav-icon').textContent = t.navMineIcon || '⚙️';

    // ===== 分类标签栏 =====
    var tabKeys = {tabRecommend:'recommend',tabFavorites:'favorites',tabNews:'news',tabMusic:'music',tabExplore:'explore'};
    Object.keys(tabKeys).forEach(function(key) {
        var cat = tabKeys[key];
        el = document.querySelector('.category-tab[data-category="' + cat + '"]');
        if (el) el.textContent = t[key] || el.textContent;
    });

    // ===== 搜索页 =====
    el = document.getElementById('searchPageInput');
    if (el) el.placeholder = t.searchPlaceholder;
    el = document.getElementById('searchFullDbBtn');
    if (el) el.textContent = t.searchBtn || '全库搜索';

    // ===== 录音页 =====
    el = document.getElementById('recordingPageTitle');
    if (el) el.textContent = t.recTitle || '录音文件';
    el = document.getElementById('recordingEmptyText');
    if (el) el.textContent = t.recEmpty || '暂无录音文件';

    // ===== 我的页 =====
    el = document.getElementById('minePageTitle');
    if (el) el.textContent = t.minePgTitle || '我的';
    // 配色方案选项
    var themeLabels = document.querySelectorAll('#mineThemeOptions .radio-label');
    if (themeLabels.length >= 3) {
        themeLabels[0].textContent = t.mineThemeLight || '浅色方案';
        themeLabels[1].textContent = t.mineThemeDark || '深色方案';
        themeLabels[2].textContent = t.mineThemeSystem || '跟随系统';
    }
    el = document.getElementById('mineThemeTitle');
    if (el) el.textContent = t.mineTheme || '🎨 配色方案';
    el = document.getElementById('mineAccountTitle');
    if (el) el.textContent = t.mineAccount || '账号信息';
    el = document.getElementById('mineLangTitle');
    if (el) el.textContent = t.mineLang || '语言选择';
    el = document.getElementById('mineSyncTitle');
    if (el) el.textContent = t.mineSync || '☁️ 同步收藏';
    // 立即同步按钮
    var syncBtn = document.querySelector('#mineSyncBody > button');
    if (syncBtn) syncBtn.textContent = t.mineSyncImmediately || '立即同步';
    el = document.getElementById('mineHistoryTitle');
    if (el) el.textContent = t.mineHistory || '📋 收听历史';
    el = document.getElementById('mineTimerTitle');
    if (el) el.textContent = t.mineTimer || '⏱ 定时关闭';
    el = document.getElementById('mineUpdateTitle');
    if (el) el.textContent = t.mineUpdate || '🔄 版本更新';
    el = document.getElementById('mineUpdateRowDesc');
    if (el) el.textContent = t.checkUpdateHint || '点击检查新版本';
    el = document.getElementById('mineAboutVersion');
    if (el) el.textContent = (t.aboutVersionStr || '寰宇听风 v{0}').replace('{0}', window.CURRENT_APP_VER || '3.29.0');
    el = document.getElementById('mineAboutEmail');
    if (el) el.textContent = t.aboutEmail || '';
    el = document.getElementById('mineAboutTitle');
    if (el) el.textContent = t.mineAbout || 'ℹ️ 关于';
    el = document.getElementById('mineHelpTitle');
    if (el) el.textContent = t.mineHelpTitle || '📖 使用帮助';
    // "检查更新"文字（在版本更新 card 中）
    var updateCheckEl = document.querySelector('#mineUpdateCard .mine-card-body > div > div > div:first-child');
    if (updateCheckEl) updateCheckEl.textContent = t.checkUpdate || '检查更新';

    // 图标 alt 文字
    el = document.getElementById('playIcon');
    if (el) el.alt = t.appIconAlt;

    // ===== 浮动播放详情页（SPP）标签 =====
    el = document.getElementById('sppMetaLabel');
    if (el) el.textContent = t.sppInfo;
    el = document.getElementById('sppDescLabel');
    if (el) el.textContent = t.sppDesc;
    el = document.getElementById('sppNowLabel');
    if (el) el.textContent = t.sppNow || '正在播放';
    el = document.getElementById('sppRecLabel');
    if (el) el.textContent = t.sppSimilar;
    el = document.getElementById('sppFavLabel');
    if (el) el.textContent = t.sppFav;
    el = document.getElementById('sppShareLabel');
    if (el) el.textContent = t.sppShare;
    el = document.getElementById('sppLoadingText');
    if (el) el.textContent = t.sppLoading;
    el = document.getElementById('sppMiniText');
    if (el && (!el.textContent || el.textContent === '—' || el.textContent === '电台' || el.textContent === 'Station')) {
        el.textContent = t.sppUnknown;
    }
    // 动态按钮（播放/录音）随语言刷新
    if (typeof window._refreshSppLabels === 'function') window._refreshSppLabels();
    // 浮动页简介随语言重新拉取对应语种
    if (typeof window._refreshSppDesc === 'function') window._refreshSppDesc();

    // HTML lang 属性
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
}

// ============ 导出接口 ============

// 暴露到全局（兼容现有代码，让 index.html 可以直接调用 t() 等函数）
window.t = t;
window.tPlaylist = tPlaylist;
window.getLanguage = getLanguage;
window.setLanguage = setLanguage;
window.applyTranslations = applyTranslations;
window.toggleLanguage = toggleLanguage;

// 同时暴露为 window._i18n（供其他模块通过事件总线调用）
window._i18n = {
    t,
    getLanguage,
    setLanguage,
    applyTranslations
};

// ============ 自动初始化语言 ============

// 页面加载时自动初始化语言，确保登录页面立即可用
(function() {
    var lang = getLanguage();
    setLanguage(lang);
})();

// ES6 模块导出（如果需要使用 import/export，需要添加 type="module" 到 script 标签）
// export { t, getLanguage, setLanguage, applyTranslations, translations };
