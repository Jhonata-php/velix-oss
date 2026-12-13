import UIKit
import FirebaseCore
import FirebaseMessaging
import UserNotifications

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate, MessagingDelegate {
    /// Mesmo topic que o velix-admin usa pra mandar avisos manuais (manutenção,
    /// mudança de preço) — ver internal/firebase/firebase.go no repositório
    /// velix-admin, e PushManager.kt no Android. Trocar aqui sem trocar lá
    /// quebra o envio silenciosamente: o velix-admin continua "enviando com
    /// sucesso", só que pra ninguém.
    private static let broadcastTopic = "velix_broadcast"

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // ponytail: FirebaseApp.configure() lança NSException (crash) se
        // GoogleService-Info.plist não estiver no bundle — checa antes em vez
        // de deixar o app inteiro morrer por causa de push não configurado.
        if Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil {
            FirebaseApp.configure()
            Messaging.messaging().delegate = self
        } else {
            print("Firebase não configurado (GoogleService-Info.plist ausente) — push notification desabilitado.")
        }
        UNUserNotificationCenter.current().delegate = self
        application.registerForRemoteNotifications()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        guard FirebaseApp.app() != nil else { return }
        Messaging.messaging().apnsToken = deviceToken
    }

    /// Dispara assim que o Firebase termina de trocar o `apnsToken` (setado
    /// acima) pelo token FCM de verdade — é assíncrono, então nunca
    /// acontece no mesmo instante em que o app termina de abrir. É a única
    /// forma confiável de saber quando o token está pronto (ver
    /// PushManager.registerToken pro motivo de ler `Messaging.messaging()
    /// .fcmToken` direto na abertura do app quase sempre pegar `nil`).
    /// `fcmToken` pode vir `nil` quando o Firebase invalida o token atual
    /// (ex.: reinstalação) — nada a fazer nesse caso, o SDK gera um novo em
    /// seguida e chama este método de novo sozinho.
    func messaging(_ messaging: Messaging, didReceiveRegistrationToken fcmToken: String?) {
        guard let fcmToken else { return }
        Task { await PushManager.shared.registerToken(fcmToken) }
        // Só dá pra assinar o topic com um token válido em mãos — assinar
        // antes (ex.: didFinishLaunching) falha na hora porque o APNs token
        // ainda não existe, sem retry automático do SDK. Reassinar em toda
        // troca de token é seguro e barato (idempotente do lado do FCM).
        Messaging.messaging().subscribe(toTopic: Self.broadcastTopic)
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        PushManager.shared.handleNotificationTap(userInfo: response.notification.request.content.userInfo)
        completionHandler()
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }
}
