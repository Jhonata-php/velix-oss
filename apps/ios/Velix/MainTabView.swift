import SwiftUI
import UIKit
import UserNotifications
import WebKit

/// O app é o PAINEL: depois do pareamento (QR) ou login, a tela inteira é o
/// painel web da instância ativa, já responsivo e sempre na mesma versão do
/// servidor — função nova no Velix aparece aqui sem atualizar o app. O nativo
/// fica só com o que é dele: pareamento, Face ID, notificações (Firebase) e a
/// troca entre painéis.
///
/// (O nome `MainTabView` ficou de quando eram abas nativas; mantido pra não
/// mexer no projeto Xcode.)
struct MainTabView: View {
    @Environment(AppSession.self) private var session
    @State private var showInstances = false
    @State private var showAddAccount = false
    @State private var deepLinkPath: String?

    var body: some View {
        ZStack {
            Color(uiColor: .systemBackground).ignoresSafeArea()
            if let instance = session.instanceStore.activeInstance {
                PanelWebView(instance: instance, deepLinkPath: $deepLinkPath, onMessage: handle)
                    // trocar de painel recria o WebView do zero (outra origem, outra sessão)
                    .id(instance.id)
                    .ignoresSafeArea()
            }
        }
        .sheet(isPresented: $showInstances) {
            InstanceListView()
        }
        .sheet(isPresented: $showAddAccount) {
            AddInstanceView(onFinished: { showAddAccount = false })
        }
        .task {
            await requestNotificationPermissionIfNeeded()
            consumePendingDeepLink()
        }
        .onReceive(NotificationCenter.default.publisher(for: .velixDeepLinkReceived)) { _ in
            consumePendingDeepLink()
        }
    }

    /// Mensagens que o painel manda pela ponte (`apps/web/lib/nativeApp.ts`).
    private func handle(_ message: [String: Any], from instance: Instance) {
        switch message["type"] as? String {
        case "session":
            // Login feito dentro do painel (sessão anterior expirou): guarda o
            // token novo e registra o aparelho de novo nas notificações.
            guard let token = message["token"] as? String, !token.isEmpty else { return }
            if let updated = session.instanceStore.updateToken(instanceId: instance.id, token: token) {
                Task { await PushManager.shared.registerCurrentToken(for: updated) }
            }
        case "logout":
            session.instanceStore.remove(instance)
        case "switchInstance":
            showInstances = true
        case "accounts":
            NativeBridge.replyAccounts(session.instanceStore)
        case "switchAccount":
            if let id = (message["id"] as? String).flatMap(UUID.init(uuidString:)),
               let target = session.instanceStore.instances.first(where: { $0.id == id }) {
                session.instanceStore.setActive(target)
            }
        case "removeAccount":
            if let id = (message["id"] as? String).flatMap(UUID.init(uuidString:)),
               let target = session.instanceStore.instances.first(where: { $0.id == id }) {
                session.instanceStore.remove(target)
            }
        case "addAccount":
            showAddAccount = true
        case "notificationStatus":
            Task { await NativeBridge.replyNotificationStatus() }
        case "requestNotifications":
            Task { await NativeBridge.requestNotifications() }
        case "share":
            // Compartilhar texto (ex.: o endereço do MCP) — o WKWebView nem
            // sempre tem navigator.share.
            guard let text = message["text"] as? String, !text.isEmpty else { return }
            NativeBridge.share(text)
        default:
            break
        }
    }

    private func consumePendingDeepLink() {
        guard let path = PushManager.shared.pendingDeepLinkPath else { return }
        PushManager.shared.pendingDeepLinkPath = nil
        if let id = PushManager.shared.pendingDeepLinkInstanceId,
           let target = session.instanceStore.instances.first(where: { $0.id == id }),
           target.id != session.instanceStore.activeInstance?.id {
            session.instanceStore.setActive(target)
        }
        deepLinkPath = path
    }

    /// Pede a permissão de notificação assim que o app entra no painel — sem
    /// isto o token FCM é registrado mas a notificação nunca aparece.
    private func requestNotificationPermissionIfNeeded() async {
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        guard settings.authorizationStatus == .notDetermined else { return }
        _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
    }
}

/// WKWebView com a sessão da instância já injetada, ponte JS ("velix"),
/// links externos no Safari, puxar pra atualizar e tela de "sem conexão".
struct PanelWebView: UIViewRepresentable {
    let instance: Instance
    @Binding var deepLinkPath: String?
    let onMessage: ([String: Any], Instance) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(instance: instance, onMessage: onMessage)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.applicationNameForUserAgent = "VelixApp/iOS"
        config.allowsInlineMediaPlayback = true
        let controller = WKUserContentController()
        controller.addUserScript(WKUserScript(source: Self.sessionScript(for: instance), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        controller.add(WeakMessageHandler(context.coordinator), name: "velix")
        config.userContentController = controller

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        webView.scrollView.contentInsetAdjustmentBehavior = .never

        let refresh = UIRefreshControl()
        refresh.addTarget(context.coordinator, action: #selector(Coordinator.reload(_:)), for: .valueChanged)
        webView.scrollView.refreshControl = refresh

        context.coordinator.webView = webView
        NativeBridge.webView = webView
        webView.load(URLRequest(url: instance.baseURL.appendingPathComponent("dashboard")))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        guard let path = deepLinkPath else { return }
        DispatchQueue.main.async { deepLinkPath = nil }
        if let url = URL(string: path, relativeTo: instance.baseURL), url.host == instance.baseURL.host {
            webView.load(URLRequest(url: url))
        }
    }

    /// Coloca o token do pareamento no localStorage do painel ANTES de a
    /// página rodar — o painel acha que já estava logado. Uma vez por sessão
    /// do WebView: se o token expirou, o painel volta pro login e quem
    /// entrar de novo manda o token novo pela ponte ("session").
    static func sessionScript(for instance: Instance) -> String {
        let origin = jsString("\(instance.baseURL.scheme ?? "https")://\(instance.baseURL.host ?? "")\(instance.baseURL.port.map { ":\($0)" } ?? "")")
        let token = jsString(instance.accessToken)
        return """
        (function () {
          try {
            if (location.origin !== \(origin)) return;
            if (sessionStorage.getItem('velix_native_session')) return;
            sessionStorage.setItem('velix_native_session', '1');
            // Sempre o token da conta escolhida: o localStorage é do domínio e
            // duas contas no mesmo painel dividem ele.
            if (localStorage.getItem('velix_token') !== \(token)) {
              localStorage.setItem('velix_token', \(token));
              localStorage.removeItem('velix_user');
            }
          } catch (e) {}
        })();
        """
    }

    private static func jsString(_ s: String) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: [s])) ?? Data("[\"\"]".utf8)
        let array = String(data: data, encoding: .utf8) ?? "[\"\"]"
        return String(array.dropFirst().dropLast())
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        let instance: Instance
        let onMessage: ([String: Any], Instance) -> Void
        weak var webView: WKWebView?

        init(instance: Instance, onMessage: @escaping ([String: Any], Instance) -> Void) {
            self.instance = instance
            self.onMessage = onMessage
        }

        @objc func reload(_ sender: UIRefreshControl) {
            webView?.reload()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { sender.endRefreshing() }
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            // Só aceita mensagem do próprio painel desta instância.
            guard message.frameInfo.isMainFrame,
                  message.frameInfo.securityOrigin.host == instance.baseURL.host,
                  let body = message.body as? [String: Any] else { return }
            DispatchQueue.main.async { self.onMessage(body, self.instance) }
        }

        /// Fora do painel (docs, GitHub, o site de um app instalado...) abre no
        /// Safari — dentro do app só o painel desta instância.
        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = navigationAction.request.url else { return decisionHandler(.cancel) }
            if url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" {
                return decisionHandler(.allow)
            }
            if url.host == instance.baseURL.host {
                return decisionHandler(.allow)
            }
            if navigationAction.targetFrame?.isMainFrame == false {
                return decisionHandler(.allow) // iframe (ex.: terminal) segue no próprio frame
            }
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
        }

        /// target="_blank": mesmo painel abre aqui; fora dele, Safari.
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = navigationAction.request.url {
                if url.host == instance.baseURL.host {
                    webView.load(URLRequest(url: url))
                } else {
                    UIApplication.shared.open(url)
                }
            }
            return nil
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            showOffline(in: webView, error: error)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { showOffline(in: webView, error: error) }
        }

        /// Sem conexão / painel fora do ar: tela simples com "Tentar de novo"
        /// em vez da página em branco.
        private func showOffline(in webView: WKWebView, error: Error) {
            guard (error as NSError).code != NSURLErrorCancelled else { return }
            let host = instance.baseURL.host ?? ""
            let retry = instance.baseURL.appendingPathComponent("dashboard").absoluteString
            let html = """
            <!doctype html><html lang="pt-BR"><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
            <style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font:15px -apple-system,system-ui;background:#f4f4f5;color:#18181b;text-align:center;padding:24px}
            @media(prefers-color-scheme:dark){body{background:#0c0c0e;color:#f4f4f5}p{color:#a1a1aa}}
            h1{font-size:19px;margin:0 0 8px}p{color:#71717a;margin:0 0 20px;line-height:1.5}a{display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;padding:11px 20px;border-radius:10px;font-weight:600}</style></head>
            <body><div><h1>Não foi possível abrir o painel</h1><p>Verifique a internet ou se \(host) está no ar.</p><a href="\(retry)">Tentar de novo</a></div></body></html>
            """
            webView.loadHTMLString(html, baseURL: nil)
        }
    }
}

/// Respostas do app pro painel (`apps/web/lib/nativeApp.ts`): dispara um
/// evento `velix-native` na página com o resultado.
@MainActor
enum NativeBridge {
    static weak var webView: WKWebView?

    static func send(_ payload: [String: Any]) {
        guard let webView,
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('velix-native', { detail: \(json) }))")
    }

    /// Folha de compartilhar do iOS por cima do painel.
    static func share(_ text: String) {
        guard let webView, let root = webView.window?.rootViewController else { return }
        var top = root
        while let presented = top.presentedViewController { top = presented }
        let sheet = UIActivityViewController(activityItems: [text], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = webView
        sheet.popoverPresentationController?.sourceRect = CGRect(x: webView.bounds.midX, y: webView.bounds.midY, width: 0, height: 0)
        top.present(sheet, animated: true)
    }

    static func replyAccounts(_ store: InstanceStore) {
        let list: [[String: Any]] = store.instances.map { i in
            [
                "id": i.id.uuidString,
                "email": i.userEmail,
                "name": i.userName ?? NSNull(),
                "host": i.baseURL.host ?? "",
                "active": i.id == store.activeInstance?.id,
            ]
        }
        send(["type": "accounts", "accounts": list])
    }

    static func notificationStatus() async -> String {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral: return "authorized"
        case .denied: return "denied"
        default: return "notDetermined"
        }
    }

    static func replyNotificationStatus() async {
        send(["type": "notificationStatus", "status": await notificationStatus()])
    }

    /// Nunca pedida: mostra o pedido do iOS. Já negada: o iOS não deixa pedir
    /// de novo, então abre os Ajustes do iPhone na tela do Velix.
    static func requestNotifications() async {
        let status = await notificationStatus()
        if status == "denied" {
            if let url = URL(string: UIApplication.openSettingsURLString) {
                await UIApplication.shared.open(url)
            }
        } else if status == "notDetermined" {
            _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
            UIApplication.shared.registerForRemoteNotifications()
        }
        await replyNotificationStatus()
    }
}

/// `WKUserContentController` retém o handler — sem este proxy fraco o
/// coordinator (e o WebView) nunca seriam liberados ao trocar de painel.
private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}

#Preview {
    MainTabView()
        .environment(AppSession())
}
