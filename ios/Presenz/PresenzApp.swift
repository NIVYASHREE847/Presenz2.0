import SwiftUI
import WebKit

/// Small iPhone and iPad app around the Presenz web app (https://your-server/app/), for students and faculty.
@main
struct PresenzApp: App {
    @AppStorage("serverURL") private var serverURL = ""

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
        VStack(alignment: .leading, spacing: 16) {
            Text("Presenz").font(.largeTitle.bold())
            Text("Enter the server address from your college.")
            TextField("https://", text: $typed)
                .textFieldStyle(.roundedBorder)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            if !error.isEmpty { Text(error).foregroundColor(.red) }
            Button("Continue") {
                if ServerAddress.appURL(typed) == nil {
                    error = "Use a secure address that starts with https://"
                } else {
                    serverURL = typed
                }
            }
            .buttonStyle(.borderedProminent)
            Spacer()
        }
        .padding(24)
    }
}

struct WebScreen: View {
    let url: URL
    let changeServer: () -> Void
    @State private var failure: String?
    @State private var attempt = 0

    var body: some View {
        if let failure {
            VStack(spacing: 16) {
                Text("Cannot open Presenz").font(.title2.bold())
                Text(failure).multilineTextAlignment(.center)
                Button("Try again") { self.failure = nil; attempt += 1 }.buttonStyle(.borderedProminent)
                Button("Change server address", action: changeServer)
            }
            .padding(24)
        } else {
            WebView(url: url) { failure = $0 }
                .id(attempt)
                .ignoresSafeArea(edges: .bottom)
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
