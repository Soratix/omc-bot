#!/bin/sh
# Déploiement automatique du bot (à exécuter sur le VPS).
#
#   sh scripts/deploy-auto.sh installer     met à jour maintenant, puis vérifie GitHub chaque minute (cron)
#   sh scripts/deploy-auto.sh desinstaller  arrête la vérification automatique
#   sh scripts/deploy-auto.sh               une vérification : déploie si main a changé sur GitHub
#
# Le VPS va chercher les mises à jour lui-même : aucun port ouvert, aucun accès au VPS stocké sur GitHub.
# Si la construction échoue, l'ancienne version continue de tourner et le commit n'est pas réessayé.
# Journal : /opt/omc-bot/deploy.log
set -u

DIR=$(cd "$(dirname "$0")/.." && pwd)
cd "$DIR" || exit 1
LOG="$DIR/deploy.log"
DONE_FILE="$DIR/.git/deploy-dernier"   # dernier commit traité (réussi ou non)
CRON_TAG="# omc-bot : déploiement automatique"

log() { echo "$(date '+%d/%m/%Y %H:%M:%S') $*" >> "$LOG"; }

check() {
  # Une seule exécution à la fois (une construction peut durer plus d'une minute).
  exec 9> "$DIR/.git/deploy-verrou"
  flock -n 9 || return 0

  # GitHub injoignable : on réessaie à la minute suivante.
  git fetch -q origin main 2>/dev/null || return 0
  target=$(git rev-parse origin/main)
  [ "$target" = "$(cat "$DONE_FILE" 2>/dev/null)" ] && return 0

  [ -f "$LOG" ] && tail -n 1000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
  log "Déploiement de $(git log -1 --format='%h %s' "$target")"
  echo "$target" > "$DONE_FILE"

  if ! git merge -q --ff-only "$target" >> "$LOG" 2>&1; then
    log "ÉCHEC : fichiers modifiés sur le VPS ou historique réécrit. L'ancienne version reste en place."
    return 1
  fi
  old=$(docker image inspect -f '{{.Id}}' omc-bot:latest 2>/dev/null)
  if ! docker compose up -d --build >> "$LOG" 2>&1; then
    log "ÉCHEC de la construction ou du démarrage (détails ci-dessus)."
    return 1
  fi

  # Le bot doit tourner sans avoir redémarré tout seul.
  sleep 20
  id=$(docker compose ps -q bot)
  state=$(docker inspect -f '{{.State.Status}} {{.RestartCount}}' "$id" 2>/dev/null)
  if [ "$state" != "running 0" ]; then
    log "ÉCHEC : le bot ne démarre pas correctement (${state:-conteneur absent}). Voir : docker compose logs --tail 50 bot"
    return 1
  fi
  # Supprime l'image remplacée pour ne pas remplir le disque.
  new=$(docker image inspect -f '{{.Id}}' omc-bot:latest 2>/dev/null)
  [ -n "$old" ] && [ "$old" != "$new" ] && docker image rm "$old" > /dev/null 2>&1
  log "OK : version $(git rev-parse --short HEAD) en ligne."
}

cron_without_us() { crontab -l 2>/dev/null | grep -vF "$CRON_TAG"; }

main() {
  case "${1:-}" in
    installer)
      for cmd in git docker flock crontab; do
        command -v "$cmd" > /dev/null || { echo "Commande manquante : $cmd"; exit 1; }
      done
      echo "Mise à jour en cours (quelques minutes si l'image doit être reconstruite)…"
      rm -f "$DONE_FILE"
      check
      status=$?
      tail -n 5 "$LOG"
      { cron_without_us; echo "* * * * * PATH=/usr/local/bin:/usr/bin:/bin sh '$DIR/scripts/deploy-auto.sh' $CRON_TAG"; } | crontab - || exit 1
      echo "Déploiement automatique installé : GitHub est vérifié chaque minute."
      exit "$status"
      ;;
    desinstaller)
      cron_without_us | crontab -
      echo "Déploiement automatique arrêté."
      ;;
    "") check ;;
    *) echo "Usage : sh scripts/deploy-auto.sh [installer|desinstaller]"; exit 2 ;;
  esac
}
# Tout est dans des fonctions : le script peut se mettre à jour lui-même pendant son exécution.
main "$@"
exit $?
