import SwiftUI

// MARK: - 暗色主题色板
struct ColorPalette: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("色彩系统")
                .font(.headline)
                .foregroundColor(.white)
            
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 12) {
                    ColorSwatch(color: Color(hex: "08090a"), name: "页面底色", hex: "#08090a")
                    ColorSwatch(color: Color(hex: "121316"), name: "卡片背景", hex: "#121316")
                    ColorSwatch(color: Color(hex: "1a1b1e"), name: "悬浮层", hex: "#1a1b1e")
                    ColorSwatch(color: Color(hex: "222328"), name: "输入框", hex: "#222328")
                    ColorSwatch(color: Color(hex: "f0f1f2"), name: "主文字", hex: "#f0f1f2")
                    ColorSwatch(color: Color(hex: "93979b"), name: "次要文字", hex: "#93979b")
                    ColorSwatch(color: Color(hex: "52565b"), name: "弱化文字", hex: "#52565b")
                    ColorSwatch(color: Color(hex: "e53e3e"), name: "品牌红", hex: "#e53e3e")
                    ColorSwatch(color: Color(hex: "c49a3c"), name: "金琥珀", hex: "#c49a3c")
                }
            }
        }
        .padding()
    }
}

struct ColorSwatch: View {
    let color: Color
    let name: String
    let hex: String
    
    var body: some View {
        VStack(spacing: 6) {
            RoundedRectangle(cornerRadius: 8)
                .fill(color)
                .frame(width: 56, height: 56)
                .shadow(radius: 4)
            Text(name)
                .font(.caption2)
                .foregroundColor(.secondary)
            Text(hex)
                .font(.system(.caption, design: .monospaced))
                .foregroundColor(.secondary)
        }
    }
}

// MARK: - 首页推荐（电台卡片网格）
struct HomeView_Previews: PreviewProvider {
    static var previews: some View {
        NavigationStack {
            ZStack {
                Color(hex: "08090a").ignoresSafeArea()
                
                ScrollView {
                    VStack(spacing: 0) {
                        // 顶栏
                        HeaderBar()
                        
                        // Tab 导航
                        TabNavigation(selectedTab: 0)
                        
                        // 内容区
                        VStack(spacing: 0) {
                            SectionHeader(title: "猜你喜欢", icon: "🎯", showMore: true)
                            
                            StationGrid()
                            
                            SectionHeader(title: "本地热播", icon: "📌", showMore: true)
                            
                            StationGrid()
                        }
                        .padding(.top, 8)
                    }
                }
                
                // 迷你播放器
                MiniPlayer()
                    .position(x: UIScreen.main.bounds.width / 2, y: UIScreen.main.bounds.height - 120)
                
                // 底部导航
                BottomNavBar(selectedItem: 0)
                    .position(x: UIScreen.main.bounds.width / 2, y: UIScreen.main.bounds.height - 56)
            }
            .navigationTitle("")
            .navigationBarHidden(true)
        }
    }
}

// MARK: - 顶栏
struct HeaderBar: View {
    var body: some View {
        HStack {
            HStack(spacing: 8) {
                RoundedRectangle(cornerSize: CGSize(width: 6, height: 6))
                    .fill(Color(hex: "e53e3e"))
                    .frame(width: 24, height: 24)
                    .overlay(
                        Text("🐴")
                            .font(.system(size: 12))
                    )
                    .shadow(color: Color(hex: "e53e3e").opacity(0.4), radius: 4, x: 0, y: 2)
                
                Text("寰宇听风")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(.white)
            }
            
            Spacer()
            
            Text("☀️ 上午的风")
                .font(.system(size: 11))
                .foregroundColor(Color(hex: "c49a3c"))
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(Color(hex: "08090a"))
        .border(Color.white.opacity(0.07))
    }
}

// MARK: - Tab 导航
struct TabNavigation: View {
    let selectedTab: Int
    
    var body: some View {
        HStack {
            TabItem(title: "推荐", icon: "🏠", isActive: selectedTab == 0)
            TabItem(title: "收藏", icon: "⭐", isActive: selectedTab == 1)
            TabItem(title: "分类", icon: "📂", isActive: selectedTab == 2)
        }
        .border(Color.white.opacity(0.07), edges: [.bottom])
        .background(Color(hex: "08090a"))
    }
}

struct TabItem: View {
    let title: String
    let icon: String
    let isActive: Bool
    
    var body: some View {
        VStack(spacing: 4) {
            Text(icon)
                .font(.system(size: 18))
                .foregroundColor(isActive ? Color(hex: "e53e3e") : Color(hex: "52565b"))
            
            Text(title)
                .font(.system(size: 12, weight: isActive ? .semibold : .regular))
                .foregroundColor(isActive ? .white : Color(hex: "52565b"))
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 10)
        .overlay(
            Rectangle()
                .fill(Color(hex: "e53e3e"))
                .frame(height: 2.5)
                .offset(y: 38),
            alignment: .bottom
        )
    }
}

// MARK: - 栏目标题
struct SectionHeader: View {
    let title: String
    let icon: String
    let showMore: Bool
    
    var body: some View {
        HStack(spacing: 6) {
            Text(icon)
                .font(.system(size: 15))
            
            Text(title)
                .font(.system(size: 17, weight: .bold))
                .foregroundColor(.white)
            
            Spacer()
            
            if showMore {
                Text("更多 ›")
                    .font(.system(size: 12))
                    .foregroundColor(Color(hex: "52565b"))
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
    }
}

// MARK: - 电台卡片网格
struct StationGrid: View {
    let stations = [
        ("凤凰卫视资讯台", "📺", "CN", "快速", true),
        ("CCTV-13新闻伴音", "📻", "CN", "快速", false),
        ("CNR-1中国之声", "🎵", "CN", "快速", true),
        ("凤凰卫视晨间新闻", "🎤", "HK", "快速", false),
        ("RFI国际新闻", "📡", "FR", "慢速", false),
        ("BBC World Service", "🎙️", "GB", "快速", false)
    ]
    
    var body: some View {
        LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
            ForEach(stations.indices, id: \.self) { index in
                let station = stations[index]
                StationCard(
                    name: station.0,
                    icon: station.1,
                    flag: station.2,
                    speed: station.3,
                    isFavorite: station.4
                )
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 12)
    }
}

struct StationCard: View {
    let name: String
    let icon: String
    let flag: String
    let speed: String
    let isFavorite: Bool
    
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ZStack {
                RoundedRectangle(cornerRadius: 8)
                    .fill(Color(hex: "1a1b1e"))
                    .aspectRatio(1, contentMode: .fit)
                
                HStack {
                    Text(icon)
                        .font(.system(size: 22))
                    Spacer()
                    
                    if isFavorite {
                        Text("⭐")
                            .font(.system(size: 11))
                    }
                }
                .padding(8)
            }
            .overlay(
                RoundedRectangle(cornerRadius: 8)
                    .stroke(
                        isFavorite ? Color(hex: "e53e3e") : Color.white.opacity(0.07),
                        lineWidth: isFavorite ? 1.5 : 1
                    )
            )
            
            Text(name)
                .font(.system(size: 11, weight: .medium))
                .foregroundColor(.white)
                .lineLimit(2)
            
            HStack(spacing: 4) {
                Text(flag)
                    .font(.system(size: 9))
                
                SpeedBadge(isFast: speed == "快速")
                
                StatusDot(isLive: true)
            }
            .font(.system(size: 9))
            .foregroundColor(Color(hex: "52565b"))
        }
        .padding(8)
        .background(Color(hex: "121316"))
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(Color.white.opacity(0.07), lineWidth: 1)
        )
        .shadow(color: Color.black.opacity(0.3), radius: 4, x: 0, y: 2)
    }
}

struct SpeedBadge: View {
    let isFast: Bool
    
    var body: some View {
        Text(isFast ? "快速" : "慢速")
            .font(.system(size: 8, weight: .medium))
            .padding(.horizontal, 4)
            .padding(.vertical, 1)
            .background(
                isFast ? Color(hex: "e53e3e").opacity(0.15) : Color(hex: "34d399").opacity(0.15)
            )
            .foregroundColor(isFast ? Color(hex: "ff8a8a") : Color(hex: "34d399"))
            .clipShape(RoundedRectangle(cornerRadius: 2))
    }
}

struct StatusDot: View {
    let isLive: Bool
    
    var body: some View {
        Circle()
            .fill(isLive ? Color(hex: "34d399") : Color(hex: "fbbf24"))
            .frame(width: 5, height: 5)
    }
}

// MARK: - 迷你播放器
struct MiniPlayer: View {
    var body: some View {
        HStack(spacing: 10) {
            RoundedRectangle(cornerSize: CGSize(width: 7, height: 7))
                .fill(Color(hex: "e53e3e"))
                .frame(width: 32, height: 32)
                .overlay(Text("📺").font(.system(size: 14)))
                .shadow(color: Color(hex: "e53e3e").opacity(0.4), radius: 6, x: 0, y: 2)
            
            VStack(alignment: .leading, spacing: 2) {
                Text("凤凰卫视晨间新闻")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(.white)
            }
            
            Spacer()
            
            HStack(spacing: 14) {
                Text("⏸").font(.system(size: 14)).foregroundColor(Color(hex: "93979b"))
                Text("☆").font(.system(size: 14)).foregroundColor(Color(hex: "93979b"))
                Text("⏰").font(.system(size: 14)).foregroundColor(Color(hex: "93979b"))
                Text("↑").font(.system(size: 14)).foregroundColor(Color(hex: "93979b"))
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(
            LinearGradient(
                gradient: Gradient(colors: [Color(hex: "121316"), Color(hex: "121316").opacity(0.95)]),
                startPoint: .top,
                endPoint: .bottom
            )
        )
        .clipShape(RoundedCorner(topLeft: 14, topRight: 14, bottomLeft: 0, bottomRight: 0))
        .border(Color.white.opacity(0.07), edges: [.top])
        .shadow(color: Color.black.opacity(0.4), radius: 8, x: 0, y: -2)
    }
}

struct RoundedCorner: Shape {
    var topLeft: CGFloat
    var topRight: CGFloat
    var bottomLeft: CGFloat
    var bottomRight: CGFloat
    
    func path(in rect: CGRect) -> Path {
        var path = Path()
        let w = rect.width
        let h = rect.height
        
        path.move(to: CGPoint(x: topLeft, y: 0))
        path.addLine(to: CGPoint(x: w - topRight, y: 0))
        path.addArc(center: CGPoint(x: w - topRight, y: topRight), radius: topRight, startAngle: Angle(degrees: -90), endAngle: Angle(degrees: 0), clockwise: false)
        path.addLine(to: CGPoint(x: w, y: h - bottomRight))
        path.addArc(center: CGPoint(x: w - bottomRight, y: h - bottomRight), radius: bottomRight, startAngle: Angle(degrees: 0), endAngle: Angle(degrees: 90), clockwise: false)
        path.addLine(to: CGPoint(x: bottomLeft, y: h))
        path.addArc(center: CGPoint(x: bottomLeft, y: h - bottomLeft), radius: bottomLeft, startAngle: Angle(degrees: 90), endAngle: Angle(degrees: 180), clockwise: false)
        path.addLine(to: CGPoint(x: 0, y: topLeft))
        path.addArc(center: CGPoint(x: topLeft, y: topLeft), radius: topLeft, startAngle: Angle(degrees: 180), endAngle: Angle(degrees: 270), clockwise: false)
        path.closeSubpath()
        
        return path
    }
}

// MARK: - 底部导航
struct BottomNavBar: View {
    let selectedItem: Int
    
    var body: some View {
        HStack {
            NavItem(icon: "🏠", label: "主页", isActive: selectedItem == 0)
            NavItem(icon: "🔍", label: "搜索", isActive: selectedItem == 1)
            NavItem(icon: "🕐", label: "历史", isActive: selectedItem == 2)
            NavItem(icon: "👤", label: "我的", isActive: selectedItem == 3)
        }
        .padding(.vertical, 8)
        .background(
            Color(hex: "08090a").opacity(0.95)
                .blur(radius: 12)
        )
        .border(Color.white.opacity(0.07), edges: [.top])
    }
}

struct NavItem: View {
    let icon: String
    let label: String
    let isActive: Bool
    
    var body: some View {
        VStack(spacing: 2) {
            Text(icon)
                .font(.system(size: 19))
                .foregroundColor(isActive ? Color(hex: "e53e3e") : Color(hex: "52565b"))
                .scaleEffect(isActive ? 1.1 : 1.0)
            
            Text(label)
                .font(.system(size: 10))
                .foregroundColor(isActive ? Color(hex: "e53e3e") : Color(hex: "52565b"))
        }
        .frame(maxWidth: .infinity)
    }
}

// MARK: - 搜索页
struct SearchView_Previews: PreviewProvider {
    static var previews: some View {
        NavigationStack {
            ZStack {
                Color(hex: "08090a").ignoresSafeArea()
                
                ScrollView {
                    VStack(spacing: 0) {
                        HeaderBar()
                        TabNavigation(selectedTab: 2)
                        
                        VStack(spacing: 12) {
                            // 筛选芯片
                            FilterChips()
                            
                            // 搜索框
                            SearchBox()
                            
                            // 操作按钮
                            HStack(spacing: 8) {
                                Text("搜索")
                                    .font(.system(size: 13, weight: .medium))
                                    .foregroundColor(.white)
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 10)
                                    .background(Color(hex: "e53e3e"))
                                    .clipShape(RoundedRectangle(cornerRadius: 10))
                                
                                Text("重置")
                                    .font(.system(size: 12))
                                    .foregroundColor(Color(hex: "52565b"))
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 10)
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 10)
                                            .stroke(Color.white.opacity(0.07), lineWidth: 1)
                                    )
                            }
                            
                            // 语音搜索
                            VoiceSearchButton()
                            
                            // 状态信息
                            StatusInfo()
                        }
                        .padding(14)
                    }
                }
                
                MiniPlayer()
                    .position(x: UIScreen.main.bounds.width / 2, y: UIScreen.main.bounds.height - 120)
                
                BottomNavBar(selectedItem: 1)
                    .position(x: UIScreen.main.bounds.width / 2, y: UIScreen.main.bounds.height - 56)
            }
            .navigationTitle("")
            .navigationBarHidden(true)
        }
    }
}

struct FilterChips: View {
    var body: some View {
        HStack(spacing: 8) {
            FilterChip(text: "语言", isActive: false)
            FilterChip(text: "全部", isActive: true)
            FilterChip(text: "地区", isActive: false)
            FilterChip(text: "类别", isActive: false)
        }
    }
}

struct FilterChip: View {
    let text: String
    let isActive: Bool
    
    var body: some View {
        Text(text)
            .font(.system(size: 12, weight: .medium))
            .padding(.horizontal, 11)
            .padding(.vertical, 5)
            .background(
                isActive ? Color(hex: "e53e3e").opacity(0.15) : Color(hex: "1a1b1e")
            )
            .overlay(
                RoundedRectangle(cornerRadius: 20)
                    .stroke(
                        isActive ? Color(hex: "e53e3e").opacity(0.3) : Color.white.opacity(0.07),
                        lineWidth: 1
                    )
            )
            .foregroundColor(isActive ? Color(hex: "ff8a8a") : Color(hex: "93979b"))
            .clipShape(RoundedRectangle(cornerRadius: 20))
    }
}

struct SearchBox: View {
    var body: some View {
        HStack(spacing: 8) {
            TextField("搜索电台或标签...", text: .constant(""))
                .foregroundColor(.white)
                .placeholder(when: true) {
                    Text("搜索电台或标签...")
                        .foregroundColor(Color(hex: "52565b"))
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(Color(hex: "1a1b1e"))
                .clipShape(RoundedRectangle(cornerRadius: 10))
                .overlay(
                    RoundedRectangle(cornerRadius: 10)
                        .stroke(Color.white.opacity(0.07), lineWidth: 1)
                )
        }
    }
}

struct VoiceSearchButton: View {
    var body: some View {
        HStack {
            Text("🎤")
            Text("语音搜索")
                .font(.system(size: 13, weight: .medium))
            Spacer()
        }
        .foregroundColor(Color(hex: "ff8a8a"))
        .frame(maxWidth: .infinity)
        .padding(.vertical, 11)
        .background(
            Color(hex: "e53e3e").opacity(0.15)
                .overlay(
                    RoundedRectangle(cornerRadius: 9999)
                        .stroke(Color(hex: "e53e3e").opacity(0.3), lineWidth: 1)
                )
        )
        .clipShape(RoundedRectangle(cornerRadius: 9999))
    }
}

struct StatusInfo: View {
    var body: some View {
        HStack(spacing: 16) {
            HStack(spacing: 4) {
                Circle().fill(Color(hex: "34d399")).frame(width: 6, height: 6)
                Text("连接：畅通")
                    .font(.system(size: 11))
                    .foregroundColor(Color(hex: "52565b"))
            }
            
            Text("45,120 台可用")
                .font(.system(size: 11))
                .foregroundColor(Color(hex: "52565b"))
            
            Text("今日 +40")
                .font(.system(size: 11))
                .foregroundColor(Color(hex: "52565b"))
        }
        .padding(.top, 8)
        .border(Color.white.opacity(0.07), edges: [.top])
    }
}

extension View {
    func placeholder<Content: View>(when shouldShow: Bool, alignment: Alignment = .leading, @ViewBuilder placeholder: () -> Content) -> some View {
        ZStack(alignment: alignment) {
            placeholder()
                .padding(.leading, 5)
                .opacity(shouldShow ? 1 : 0)
            self
        }
    }
}

// MARK: - 分类页
struct CategoryView_Previews: PreviewProvider {
    static var previews: some View {
        NavigationStack {
            ZStack {
                Color(hex: "08090a").ignoresSafeArea()
                
                ScrollView {
                    VStack(spacing: 0) {
                        HeaderBar()
                        TabNavigation(selectedTab: 2)
                        
                        VStack(spacing: 8) {
                            CategorySectionHeader(title: "音乐", subtitle: "挑一段合适的旋律", showArrow: false)
                            
                            CategoryList()
                        }
                        .padding(14)
                    }
                }
                
                MiniPlayer()
                    .position(x: UIScreen.main.bounds.width / 2, y: UIScreen.main.bounds.height - 120)
                
                BottomNavBar(selectedItem: 3)
                    .position(x: UIScreen.main.bounds.width / 2, y: UIScreen.main.bounds.height - 56)
            }
            .navigationTitle("")
            .navigationBarHidden(true)
        }
    }
}

struct CategorySectionHeader: View {
    let title: String
    let subtitle: String
    let showArrow: Bool
    
    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(size: 18, weight: .bold))
                    .foregroundColor(.white)
                
                Text(subtitle)
                    .font(.system(size: 13))
                    .foregroundColor(Color(hex: "52565b"))
            }
            
            Spacer()
            
            if showArrow {
                Text("›")
                    .font(.system(size: 16))
                    .foregroundColor(Color(hex: "52565b"))
            }
        }
        .padding(.vertical, 8)
    }
}

struct CategoryList: View {
    let categories = [
        ("高清无损", "💎", "1,280 台", "linear-gradient(135deg, #a855f7, #7c3aed)"),
        ("摇滚", "🎸", "3,420 台", "linear-gradient(135deg, #ef4444, #dc2626)"),
        ("古典", "🎻", "1,856 台", "linear-gradient(135deg, #f59e0b, #d97706)"),
        ("流行", "🎤", "5,230 台", "linear-gradient(135deg, #ec4899, #db2777)"),
        ("爵士", "🎷", "2,104 台", "linear-gradient(135deg, #3b82f6, #2563eb)"),
        ("怀旧经典", "📻", "1,672 台", "linear-gradient(135deg, #10b981, #059669)")
    ]
    
    var body: some View {
        VStack(spacing: 8) {
            ForEach(categories.indices, id: \.self) { index in
                let cat = categories[index]
                CategoryItem(
                    icon: cat.1,
                    name: cat.0,
                    count: cat.2,
                    gradient: cat.3
                )
            }
        }
    }
}

struct CategoryItem: View {
    let icon: String
    let name: String
    let count: String
    let gradient: String
    
    var body: some View {
        HStack(spacing: 11) {
            ZStack {
                RoundedRectangle(cornerRadius: 10)
                    .fill(Color.clear)
                    .frame(width: 40, height: 40)
                
                Text(icon)
                    .font(.system(size: 19))
            }
            .background(
                LinearGradient(
                    gradient: Gradient(colors: [Color(hex: "a855f7"), Color(hex: "7c3aed")]),
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
            )
            .clipShape(RoundedRectangle(cornerRadius: 10))
            
            VStack(alignment: .leading, spacing: 2) {
                Text(name)
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(.white)
                
                Text(count)
                    .font(.system(size: 11))
                    .foregroundColor(Color(hex: "52565b"))
            }
            
            Spacer()
            
            Text("›")
                .font(.system(size: 15))
                .foregroundColor(Color(hex: "52565b"))
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 11)
        .background(Color(hex: "121316"))
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .stroke(Color.white.opacity(0.07), lineWidth: 1)
        )
    }
}

// MARK: - 辅助扩展
extension Color {
    init(hex: String) {
        let hex = hex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
        var int: UInt64 = 0
        Scanner(string: hex).scanHexInt64(&int)
        let a, r, g, b: UInt64
        switch hex.count {
        case 3: // RGB (12-bit)
            (a, r, g, b) = (255, (int >> 8) * 17, (int >> 4 & 0xF) * 17, (int & 0xF) * 17)
        case 6: // RGB (24-bit)
            (a, r, g, b) = (255, int >> 16, int >> 8 & 0xFF, int & 0xFF)
        case 8: // ARGB (32-bit)
            (a, r, g, b) = (int >> 24, int >> 16 & 0xFF, int >> 8 & 0xFF, int & 0xFF)
        default:
            (a, r, g, b) = (255, 0, 0, 0)
        }
        self.init(
            .sRGB,
            red: Double(r) / 255,
            green: Double(g) / 255,
            blue: Double(b) / 255,
            opacity: Double(a) / 255
        )
    }
}

extension UIApplication {
    var keyWindow: UIWindow? {
        connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first?.windows
            .first(where: { $0.isKeyWindow })
    }
}

extension UIScreen {
    static let mobile = UIScreen.main.bounds.size
}
