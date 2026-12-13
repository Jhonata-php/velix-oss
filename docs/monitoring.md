# Monitoramento automático do Velix — modo de manutenção

O monitoramento automático tem três partes, cada uma com sua chave no `.env`
do painel (`/opt/velix/.env` na instalação padrão; confira o caminho com
`docker inspect velix-api --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -c MONITORING`).

| Chave | O que faz | Frequência | Ao desligar |
|---|---|---|---|
| `MONITORING_WATCHERS_ENABLED` | Uma conexão SSH contínua por servidor: amostras ao vivo, alertas de CPU/memória/temperatura e de container que parou | contínuo (amostra a cada ~5 s) | sem esses alertas no celular |
| `MONITORING_METRICS_ENABLED` | Coleta uptime/memória/disco/CPU e grava o histórico | a cada 2 min, até 3 servidores em paralelo | gráficos do servidor param de andar; o servidor não é marcado "fora do ar" pela coleta |
| `MONITORING_APP_STATUS_ENABLED` | `docker ps` em cada servidor para corrigir o status dos projetos | a cada 2 min, sem sobreposição | status dos projetos só muda por ação no painel |
| `MONITORING_ENABLED` | chave geral — `false` desliga as três acima | — | — |

Valores aceitos para desligar: `false`, `0`, `off`, `no`. Ausente ou vazio = ligado.

**Não é afetado:** API, login, telas, deploy, backups, monitor de sites
(HTTPS), alertas de site/backup/replicação, replicação, limpeza de disco.
Nada é apagado e nenhum status de app é alterado para "simular" parada.

## Desligar (manutenção)

```bash
cd /opt/velix
sudo cp .env .env.bak-$(date +%Y%m%d%H%M)        # backup
echo 'MONITORING_ENABLED=false' | sudo tee -a .env
sudo docker compose up -d api                     # recria só a API (container velix-api)
sudo docker logs --since 2m velix-api | grep -i "modo de manutenção"
```

## Religar

```bash
cd /opt/velix
sudo sed -i 's/^MONITORING_ENABLED=false/MONITORING_ENABLED=true/' .env
sudo docker compose up -d api
```

Ao religar, os vigias voltam em até 1 minuto e a primeira conferência de
status (até 2 min) corrige qualquer projeto que tenha mudado enquanto estava
desligado.

## Verificar antes/depois

```bash
sudo docker stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}' | sort -k2 -hr | head -15
sudo docker logs --since 10m velix-api 2>&1 | wc -l          # linhas de log em 10 min
sudo docker logs --since 10m velix-api 2>&1 | grep -c WARN
ps -eo pid,pcpu,comm --sort=-pcpu | head -10
```

## Rollback

Voltar a chave para `true` (ou remover a linha) e `docker compose up -d api`.
Para voltar a versão do painel: Atualizações → instalar a versão anterior,
ou `git checkout vX.Y.Z && sudo ./install.sh`.
