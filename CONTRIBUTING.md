# Contribuindo com o Velix

Obrigado por querer ajudar! O projeto é licenciado sob AGPL-3.0 — ao contribuir, você concorda que sua contribuição use a mesma licença.

## Como rodar localmente
1. `cp apps/api/.env.example apps/api/.env` e ajuste os valores.
2. Suba um Postgres (`DATABASE_URL` do `.env`).
3. `npm install` na raiz e em `apps/api` e `apps/web`, depois `npm run dev`.

## Pull requests
- Um assunto por PR, com descrição do que mudou e por quê.
- Rode os testes de `apps/api` antes de abrir.
- Não commite segredos, `.env`, `google-services.json` nem `GoogleService-Info.plist`.

## Push no app (Firebase)
Opcional. Veja o passo a passo em [`docs/firebase-push.md`](docs/firebase-push.md) para criar o projeto Firebase, copiar os arquivos `.example` em `apps/android/app/` e `apps/ios/Velix/` e configurar `FIREBASE_SERVICE_ACCOUNT_JSON`.
