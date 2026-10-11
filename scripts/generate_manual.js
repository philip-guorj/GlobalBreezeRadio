const fs = require("fs"), path = require("path");
const d = require("docx");
const { Document, Packer, Paragraph:Pa, TextRun:Tx, Table:Ta, TableRow:Tr, TableCell:Tc,
  Header:H, Footer:F, AlignmentType:AT, LevelFormat:LF, TableOfContents:TOC, HeadingLevel:HL,
  BorderStyle:BS, WidthType:WT, ShadingType:ST, PageNumber:PN, PageBreak:PB, ImageRun:IR } = d;
const I=path.join(__dirname,"..","www","icon-512.png");
const SD=path.join(__dirname,"..","_archive","other");
const SS=fs.readdirSync(SD).filter(f=>f.endsWith(".jpg")).sort().map(f=>path.join(SD,f));
const C={P:"2B579A",S:"4A90D9",A:"F5A623",B:"EBF3FC",T:"333333",G:"888888",L:"F5F5F5",B2:"CCCCCC",W:"FFFFFF"};
const OUT=path.join(__dirname,"..","releases","寰宇听风用户说明书.docx");

function h1(t){return new Pa({heading:HL.HEADING_1,children:[new Tx({text:t,bold:true,font:"Microsoft YaHei",size:32,color:C.P})]});}
function h2(t){return new Pa({heading:HL.HEADING_2,children:[new Tx({text:t,bold:true,font:"Microsoft YaHei",size:26,color:C.S})]});}
function h3(t){return new Pa({heading:HL.HEADING_3,children:[new Tx({text:t,bold:true,font:"Microsoft YaHei",size:22,color:C.T})]});}
function p(t){return new Pa({spacing:{after:120,line:360},children:[new Tx({text:t,font:"Microsoft YaHei",size:21,color:C.T})]});}
function e(){return new Pa({spacing:{after:60},children:[]});}
function b(t,l){return new Pa({numbering:{reference:"bullets",level:l||0},spacing:{after:60,line:340},children:[new Tx({text:t,font:"Microsoft YaHei",size:21,color:C.T})]});}
function pb(){return new Pa({children:[new PB()]});}
function msg(t){return new Ta({width:{size:9026,type:WT.DXA},columnWidths:[9026],
  rows:[new Tr({children:[new Tc({borders:{top:{style:BS.SINGLE,size:1,color:C.S},bottom:{style:BS.SINGLE,size:1,color:C.S},left:{style:BS.SINGLE,size:1,color:C.S},right:{style:BS.SINGLE,size:1,color:C.S}},
    width:{size:9026,type:WT.DXA},shading:{fill:C.B,type:ST.CLEAR},margins:{top:100,bottom:100,left:200,right:200},
    children:[new Pa({children:[new Tx({text:t,font:"Microsoft YaHei",size:20,color:C.P,italics:true})]})]})]})]});}
function tbl(hds,rows){const cw=Math.floor(9026/hds.length),ws=hds.map((_,i)=>i<hds.length-1?cw:9026-cw*(hds.length-1));
  const bd={style:BS.SINGLE,size:1,color:C.B2},bs={top:bd,bottom:bd,left:bd,right:bd};
  return new Ta({width:{size:9026,type:WT.DXA},columnWidths:ws,rows:[
    new Tr({children:hds.map((h,i)=>new Tc({borders:bs,width:{size:ws[i],type:WT.DXA},shading:{fill:C.P,type:ST.CLEAR},
      margins:{top:60,bottom:60,left:100,right:100},
      children:[new Pa({alignment:AT.CENTER,children:[new Tx({text:h,bold:true,font:"Microsoft YaHei",size:20,color:C.W})]})]}))}),
    ...rows.map((r,ri)=>new Tr({children:r.map((c,ci)=>new Tc({borders:bs,width:{size:ws[ci],type:WT.DXA},
      shading:{fill:ri%2===0?C.W:C.L,type:ST.CLEAR},margins:{top:40,bottom:40,left:100,right:100},
      children:[new Pa({children:[new Tx({text:c,font:"Microsoft YaHei",size:19,color:C.T})]})]}))}))]});}

function im(file,w,cap){const r=[new Pa({alignment:AT.CENTER,spacing:{before:120,after:60},
  children:[new IR({type:"jpeg",data:fs.readFileSync(file),
    transformation:{width:Math.round(w*914400),height:Math.round(w*914400*0.5625)},
    altText:{title:cap||"",description:cap||"",name:cap||""}})]})];
  if(cap)r.push(new Pa({alignment:AT.CENTER,spacing:{after:200},children:[new Tx({text:cap,font:"Microsoft YaHei",size:18,color:C.G,italics:true})]}));
  return r;}

const ch=[];
function ad(){for(let a of arguments)ch.push.apply(ch,Array.isArray(a)?a:[a]);}

ad(h1("一、产品概览"));
ad(h2("1.1 寰宇听风是什么？"));
ad(p("寰宇听风（英文名 BreezeRadio）是一款专为全球广播爱好者设计的网络电台播放器。它将散布在世界各地数千个在线广播电台汇聚一处——无论是 BBC 的庄重新闻、东京 J-Wave 的流行节拍，还是巴黎的浪漫香颂，只需轻轻一点，世界的声音便在你耳边响起。"));
ad(p("寰宇听风不仅是一个 App，更是一扇通往世界的声波之窗。无论是沉浸在古典音乐的优雅中，还是追随新闻直播的脉搏，亦或是通过外语广播练习听力——每一次点击，都是一次跨越国界的声波旅行。"));
ad(e(),h2("1.2 它适合谁？"));
ad(tbl(["场景","描述"],[["🎧 通勤路上","地铁、公交、驾车，打开 App，一路有声音相伴"],["🌍 语言学习者","16 种语言实时广播，沉浸式练听力"],["🏠 居家背景音","做家务、看书、工作时的温柔背景"],["✈️ 旅行途中","收听目的地电台，支持离线缓存"],["📡 广播发烧友","探索全球精品电台，收藏最爱"]]));
ad(e(),h2("1.3 一句话总结"));
ad(msg("一个 App = 数千个全球电台 = 不限语种、不限国家、想听就听。"));
ad(e(),h2("1.4 安装方式"));
ad(h3("📱 Android 用户"),b("安装 APK 文件（约 4MB），点击即可使用"),b("推荐通过 Google Play 获取自动更新（AAB 格式）"));
ad(h3("🌐 网页版用户"),b("在浏览器中打开 https://breezeradio.com.cn 即可使用"),b("支持添加到手机桌面（PWA 渐进式网页应用）"));
ad(e(),...im(SS[0],4.5,"图：寰宇听风主界面"),pb());

ad(h1("二、快速上手"));
ad(h2("2.1 三分钟学会使用"),p("从零到听到声音，只需三步："),e());
ad(h3("第一步：打开 App"),p("启动寰宇听风，你会看到顶部蓝色的标题栏，中间是旋转的圆形图标，下方是搜索框和电台列表。"));
ad(e(),...im(SS[1],4.5,"图：启动界面 — 蓝色标题栏与搜索框"),e());
ad(h3("第二步：浏览电台"));
ad(b("左右滑动顶部[我的收藏]快捷栏，快速访问收藏的电台"),b("点击[English]按钮筛选英语电台"),b("在搜索框输入关键词进行搜索"));
ad(e(),...im(SS[2],4.5,"图：电台列表 — 点击任意卡片开始收听"),e());
ad(h3("第三步：点击收听"));
ad(p("点击任意电台卡片 → 顶部图标旋转发光 → 通知栏出现控制面板 → 锁屏显示电台信息"));
ad(e(),msg("🎉 恭喜！你已经学会使用了！"),e());
ad(...im(SS[3],4.5,"图：播放中 — 图标旋转，电台名滚动显示"),pb());

ad(h1("三、界面导览"));
ad(h2("3.1 主界面布局"));
ad(p("寰宇听风的界面设计以简洁、直观为核心理念。打开应用，你看到的就是全部——没有复杂的层级，没有隐藏的菜单。"));
ad(...im(SS[4],5,"图：主界面完整布局"),e());
ad(h2("3.2 各区域功能说明"));
ad(tbl(["区域","名称","功能"],[["🔝 顶部","标题栏 + 语言切换","App 名称；点击 EN 中英文切换"],["🎵 中部","播放/暂停图标","点击播放/暂停；播放时旋转发光"],["⭐ 横向栏","收藏快捷栏","左右滑动；点击切换；长按取消"],["🔍 搜索框","全文搜索","输入电台名/国家/语言实时匹配"],["🏷️ 标签栏","语言筛选","点击筛选；「语言 ▾」展开更多"],["📋 主区域","电台列表","点击播放；☆ 收藏；💾 下载"],["📊 底部栏","综合操作区","搜索/加载更多/语言筛选/视图切换"]]));
ad(e(),h2("3.3 两种视图模式"));
ad(p("点击底部「列表/卡片」按钮，可在列表模式和卡片模式间自由切换。"));
ad(tbl(["模式","样式","适合场景"],[["📋 列表模式","每行一个电台显示详细信息","快速浏览"],["🗂️ 卡片模式","网格排列精简短小","探索发现"]]));
ad(...im(SS[5],4.5,"图：卡片模式视图 — 网格排列，简洁美观"),pb());

ad(h1("四、功能详解"));
ad(h2("4.1 🎵 播放与暂停"));
ad(p("点击任意电台卡片即可开始播放。寰宇听风的核心体验是——零等待。点击的瞬间，ExoPlayer 引擎便开始缓冲，通常 1-3 秒内声音就会从扬声器中流出。"));
ad(p("播放时的视觉反馈："));
ad(b("顶部圆形图标开始匀速旋转，仿佛黑胶唱片在唱机上缓缓转动"));
ad(b("图标周围散发出暖金色光芒，随音频频率的强弱呼吸脉动"));
ad(b("被播放的电台卡片左侧出现蓝色竖线高亮"));
ad(b("电台名在顶部以走马灯字幕滚动显示"));
ad(p("点击同一电台第二次：暂停播放，光芒熄灭。再次点击：恢复播放，一切重焕生机。"));
ad(...im(SS[6],4.5,"图：播放状态 — 图标旋转发光，当前电台高亮"),e());

ad(h2("4.2 ⭐ 收藏电台"));
ad(p("好听的电台，不要让它溜走。点击电台卡片右侧的 ☆ 空心星标 → 变为 ★ 金色实心星 → 收藏成功。收藏的电台会立即出现在顶部的收藏快捷栏中。"));
ad(b("左右滑动浏览收藏电台"),b("点击收藏栏电台立刻切换"),b("长按弹出确认框取消收藏"));
ad(p("收藏自动排序：最近播放过的收藏电台自动移到第一位。"),e());

ad(h2("4.3 🌐 语言筛选"));
ad(p("寰宇听风支持 16 种语言的筛选，助你精准找到想听的语言电台："));
ad(tbl(["语言","按钮","典型电台"],[["🇬🇧 英语","English","BBC, NPR, Classic FM"],["🇨🇳 中文","中文","中国之声, 音乐之声"],["🇯🇵 日语","日本語","J-Wave, NHK, Tokyo FM"],["🇰🇷 韩语","한국어","KBS, MBC, EBS"],["🇫🇷 法语","Français","France Inter, RFI, NRJ"],["🇩🇪 德语","Deutsch","SWR3, WDR, Bayern 3"],["🇷🇺 俄语","Русский","Радио Маяк"],["🇪🇸 西语","Español","Cadena SER, Los 40"],["🇵🇹 葡语","Português","Antena 1, RFM"],["🇮🇹 意语","Italiano","Rai Radio 1"],["🇳🇱 荷语","Nederlands","NPO Radio 1"],["🇸🇦 阿拉伯语","العربية","BBC Arabic, MBC FM"],["🇮🇳 印地语","हिन्दी","All India Radio"]]));
ad(p("操作入口：点击底部栏的「语言 ▾」按钮。"));
ad(...im(SS[7],4.5,"图：语言筛选菜单"),e());

ad(h2("4.4 🔍 搜索电台"));
ad(p("在搜索框中输入关键词（电台名、国家、语言），应用会实时匹配。如果本地列表不够，点击「搜索更多」可以直接从远程服务器查询。"));
ad(e(),h2("4.5 💾 电台下载（离线缓存）"));
ad(p("你不在线，也能听。选择时长（15 分钟 / 30 分钟 / 1 小时）后点击下载，进度条实时显示。下载完成后卡片上出现 ✅ 已下载标记。断网后自动播放缓存版本。"));
ad(e(),h2("4.6 🌍 多语言界面"));
ad(p("点击标题栏的「EN」按钮，界面语言即刻在中英文之间切换——所有文字全部同步变化。"));
ad(e(),h2("4.7 📡 后台播放与锁屏控制"));
ad(p("一旦开始播放，即使回到桌面、锁屏、关闭 App，音乐依然在后台流淌。通知栏显示播放/暂停/停止按钮，锁屏界面自动显示播放控件，蓝牙耳机也可控制。"));
ad(e(),h2("4.8 🔊 智能音量稳定"));
ad(p("每个电台的音量天生不同。寰宇听风内置音量稳定器，实时分析响度、自动调整增益、平滑过渡，切换电台时耳朵不再需要去摸索音量键。"));
ad(e(),h2("4.9 🎨 视觉美学"));
ad(b("标题栏渐变：深海蓝 → 天蓝"),b("按钮 3D 凸起效果：月光阴影"),b("播放图标旋转动画：模拟唱片转动"));
ad(b("光芒随音频能量呼吸脉动"),b("卡片按压弹起交互动效"),b("小屏/大屏/平板全尺寸适配"));
ad(pb());

ad(h1("五、产品亮点"));
ad(h2("5.1 🚀 秒开体验"),p("从点击到出声仅需 1-3 秒。智能缓冲策略、ExoPlayer 硬件解码、网络智能路由三大技术保障。"),e());
ad(h2("5.2 🛡️ 三路容灾，坚如磐石"));
ad(p("主 URL 播放失败 → 自动重试 2 次 → 原始直连 URL → 重试 2 次 → Render 备用代理 → 重试 2 次 → 友好提示。最大化播放成功率。"),e());
ad(h2("5.3 🆓 100% 免费"),b("无广告、无内购、无会员、无隐藏收费"),e());
ad(h2("5.4 🔋 省电省流量"),b("WakeLock 智能管理"),b("100MB 自动缓存"),b("APK 仅约 4MB"),e());
ad(h2("5.5 与同类 App 对比"));
ad(tbl(["对比项","寰宇听风","其他电台 App"],[["💰 价格","完全免费","通常有广告/会员"],["🌐 全球电台","数千个精选","通常限于本地区"],["🛡️ 容灾机制","三路自动降级","多数无此功能"],["💾 离线下载","支持","少数不支持"],["🌍 多语言界面","中英双语","通常单一语言"],["📱 APK 大小","~4MB","通常 20-50MB"],["🔌 后台播放","Android 原生服务","参差不齐"]]));
ad(pb());

ad(h1("六、使用场景推荐"));
ad(h2("场景一：🎧 通勤早高峰"));
ad(p("08:00 地铁上打开 App → 08:01 筛选 English → 08:02 点击 BBC 听新闻 → 08:20 到站关闭 App 继续后台播放 → 到工位暂停。全程无需操作音量键。"));
ad(e(),h2("场景二：🌍 学英语"));
ad(p("筛选 English 分类，从 BBC World Service、NPR、Classic FM、KCRW 中选喜欢的电台，每日通勤听 30 分钟，语感自然提升。"));
ad(e(),h2("场景三：✈️ 出国旅行"));
ad(p("出发前搜索目的地国家，找到喜欢的电台下载 1 小时。飞机上开启飞行模式，播放已下载内容。"));
ad(e(),h2("场景四：🏠 周末午后"));
ad(p("打开 App → 语言筛选 Français → 点击 France Inter → 法语温柔语调流淌在房间。这就是寰宇听风想给你的时刻。"));
ad(e(),h2("场景五：技术发烧友"));
ad(p("一个请求穿越 JavaScript → Java → 网络请求 → 音频解码 → 输出渲染 五层架构，只需 1-3 秒。"));
ad(tbl(["阶段","组件","作用"],[["UI 点击","station-manager.js","playStation() 入口"],["URL 路由","stream-router.js","HLS/Direct/Proxy 判断"],["JS→Java","AudioInterface","四通道地址构建"],["播放引擎","RadioService","ExoPlayer 核心"],["容灾降级","三 URL 切换","自动重试+降级"]]));
ad(msg("从点击到出声，仅需 1-3 秒——这就是技术的浪漫。"));
ad(pb());

ad(h1("七、注意事项"));
ad(h2("7.1 ⚠️ 网络要求"),b("需要稳定网络连接"),b("下载建议在 Wi-Fi 下进行"),b("播放失败通常是网络问题"),e());
ad(h2("7.2 🔋 电池与流量"),b("播放 1 小时约 30-60MB 流量"),b("下载 30 分钟约 15-30MB"),e());
ad(h2("7.3 📱 设备兼容"),b("Android 8.0 及以上"),b("推荐 2GB RAM 以上"),b("PWA 网页版支持现代浏览器"),e());
ad(h2("7.4 🛡️ 隐私安全"),b("不收集任何个人数据"),b("不注册不登录不追踪"),b("所有数据在本地"),e());
ad(h2("7.5 📡 电台可用性"),b("部分电台可能因源站变更失效"),b("应用会定期更新列表"),e(),pb());

ad(h1("八、常见问题"));
ad(h2("Q1：点击电台没声音？"));
ad(b("检查网络连接",1),b("尝试切换其他电台",1),b("境外电台可能需代理",1),b("检查是否有其他音乐 App 占用音频",1));
ad(e(),h2("Q2：为什么有延迟？"),p("2-30 秒缓冲延迟是行业标准，取决于服务器位置和网络质量。"));
ad(e(),h2("Q3：如何彻底退出？"),b("通知栏点击「停止」"),b("暂停后从最近任务滑掉 App"));
ad(e(),h2("Q4：收藏会丢失吗？"),p("收藏数据在本地，卸载 App 后会清除。"));
ad(e());

ad(pb());
ad(new Pa({alignment:AT.CENTER,spacing:{before:600},children:[]}));
ad(new Pa({alignment:AT.CENTER,children:[new Tx({text:"寰宇听风 · 倾听世界的声音",font:"Microsoft YaHei",size:32,bold:true,color:C.P})]}));
ad(new Pa({alignment:AT.CENTER,children:[new Tx({text:"BreezeRadio \u2014 Listen to the World",font:"Arial",size:24,color:C.S,italics:true})]}));
ad(new Pa({alignment:AT.CENTER,border:{bottom:{style:BS.SINGLE,size:4,color:C.S,space:1}},children:[]}));
ad(new Pa({alignment:AT.CENTER,children:[new Tx({text:"版本 3.2.51  |  © 2026 Global Breeze Radio",font:"Microsoft YaHei",size:20,color:C.G})]}));
ad(new Pa({alignment:AT.CENTER,children:[new Tx({text:"Made with ❤️ for radio lovers everywhere.",font:"Microsoft YaHei",size:20,color:C.G})]}));

// Build the document
const doc = new Document({
  styles:{default:{document:{run:{font:"Microsoft YaHei",size:21}}},
    paragraphStyles:[
      {id:"Heading1",name:"Heading 1",basedOn:"Normal",next:"Normal",quickFormat:true,
        run:{size:32,bold:true,font:"Microsoft YaHei",color:C.P},
        paragraph:{spacing:{before:360,after:200},outlineLevel:0}},
      {id:"Heading2",name:"Heading 2",basedOn:"Normal",next:"Normal",quickFormat:true,
        run:{size:26,bold:true,font:"Microsoft YaHei",color:C.S},
        paragraph:{spacing:{before:240,after:160},outlineLevel:1}},
      {id:"Heading3",name:"Heading 3",basedOn:"Normal",next:"Normal",quickFormat:true,
        run:{size:22,bold:true,font:"Microsoft YaHei",color:C.T},
        paragraph:{spacing:{before:200,after:120},outlineLevel:2}}]},
  numbering:{config:[
    {reference:"bullets",levels:[
      {level:0,format:LF.BULLET,text:"\u2022",alignment:AT.LEFT,style:{paragraph:{indent:{left:720,hanging:360}}}},
      {level:1,format:LF.BULLET,text:"\u25E6",alignment:AT.LEFT,style:{paragraph:{indent:{left:1080,hanging:360}}}}]}]},
  sections:[
    // Cover
    {properties:{page:{size:{width:11906,height:16838},margin:{top:0,right:0,bottom:0,left:0}}},
      children:[
        new Pa({spacing:{before:2400},children:[]}),
        new Pa({alignment:AT.CENTER,spacing:{after:200},
          children:[new IR({type:"png",data:fs.readFileSync(I),transformation:{width:1371600,height:1371600},
            altText:{title:"图标",description:"App Icon",name:"App Icon"}})]}),
        new Pa({alignment:AT.CENTER,spacing:{after:100},children:[
          new Tx({text:"寰宇听风",font:"Microsoft YaHei",size:72,bold:true,color:C.P})]}),
        new Pa({alignment:AT.CENTER,spacing:{after:60},children:[
          new Tx({text:"BreezeRadio",font:"Arial",size:40,color:C.S,italics:true})]}),
        new Pa({alignment:AT.CENTER,spacing:{after:40},children:[
          new Tx({text:"让每一次点击，都通往世界的一个角落",font:"Microsoft YaHei",size:28,color:C.A})]}),
        new Pa({alignment:AT.CENTER,spacing:{after:200},
          border:{bottom:{style:BS.SINGLE,size:6,color:C.S,space:1}},children:[]}),
        new Pa({alignment:AT.CENTER,spacing:{after:60},children:[new Tx({text:"版本 3.2.51",font:"Microsoft YaHei",size:24,color:C.G})]}),
        new Pa({alignment:AT.CENTER,spacing:{after:60},children:[new Tx({text:"更新于 2026 年 5 月",font:"Microsoft YaHei",size:22,color:C.G})]}),
        new Pa({alignment:AT.CENTER,spacing:{after:60},children:[new Tx({text:"用户说明书",font:"Microsoft YaHei",size:28,bold:true,color:C.P})]}),
        new Pa({spacing:{before:2400},children:[]}),
        new Pa({alignment:AT.CENTER,children:[
          new Tx({text:"Global Breeze Radio  |  © 2026 Global Breeze Radio",font:"Microsoft YaHei",size:18,color:C.G})]})]},
    // TOC
    {properties:{page:{size:{width:11906,height:16838},margin:{top:1440,right:1440,bottom:1440,left:1440}}},
      headers:{default:new H({children:[new Pa({alignment:AT.RIGHT,
        border:{bottom:{style:BS.SINGLE,size:4,color:C.S,space:4}},
        children:[new Tx({text:"寰宇听风 · 用户说明书",font:"Microsoft YaHei",size:16,color:C.G})]})]})},
      footers:{default:new F({children:[new Pa({alignment:AT.CENTER,
        border:{top:{style:BS.SINGLE,size:2,color:C.B2,space:4}},
        children:[new Tx({text:"— 第 ",font:"Microsoft YaHei",size:16,color:C.G}),
          new Tx({children:[PN.CURRENT],font:"Microsoft YaHei",size:16,color:C.G}),
          new Tx({text:" 页 —",font:"Microsoft YaHei",size:16,color:C.G})]})]})},
      children:[
        new Pa({spacing:{after:400},alignment:AT.CENTER,children:[
          new Tx({text:"目  录",font:"Microsoft YaHei",size:36,bold:true,color:C.P})]}),
        new TOC("目录",{hyperlink:true,headingStyleRange:"1-3"})]},
    // Main content
    {properties:{page:{size:{width:11906,height:16838},margin:{top:1440,right:1440,bottom:1440,left:1440}}},
      headers:{default:new H({children:[new Pa({alignment:AT.RIGHT,
        border:{bottom:{style:BS.SINGLE,size:4,color:C.S,space:4}},
        children:[new Tx({text:"寰宇听风 · 用户说明书",font:"Microsoft YaHei",size:16,color:C.G})]})]})},
      footers:{default:new F({children:[new Pa({alignment:AT.CENTER,
        border:{top:{style:BS.SINGLE,size:2,color:C.B2,space:4}},
        children:[new Tx({text:"— 第 ",font:"Microsoft YaHei",size:16,color:C.G}),
          new Tx({children:[PN.CURRENT],font:"Microsoft YaHei",size:16,color:C.G}),
          new Tx({text:" 页 —",font:"Microsoft YaHei",size:16,color:C.G})]})]})},
      children: ch } ]
});

Packer.toBuffer(doc).then(buf=>{fs.writeFileSync(OUT,buf);console.log("✅ 文档已生成:",OUT);}).catch(e=>console.error("❌ 错误:",e));
