import SwiftUI
import LocalAuthentication

/// Trava o app atrás de Face ID/Touch ID sempre que existe uma sessão
/// lembrada (`AppSession.hasAnyInstance`) — sem isto, achar o aparelho
/// destravado (ou perdido) dava acesso direto a todo servidor gerenciado
/// sem pedir nada de novo, só por já ter feito login uma vez antes.
/// `VelixApp` reseta o estado de desbloqueio ao voltar do background, então
/// tranca de novo toda vez que o app sai de vista, não só na primeira
/// abertura.
///
/// Política `.deviceOwnerAuthentication` (não `.deviceOwnerAuthentication
/// WithBiometrics`) de propósito: tenta Face ID/Touch ID primeiro, mas cai
/// pra senha do aparelho sozinho se a biometria falhar ou não estiver
/// configurada — mesmo comportamento padrão de app bancário, em vez de
/// travar quem desativou Face ID sem alternativa nenhuma.
struct LockScreenView: View {
    let onUnlock: () -> Void
    @Environment(\.scenePhase) private var scenePhase
    @State private var errorMessage: String?
    @State private var context: LAContext?

    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "faceid")
                .font(.system(size: 48))
                .foregroundStyle(VelixTheme.purple)
            Text("Velix está travado")
                .font(.headline)
            if let errorMessage {
                Text(errorMessage)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 32)
            }
            Button("Desbloquear") { authenticate(force: true) }
                .buttonStyle(.borderedProminent)
                .tint(VelixTheme.purple)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(uiColor: .systemBackground))
        // Só pede com o app em primeiro plano: pedido feito com o app ainda
        // abrindo (ou voltando dos Ajustes) ficava pendurado e a tela travava
        // em "Velix está travado" sem nada acontecer.
        .onAppear { if scenePhase == .active { authenticate() } }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { authenticate() }
        }
    }

    private func authenticate(force: Bool = false) {
        // Um pedido por vez; o botão cancela o pendurado e começa outro.
        if context != nil && !force { return }
        context?.invalidate()
        let ctx = LAContext()
        ctx.localizedCancelTitle = "Cancelar"
        context = ctx
        var evalError: NSError?
        // Aparelho sem Face ID/Touch ID/senha configurados não tem como
        // desbloquear de jeito nenhum — libera direto em vez de travar quem
        // não tem alternativa.
        guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &evalError) else {
            context = nil
            onUnlock()
            return
        }
        ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Desbloquear o Velix") { success, error in
            DispatchQueue.main.async {
                guard context === ctx else { return } // resposta de um pedido já cancelado
                context = nil
                if success {
                    errorMessage = nil
                    onUnlock()
                    return
                }
                switch (error as? LAError)?.code {
                case .userCancel, .appCancel, .systemCancel:
                    errorMessage = "Toque em Desbloquear para entrar."
                case .biometryLockout:
                    errorMessage = "Face ID bloqueado por tentativas — use o código do iPhone."
                default:
                    errorMessage = "Não foi possível confirmar sua identidade. Tente de novo."
                }
            }
        }
    }
}
