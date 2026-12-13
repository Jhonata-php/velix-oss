# Push no app (Firebase)

O app do Velix (Android e iOS) recebe notificações por Firebase Cloud Messaging (FCM). A configuração é opcional: sem ela, o painel não envia push pelo Firebase local. Em instalações conectadas ao Velix Cloud, o envio do app pode sair pelo Velix Cloud; para usar seu próprio projeto Firebase, siga os passos abaixo.

O push do navegador (painel instalado como PWA) usa Web Push (VAPID) e não depende do Firebase.

## 1. Criar o projeto no Firebase

1. Acesse o [Firebase Console](https://console.firebase.google.com/) e crie um projeto (ou use um existente).
2. No projeto, abra **Configurações do projeto** (ícone de engrenagem).

## 2. Registrar o app Android

1. Em **Configurações do projeto > Geral > Seus apps**, clique em **Adicionar app** e escolha **Android**.
2. Informe o nome do pacote: `com.velix.app`.
3. Baixe o arquivo `google-services.json`.
4. Copie o arquivo para `apps/android/app/google-services.json` (no lugar do exemplo):

   ```bash
   cp apps/android/app/google-services.json.example apps/android/app/google-services.json
   # depois substitua o conteúdo pelo google-services.json baixado do Firebase
   ```

O arquivo real não é versionado (`.gitignore` já ignora `apps/android/app/google-services.json`). O build Android só aplica o plugin do Google Services quando esse arquivo existe.

## 3. Registrar o app iOS

1. Em **Configurações do projeto > Geral > Seus apps**, clique em **Adicionar app** e escolha **iOS**.
2. Informe o ID do pacote: `com.velix.app`.
3. Baixe o arquivo `GoogleService-Info.plist`.
4. Salve o arquivo como `apps/ios/Velix/GoogleService-Info.plist` (no lugar do exemplo):

   ```bash
   cp apps/ios/Velix/GoogleService-Info.plist.example apps/ios/Velix/GoogleService-Info.plist
   # depois substitua o conteúdo pelo GoogleService-Info.plist baixado do Firebase
   ```

O arquivo real não é versionado (`.gitignore` já ignora `apps/ios/Velix/GoogleService-Info.plist`).

Para enviar push a aparelhos iOS, configure também a chave de autenticação APNs no Firebase: **Configurações do projeto > Cloud Messaging > app iOS > chave de autenticação APNs (.p8)**. Sem isso, o Firebase recusa o envio para iOS.

## 4. Criar a chave de conta de serviço (API)

A API do Velix usa uma conta de serviço do Firebase para enviar notificações.

1. Em **Configurações do projeto > Contas de serviço**, clique em **Gerar nova chave privada**.
2. O Firebase baixa um arquivo JSON. O conteúdo desse JSON vai na variável `FIREBASE_SERVICE_ACCOUNT_JSON`.

A variável precisa conter o JSON em uma linha só. Exemplo no `.env` da API (`apps/api/.env`):

```env
FIREBASE_SERVICE_ACCOUNT_JSON={"type":"service_account","project_id":"seu-projeto",...}
```

Notas:

- Não quebre a linha no meio do JSON. As quebras `\n` dentro de `private_key` já vêm escapadas no arquivo baixado; mantenha-as como `\n`.
- Não commite o `.env` nem o JSON da conta de serviço.
- O `docker-compose.yml` repassa `FIREBASE_SERVICE_ACCOUNT_JSON` para o container da API.
- O `install.sh` preserva o valor já configurado no `.env` entre atualizações. Em instalação nova, se a variável estiver vazia, o instalador pode preencher um valor padrão; para usar o seu próprio projeto Firebase, defina `FIREBASE_SERVICE_ACCOUNT_JSON` no `.env` com a chave do seu projeto.

## 5. Aplicar e validar

Depois de definir a variável, reinicie a API para ela carregar a configuração:

```bash
# desenvolvimento
# pare e suba de novo o processo da API

# instalação com Docker Compose
docker compose up -d api
```

Para confirmar, registre o app no painel e use o envio de teste em **Configurações > Alertas**. Se houver erro, a mensagem do teste indica a causa (por exemplo, credencial de outro projeto ou APNs ausente no iOS).

## Arquivos de referência

- `apps/android/app/google-services.json.example`
- `apps/ios/Velix/GoogleService-Info.plist.example`
- `apps/api/.env.example` (`FIREBASE_SERVICE_ACCOUNT_JSON`)
