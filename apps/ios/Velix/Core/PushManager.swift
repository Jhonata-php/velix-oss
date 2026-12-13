import Foundation
import FirebaseCore
import FirebaseMessaging

/// Registra o token FCM em cada instância logada (ver spec de UX seção 7 —
/// mesmo token físico do aparelho, uma chamada de POST /push/devices por
/// instância, porque cada backend tem sua própria tabela de DeviceToken).
final class PushManager {
    static let shared = PushManager()

    struct RegisterDeviceBody: Encodable {
        let platform = "ios"
        let fcmToken: String
    }

    /// Setado uma vez em `VelixApp` (e nunca retido fortemente daqui) — só
    /// serve pra `handleNotificationTap` decidir qual instância abrir, ver
    /// abaixo.
    weak var instanceStore: InstanceStore?

    /// Também setado uma vez em `VelixApp` — usado por `registerToken` pra
    /// registrar o token FCM em TODA instância logada (precisa de
    /// `AppSession.apiClient(for:)`, que `instanceStore` sozinho não dá).
    weak var session: AppSession?

    var pendingDeepLinkServerId: String?
    var pendingDeepLinkInstanceId: UUID?
    /// Caminho do painel a abrir ao tocar na notificação (ex.: "/projects/1").
    var pendingDeepLinkPath: String?

    /// Token recebido de `AppDelegate.didReceiveRegistrationToken` antes de
    /// `session` ter sido setado (corrida com o `.task` de `VelixApp`, que
    /// roda depois de `didFinishLaunching` — num relaunch morno com token já
    /// em cache do Firebase, `didReceiveRegistrationToken` pode disparar
    /// primeiro). Guardado aqui e reprocessado assim que `session` chegar,
    /// em vez de simplesmente descartado.
    private var pendingToken: String?

    private init() {}

    /// `fcmToken` pode ser `nil` logo após `registerForRemoteNotifications()`
    /// — o Firebase SDK ainda não recebeu o `apnsToken` de volta do
    /// `AppDelegate` ou ainda não terminou de trocar ele pelo token FCM
    /// (troca é assíncrona). Isso é normal, não um erro: só não registra
    /// nada dessa vez.
    func registerCurrentToken(for instance: Instance, apiClient: APIClient) async {
        // ponytail: Messaging.messaging() dá fatalError se FirebaseApp.configure()
        // nunca rodou (sem GoogleService-Info.plist) — mesma guarda do AppDelegate.
        guard FirebaseApp.app() != nil else { return }
        guard let token = Messaging.messaging().fcmToken else { return }
        await post(token: token, to: apiClient)
    }

    /// Mesma coisa que a sobrecarga acima, mas deriva o `APIClient` de
    /// `session` — evita repetir `session.apiClient(for: instance)` em cada
    /// chamador (4 lugares antes desta função existir).
    func registerCurrentToken(for instance: Instance) async {
        guard let session else { return }
        await registerCurrentToken(for: instance, apiClient: session.apiClient(for: instance))
    }

    /// Reprocessa um token que chegou antes de `session` estar disponível
    /// (ver `pendingToken`) — chamado pelo `.task` de `VelixApp` logo depois
    /// de setar `session`.
    func registerPendingTokenIfNeeded() async {
        guard let token = pendingToken else { return }
        await registerToken(token)
    }

    /// Chamado pelo `AppDelegate` (`MessagingDelegate.didReceiveRegistrationToken`)
    /// assim que o Firebase termina de trocar o `apnsToken` pelo token FCM —
    /// diferente de `registerCurrentToken`, que lê `Messaging.messaging()
    /// .fcmToken` de forma síncrona: na primeira abertura do app (ou depois
    /// de reinstalar/limpar dados), essa troca ainda não terminou no
    /// instante em que a UI aparece (é assíncrona, depende de resposta da
    /// Apple), então `fcmToken` quase sempre estava `nil` bem quando
    /// `VelixApp.task` rodava, e nada disparava de novo depois — o
    /// registro simplesmente nunca acontecia nesse caso. Este método é a
    /// origem de verdade: dispara toda vez que o SDK tem um token válido
    /// pra entregar, e registra em TODA instância logada, não só a ativa,
    /// já que o mesmo token físico do aparelho serve pra todas.
    func registerToken(_ fcmToken: String) async {
        guard let session else {
            pendingToken = fcmToken
            return
        }
        pendingToken = nil
        for instance in session.instanceStore.instances {
            await post(token: fcmToken, to: session.apiClient(for: instance))
        }
    }

    /// `try?` engolia 401/5xx/erro de rede sem deixar rastro nenhum — de
    /// fora, um token de acesso expirado parecia idêntico a "Firebase nunca
    /// configurou". Loga a falha (sem log de sucesso, esse caminho já é o
    /// esperado na grande maioria das chamadas).
    private func post(token: String, to apiClient: APIClient) async {
        do {
            _ = try await apiClient.post("/push/devices", body: RegisterDeviceBody(fcmToken: token)) as EmptyResponse
        } catch {
            print("PushManager: falha ao registrar token FCM — \(error)")
        }
    }

    /// Deep link ao tocar numa notificação.
    ///
    /// Lacuna conhecida (spec de UX, seção 7): o payload do backend só carrega
    /// `serverId`, nunca um identificador de instância. Como o mesmo token
    /// físico do aparelho é registrado em CADA instância logada (ver
    /// `registerCurrentToken`, chamado uma vez por instância), não dá pra
    /// saber pelo token qual instância mandou o push — só o `serverId` do
    /// payload ajudaria, cruzando com a lista de servidores de cada
    /// instância, e essa lista não é cacheada localmente (fora de escopo
    /// desta task).
    ///
    /// Estratégia best-effort adotada:
    /// - Zero ou uma instância logada: sem ambiguidade — a instância ativa
    ///   (`InstanceStore.activeInstance`) é, por definição, a única.
    /// - Duas ou mais instâncias logadas: ambíguo de verdade. Sem uma busca
    ///   cross-instância (exigiria persistir o `/servers` de cada instância
    ///   localmente), a melhor aproximação é assumir que o push veio da
    ///   instância que já está ativa/em primeiro plano. Pode abrir o
    ///   servidor errado se o push vier de uma instância diferente da ativa
    ///   — limitação conhecida, não resolvida aqui.
    func handleNotificationTap(userInfo: [AnyHashable: Any]) {
        // O painel manda `url` (caminho relativo, ex.: "/projects/1"); avisos
        // antigos só traziam `serverId`.
        if let url = userInfo["url"] as? String, url.hasPrefix("/"), !url.hasPrefix("//") {
            pendingDeepLinkPath = url
        } else if let serverId = userInfo["serverId"] as? String {
            pendingDeepLinkServerId = serverId
            pendingDeepLinkPath = "/servers/\(serverId)"
        } else {
            return
        }
        pendingDeepLinkInstanceId = instanceStore?.activeInstance?.id
        NotificationCenter.default.post(name: .velixDeepLinkReceived, object: nil)
    }
}

extension Notification.Name {
    /// Disparado quando `handleNotificationTap` grava um deep link pendente
    /// — `PushManager` não é `@Observable`/injetado via `@Environment`, então
    /// isso é o jeito mais simples de a UI (ex.: `DashboardView`) saber que
    /// deve consumir `pendingDeepLinkServerId` sem precisar dar poll.
    static let velixDeepLinkReceived = Notification.Name("velixDeepLinkReceived")
}
