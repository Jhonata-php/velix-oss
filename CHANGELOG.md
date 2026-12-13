# Changelog

Versões publicadas do Velix. A release no GitHub usa sempre o mesmo número de
`apps/api/VERSION` — é ele que o painel mostra como versão instalada.

## Próxima (app Android)

### App
- **Android: "Adicionar servidor" no modal "Trocar de servidor" do painel** fechava o modal e não fazia nada (o app não tratava o pedido). Agora abre direto o pareamento por QR/login.

## 1.40.72

### Cluster
- **Painel reserva se prepara sozinho depois de atualizar**: não precisa mais entrar na página do cluster e clicar em "Preparar painel reserva" a cada atualização. Uns minutos depois de o painel subir na versão nova, o Velix leva código e imagens para o outro servidor e deixa o reserva pronto. O mesmo vale quando ele fica para trás por outro motivo, como imagens apagadas por uma limpeza do Docker no servidor reserva.
- Se o preparo falhar, o motivo aparece na página do cluster, a auto-correção tenta de novo algumas vezes com intervalo crescente e depois para e abre um alerta. O Velix não fica tentando sem parar.
- Logo depois de atualizar, o "Pronto para failover?" mostra o painel reserva como "o Velix prepara sozinho em até 5 min", e não mais como falha.
- **Página do cluster reorganizada**: no topo fica só o essencial: quem é o servidor principal, se está pronto para failover e o que está pendente, com o botão de cada pendência. Logo abaixo vêm os servidores. Os detalhes foram para abas: Projetos, Painel reserva, Replicação, Failover (checklist e o que fazer se um servidor cair) e Histórico.

## 1.40.71

### Loja
- **Home Assistant parava em "400: Bad Request" atrás do domínio/Traefik**: sem `trusted_proxies` configurado, o Home Assistant recusava toda requisição vinda do proxy reverso ("A request from a reverse proxy was received ... but your HTTP integration is not set-up for reverse proxies"). Agora os apps **"Home Assistant"** e **"Home Assistant + Mosquitto"** já sobem com um `configuration.yaml` liberando o proxy (`use_x_forwarded_for` + `trusted_proxies` nas redes Docker internas). Vale para novas instalações; uma instalação existente pode ser recriada pela loja ou ter o `configuration.yaml` ajustado à mão.

## 1.40.70

### Deploy
- **Deploy falhava com rede compartilhada entre serviços**: com "Modo de rede" `service:<outro>` na aba Avançado (sidecar de VPN, proxy ou firewall), o Velix ainda gravava a porta do serviço no compose e o Docker recusava ("conflicting options: port exposing and the container type network mode"). Agora o serviço com rede compartilhada sai sem porta, hostname e rede própria; a porta publicada nele passa para o serviço dono da rede, e o domínio aponta para o container do dono. As abas Visão geral e Domínios do serviço avisam quando a rede é compartilhada.
- **Deploy marcado como sucesso com o container caindo logo depois**: o deploy Git só registra sucesso depois que o container fica 25 s de pé sem reiniciar (e saudável, quando a imagem tem healthcheck). Se cair nesse tempo, o deploy aparece como falho no histórico com as últimas linhas do log do container.

## 1.40.69

### Loja
- **Novo app "Home Assistant + Mosquitto"**: provisiona num clique a automação residencial (Home Assistant) junto com o broker MQTT Mosquitto. O broker já sobe com listener local **1883** (texto puro, para o Home Assistant e apps na rede do servidor) e listener **8883 com TLS** usando um certificado self-signed gerado no deploy — pronto para dispositivos IoT locais. `mosquitto.conf`, certificado e dados ficam em volumes/arquivos persistentes; a autenticação começa aberta (`allow_anonymous true`) com o caminho para senha (`password_file`) já deixado pronto. Para expor o 8883 a dispositivos externos, publique a porta do serviço "Broker MQTT" na tela do projeto.

## 1.40.68

### Cluster
- **Mover o painel para o outro servidor do cluster**: com o painel reserva pronto no outro nó e a cópia em dia, o item "Painel reserva pronto" do "Pronto para failover?" oferece "Mover o painel para …". O painel para aqui, manda a última cópia do banco, sobe no outro servidor e o DNS do painel vai junto — fora do ar por 1 a 2 minutos. O servidor de onde ele saiu passa a guardar a cópia reserva. Se o outro não subir em 6 minutos, o painel volta a rodar aqui sozinho.
- Não vale para o servidor com a instalação completa do Velix (install.sh), cujo Traefik faz parte do projeto do painel.

## 1.40.67

### Cluster
- **O painel caía ao "voltar" para um servidor novo no lugar da origem**: com a origem excluída e outra máquina cadastrada com o mesmo nome/IP, a volta do painel parava o painel no reserva e mandava subir na máquina nova — que nunca teve o painel instalado. Agora a volta (automática ou pelo botão) confere antes se a origem tem o painel instalado, e o vigia do cluster também recusa.
- "Tornar este o servidor do painel" passa a valer também nesse caso (origem trocada por uma máquina sem o painel), e libera o banco do painel no outro nó.

## 1.40.66

### Cluster
- **Painel preso no reserva depois de excluir o servidor de origem**: se o servidor onde o painel morava caiu e depois foi excluído, o painel ficava para sempre como "reserva" — sem para onde voltar e sem cópia em outro nó. A faixa do topo agora oferece **"Tornar este o servidor do painel"**: o painel reinicia (cerca de 1 minuto) e volta a guardar a cópia reserva no outro servidor do cluster.
- "Pronto para failover?" deixa de cobrar o atualizador num servidor que nunca teve o painel e aponta para essa opção.

## 1.40.65

### Cluster
- Servidor excluído e cadastrado de novo no mesmo IP não trava mais a replicação nem o vigia ("Host key has changed") — a chave nova é reconhecida sozinha.

## 1.40.64

### UniFi
- Se o servidor de cópia (standby) não passa na pré-checagem, o erro agora diz qual item falhou (ex.: porta 8080 ocupada) e o que fazer, em vez de só "não passou".

## 1.40.63

### Servidores
- **Aposentar um servidor que caiu**: "Excluir servidor" agora desfaz a cópia (replicação) que apontava pra ele — antes a cópia continuava tentando enviar pro servidor que não existe mais e os avisos de falha não paravam.
- O Velix recusa excluir um servidor que ainda tem projetos ou bancos, dizendo quais são, em vez de apagá-los junto sem avisar.
- O aviso de exclusão explica o que acontece com a cópia e como ter outra: adicionar um servidor novo e ativar a replicação.

## 1.40.62

### Projetos
- **Modo de rede na aba Avançado** (`network_mode: service:<nome>`): um serviço pode usar a rede de outro serviço do mesmo projeto (ex.: um guarda de saída). Portas e domínios passam a ser do outro serviço.
- Limites de memória e CPU não eram salvos quando eram a única mudança; corrigido.

### Integrações
- Ao conectar o GitHub, a tela avisa para entrar na conta do GitHub antes (sem isso o GitHub pode mostrar o formulário vazio).

## 1.40.61

### IA conectada (MCP)
- Novas ferramentas: **parar projeto**, **remover projeto** (pede o nome do projeto para confirmar) e **consumo de CPU, memória e rede por serviço**. Ver `docs/mcp.md`.

## 1.39.0

### Cluster
- **Projetos que usam o mesmo banco mudam juntos.** Mover só o Apps deixava o strix no NS2 sem o postgre_db (que ficou no NS1). Agora o Velix descobre quem depende de quem (pelo nome do container no compose, nas variáveis e nos segredos), mostra "vai junto" antes e muda o grupo inteiro, bancos primeiro. Se um falhar no meio, os que já foram voltam — o grupo nunca fica dividido.
- **Atalho do Cluster na tela Servidores** (no app ficava escondido em "Mais"), com o estado num relance.
- O vigia passa a avisar também pelos canais de alerta (Telegram/Discord/webhook) — eles não dependem do servidor que caiu — e a trocar o DNS de domínios criados fora do Velix quando o registro na Cloudflare aponta pro servidor do projeto.

### Notificações
- Fim da enxurrada na virada: container parando/subindo na cópia preparada do outro servidor não avisa mais; durante uma mudança de servidor os containers ficam em silêncio e chega **um aviso só** ("Apps mudou para NS2 — 18 s"); o mesmo container travando em loop avisa no máximo uma vez a cada 15 min, com a contagem.
- Servidor que volta depois de uma queda: um aviso só com todos os projetos, em vez de um por projeto.

### Correções
- Preparo da cópia falhava com "no such volume" em projeto novo com volume (a troca do volume antigo, da 1.38.1, não tratava o caso de não existir volume nenhum no servidor de cópia).

## 1.38.2

### Correções
- Proteger um serviço não liga mais os outros serviços parados do mesmo projeto (antes rodava `up -d` no projeto inteiro); serviço sem volume não é nem reiniciado.

## 1.38.1

### Correções
- **Standby subindo dados antigos**: quando o servidor de cópia já tinha um volume Docker comum com o mesmo nome (sobra de outra replicação), o container preparado lá continuava nesse volume velho — numa queda subiria o banco antigo em vez da cópia. Agora o preparo guarda esse volume em `/var/lib/velix/standby-old/` (não apaga) e recria o container apontando pra cópia. Os standbys já preparados são refeitos sozinhos depois da atualização.

## 1.38.0

### Cluster num clique
- **"Ativar cluster"** na tela Cluster: escolhe os dois servidores e pronto — cópia nos dois sentidos, vigias ligados e (se marcar) todos os serviços protegidos. Ligar a replicação na tela de um servidor também liga a volta sozinho.
- **Projeto novo já nasce protegido** quando o cluster está ligado (opção "Proteger automaticamente os projetos novos", ligada por padrão). Serviço que você desligou de propósito não é religado.
- Serviço que aparecia protegido sem os dados na cópia volta a "não protegido" — antes o outro servidor podia subir um banco vazio numa queda.
- Cópia que não cabe no outro servidor não entra no ciclo (antes reenviaria a cópia completa a cada intervalo); o serviço segue no ar e o motivo aparece em GB.

## 1.37.0

### Cluster de verdade
- **Mover projeto de servidor** (tela Cluster → "Mover para…"): para aqui, manda só a diferença final, sobe no outro e troca o DNS. Se algo falhar no caminho, volta a rodar onde estava. Depois disso a cópia passa a correr ao contrário, sem reconfigurar nada.
- **Vigia em cada servidor** (`velix-node`): confere o outro a cada 15 s (SSH, o site dele e a própria internet — os três precisam concordar). Em modo automático assume os projetos do servidor que caiu, troca o DNS na Cloudflare e avisa no celular, mesmo que o painel tenha caído junto. Quando o servidor volta, ele para lá o que o outro assumiu (cerca) e guarda um snapshot do que tinha escrito, pra nada se perder.
- "Assumir os projetos" no servidor fora do ar, estado do vigia de cada nó e histórico de mudanças/failovers na tela Cluster.

### Replicação
- **Serviço "protegido" sem os dados na cópia** (mysql/postgre): um bug antigo marcava o serviço sem mover os volumes. Agora aparece como "dados fora da cópia" com botão Corrigir, e "Proteger os que faltam" também corrige.
- **Parada de segundos ao proteger um banco grande**: os dados são copiados com o serviço no ar; ele só para pra cópia final da diferença.
- **O armazenamento da cópia cresce sozinho** (era fixo em 20 GB e um banco de 37 GB não cabia). Sem espaço no disco, recusa com a conta em GB antes de mexer em qualquer coisa.
- Ciclo: um por vez; se o outro lado perdeu a base do incremental, manda a cópia completa na hora (antes falhava pra sempre); volta incremental depois de mudar de servidor; tamanho e tempo de cada envio registrados.

## 1.36.1

### Correções
- **CPU do servidor em 100% depois de abrir logs ao vivo**: fechar a tela de logs (ou o painel reiniciar) não encerrava o `docker logs -f` no servidor — ele ficava órfão rodando por horas e o Docker servindo um stream pra ninguém. No NS1 eram 3, há até 10 h, e o dockerd estava em ~78% de CPU; depois de encerrá-los, 1%. Agora os logs ao vivo e os vigias do monitoramento morrem junto com a conexão (teto de 6 h nos logs, por garantia), e uma faxina a cada 10 min encerra os que versões antigas deixaram.

## 1.36.0

### Correções
- **Enxurrada de "CPU alta — continua"**: o lembrete deveria sair a cada 15 min, mas a hora do último envio nunca era gravada (update vazio no banco) e ele saía a cada amostra — várias por minuto. Agora: lembrete a cada 30 min, no máximo 3; depois só o aviso de "normalizada".
- **Log da API**: a conferência de status escrevia um WARN por projeto a cada 2 min, mesmo sem mudança. Agora só registra mudança real.
- Conferência de status e coleta de métricas sem rodadas sobrepostas e com até 3 servidores em paralelo — um servidor lento não segura os outros.

### Novidades
- **Modo de manutenção do monitoramento** (`MONITORING_ENABLED=false`, ou por parte: vigias, métricas, status dos projetos), sem parar a API. Ver docs/monitoring.md.
- **Cluster (etapa 1)**: nova tela "Cluster" com os servidores lado a lado (uso, projetos, o que está protegido e onde fica a cópia de cada um), "Proteger os serviços que faltam" num clique e a configuração do failover (automático ou com confirmação). Replicação nos dois sentidos liberada (NS1 → NS2 e NS2 → NS1), com trava para um servidor nunca sobrescrever os dados que ele mesmo serve. Plano completo em docs/cluster.md.

## 1.35.1

### Correções
- **Replicação "Com falhas" com "snapshot falhou: Could not statfs"**: projeto replicado cujos serviços não têm volume de dados (nada pra copiar) fazia o ciclo falhar a cada minuto e marcava a replicação inteira como com falha. Agora ele é pulado sem erro — o container continua preparado no standby.

## 1.35.0

### Novidades
- **Projetos redesenhados**: cada projeto vira um cartão na grade — nome, servidor, situação ("3/3 rodando"), os serviços com ícone, domínio e status, e no rodapé o último deploy e a replicação. Nada mais de uma linha inteira pra um projeto de um serviço só.
- **Dois modos de ver**: "Por projeto" (cartões) ou "Por serviço" (cada projeto com seus serviços em peças compactas, até 4 por linha). Ordenar por nome ou mais recente. A escolha fica salva.
- **Busca de projetos** também acha pelo nome do serviço e pelo domínio.
- **Tela do serviço com coluna lateral** (no computador): os serviços do projeto — troca de um pro outro num clique, com o status de cada — e as seções do serviço logo abaixo. Título "projeto / serviço". No celular, um seletor pra trocar de serviço.

## 1.34.1

### Novidades
- **Limpeza do Docker por servidor** (aba Docker): mostra quanto ocupam imagens, containers, volumes e cache de build e quanto dá pra liberar; você escolhe o que limpar. Containers e volumes dos seus projetos ficam sempre, mesmo parados.

### Correções
- **A faxina automática podia apagar dados**: volume de um projeto que existe no Velix, mas sem container no momento (deploy que falhou no meio, `compose down` feito à mão), era removido como "sem uso". Agora é protegido.
- Servidor com Docker e Traefik aparecia como "Não preparado" (e não podia ser standby) até alguém abrir a aba Proxy.

## 1.34.0

### Novidades
- **Gráficos do servidor com histórico de verdade**: o painel grava as métricas a cada 2 minutos em segundo plano (antes só quando alguém abria a tela). A tela mostra as últimas 3 horas — agora com a linha da CPU — e os gráficos andam sozinhos a cada minuto.
- **App Android 2.0**: o app passa a ser o painel, igual ao do iPhone, com notificações pelo Firebase (inclusive com o app aberto), QR pela câmera e troca de painéis.

### Notificações melhores
- **Dizem o servidor**: "CPU alta em NS1", "Memória de NS2 normalizada", "Container parou em NS1".
- **Horário certo**: os horários saíam no fuso UTC (3 h adiantado); agora em Brasília (ou no fuso de VELIX_TIMEZONE).
- **Menos alarme falso**: CPU/memória/temperatura só avisam depois de 1 minuto seguido acima do limite, e o aviso de normalização diz quanto tempo ficou alto.
- Tocar na notificação abre o servidor.
- Servidor só é marcado "fora do ar" pela coleta automática depois de 2 falhas seguidas.

## 1.33.0

### Novidades
- **Editar perfil**: nome e e-mail da sua conta (trocar o e-mail pede a senha atual). Abre tocando no seu perfil no menu "Mais" ou em "Editar perfil" no menu do usuário.
- **Aviso de atualização concluída**: além de "nova versão disponível", o celular recebe "Velix atualizado para a vX" quando a atualização termina.
- **Página de status: endereço por site** — escolha em cada site se o domínio aparece embaixo do nome.

### Correções
- **Domínios sem nada configurado apareciam como "fora do ar"**: domínio de projeto apagado, de serviço removido ou de projeto parado não é mais monitorado nem alertado, e some da visão geral.

## 1.32.4

### Correções
- **Alertas no celular não chegavam com a credencial própria do painel**: se a credencial do Firebase do painel não entregar nada, os alertas de verdade (servidor, site, backup, deploy) agora também vão pelo Velix Cloud — antes só o botão de teste fazia isso.
- **Celulares registrados sumiam**: com a credencial do Firebase de outro projeto, cada envio apagava os aparelhos cadastrados como se tivessem desinstalado o app.

## 1.32.3

### Correções
- **Teste de notificação dizia "enviado" sem conferir**: agora lê a resposta do Firebase para cada aparelho e mostra o erro real (ex.: falta a chave da Apple no Firebase, credencial de outro projeto). Se a credencial do próprio painel falhar, tenta pelo Velix Cloud. Registros antigos de aparelhos (de reinstalações) são limpos.
- **Visão geral no celular**: o uso de CPU aparecia com várias casas decimais e o número ficava por cima da memória.

### App do iPhone (compilar de novo no Xcode)
- **Tela "Velix está travado" não saía**: o Face ID só é pedido com o app em primeiro plano, um pedido por vez, e o motivo aparece se falhar.
- Sair do app por menos de 1 minuto (ex.: abrir os Ajustes para ligar as notificações) não pede Face ID de novo; na tela de apps recentes o painel fica coberto.

## 1.32.2

### Correções
- **Celular / app**: o cabeçalho do topo dividia a altura com a barra de status do iPhone e o título vazava por baixo da linha — agora a barra de status fica por cima e o cabeçalho tem a altura certa.
- **Menu "Mais" redesenhado**: cartão do perfil com a função, atalhos em grade (Loja, Atualizações com aviso de versão nova, Histórico, Ajustes), grupos Conta e App, tema Claro / Escuro / Automático e "Sair" separado.
- **Notificações no app**: Configurações → Alertas mostra se o iPhone permitiu, bloqueou ou ainda não pediu, com botão para ativar (ou abrir os Ajustes do iPhone, se estiver bloqueado). Requer o app compilado de novo.
- Títulos e botões de Servidores, Projetos e Bancos de dados não se espremem mais no celular.

## 1.32.1

### Correções
- Página de status aberta durante uma atualização do painel mostrava "Não foi possível carregar essa tela": agora ela se recarrega sozinha quando o servidor muda de versão.
- "Tentar de novo" na tela de erro recarrega a página de verdade (pega a versão nova do painel), em vez de repetir o mesmo erro.

## 1.32.0

### Novidades
- **QR code abre o app pela câmera do celular**: aponte a câmera normal do iPhone para o QR (Mais → App móvel) e o app do Velix abre já entrando no painel. O leitor de dentro do app continua funcionando.
- **Enviar notificação de teste** (Configurações → Alertas): manda para todos os seus aparelhos e mostra o que aconteceu — quantos celulares estão registrados, se o Velix Cloud entregou e, se não, o motivo.
- **Velix Cloud reconhece cada instalação pelo endereço**: o painel envia o próprio domínio no registro e nos check-ins; no Velix Cloud a instalação deixa de aparecer como "Instalação automática" e ganha link para abrir o painel.

### Correções
- Tela de Atualizações no celular: os botões cobriam o selo "atualização disponível" e a busca do histórico aparecia cortada.

### App do iPhone (compilar de novo no Xcode)
- Tela inicial com "Ler QR code do painel" como opção principal.
- Ler o QR de um painel que já está no app renova o login em vez de duplicar, e o painel adicionado abre na hora.

## 1.31.0

### Novidades
- **Pastas na página de status**: junte vários sites numa linha só (ex.: "Loja virtual" = site + API + pagamentos), com a situação e o histórico combinados — em cada dia vale o pior site da pasta. Clicando, a pasta abre e mostra cada site com a própria barra.
- **Editor da página de status**: crie, renomeie, descreva e apague pastas; arraste os sites para dentro delas; ordene pastas e sites com as setas; escolha se a pasta começa aberta; dê um nome a cada site; "Pastas pelos projetos" monta tudo de uma vez.
- Os grupos escritos à mão na 1.30.0 viram pastas automaticamente.

## 1.30.0

### Novidades
- **Página de status personalizável**: nome próprio para cada serviço (ex.: "CRM" em vez do domínio), grupos por projeto ou escritos à mão, situação de cada grupo e opção de mostrar ou esconder o endereço.
- **App do Velix 2.0 (iPhone)**: o app passa a ser o próprio painel, com tudo o que existe aqui, sempre na versão do servidor. O nativo cuida só do pareamento por QR, Face ID, notificações e troca entre painéis. Ao tocar numa notificação, abre direto a tela certa.

### Correções
- **Notificações no app nunca chegavam**: o painel tentava enviar com uma credencial do Firebase que nenhuma instalação tem. Agora o envio sai pelo Velix Cloud, autenticado pela licença.
- Alertas não eram verificados quando o único destino era o painel instalado no celular (sem app nativo nem canal configurado).

## 1.29.0

### Novidades
- **Você escolhe o que recebe no celular**: em Configurações → Alertas, cada usuário liga e desliga os tipos de aviso — servidor fora do ar, site fora do ar e certificado, disco cheio, aplicação com erro, replicação, backup com falha, **backup concluído**, **deploy concluído/falhou** e **nova versão**. Vale para o app do Velix, o painel instalado e o navegador.
- **Avisos novos**: backup concluído (painel, bancos e volumes) e deploy terminado, com link direto para a tela certa.
- **19 apps novos na loja** (191 no total): Evolution Go, WAHA, GLPI, Mautic, Dolibarr, Snipe-IT, PrestaShop, Leantime, Hasura, Miniflux, Joplin Server, ONLYOFFICE Docs, Shlink, Appsmith, Budibase, Grist, Etherpad, PrivateBin e Excalidraw.

## 1.28.2

### Correções
- **Replicar um banco (ou qualquer app da loja) não copiava os dados**: o Velix não enxergava os volumes do serviço ("O serviço não tem volumes") e só preparava o container no standby, vazio.
- **"env file ... secrets/db.env not found" ao ativar a replicação**: o arquivo de segredos que faltar no servidor agora é recriado a partir do painel antes de subir (os que existem não são tocados).
- Se a ativação falhar no meio, o serviço não fica mais marcado como "replicado" — dá para tentar de novo direto.

## 1.28.1

### Novidades
- **Página de status instalável**: seus clientes podem instalar `/status` como app (celular e computador), com o nome que você escolheu.
- **Avisos para os clientes**: botão "Receber avisos" na página de status — notificação quando um serviço da página cai e quando volta, sem precisar de conta. No iPhone, funciona depois de "Adicionar à Tela de Início". O número de inscritos aparece em Configurações → Página de status.

## 1.28.0

### Novidades
- **Página de status pública** (`/status`): seus clientes veem, sem login, se cada site está no ar, com histórico de 90 dias em barras (passe o mouse para ver o dia), média de disponibilidade, logo e tema claro/escuro. Você escolhe os domínios em Configurações → Página de status.
- **Disponibilidade por site**: o monitor guarda o % no ar de cada dia; a tela mostra os últimos 30 dias de cada domínio.
- **Aviso de certificado HTTPS vencendo**: alerta (Discord, Telegram, push) e item em "Precisa de atenção" quando faltam menos de 14 dias, sinal de que a renovação automática falhou.
- **Menu lateral recolhível de novo**: botão no topo, ao lado do título (ou ⌘B / Ctrl+B); recolhido mostra só os ícones.
- **14 apps novos na loja**, com a categoria nova **Negócios e atendimento**: Evolution API (WhatsApp), Chatwoot, Mattermost, Odoo, listmonk, Traccar, Matomo, Wiki.js, Docmost, OpenProject, Kanboard, Activepieces, Meilisearch e Gotenberg.

### Correções
- O favicon do painel tinha sumido na 1.27.

## 1.27.1

### Novidades
- **Visual no estilo EasyPanel**: tons neutros (sem fundo azulado), cartões lisos e menu lateral fixo só com a navegação.
- **Abas horizontais** nas telas de servidor e de serviço.
- **Faixa de métricas** única com colunas da mesma altura (Ligado há, CPU, Carga, Memória, Disco), no lugar dos cartões desalinhados.
- **Projetos em grupos**: cada serviço num cartão com o ícone do app (ou do GitHub, se veio do repositório), domínio, status colorido e escudo quando está replicado.

### Correções
- Servidor com Traefik já rodando aparecia como "Não preparado" e não podia virar standby.

## 1.27.0

### Novidades
- **Visual novo**: cores com identidade, fonte Inter, cartões e botões redesenhados, mais respiro e conteúdo centralizado; tema claro e escuro.
- **Menu lateral com nomes** e grupos, que pode ser recolhido para só ícones.
- **App no celular (PWA)**: instale o painel na tela inicial (Android e iPhone) e use em tela cheia, com tela de "sem conexão".
- **Notificações push no navegador e no app instalado**: os mesmos alertas (servidor, site, replicação, backup) chegam no celular. Ative em Configurações → Alertas ou no menu "Mais".
- Celular: barra inferior Início · Servidores · Projetos · Bancos · Mais, busca no topo e telas sem rolagem lateral.

## 1.26.2

### Novidades
- **Dashboard de saúde**: situação geral, lista "precisa de atenção" com link para onde resolver, servidores, replicação e atividade recente.
- **Replicação e standby**: porta SSH correta, standby preparado automaticamente (compose, imagens e segredos), log ao vivo, "Sincronizar agora", frequência ajustável e **Promover standby** (failover manual com troca de DNS na Cloudflare).
- **Monitor de sites**: cada domínio testado por HTTPS a cada minuto.
- **Alertas** de site fora do ar, replicação com falha e backups, também como push no app.
- **Rollback com um clique** no histórico de implantação.
- **Tarefas agendadas (cron)** por serviço.
- **Limites de CPU e memória** por serviço.
- **Backup do painel** com cópia para FTP/SFTP/S3.
- **Histórico**: operações nos servidores, deploys, backups, acessos e mudanças feitas pela tela.
- **Busca ⌘K** em qualquer tela.

### Correções
- Atualizar o Velix não perde mais o banco do painel quando o servidor do painel está replicado.
- Limpeza de disco não apaga mais o standby; zera logs gigantes de container e limpa journal e cache de pacotes.
- Re-render de serviço replicado não sobe mais com volume vazio.
- Janelas de log não ficam mais espremidas em 1 linha.
- Erros de SSH e de validação em português.
- Status da replicação responde mesmo com o primário fora do ar.

## Versões anteriores

Ver [Releases](https://github.com/Jhonata-php/velix/releases).
