import SwiftUI

@main
struct VelixApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    @State private var session = AppSession()
    // Começa destravado só quando NÃO existe sessão lembrada nenhuma (tela
    // de boas-vindas não tem nada sensível pra proteger) — assim que uma
    // instância é adicionada, a próxima vez que `hasAnyInstance` virar
    // true (login concluído, ou reabrir o app já logado) passa a exigir
    // Face ID antes de mostrar qualquer coisa.
    @State private var isUnlocked = false
    @Environment(\.scenePhase) private var scenePhase
    @State private var pairingError: String?
    /// Quando o app saiu de vista. Volta rápida (abrir os Ajustes pra ligar
    /// notificação, copiar um código) não pede Face ID de novo; mais de 1 min
    /// fora, tranca.
    @State private var backgroundedAt: Date?

    var body: some Scene {
        WindowGroup {
            Group {
                if session.hasAnyInstance {
                    if isUnlocked {
                        MainTabView()
                    } else {
                        LockScreenView(onUnlock: { isUnlocked = true })
                    }
                } else {
                    WelcomeView()
                }
            }
            .overlay {
                if scenePhase != .active && session.hasAnyInstance {
                    ZStack {
                        Color(uiColor: .systemBackground).ignoresSafeArea()
                        Image("VelixMark").resizable().scaledToFit().frame(width: 72, height: 72)
                    }
                }
            }
            .environment(session)
            .tint(VelixTheme.purple)
            // QR do painel lido pela câmera do iPhone: `velix://parear?...`
            // abre o app e já entra no painel, sem digitar nada.
            .onOpenURL { url in
                Task { await pair(with: url) }
            }
            .alert("Não foi possível parear", isPresented: Binding(get: { pairingError != nil }, set: { if !$0 { pairingError = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(pairingError ?? "")
            }
            .task {
                PushManager.shared.instanceStore = session.instanceStore
                PushManager.shared.session = session
                await PushManager.shared.registerPendingTokenIfNeeded()
                if let active = session.instanceStore.activeInstance {
                    await PushManager.shared.registerCurrentToken(for: active, apiClient: session.apiClient(for: active))
                }
            }
        }
        // Tranca de novo quando o app fica mais de 1 minuto fora de vista —
        // achar o app aberto na tela de recentes não pode valer como "já
        // autenticado". A capa abaixo esconde o painel na tela de recentes.
        .onChange(of: scenePhase) { _, newPhase in
            if newPhase == .background { backgroundedAt = Date() }
            if newPhase == .active, let since = backgroundedAt {
                if Date().timeIntervalSince(since) > 60 { isUnlocked = false }
                backgroundedAt = nil
            }
            // Voltou dos Ajustes do iPhone: avisa o painel se a permissão mudou.
            if newPhase == .active { Task { await NativeBridge.replyNotificationStatus() } }
        }
        // Sem isto, remover a única instância (volta pra WelcomeView) e
        // parear uma nova sem o app nunca sair de primeiro plano reabria
        // direto em MainTabView — `isUnlocked` ficava `true` de antes,
        // pulando o Face ID pra sessão nova.
        .onChange(of: session.hasAnyInstance) { _, hasInstance in
            if !hasInstance { isUnlocked = false }
        }
    }

    @MainActor
    private func pair(with url: URL) async {
        guard url.scheme?.lowercased() == "velix" else { return }
        switch await PairingLink.redeem(url.absoluteString) {
        case .success(let instance):
            session.instanceStore.add(instance)
            await PushManager.shared.registerCurrentToken(for: instance)
        case .failure(let error):
            pairingError = (error as? LocalizedError)?.errorDescription
                ?? "O QR code expirou ou já foi usado. Gere um novo no painel (Mais → App móvel)."
        }
    }
}
