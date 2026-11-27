import LocalAuthentication
import SwiftUI
import UIKit
import WebKit

private final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var delegate: WKScriptMessageHandler?

    init(delegate: WKScriptMessageHandler) {
        self.delegate = delegate
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        delegate?.userContentController(userContentController, didReceive: message)
    }
}

struct InvoiceWebView: UIViewRepresentable {
    @ObservedObject var themeState: AppThemeState

    func makeCoordinator() -> Coordinator {
        Coordinator(themeState: themeState)
    }

    func makeUIView(context: Context) -> WKWebView {
        let contentController = WKUserContentController()
        let weakHandler = WeakScriptMessageHandler(delegate: context.coordinator)
        contentController.add(weakHandler, name: "frenProNative")

        let bridgeScript = """
        window.__FRENPRO_IOS__ = true;
        window.print = function () {
            if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.frenProNative) {
                window.webkit.messageHandlers.frenProNative.postMessage({
                    action: 'exportPDF',
                    filename: window.__FRENPRO_NEXT_PDF_NAME__ || 'FREN-PRO-Invoice.pdf'
                });
            }
        };
        """
        let userScript = WKUserScript(
            source: bridgeScript,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        contentController.addUserScript(userScript)

        let config = WKWebViewConfiguration()
        config.userContentController = contentController
        config.allowsInlineMediaPlayback = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = true

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = true

        context.coordinator.webView = webView

        if let indexURL = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "WebAssets") {
            webView.loadFileURL(indexURL, allowingReadAccessTo: indexURL.deletingLastPathComponent())
        } else if let indexURL = Bundle.main.url(forResource: "index", withExtension: "html") {
            webView.loadFileURL(indexURL, allowingReadAccessTo: indexURL.deletingLastPathComponent())
        }

        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        // State is managed by the web app.
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        weak var webView: WKWebView?
        private let themeState: AppThemeState

        init(themeState: AppThemeState) {
            self.themeState = themeState
        }

        private var documentsStorageURL: URL? {
            FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first?
                .appendingPathComponent("frenpro_invoices.json")
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            hydrateNativeStorage(in: webView)
            reportBiometricAvailability(in: webView)
        }

        func userContentController(
            _ userContentController: WKUserContentController,
            didReceive message: WKScriptMessage
        ) {
            guard message.name == "frenProNative",
                  let body = message.body as? [String: Any],
                  let action = body["action"] as? String else {
                return
            }

            switch action {
            case "exportPDF":
                let filename = (body["filename"] as? String) ?? "FREN-PRO-Invoice.pdf"
                exportCurrentPageToPDF(filename: filename)
            case "printDialog":
                openSystemPrintDialog()
            case "shareFile":
                let filename = (body["filename"] as? String) ?? "laporan-fren-pro.csv"
                let content = (body["content"] as? String) ?? ""
                shareTextFile(filename: filename, content: content)
            case "saveData":
                if let jsonString = body["payload"] as? String {
                    saveNativeStorage(jsonString: jsonString)
                }
            case "setTheme":
                let mode = (body["mode"] as? String) ?? "system"
                let isDark = (body["isDark"] as? Bool) ?? false
                themeState.apply(mode: mode, resolvedDark: isDark)
                DispatchQueue.main.async {
                    guard let webView = self.webView else { return }
                    if mode == "dark" {
                        webView.overrideUserInterfaceStyle = .dark
                    } else if mode == "light" {
                        webView.overrideUserInterfaceStyle = .light
                    } else {
                        webView.overrideUserInterfaceStyle = .unspecified
                    }
                }
            case "checkBiometric":
                if let webView = self.webView {
                    reportBiometricAvailability(in: webView)
                }
            case "authenticateBiometric":
                let reason = (body["reason"] as? String) ?? "Verifikasi Face ID untuk masuk ke FREN PRO"
                authenticateWithBiometrics(reason: reason)
            default:
                break
            }
        }

        private func reportBiometricAvailability(in webView: WKWebView) {
            let context = LAContext()
            var error: NSError?
            let canBiometric = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
            let canPasscode = context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)

            var bioType = "none"
            if canBiometric {
                switch context.biometryType {
                case .faceID:
                    bioType = "faceID"
                case .touchID:
                    bioType = "touchID"
                default:
                    bioType = "biometric"
                }
            } else if canPasscode {
                bioType = "passcode"
            }

            let available = (canBiometric || canPasscode) ? "true" : "false"
            let js = "window.__onBiometricStatus && window.__onBiometricStatus({ available: \(available), type: '\(bioType)' });"
            DispatchQueue.main.async {
                webView.evaluateJavaScript(js, completionHandler: nil)
            }
        }

        private func authenticateWithBiometrics(reason: String) {
            guard let webView = self.webView else { return }
            let context = LAContext()
            context.localizedFallbackTitle = "Gunakan Kode Sandi"

            var authError: NSError?
            let policy: LAPolicy = .deviceOwnerAuthentication
            if context.canEvaluatePolicy(policy, error: &authError) {
                context.evaluatePolicy(policy, localizedReason: reason) { success, evaluateError in
                    DispatchQueue.main.async {
                        if success {
                            webView.evaluateJavaScript(
                                "window.__onBiometricResult && window.__onBiometricResult({ success: true, error: '' });",
                                completionHandler: nil
                            )
                        } else {
                            let msg = (evaluateError?.localizedDescription ?? "Autentikasi dibatalkan")
                                .replacingOccurrences(of: "\\", with: "\\\\")
                                .replacingOccurrences(of: "'", with: "\\'")
                            webView.evaluateJavaScript(
                                "window.__onBiometricResult && window.__onBiometricResult({ success: false, error: '\(msg)' });",
                                completionHandler: nil
                            )
                        }
                    }
                }
            } else {
                let msg = (authError?.localizedDescription ?? "Face ID / Kode Sandi tidak tersedia")
                    .replacingOccurrences(of: "\\", with: "\\\\")
                    .replacingOccurrences(of: "'", with: "\\'")
                DispatchQueue.main.async {
                    webView.evaluateJavaScript(
                        "window.__onBiometricResult && window.__onBiometricResult({ success: false, error: '\(msg)' });",
                        completionHandler: nil
                    )
                }
            }
        }

        private func sanitizeFilename(_ raw: String, defaultExt: String) -> String {
            let invalid = CharacterSet(charactersIn: "/\\:?%*|\"<>")
            var cleaned = raw.components(separatedBy: invalid).joined(separator: "-")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if cleaned.isEmpty {
                cleaned = "FREN-PRO-Invoice"
            }
            if !cleaned.lowercased().hasSuffix(".\(defaultExt.lowercased())") {
                cleaned += ".\(defaultExt)"
            }
            return cleaned
        }

        private func exportCurrentPageToPDF(filename: String) {
            guard let webView = self.webView else { return }
            let safeName = sanitizeFilename(filename, defaultExt: "pdf")

            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                let a4Width: CGFloat = 595.2   // 210mm at 72 dpi
                let a4Height: CGFloat = 841.8  // 297mm at 72 dpi
                let paperRect = CGRect(x: 0, y: 0, width: a4Width, height: a4Height)

                let renderer = UIPrintPageRenderer()
                let formatter = webView.viewPrintFormatter()
                renderer.addPrintFormatter(formatter, startingAtPageAt: 0)
                renderer.setValue(NSValue(cgRect: paperRect), forKey: "paperRect")
                renderer.setValue(NSValue(cgRect: paperRect), forKey: "printableRect")

                let pageCount = max(renderer.numberOfPages, 1)
                renderer.prepare(forDrawingPages: NSRange(location: 0, length: pageCount))

                let pdfData = NSMutableData()
                UIGraphicsBeginPDFContextToData(pdfData, paperRect, nil)
                for pageIndex in 0..<pageCount {
                    UIGraphicsBeginPDFPage()
                    renderer.drawPage(at: pageIndex, in: UIGraphicsGetPDFContextBounds())
                }
                UIGraphicsEndPDFContext()

                webView.evaluateJavaScript("window.__onNativePdfDone && window.__onNativePdfDone()", completionHandler: nil)

                let tempURL = FileManager.default.temporaryDirectory.appendingPathComponent(safeName)
                do {
                    try pdfData.write(to: tempURL, options: .atomic)
                    self.presentShareSheet(items: [tempURL])
                } catch {
                    self.showAlert(title: "Gagal Membuat PDF", message: error.localizedDescription)
                }
            }
        }

        private func openSystemPrintDialog() {
            guard let webView = self.webView else { return }
            DispatchQueue.main.async {
                let printController = UIPrintInteractionController.shared
                let printInfo = UIPrintInfo(dictionary: nil)
                printInfo.outputType = .general
                printInfo.jobName = "FREN PRO Invoice"
                printController.printInfo = printInfo
                printController.printFormatter = webView.viewPrintFormatter()
                printController.present(animated: true, completionHandler: nil)
            }
        }

        private func shareTextFile(filename: String, content: String) {
            let ext = (filename as NSString).pathExtension.isEmpty ? "csv" : (filename as NSString).pathExtension
            let safeName = sanitizeFilename(filename, defaultExt: ext)
            let tempURL = FileManager.default.temporaryDirectory.appendingPathComponent(safeName)
            do {
                try content.write(to: tempURL, atomically: true, encoding: .utf8)
                presentShareSheet(items: [tempURL])
            } catch {
                showAlert(title: "Gagal Ekspor File", message: error.localizedDescription)
            }
        }

        private func saveNativeStorage(jsonString: String) {
            guard let url = documentsStorageURL else { return }
            do {
                try jsonString.write(to: url, atomically: true, encoding: .utf8)
            } catch {
                // Non-fatal: localStorage still holds the data.
            }
        }

        private func hydrateNativeStorage(in webView: WKWebView) {
            guard let url = documentsStorageURL,
                  FileManager.default.fileExists(atPath: url.path),
                  let data = try? Data(contentsOf: url) else {
                return
            }
            let base64 = data.base64EncodedString()
            let js = "window.__hydrateNativeStorage && window.__hydrateNativeStorage('\(base64)');"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }

        private func topViewController() -> UIViewController? {
            let scenes = UIApplication.shared.connectedScenes
            let windowScene = scenes.first { $0.activationState == .foregroundActive } as? UIWindowScene
                ?? scenes.first as? UIWindowScene
            guard let root = windowScene?.windows.first(where: { $0.isKeyWindow })?.rootViewController
                ?? windowScene?.windows.first?.rootViewController else {
                return nil
            }
            var top = root
            while let presented = top.presentedViewController {
                top = presented
            }
            return top
        }

        private func presentShareSheet(items: [Any]) {
            DispatchQueue.main.async {
                guard let presenter = self.topViewController() else { return }
                let activityVC = UIActivityViewController(activityItems: items, applicationActivities: nil)
                if let popover = activityVC.popoverPresentationController {
                    popover.sourceView = presenter.view
                    popover.sourceRect = CGRect(
                        x: presenter.view.bounds.midX,
                        y: presenter.view.bounds.midY,
                        width: 0,
                        height: 0
                    )
                    popover.permittedArrowDirections = []
                }
                presenter.present(activityVC, animated: true)
            }
        }

        private func showAlert(title: String, message: String) {
            DispatchQueue.main.async {
                guard let presenter = self.topViewController() else { return }
                let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "OK", style: .default))
                presenter.present(alert, animated: true)
            }
        }
    }
}
