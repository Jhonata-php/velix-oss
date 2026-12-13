# Guia de instalação: do `install.sh` ao primeiro login

Este guia acompanha a instalação e a atualização do Velix num servidor
Ubuntu/Debian, do comando `sudo ./install.sh` até a primeira tela do painel.
As perguntas, os caminhos e os comandos citados aqui foram conferidos no
`install.sh` da raiz do repositório na data em que este guia foi escrito.

## Capturas de tela neste guia

A captura do painel depois do login é um arquivo real do repositório
(`docs/screenshots/dashboard.png`, a mesma imagem usada no README). As
etapas do terminal são mostradas como transcrições de texto, copiadas das
mensagens e perguntas do próprio `install.sh`, e não como imagens: uma
captura de terminal só existe de verdade numa máquina onde o instalador
rodou. Para completar o guia numa instalação real, sugerimos guardar
capturas com estes nomes em `docs/screenshots/` e substituir as transcrições
de texto correspondentes:

- `install-terminal.png`: o banner e o resumo da instalação no terminal.
- `install-login.png`: a tela de login do painel.
- `install-primeiro-acesso.png`: o painel logo após entrar.

Enquanto essas capturas não existem, nenhum link de imagem quebrado é
apontado neste documento.

## Antes de começar

Requisitos conferidos no `install.sh` e no README:

| Item | Valor | Onde o instalador confere |
|---|---|---|
| Sistema | Ubuntu ou Debian (README: 22.04 ou mais recente) | `detect_system()` aceita outros sistemas com aviso, mas o suporte declarado é Ubuntu/Debian |
| Acesso | root, ou um usuário com `sudo` | `require_root()` encerra pedindo root ou sudo |
| Memória RAM | pelo menos 1800 MB; recomendado 2 GB ou mais | `MIN_MEMORY_MB` e o aviso de `check_hardware()` |
| Espaço em disco | pelo menos 5 GB livres; recomendado mais que isso | aviso de `check_hardware()` |
| Docker | Engine 24.0.0 ou mais recente, API do Docker 1.40 ou mais recente | `MIN_DOCKER_VERSION` e `MIN_DOCKER_API_VERSION`, em `check_traefik_compatibility()` |
| Rede | saída para `apt`, para o Docker Hub e para `api.ipify.org` (o instalador detecta o IP público por ela) | `install_dependencies()` e `detect_public_ip()` |

Notas sobre os dois primeiros itens:

- Com menos de 1800 MB de RAM e menos de 2 GB de swap, o instalador cria um
  arquivo de swap de 4 GB (`ensure_swap()`, variável `SWAP_SIZE_GB`) para o
  build não falhar por falta de memória. Isso deixa o servidor mais lento,
  não dispensa a RAM recomendada.
- Se o Docker já estiver no servidor, ele é mantido. Se a versão for antiga
  demais para o Traefik usado pelo painel (imagem `traefik:v3.7` no modo com
  domínio), o instalador para com uma mensagem pedindo para atualizar o
  Docker Engine antes de continuar.

## Decidir o modo de acesso antes de rodar

O instalador oferece dois modos. A escolha muda as portas, o DNS e o
certificado, então vale decidir antes:

| | Com domínio e HTTPS | Sem domínio, por porta |
|---|---|---|
| Pergunta no instalador | "Deseja configurar um domínio com SSL automático?" aceita (padrão: sim) | a mesma pergunta negada |
| URL do painel | `https://SEU_DOMINIO` | `http://IP_DO_SERVIDOR:PORTA` (porta padrão 3000) |
| O que atende às requisições | Traefik dos containers (`velix-traefik`) | o container web publica a porta escolhida |
| Portas no servidor | 80 e 443 | a porta do painel (padrão 3000) |
| Certificado | Let's Encrypt via desafio HTTP-01 na porta 80 | nenhum; o acesso é HTTP puro |
| DNS necessário | um registro A do domínio para o IP público do servidor | nenhum registro; basta o IP |

O modo com domínio é o caminho descrito no README. O modo por porta serve
para testar rápido, para uso dentro de uma rede privada, ou para quando o
domínio ainda não resolve para o servidor.

## Passo a passo no terminal

### 1. Baixar o repositório e rodar o instalador

```bash
git clone https://github.com/Jhonata-php/velix-oss.git
cd velix-oss
chmod +x install.sh
sudo ./install.sh
```

O log completo da execução fica em `/var/log/velix-install.log`. Para
acompanhar outra sessão ao mesmo tempo (ou revisar depois de uma falha):

```bash
tail -f /var/log/velix-install.log
```

Só uma instalação ou atualização pode rodar por vez: o instalador usa um
lock em `/var/run/velix-install.lock` e, se outra execução estiver ativa,
avisa o PID dela e encerra.

### 2. O banner

A primeira tela do instalador é esta (transcrição do `show_banner()`):

```text
██╗   ██╗███████╗██╗     ██╗██╗  ██╗
██║   ██║██╔════╝██║     ██║╚██╗██╔╝
██║   ██║█████╗  ██║     ██║ ╚███╔╝
╚██╗ ██╔╝██╔══╝  ██║     ██║ ██╔██╗
 ╚████╔╝ ███████╗███████╗██║██╔╝ ██╗
  ╚═══╝  ╚══════╝╚══════╝╚═╝╚═╝  ╚═╝

Plataforma de infraestrutura, aplicações e automação

Instalador oficial do Velix 1.40.72
```

A versão exibida vem de `apps/api/VERSION`; numa cópia avulsa do script ela
pode aparecer como `dev`.

### 3. Verificações automáticas

Em seguida o instalador, nesta ordem: confirma o sistema operacional, mostra
CPU, memória e disco livre, atualiza a lista de pacotes e instala as
dependências (`ca-certificates`, `curl`, `dnsutils`, `git`, `gnupg`, `jq`,
`openssl`, `rsync`, `iptables`, `fail2ban`, `iproute2`, `util-linux`,
`openssh-client`), cria swap se faltar memória, e detecta o IP público com
`curl -4 -fsSL https://api.ipify.org`. Se a detecção falhar, ele usa o
primeiro IP de `hostname -I` e avisa.

### 4. Perguntas da instalação inicial

Numa instalação nova, o instalador pergunta (texto exato das perguntas, com
o padrão entre colchetes quando existe):

```text
? Diretório de instalação [/opt/velix]:
? E-mail do administrador [admin@velix.local]:
? Senha do administrador, deixe vazio para gerar:
? Deseja configurar um domínio com SSL automático? [S/n]:
```

- **Diretório de instalação**: padrão `/opt/velix`. É para lá que os arquivos
  são copiados e onde ficam `.env`, `docker-compose.override.yml` e os
  volumes referenciados. Os exemplos deste guia usam esse padrão.
- **E-mail do administrador**: padrão `admin@velix.local`. Precisa passar na
  validação de formato do instalador; se não passar, a pergunta se repete.
- **Senha do administrador**: mínimo de 8 caracteres. Digitar em branco faz o
  instalador gerar uma senha aleatória de 20 caracteres, que aparece no
  resumo final (passo 7). A senha digitada não ecoa no terminal.
- **Domínio com SSL automático**: se a resposta for sim, o instalador pede
  "Domínio do painel, sem http ou https" (por exemplo `velix.example.com`) e
  "E-mail para o certificado SSL", com o e-mail do administrador como padrão.
  Se a resposta for não, ele pede "Porta de acesso ao painel" (padrão 3000) e
  a URL passa a ser `http://IP_DO_SERVIDOR:PORTA`.

No fim das perguntas, um resumo mostra diretório, servidor, administrador e
URL, e o instalador pede a confirmação:

```text
? Confirma a instalação? [S/n]:
```

Responder não encerra sem instalar nada.

Atualização não pergunta de novo: se `/opt/velix/.env` já existe com
`WEB_ORIGIN` e `VELIX_ADMIN_EMAIL` preenchidos, o instalador reaproveita a
configuração, avisa que não é preciso responder nada, e mantém a senha atual
do administrador.

### 5. O que o instalador faz sozinho depois das respostas

Nesta ordem, cada etapa com spinner no terminal e saída completa no log:

1. Instala o Docker (Engine, CLI e Compose) se faltar, e confere a
   compatibilidade com o Traefik v3.7.
2. Confere se as portas necessárias estão livres: 80 e 443 no modo com
   domínio; a porta do painel no modo sem domínio. Porta ocupada gera um
   aviso e uma pergunta; continuar com a porta ocupada costuma significar
   que outro serviço vai disputar a mesma porta com o Velix.
3. Habilita o próprio servidor: gera a chave SSH local em
   `/opt/velix/.velix-local-key` e autoriza a chave pública no
   `/root/.ssh/authorized_keys`, para o painel enxergar esta máquina como um
   servidor gerenciado comum, na porta real do `sshd`.
4. Gera os segredos do `.env` (senha do Postgres, segredo JWT e segredo de
   credenciais) e grava o arquivo com permissão 600. Numa atualização,
   segredos e valores já existentes são preservados, inclusive
   `CF_DNS_API_TOKEN` e `VELIX_LOCAL_SERVER_ID`.
5. No modo com domínio, gera o `docker-compose.override.yml` com o Traefik
   nas portas 80/443 e ativa o certificado Let's Encrypt do painel; no modo
   sem domínio, o mesmo arquivo publica a porta do painel.
6. No modo com domínio, confere o DNS: o domínio precisa resolver para o IP
   público detectado. Se não resolver, ele mostra o registro A esperado e
   pergunta se pode continuar mesmo assim (ver "Problemas comuns").
7. Aplica as regras de firewall dos containers, ativa o `fail2ban` para SSH
   e cria o serviço systemd `velix` (com a unidade do atualizador pelo
   painel).
8. Constrói as imagens, sobe os containers `velix-postgres`, `velix-api`,
   `velix-web` (e `velix-traefik`, no modo com domínio), espera os
   healthchecks ficarem saudáveis e testa o painel com um `curl` local
   antes de concluir.

### 6. A tela final da instalação

```text
  ✔ Velix instalado com sucesso

  ┃ URL:             https://velix.example.com
  ┃ Administrador:   admin@velix.local
  ┃ Senha:           SENHA_GERADA_OU_DIGITADA

  Diretório:       /opt/velix
  Configuração:    /opt/velix/.env
  Log:             /var/log/velix-install.log
  Proxy:           Traefik
  SSL:             Let's Encrypt
```

(No modo sem domínio, as duas últimas linhas são substituídas por
`Porta: 3000`. Numa atualização, a linha da senha diz apenas
"(inalterada)".) Em seguida o instalador lista os comandos úteis:
`docker compose ps`, `docker compose logs -f`, `tail -f` do log,
`systemctl restart velix`, `iptables -S DOCKER-USER` e
`fail2ban-client status sshd`.

Guarde a URL, o e-mail e a senha mostrados aqui num local seguro antes de
fechar o terminal. Se a senha foi gerada, ela só é exibida neste resumo;
ela também fica salva em `VELIX_ADMIN_PASSWORD` dentro do `.env` (permissão
600, dono root). O próprio instalador avisa: o `.env` contém senhas e
segredos do sistema, e a senha do administrador deve ficar guardada em local
seguro.

## Primeiro login

1. Abra no navegador a URL do resumo final, seguida de `/login`. No modo com
   domínio: `https://velix.example.com/login`. No modo sem domínio:
   `http://IP_DO_SERVIDOR:3000/login` (com a porta escolhida).
2. A tela de login mostra o título "Bem-vindo ao Velix" e a frase "Entre para
   acessar seu ambiente.", com os campos E-mail, Senha, a opção "Lembrar de
   mim", o link "Esqueci minha senha" e o botão "Entrar".
3. Preencha o e-mail do administrador e a senha do resumo final e clique em
   Entrar. O e-mail é normalizado (espaços removidos e letras em minúsculas)
   antes do envio; a senha é enviada exatamente como digitada.
4. Quem criou a conta do administrador foi o seed da API
   (`apps/api/prisma/seed.js`) a partir de `VELIX_ADMIN_EMAIL` e
   `VELIX_ADMIN_PASSWORD` do `.env`, na primeira subida. O seed é
   idempotente: se o administrador já existe, ele não recria a conta nem
   troca a senha. Por isso, rodar o instalador de novo (atualização) não
   redefine a senha.
5. Com a senha certa, a aplicação entra no painel (`/dashboard`, por padrão).
   Não há troca de senha obrigatória no primeiro acesso.

A tela do painel depois do login é esta:

![Dashboard do Velix após o primeiro login](screenshots/dashboard.png)

Logo após entrar, duas providências:

- **Troque a senha gerada** (ou a senha inicial, se ela for fraca ou tiver
  sido compartilhada para ajudar na instalação) em Configurações de
  segurança, em `/settings/security`, que é onde ficam o formulário de troca
  de senha e o cartão do segundo fator.
- **Ative o segundo fator** na mesma tela: app autenticador ou aprovação
  pelo app do Velix, com códigos de recuperação guardados fora do servidor.
  A partir daí o login passa a pedir o código, ou a aprovação no celular,
  depois da senha.

Se o login mostrar erro de credencial, confira primeiro o e-mail com calma
(lembre que ele é passado para minúsculas) e depois a senha do resumo final
ou do `.env`. Ver a seção "Login recusado depois de reinstalar" abaixo.

## Problemas comuns

### O domínio não aponta para o servidor (DNS)

Sintoma: o instalador avisa "O domínio ainda não aponta para o IP detectado",
mostra o registro esperado e pergunta se pode continuar; ou, depois da
instalação, o navegador não resolve o domínio, abre outra página, ou mostra
erro de certificado. O painel pode continuar respondendo pelo IP local no
servidor, mas o certificado Let's Encrypt do domínio fica pendente.

O que o instalador espera: um registro `A` do nome exato digitado (por
exemplo `velix` em `velix.example.com`) apontando para o IP público detectado
na etapa "Detectando rede". Conferir do próprio servidor e de fora dele:

```bash
curl -4 -fsSL https://api.ipify.org
dig +short A velix.example.com
```

Os dois valores precisam coincidir. Se o `dig` mostrar outro IP, ou nenhum:

- Corrija o registro A no provedor de DNS: tipo A, nome igual ao domínio
  digitado no instalador, valor igual ao IP público do servidor.
- Aguarde a propagação. Registros novos ou alterados podem levar de minutos
  a horas para aparecer em todos os resolvedores; durante esse tempo o
  certificado não é emitido.
- Se o domínio estiver atrás do proxy laranja da Cloudflare (proxy ligado),
  o desafio HTTP-01 do certificado do painel bate no edge da Cloudflare e
  não neste servidor, então a emissão não completa. Para emitir o primeiro
  certificado, deixe o registro do painel em modo DNS apenas (nuvem cinza)
  até o certificado existir; depois disso, avalie ligar o proxy sabendo que
  o Traefik do painel usa o resolvedor HTTP-01 chamado `letsencrypt`. Os
  resolvedores que o painel cria para as aplicações publicadas usam DNS-01
  via Cloudflare e não dependem disso.
- Continuar a instalação com o DNS errado não é fatal: o instalador avisa
  que o certificado ficará pendente e segue. Depois de corrigir o DNS, o
  Traefik emite o certificado sem precisar reinstalar; se o painel não
  responder pelo domínio, rode `systemctl restart velix` a partir de
  `/opt/velix` e confira os logs (ver abaixo).
- Enquanto o painel ou o Traefik está reiniciando, o navegador pode mostrar
  a página de sistema "Recuperando os serviços" no lugar do painel. Isso é
  a página de fallback do Traefik (`apps/api/system-pages/`), não um erro de
  instalação; ela some sozinha quando os serviços voltam.

### Portas 80 e 443 ocupadas ou bloqueadas

Sintoma: o instalador avisa que a porta 80 ou a 443 "já está sendo
utilizada" e pergunta se pode continuar; ou a instalação termina, mas o
domínio não abre de fora (tempo limite, conexão recusada) enquanto o
`curl` local no servidor funciona.

Conferir quem está escutando, do próprio servidor:

```bash
ss -H -lnt "sport = :80"
ss -H -lnt "sport = :443"
ss -tlnp
```

O instalador usa a mesma primeira forma para testar cada porta. Se algo
responder, a porta pertence a outro serviço (outro servidor web, um proxy
antigo, um container de outro projeto). Identifique o dono com
`ss -tlnp` e decida: parar ou reconfigurar o outro serviço, ou desistir do
modo com domínio e reinstalar no modo por porta (remova
`/opt/velix/.env` para o instalador perguntar de novo; sem isso ele trata a
execução como atualização e não pergunta nada).

Depois, se as portas estiverem livres no servidor mas o acesso de fora
continuar falhando, o bloqueio está fora da máquina:

- **Firewall do provedor ou grupo de segurança** (painéis de VPS e nuvens):
  libere as portas 80 e 443 de entrada para o IP do servidor. No modo sem
  domínio, libere a porta do painel escolhida. Este firewall não é o do
  sistema operacional e o instalador não mexe nele.
- **Roteador ou NAT**: se o servidor está atrás de um roteador, é preciso
  encaminhar as portas 80/443 (ou a porta do painel) da borda para o IP
  local do servidor.
- **Teste em duas pontas**: o instalador testa o painel por dentro, com
  `curl -k` para `https://127.0.0.1` com o cabeçalho `Host` do domínio, sem
  depender do DNS. Se esse teste passou e o acesso externo não, o problema
  é DNS ou bloqueio fora do servidor, não o container.

### Firewall do servidor e das portas dos containers

O comportamento atual do instalador, que é o que costuma surpreender:

- **Não é UFW.** O instalador escreve um script próprio,
  `/usr/local/sbin/velix-firewall`, que aplica regras de `iptables` na chain
  `DOCKER-USER`: aceita as portas públicas do Velix (80 e 443 no modo com
  domínio; a porta do painel no modo sem domínio) e as conexões já
  estabelecidas, e descarta o restante do tráfego que chega pela interface
  de saída padrão vindo de fora. Tráfego entre containers e da rede interna
  continua livre.
- **UFW não bloqueia porta publicada pelo Docker.** Portas publicadas entram
  pelo `FORWARD` e são traduzidas antes do `INPUT`, então um `ufw deny`
  sozinho não fecha uma porta que um container publicou. É por isso que a
  política fica na `DOCKER-USER`, que é consultada antes das regras do
  Docker e é reaplicada a cada boot pelo `ExecStartPre` do `velix.service`.
- **O tráfego para o próprio host não é alterado.** SSH, e-mail e outros
  serviços do host continuam sob as suas regras. O instalador não escreve
  uma política `DROP` na chain `INPUT`.
- **Outras portas de containers nascem fechadas para fora.** Para liberar
  uma porta adicional de um container deste servidor, edite a variável
  `PORTS` em `/usr/local/sbin/velix-firewall`, adicione a porta à lista e
  rode `systemctl restart velix`. Confira o resultado com
  `iptables -S DOCKER-USER`.

Sintoma típico deste tema: o painel abre, mas uma aplicação publicada pelo
próprio painel não abre de fora, ou abre só dentro da rede do servidor.
Confira, nesta ordem: a porta está na lista `PORTS` do script de firewall;
o firewall do provedor libera essa porta; e o serviço está de pé com
`docker compose ps`. Lembre também que o `fail2ban` do instalador bane o IP
de quem erra o SSH 5 vezes em 10 minutos, por 1 hora: um bloqueio de SSH logo
depois de várias tentativas pode ser isso, e se confere com
`fail2ban-client status sshd`.

### Login recusado depois de reinstalar ou atualizar

Sintoma: a instalação termina com "sucesso", mas o e-mail e a senha antigos
não entram; ou a senha do resumo final não é aceita.

Causas prováveis, conferidas no código:

- Rodar o instalador de novo **não troca a senha**: numa atualização ele
  reaproveita o `.env`, o resumo final mostra a senha como "(inalterada)", e
  o seed da API não recria um administrador que já existe.
- A senha mostrada no resumo final é a de `VELIX_ADMIN_PASSWORD` no `.env`.
  Se o administrador já existia no banco quando aquela senha foi definida no
  `.env`, o login continua sendo o do banco, não o do arquivo. Confira o
  valor atual com acesso root, sem colar a saída em chats ou tickets:

  ```bash
  sudo grep '^VELIX_ADMIN_PASSWORD=' /opt/velix/.env
  ```

- O e-mail é normalizado para minúsculas no login e no seed; um e-mail com
  maiúsculas não é a causa, mas espaços colados no início ou no fim são
  removidos só do e-mail, nunca da senha.

Se a senha do banco foi perdida, não há redefinição automática pelo `.env`:
a redefinição é um ato explícito do operador, pelo script
`apps/api/scripts/reset-admin-password.js` (comando `npm run
admin:reset-password` em `apps/api/package.json`), executado a partir de um
checkout com as dependências instaladas e com o `DATABASE_URL` de produção
apontando para o Postgres do Velix, informando o e-mail do administrador.
Troque a senha pelas telas do painel sempre que o login antigo ainda
funcionar.

### O instalador parou ou uma etapa falhou

O log completo fica em `/var/log/velix-install.log`. Em caso de falha, o
próprio instalador imprime as últimas 40 linhas do log, a tabela de
containers (`velix-postgres`, `velix-api`, `velix-web` e, com domínio,
`velix-traefik`) e as últimas linhas do log do container que não está
saudável. Para continuar a investigação:

```bash
tail -n 100 /var/log/velix-install.log
cd /opt/velix
docker compose --env-file .env ps
docker compose --env-file .env logs --tail=200
systemctl restart velix
```

Outras situações previstas no instalador:

- **Já existe instalação em andamento**: outra execução segura o lock. Veja
  `tail -f /var/log/velix-install.log`; se ela travou, encerre o processo
  antigo e rode o instalador de novo.
- **Docker muito antigo**: a instalação para antes de subir qualquer
  container pedindo para atualizar o Docker Engine (mínimos no topo da
  seção "Antes de começar").
- **O servidor local aparece "offline" no painel**: a causa mais comum é o
  `PermitRootLogin no` no `sshd_config`, que o instalador detecta e avisa
  durante a instalação. Ajuste para `prohibit-password` no
  `/etc/ssh/sshd_config`, recarregue com `systemctl reload ssh` e rode o
  instalador de novo. A porta SSH usada é a real do `sshd_config`, não um
  palpite de 22.
- **Build lento ou morto por falta de memória**: confira a RAM e o swap
  (`free -h`); abaixo do mínimo o instalador cria o swap, mas um servidor
  no limite continua lento na primeira construção das imagens.

## Depois do primeiro acesso

- Troque a senha inicial e ative o segundo fator (seção "Primeiro login").
- Confira se o servidor onde o Velix roda aparece no painel como servidor
  gerenciado; é por essa conexão SSH local que o painel implanta nele.
- Para atualizar depois, rode `sudo ./install.sh` de novo no mesmo
  servidor: ele detecta a instalação existente, reaproveita a configuração
  e mantém banco, segredos e senha. O botão de atualização do painel usa o
  mesmo instalador por baixo.
- Para criar o primeiro projeto a partir deste servidor, o painel já tem o
  nó local cadastrado; o fluxo de deploy está fora do escopo deste guia.
