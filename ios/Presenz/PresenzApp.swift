import SwiftUI
import WebKit

/// Small iPhone and iPad app around the Presenz web app (https://your-server/app/), for students and faculty.
@main
struct PresenzApp: App {
    @AppStorage("serverURL") private var serverURL = "presenz-124s.onrender.com" // the college server; "Change server address" clears it

    var body: some Scene {
        WindowGroup {
            if let url = ServerAddress.appURL(serverURL) {
                WebScreen(url: url) { serverURL = "" }
            } else {
                ServerScreen(serverURL: $serverURL)
            }
        }
    }
}

enum ServerAddress {
    /// "presenz.example.com" or "https://presenz.example.com/" becomes https://presenz.example.com/app/. Only https is accepted.
    static func appURL(_ typed: String) -> URL? {
        var text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return nil }
        if !text.contains("://") { text = "https://" + text }
        guard var parts = URLComponents(string: text), parts.scheme?.lowercased() == "https", parts.host?.isEmpty == false else { return nil }
        parts.path = "/app/"
        parts.query = nil
        parts.fragment = nil
        return parts.url
    }
}

struct ServerScreen: View {
    @Binding var serverURL: String
    @State private var typed = ""
    @State private var error = ""

    var body: some View {
        ZStack(alignment: .topLeading) {
            Pulse.background(glow: .topLeading)
            VStack(alignment: .leading, spacing: 0) {
                Pulse.title("Connect to your\n", "college")
                    .padding(.top, 70)
                Text("Enter the server address your college gave you.")
                    .font(Pulse.body(16)).foregroundColor(Pulse.soft)
                    .padding(.top, 14)
                Text("Server address")
                    .font(Pulse.body(13)).fontWeight(.bold).foregroundColor(Pulse.ink)
                    .padding(.top, 34)
                TextField("college.example.com", text: $typed)
                    .font(Pulse.body(17))
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(.horizontal, 18).frame(height: 58)
                    .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Pulse.field))
                    .padding(.top, 8)
                if !error.isEmpty {
                    Text(error).font(Pulse.body(14)).foregroundColor(Pulse.bad).padding(.top, 10)
                }
                Button {
                    if ServerAddress.appURL(typed) == nil {
                        withAnimation(.spring(response: 0.35, dampingFraction: 0.6)) { error = "Use a secure address that starts with https://" }
                    } else {
                        serverURL = typed
                    }
                } label: { Pulse.glassLabel("Continue") }
                .buttonStyle(Pulse.PressStyle())
                .padding(.top, 24)
                Spacer()
            }
            .padding(.horizontal, 26)
        }
    }
}

struct WebScreen: View {
    let url: URL
    let changeServer: () -> Void
    @State private var failure: String?
    @State private var attempt = 0

    var body: some View {
        if let failure {
            ZStack(alignment: .topLeading) {
                Pulse.background(glow: .top)
                VStack(alignment: .leading, spacing: 0) {
                    Pulse.title("Can’t reach\n", "the server")
                        .padding(.top, 70)
                    Text(failure).font(Pulse.body(16)).foregroundColor(Pulse.soft).padding(.top, 14)
                    Button { self.failure = nil; attempt += 1 } label: { Pulse.glassLabel("Try again") }
                        .buttonStyle(Pulse.PressStyle())
                        .padding(.top, 30)
                    Button(action: changeServer) {
                        Text("Change server address").font(Pulse.body(15)).foregroundColor(Pulse.violet).frame(maxWidth: .infinity)
                    }
                    .padding(.top, 18)
                    Spacer()
                }
                .padding(.horizontal, 26)
            }
        } else {
            // the page draws its own safe areas (viewport-fit=cover), so its sky light reaches under the notch
            WebView(url: url) { failure = $0 }
                .id(attempt)
                .background(Pulse.bg)
                .ignoresSafeArea()
        }
    }
}

/// The "Pulse" look of the web app, for the few native screens: colours, fonts, the soft sky light and the clear glass button.
enum Pulse {
    static let bg = Color(red: 0.957, green: 0.949, blue: 0.980)       // #F4F2FA
    static let ink = Color(red: 0.055, green: 0.106, blue: 0.169)      // #0E1B2B
    static let soft = Color(red: 0.369, green: 0.392, blue: 0.459)     // #5E6475
    static let field = Color(red: 0.933, green: 0.918, blue: 0.973)    // #EEEAF8
    static let sky = Color(red: 0.624, green: 0.839, blue: 0.961)      // #9FD6F5
    static let blue = Color(red: 0.184, green: 0.561, blue: 0.796)     // #2F8FCB
    static let violet = Color(red: 0.427, green: 0.294, blue: 0.820)   // #6D4BD1
    static let bad = Color(red: 0.698, green: 0.227, blue: 0.169)      // #B23A2B

    static func body(_ size: CGFloat) -> Font { .custom("DMSans-9ptRegular", size: size) }

    /// One soft sky-blue light in a fixed spot; the rest of the page stays clean.
    static func background(glow: UnitPoint) -> some View {
        bg.overlay(
            RadialGradient(colors: [Color(red: 0.498, green: 0.761, blue: 0.945).opacity(0.55), sky.opacity(0.22), .clear],
                           center: glow, startRadius: 0, endRadius: 380)
        )
        .ignoresSafeArea()
    }

    /// Bold title with one word in the violet serif, as on the web.
    static func title(_ plain: String, _ fancy: String) -> some View {
        (Text(plain).font(.custom("BricolageGrotesque-96ptExtraBold", size: 44)).foregroundColor(ink)
            + Text(fancy).font(.custom("InstrumentSerif-Italic", size: 52)).foregroundColor(violet))
            .kerning(-1.2)
    }

    /// Clear glass pill: faint sky tint, bright rim, a shine on top and an ink circle with the arrow.
    static func glassLabel(_ text: String) -> some View {
        HStack(spacing: 14) {
            Image(systemName: "arrow.right")
                .font(.system(size: 18, weight: .semibold))
                .foregroundColor(.white)
                .frame(width: 46, height: 46)
                .background(Circle().fill(LinearGradient(colors: [ink, Color(red: 0.165, green: 0.137, blue: 0.314)], startPoint: .topLeading, endPoint: .bottomTrailing)))
            Text(text).font(Pulse.body(17)).fontWeight(.semibold).foregroundColor(ink)
            Spacer()
        }
        .padding(7)
        .frame(height: 60)
        .background(
            Capsule().fill(LinearGradient(colors: [sky.opacity(0.7), .white.opacity(0.75), sky.opacity(0.6)], startPoint: .leading, endPoint: .trailing))
                .overlay(Capsule().fill(LinearGradient(colors: [.white.opacity(0.85), .clear], startPoint: .top, endPoint: .center)).padding(.horizontal, 10).padding(.top, 2))
                .overlay(Capsule().strokeBorder(Color.white, lineWidth: 1.5))
        )
        .shadow(color: blue.opacity(0.28), radius: 14, y: 10)
    }

    /// Sinks a little under the finger and springs back.
    struct PressStyle: ButtonStyle {
        func makeBody(configuration: Configuration) -> some View {
            configuration.label
                .scaleEffect(configuration.isPressed ? 0.96 : 1)
                .animation(.spring(response: 0.3, dampingFraction: 0.55), value: configuration.isPressed)
        }
    }
}

struct WebView: UIViewRepresentable {
    let url: URL
    let onFailure: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(host: url.host ?? "", onFailure: onFailure) }

    func makeUIView(context: Context) -> WKWebView {
        let settings = WKWebViewConfiguration()
        settings.allowsInlineMediaPlayback = true
        settings.mediaTypesRequiringUserActionForPlayback = []
        // The web app sends {keepAwake: true/false} while a faculty member shows the attendance QR code
        settings.userContentController.add(context.coordinator, name: "presenz")
        let view = WKWebView(frame: .zero, configuration: settings)
        view.uiDelegate = context.coordinator
        view.navigationDelegate = context.coordinator
        view.allowsBackForwardNavigationGestures = false
        view.isOpaque = false
        view.backgroundColor = UIColor(red: 0.957, green: 0.949, blue: 0.980, alpha: 1) // no white flash before the page draws
        view.scrollView.backgroundColor = view.backgroundColor
        view.scrollView.contentInsetAdjustmentBehavior = .never
        context.coordinator.webView = view
        view.load(URLRequest(url: url))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "presenz")
        UIApplication.shared.isIdleTimerDisabled = false
    }

    final class Coordinator: NSObject, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler, WKDownloadDelegate {
        let host: String
        let onFailure: (String) -> Void
        weak var webView: WKWebView?
        private var savedFile: URL?

        init(host: String, onFailure: @escaping (String) -> Void) {
            self.host = host
            self.onFailure = onFailure
        }

        // iOS has already asked the user for the camera; only the college server may use it
        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                     type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            decisionHandler(origin.host == host && type == .camera ? .grant : .deny)
        }

        // Stay on the college server. Files such as the Excel export are downloaded instead of opened.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if action.shouldPerformDownload {
                decisionHandler(.download)
            } else {
                decisionHandler(action.request.url?.host == host ? .allow : .cancel)
            }
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = self
        }

        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            download.delegate = self
        }

        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                      completionHandler: @escaping (URL?) -> Void) {
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            } catch {
                completionHandler(nil)
                return
            }
            let name = suggestedFilename.isEmpty ? "Attendance.xlsx" : suggestedFilename
            let file = folder.appendingPathComponent(name)
            savedFile = file
            completionHandler(file)
        }

        // Shows the share sheet, where the user can Save to Files or send the file
        func downloadDidFinish(_ download: WKDownload) {
            guard let file = savedFile, let view = webView, var top = view.window?.rootViewController else { return }
            while let shown = top.presentedViewController { top = shown }
            let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = view
            sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
            top.present(sheet, animated: true)
        }

        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            savedFile = nil
        }

        // Keeps the screen on while the QR code is shown (only messages from the college server count)
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.securityOrigin.host == host, let body = message.body as? [String: Any],
                  let awake = body["keepAwake"] as? Bool else { return }
            UIApplication.shared.isIdleTimerDisabled = awake
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            onFailure(error.localizedDescription)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }
    }
}
