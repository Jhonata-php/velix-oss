import Foundation
import Observation

struct Instance: Codable, Identifiable, Equatable {
    let id: UUID
    let baseURL: URL
    let displayName: String
    let userEmail: String
    var accessToken: String
    var userName: String? = nil
}

extension Instance {
    /// Monta a `Instance` a partir da resposta de `/auth/login` (usada tanto no
    /// login direto quanto após confirmar o 2FA — ver Onboarding/LoginView e
    /// Onboarding/TwoFactorView). `nil` se a resposta não trouxer token/usuário.
    init?(baseURL: URL, loginResponse: LoginResponse) {
        guard let token = loginResponse.accessToken, let user = loginResponse.user else { return nil }
        self.init(
            id: UUID(),
            baseURL: baseURL,
            displayName: baseURL.host ?? baseURL.absoluteString,
            userEmail: user.email,
            accessToken: token,
            userName: user.name
        )
    }
}

/// Lista de instâncias Velix logadas (ver spec de UX, seção 2 — "multi-servidor"
/// no app é multi-instância, não multi-servidor dentro de uma instância só).
@Observable
final class InstanceStore {
    private let keychain: KeychainStore
    private let storageKey = "instances"
    private let activeKey = "active-instance-id"

    private(set) var instances: [Instance] = []
    private(set) var activeInstance: Instance?

    init(keychain: KeychainStore) {
        self.keychain = keychain
        load()
    }

    /// Adiciona e já abre o painel. Mesmo painel + mesmo usuário (ler o QR
    /// de novo, logar de novo) só renova o login — antes virava uma cópia
    /// na lista, e o painel novo nem abria.
    func add(_ instance: Instance) {
        if let index = instances.firstIndex(where: { $0.baseURL.host == instance.baseURL.host && $0.userEmail.lowercased() == instance.userEmail.lowercased() }) {
            instances[index].accessToken = instance.accessToken
            activeInstance = instances[index]
        } else {
            instances.append(instance)
            activeInstance = instance
        }
        persist()
    }

    func remove(_ instance: Instance) {
        instances.removeAll { $0.id == instance.id }
        if activeInstance?.id == instance.id {
            activeInstance = instances.first
        }
        persist()
    }

    /// Sessão renovada dentro do painel (login de novo depois de o token
    /// expirar) — devolve a instância já atualizada.
    @discardableResult
    func updateToken(instanceId: UUID, token: String) -> Instance? {
        guard let index = instances.firstIndex(where: { $0.id == instanceId }) else { return nil }
        instances[index].accessToken = token
        if activeInstance?.id == instanceId { activeInstance = instances[index] }
        persist()
        return instances[index]
    }

    func setActive(_ instance: Instance) {
        guard instances.contains(where: { $0.id == instance.id }) else { return }
        activeInstance = instance
        persist()
    }

    func clearAllForTesting() {
        instances = []
        activeInstance = nil
        persist()
    }

    private func persist() {
        if let data = try? JSONEncoder().encode(instances) {
            keychain.save(data, forKey: storageKey)
        }
        if let activeInstance, let idData = activeInstance.id.uuidString.data(using: .utf8) {
            keychain.save(idData, forKey: activeKey)
        } else {
            keychain.delete(forKey: activeKey)
        }
    }

    private func load() {
        guard let data = keychain.read(forKey: storageKey),
              let decoded = try? JSONDecoder().decode([Instance].self, from: data) else { return }
        instances = decoded
        if let idData = keychain.read(forKey: activeKey),
           let idString = String(data: idData, encoding: .utf8),
           let id = UUID(uuidString: idString) {
            activeInstance = instances.first { $0.id == id }
        } else {
            activeInstance = instances.first
        }
    }
}
