import SwiftUI

final class AppThemeState: ObservableObject {
    @Published var colorScheme: ColorScheme? = nil // nil = mengikuti tema bawaan iOS
    @Published var isDarkResolved: Bool = false

    func apply(mode: String, resolvedDark: Bool) {
        DispatchQueue.main.async {
            switch mode {
            case "dark":
                self.colorScheme = .dark
            case "light":
                self.colorScheme = .light
            default:
                self.colorScheme = nil
            }
            self.isDarkResolved = resolvedDark
        }
    }
}

@main
struct FrenProInvoiceApp: App {
    @StateObject private var themeState = AppThemeState()

    var body: some Scene {
        WindowGroup {
            ContentView(themeState: themeState)
                .preferredColorScheme(themeState.colorScheme)
        }
    }
}

struct ContentView: View {
    @ObservedObject var themeState: AppThemeState
    @Environment(\.colorScheme) private var envColorScheme

    private var effectiveDark: Bool {
        if let explicit = themeState.colorScheme {
            return explicit == .dark
        }
        return envColorScheme == .dark
    }

    var body: some View {
        ZStack {
            (effectiveDark
                ? Color(red: 11.0 / 255.0, green: 12.0 / 255.0, blue: 16.0 / 255.0)
                : Color(red: 245.0 / 255.0, green: 246.0 / 255.0, blue: 248.0 / 255.0))
                .ignoresSafeArea()
            InvoiceWebView(themeState: themeState)
                .ignoresSafeArea()
        }
    }
}
