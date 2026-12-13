import SwiftUI

/// Marcador de rota pro passo "Adicionar instância" dentro da pilha da
/// `WelcomeView` — só existe pra dar um tipo a mais pro `navigationDestination`
/// empilhar, o conteúdo em si é `AddInstanceContent`.
private struct AddInstanceRoute: Hashable {}

/// Tela mostrada só no primeiro acesso (nenhuma instância salva ainda) — ver
/// `VelixApp`. Dona da própria `NavigationPath`, empilhando
/// Adicionar instância → Login → 2FA como push nativo (mesmo padrão de
/// `AddInstanceView`, só que hospedado aqui em vez de numa pilha própria —
/// evita aninhar duas `NavigationStack`, que deixava o teclado lento pra
/// abrir no primeiro toque do campo de domínio).
struct WelcomeView: View {
    var onFinished: () -> Void = {}

    @Environment(AppSession.self) private var session
    @State private var path = NavigationPath()
    @State private var isScanning = false
    @State private var scanError: String?

    var body: some View {
        NavigationStack(path: $path) {
            content
                .navigationDestination(for: AddInstanceRoute.self) { _ in
                    AddInstanceContent(onFinished: onFinished, path: $path)
                }
                .navigationDestination(for: URL.self) { baseURL in
                    LoginView(baseURL: baseURL, path: $path, onFinished: onFinished)
                }
                .navigationDestination(for: TwoFactorRoute.self) { route in
                    TwoFactorView(route: route, onFinished: onFinished)
                }
                .navigationDestination(for: ApprovalRoute.self) { route in
                    ApprovalView(route: route, path: $path, onFinished: onFinished)
                }
        }
    }

    private var content: some View {
        ZStack {
            VelixBackground()

            VStack(spacing: 0) {
                Spacer()

                Image("VelixMark")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 88, height: 88)

                Text("Velix")
                    .font(.system(size: 34, weight: .bold))
                    .foregroundStyle(.primary)
                    .padding(.top, 20)

                Text("Bem-vindo")
                    .font(.system(size: 20, weight: .semibold))
                    .foregroundStyle(VelixTheme.purple)
                    .padding(.top, 6)

                Text("Seu painel Velix no iPhone, com notificações. No painel, abra Mais → App móvel e leia o QR code.")
                    .font(.system(size: 16))
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.top, 12)
                    .padding(.horizontal, 36)

                Spacer()
                Spacer()

                if let scanError {
                    Text(scanError)
                        .font(.footnote)
                        .foregroundStyle(.red)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)
                        .padding(.bottom, 12)
                }

                VStack(spacing: 12) {
                    Button {
                        scanError = nil
                        isScanning = true
                    } label: {
                        Label("Ler QR code do painel", systemImage: "qrcode.viewfinder")
                    }
                    .buttonStyle(VelixPrimaryButtonStyle())

                    Button("Entrar com o endereço do painel") {
                        path.append(AddInstanceRoute())
                    }
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(VelixTheme.purple)
                    .padding(.vertical, 6)
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 24)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .principal) { Text("") } }
        .fullScreenCover(isPresented: $isScanning) {
            QRPairingScanView { result in
                switch result {
                case .success(let instance):
                    session.instanceStore.add(instance)
                    Task { await PushManager.shared.registerCurrentToken(for: instance) }
                    onFinished()
                case .failure(let error):
                    scanError = (error as? LocalizedError)?.errorDescription ?? "Não foi possível parear pelo QR code."
                }
            }
        }
    }
}

#Preview {
    WelcomeView()
        .environment(AppSession())
}
