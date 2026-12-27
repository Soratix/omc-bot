# Bot Discord — Ocean Medical Center

Bot sur mesure du serveur Discord de l’hôpital **Ocean Medical Center** (serveur RP FiveM).
Un seul bot pour tout : vérification et nom RP, absences du personnel, dossiers du personnel, tickets.

> 📖 **Utilisation au quotidien, droits de chacun, dépannage : voir [GUIDE.md](GUIDE.md).**
> Dans Discord : `/aide` (commandes disponibles selon tes droits) et `/setup` (vérification de la configuration).

- Node.js 26 LTS + TypeScript, discord.js 14
- PostgreSQL 18 (conteneur dédié, volume persistant, réseau interne uniquement)
- Drizzle ORM, migrations SQL versionnées dans `drizzle/`, appliquées automatiquement au démarrage
- Fuseau horaire Europe/Paris, dates au format JJ/MM/AAAA

---

## Sommaire

1. [Créer le bot sur le Developer Portal](#1-créer-le-bot-sur-le-developer-portal)
2. [Préparer le serveur Discord](#2-préparer-le-serveur-discord)
3. [Installation sur le VPS](#3-installation-sur-le-vps)
4. [Configuration du bot sur Discord (`/config`)](#4-configuration-du-bot-sur-discord-config)
5. [Fonctionnement des modules](#5-fonctionnement-des-modules)
6. [Commandes](#6-commandes)
7. [Mise à jour](#7-mise-à-jour)
8. [Logs](#8-logs)
9. [Sauvegarde et restauration](#9-sauvegarde-et-restauration)
10. [Développement](#10-développement)

---

## 1. Créer le bot sur le Developer Portal

1. Va sur <https://discord.com/developers/applications> → **New Application** → nom : `Ocean Medical Center` (ou autre).
2. Onglet **Bot** :
   - **Reset Token** → copie le token (il ne sera plus affiché). Il ira dans le fichier `.env`, **jamais ailleurs**.
   - **Public Bot** : désactive-le (personne d’autre ne pourra inviter le bot).
   - **Privileged Gateway Intents** :
     - ✅ **SERVER MEMBERS INTENT** — **obligatoire** (arrivées des membres, changements de rôles).
     - ❌ Presence Intent — inutile.
     - ✅ **MESSAGE CONTENT INTENT** — obligatoire depuis les tickets : sert uniquement à lire les messages
       d’un ticket pour générer son transcript à la fermeture.
3. Onglet **General Information** → copie l’**Application ID**.
4. Invite le bot avec ce lien (remplace `APPLICATION_ID`) :

   ```
   https://discord.com/oauth2/authorize?client_id=APPLICATION_ID&scope=bot+applications.commands&permissions=292460547088
   ```

### Permissions demandées (phase 1)

| Permission | Pourquoi |
|---|---|
| Voir les salons | Lire les salons où il publie |
| Envoyer des messages | Messages fixes, fiches d’absence, logs, alertes |
| Intégrer des liens | Embeds |
| Voir les anciens messages | Retrouver et modifier ses messages (fiches, messages fixes) |
| Gérer les pseudos | Renommer les membres « [Grade] Prénom Nom » |
| Gérer les rôles | Non vérifié → Citoyen, rôle Absent, rôle EMS |
| Envoyer des messages dans les fils | Écrire dans les posts du forum des dossiers |
| Gérer les fils | Archiver, verrouiller et renommer les dossiers |

Facultatif : **Mentionner @everyone** si tu veux que `/embed … mention:@everyone` notifie vraiment tout le monde
(sans elle, la mention s’affiche mais ne notifie pas ; les mentions de rôles « mentionnables » fonctionnent sans).

| Gérer les salons | Créer et supprimer les salons de tickets, créer les salons de service |
| Joindre des fichiers | Envoyer le transcript HTML des tickets |

---

## 2. Préparer le serveur Discord

### Rôles

**Le rôle du bot doit être placé au-dessus de tous les rôles qu’il gère** (grades, Citoyen, Non vérifié, Absent)
dans *Paramètres du serveur → Rôles*, sinon il ne pourra ni les attribuer, ni renommer les membres qui les portent.

- **Grades** : n’importe quel rôle peut devenir un grade avec `/config grade ajouter` (rôle, préfixe de 6 caractères
  maximum, accès direction oui/non). Quand un membre a plusieurs grades, c’est **le rôle le plus haut dans la liste
  des rôles du serveur** qui donne le préfixe : il suffit de ranger les rôles dans Discord.
- **Rôles techniques** : *Citoyen*, *Non vérifié*, *Absent*, et *Personnel* (`/config role`).
  Le rôle *Personnel* (EMS) est ajouté automatiquement à tout membre qui a au moins un grade, et retiré quand il n’en a plus.
  **Rôles automatiques supplémentaires** (`/config auto ajouter declencheur: role:`) : donnés à l’arrivée sur le
  serveur, avec le rôle EMS, ou avec un grade direction (et retirés en même temps qu’EMS / Direction).
  Le rôle *Direction* est ajouté automatiquement à tout membre qui a un grade marqué « direction », et retiré sinon.
- **Services externes** (`/config service ajouter role: tag?`) : par exemple LSPD ou PBPD. Un service = un rôle et un salon
  privé que le bot **crée** (visible par le service et la Direction) dans la catégorie réglée avec `/config salon`.
  « Directeur » est un statut enregistré par le bot, pas un rôle : la direction le donne avec
  `/service attribuer … directeur:True`, et le directeur gère les membres de son service.
  Le statut est perdu si le membre perd le rôle ou quitte le serveur.
  Le pseudo devient « [LSPD] Prénom Nom » : tag choisi à la création (4 lettres ou chiffres maximum), sinon tiré du
  nom du rôle ; relancer la commande avec `tag:` le change. Un grade EMS garde la priorité ; avec plusieurs services, c’est le rôle le plus haut qui compte. Ni rôle EMS, ni dossier.
  Les rôles avec Administrateur ou Gérer le serveur / les rôles / les salons sont refusés.

> Le bot ne peut **jamais** renommer le propriétaire du serveur (limite Discord) ni un membre dont le rôle
> le plus haut est au-dessus du sien. Dans ces cas, il affiche un message clair et l’écrit dans les logs.

### Salons et permissions

| Salon | Réglage conseillé |
|---|---|
| `#vérification` | Visible **uniquement** par *Non vérifié* (et la direction). Personne ne peut y écrire. |
| `#absences` | Visible par le personnel. Personne ne peut y écrire (seul le bot publie). |
| `#logs-bot` | Visible par la direction uniquement. |
| `#staff` (alertes) | Visible par le personnel (rappels si MP fermés, alertes « retour non confirmé »). |
| `#dossiers-personnel` (**forum**) | Visible par la direction uniquement. Le bot y crée un post par membre EMS. Facultatif : crée les tags **Actif** et **Archivé**, le bot les appliquera. |
| `#gestion-secrétaire` | Visible par la direction uniquement (boutons Avertissement / Sanction). |

Pour que *Non vérifié* ne voie que `#vérification` : retire **Voir les salons** à `@everyone` sur les catégories,
donne-le à *Citoyen* (et aux grades), et sur `#vérification` donne-le à *Non vérifié*.

Conseillé : retire la permission **Changer de pseudo** à `@everyone`, pour que les membres gardent leur nom RP.

---

## 3. Installation sur le VPS

Prérequis : Docker Engine et le plugin Compose (déjà installés depuis le dépôt officiel Docker).
Le bot **n’ouvre aucun port** : il se connecte seulement à Discord. La base n’est joignable que sur un réseau Docker interne.

```bash
# 1. Dossier du projet (une seule fois, demande le mot de passe sudo)
sudo mkdir /opt/omc-bot && sudo chown "$USER":"$USER" /opt/omc-bot

# 2. Récupérer le code (dépôt GitHub privé, via une clé de déploiement en lecture seule)
# (la clé ~/.ssh/omc_bot_deploy est déclarée comme clé de déploiement GitHub, alias « github-omc-bot » dans ~/.ssh/config)
git clone git@github-omc-bot:Soratix/omc-bot.git /opt/omc-bot
cd /opt/omc-bot

# 3. Configuration
cp .env.example .env
chmod 600 .env
nano .env        # DISCORD_TOKEN, GUILD_ID, POSTGRES_PASSWORD (openssl rand -hex 24)

# 4. Lancement
docker compose up -d --build
docker compose logs -f bot
```

### Variables du fichier `.env`

| Variable | Rôle |
|---|---|
| `DISCORD_TOKEN` | Token du bot (Developer Portal → Bot) |
| `GUILD_ID` | ID du serveur Discord (mode développeur → clic droit sur le serveur → Copier l’identifiant) |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | Identifiants de la base (mot de passe long et aléatoire) |
| `ABSENCE_CHECK_HOUR` | Heure de la tâche quotidienne des absences (défaut : 9) |
| `ABSENCE_CONFIRM_DAYS` | Jours sans réponse avant « Retour non confirmé » (défaut : 2) |
| `BACKUP_HOUR` / `BACKUP_KEEP_DAYS` | Heure de la sauvegarde (défaut : 4 h) et durée de conservation (défaut : 7 jours) |

---

## 4. Configuration du bot sur Discord (`/config`)

Réservé aux **administrateurs** du serveur (permission Administrateur) ; la commande est masquée pour les autres.
`/setup` liste les étapes ci-dessous et coche celles qui sont faites.

1. Déclarer les grades : `/config grade ajouter role:@Directeur des EMS prefixe:[Dir.] direction:True`, etc.
   (`/config grade retirer` pour en enlever un ; grille et préfixes conseillés : GUIDE.md, « Les grades de l’hôpital »).
2. Associer les rôles techniques : `/config role cle:Citoyen role:@Citoyen`, puis Non vérifié, Absent, Personnel (→ @EMS) et Direction (→ @Direction).
3. Associer les salons : `/config salon cle:#vérification salon:#vérification`, puis #absences, logs, staff, dossiers (forum),
   gestion, #ouvrir-un-ticket, #logs-tickets et la **catégorie** des tickets.
4. Vérifier : `/config voir` affiche la configuration et **les problèmes détectés** (rôle du bot trop bas, permission manquante…).
5. Publier les messages fixes :
   - `/config publier panneau:Vérification`
   - `/config publier panneau:Absences`
   - `/config publier panneau:Gestion`
   - `/config publier panneau:Tickets`

   Republier met à jour le message existant (pas de doublon).
6. Si des membres ont déjà un grade : `/fiche resynchroniser` applique les préfixes et le rôle EMS.

---

## 5. Fonctionnement des modules

### Vérification et nom RP

- Arrivée d’un membre → rôle **Non vérifié** (il ne voit que `#vérification`).
- Bouton **Créer ma fiche** → formulaire Prénom RP / Nom RP.
- Règles : lettres (accents compris), espaces, tirets et apostrophes ; majuscule automatique en début de mot ;
  « Prénom Nom » ≤ 25 caractères (pour que « [Méd.] Prénom Nom » tienne dans les 32 caractères de Discord).
- Le bot renomme le membre, retire *Non vérifié*, ajoute *Citoyen*, enregistre la fiche et écrit dans les logs.
- **Méthode recommandée pour les grades : `/grade attribuer` / `/grade retirer`.** Le membre doit avoir une fiche ;
  hors administrateurs, on ne peut attribuer qu’un grade inférieur à son propre rang, ni modifier un membre de rang égal
  ou supérieur. L’auteur et le motif sont inscrits dans le dossier.
- Les rôles donnés à la main restent pris en compte : le préfixe est mis à jour automatiquement
  (c’est le grade le plus haut qui compte), mais le dossier ne saura pas qui a fait le changement.
- Un membre qui revient sur le serveur retrouve son ancienne fiche pré-remplie.

### Statut du bot

- Sous le pseudo du bot : « 🩺 Effectif EMS : 12 », le nombre de membres ayant le rôle *Personnel* (EMS), absents compris.
  Mis à jour quelques secondes après chaque changement.

### Dossiers du personnel

- Quand un membre reçoit le rôle **EMS** (à la main, ou automatiquement avec un grade), le bot crée un post
  « Prénom Nom » dans le forum des dossiers, avec une fiche récapitulative (grade, date d’embauche, nombre
  d’absences, d’avertissements et de sanctions) mise à jour automatiquement.
- Y sont inscrits automatiquement : embauche (premier grade), promotions et rétrogradations (selon l’ordre des rôles), absences (déclaration, retour, prolongation,
  annulation, retour non confirmé), avertissements, sanctions et notes de la direction.
- Rôle EMS retiré ou départ du serveur → dossier **archivé et verrouillé** (« 🗄️ Prénom Nom »), jamais supprimé.
  S’il revient dans le personnel, le dossier est rouvert.
- **Avertissement / Sanction** : boutons dans `#gestion-secrétaire` → formulaire « ID Discord du membre + raison ».
  Le membre doit avoir un dossier.
- Membres déjà EMS avant l’installation : `/dossier synchroniser` crée leurs dossiers.

### Tickets

- `#ouvrir-un-ticket` : menu déroulant avec les types de tickets actifs (`/config publier panneau:Tickets`).
- Choix d’un type → formulaire propre au type → salon privé `type-numéro-nom` dans la catégorie des tickets,
  visible par l’auteur et par les rôles d’accès du type (la direction est toujours autorisée à traiter).
- Boutons **Prendre en charge** et **Fermer** (le formulaire de motif sert de confirmation). L’auteur peut aussi fermer.
- À la fermeture : transcript **HTML** dans `#logs-tickets`, message privé à l’auteur avec une copie du transcript, suppression du salon.
  Si le transcript ne peut pas être archivé, le salon est conservé et la direction est alertée.
- Un seul ticket ouvert par membre et par type. Un salon de ticket supprimé à la main ferme le ticket en base.
- **Types gérés depuis Discord** : `/tickets type-creer`, `type-modifier`, `type-acces`, `type-retirer`, `type-reactiver`.
  Questions du formulaire : une par ligne (5 max, 45 caractères max), `*` au début = texte long, `?` = facultative.
- Limite Discord : 50 salons par catégorie.

### Absences

- Bouton **Déclarer une absence** (personnel uniquement : membres ayant au moins un grade) → début, fin (JJ/MM/AAAA), motif facultatif.
- Le message fixe de `#absences` affiche en permanence **qui est actuellement absent** (et jusqu’à quand) et les
  absences à venir ; il se met à jour à chaque changement et chaque jour.
- Une fiche (embed) est publiée dans `#absences` avec les boutons **Je suis revenu**, **Prolonger**, **Annuler**
  (auteur ou direction). La fiche est modifiée à chaque changement, jamais dupliquée,
  et **supprimée du salon** dès que l’absence est terminée ou annulée (l’historique reste en base et dans le dossier).
- Statuts : 🔵 À venir · 🟡 En cours · 🔴 Retour non confirmé · 🟢 Terminée · ⚫ Annulée.
- Rôle **Absent** pendant l’absence (attribué le jour du début, retiré au retour ou à l’annulation).
- Tâche quotidienne à 9 h (heure de Paris) :
  - le jour de la date de fin : message privé « Ton absence se termine, es-tu de retour ? » avec **Je suis revenu** / **Prolonger** ;
    si les MP sont fermés, le membre est mentionné dans le salon staff ;
  - sans réponse après 2 jours : statut 🔴 et alerte à la direction dans le salon staff.
- Une absence qui commence un jour donné reçoit le rôle Absent à 00 h 05.
- Si le bot était arrêté à l’heure de la tâche, il rattrape au redémarrage (sans envoyer de doublons).

---

## 6. Commandes

| Commande | Qui | Effet |
|---|---|---|
| `/config grade ajouter` · `grade retirer` · `auto ajouter` · `auto retirer` · `service ajouter` · `service retirer` · `role` · `salon` · `voir` · `publier` | Administrateurs | Configuration (voir §4) |
| `/setup` | Administrateurs | Liste de contrôle de la configuration |
| `/aide` | Tout le monde | Commandes disponibles selon ses droits |
| `/embed envoyer salon? couleur? image? mention?` | Direction | Publie un embed ; titre, contenu (Markdown, retours à la ligne) et pied de page se saisissent dans un formulaire |
| `/embed modifier lien: couleur? image?` | Direction | Modifie un embed publié par le bot (formulaire pré-rempli ; `image:aucune` retire l’image) |
| `/fiche voir membre:` | Direction | Fiche RP d’un membre |
| `/fiche modifier membre: prenom: nom:` | Direction | Corrige le nom RP et met à jour le pseudo |
| `/fiche resynchroniser` | Direction | Réapplique « [Grade] Prénom Nom » (membres avec fiche) et le rôle EMS (tous les membres) |
| `/grade attribuer membre: grade: motif?` | Direction | Donne un grade (remplace l’ancien). Préfixe, rôle EMS et dossier suivent ; l’auteur et le motif sont inscrits au dossier |
| `/grade retirer membre: motif?` | Direction | Retire tous les grades (départ) : EMS retiré, dossier archivé |
| `/service attribuer membre: service: directeur? motif?` · `retirer` · `membres service:` · `liste` | Direction, directeurs du service | Gère les membres d’un service externe (option `directeur` : direction uniquement) ; l’auteur et le motif sont dans les logs |
| `/dossier voir membre:` | Direction | Résumé du dossier et derniers événements |
| `/dossier note membre: texte:` | Direction | Ajoute une note au dossier |
| `/dossier synchroniser` | Direction | Crée / rouvre / archive les dossiers selon le rôle EMS de chaque membre |
| `/absences liste` | Personnel | Absences en cours et à venir |
| `/tickets type-creer role: ouverture?` | Direction | Nouveau type (nom, emoji, description, questions dans un formulaire) |
| `/tickets type-modifier type:` · `type-acces type: role:` · `type-retirer` · `type-reactiver` · `types` | Direction | Gestion des types de tickets |
| `/tickets ajouter membre:` · `retirer membre:` | Équipe du ticket | Donner / retirer l’accès au ticket courant |
| `/tickets stats` | Direction | Statistiques (volumes par type, délais moyens, prises en charge) |
| `/absences nettoyer` | Direction | Retire du salon les fiches terminées/annulées (elles restent en base) |

---

## 7. Mise à jour

**Automatique** : à installer une seule fois sur le VPS.

```bash
cd /opt/omc-bot && git pull --ff-only && sh scripts/deploy-auto.sh installer
```

Le VPS vérifie ensuite GitHub chaque minute : tout commit poussé sur `main` est construit et mis en ligne.
Si la construction échoue, l’ancienne version continue de tourner. Journal : `/opt/omc-bot/deploy.log`.
Pour arrêter : `sh scripts/deploy-auto.sh desinstaller`.

> Toute personne qui peut pousser sur `main` peut donc mettre du code en ligne sur le VPS.

**À la main** :

```bash
cd /opt/omc-bot
git pull
docker compose up -d --build
docker compose logs -f bot
```

Les migrations de base de données éventuelles sont appliquées automatiquement au démarrage du bot.
Pour faire de la place après plusieurs mises à jour : `docker image prune -f`.

---

## 8. Logs

- **Alertes** : quand un problème demande une action de la direction (rôle ou pseudo impossible à modifier,
  forum des dossiers inaccessible, rappel d’absence impossible, erreur inattendue…), le message est aussi envoyé
  dans le **salon staff**, précédé de « 🚨 Action de la direction requise ». Le cas du propriétaire du serveur,
  qu’aucun bot ne peut renommer, n’est pas signalé.

- **Console du bot** : `docker compose logs -f bot` (une ligne par événement, heure de Paris).
- **Salon de logs Discord** : vérifications, changements de pseudo/préfixe, fiches modifiées, absences
  (déclaration, retour, prolongation, annulation, rappels, alertes), changements de configuration.
- Rotation des logs Docker : 3 fichiers de 10 Mo maximum par conteneur (réglé dans `docker-compose.yml`).

---

## 9. Sauvegarde et restauration

Le service `backup` fait un `pg_dump` chaque jour à 4 h (heure de Paris) dans `/opt/omc-bot/backups/`
et supprime les sauvegardes de plus de 7 jours.

```bash
# Lister les sauvegardes
ls -lh /opt/omc-bot/backups/

# Sauvegarde immédiate (avant une mise à jour risquée, par exemple)
docker compose exec backup /bin/sh /backup.sh now

# Suivre les sauvegardes
docker compose logs backup
```

> Conseil : copie régulièrement le dossier `backups/` hors du VPS (ex. `scp` vers ton PC).

### Restauration

```bash
cd /opt/omc-bot

# 1. Arrêter le bot (la base reste démarrée)
docker compose stop bot

# 2. Sauvegarde de sécurité de l'état actuel
docker compose exec backup /bin/sh /backup.sh now

# 3. Restaurer (remplace le contenu actuel de la base)
docker compose exec backup sh -c 'pg_restore --clean --if-exists --no-owner -d "$PGDATABASE" /backups/omc-AAAA-MM-JJ_HHMM.dump'

# 4. Redémarrer le bot
docker compose start bot
docker compose logs -f bot
```

Pour simplement consulter une ancienne sauvegarde sans toucher à la base :

```bash
docker compose exec backup sh -c 'createdb verif && pg_restore --no-owner -d verif /backups/omc-AAAA-MM-JJ_HHMM.dump'
docker compose exec backup psql -d verif     # … puis : dropdb verif
```

---

## 10. Développement

```bash
npm ci
npm run typecheck     # vérification TypeScript
npm test              # tests unitaires (noms RP, dates)
npm run dev           # lancement local (nécessite un .env avec DATABASE_URL)
```

Après une modification de `src/db/schema.ts` : `npm run db:generate` crée une nouvelle migration dans `drizzle/`
(à commiter).

Organisation du code :

```
src/
  index.ts            point d'entrée (client Discord, événements, arrêt propre)
  env.ts, logger.ts   variables d'environnement, journal console
  db/                 connexion, schéma Drizzle, migrations au démarrage
  config/             grades, clés de configuration, paramètres en base, /config
  logs/               écriture dans le salon de logs
  lib/                dates, noms RP, droits et opérations Discord sûres
  core/               routage des interactions, messages fixes
  verification/       fiche RP, pseudo + préfixe de grade, /fiche
  annonces/           /embed (messages embed personnalisés)
  dossiers/           dossiers du personnel (forum), avertissements/sanctions, /dossier
  grades/             /grade attribuer | retirer
  services/           /service (services externes) et /config service
  tickets/            tickets : types, ouverture, prise en charge, fermeture, transcript HTML, /tickets
  absences/           déclaration, fiches, tâche quotidienne, /absences
```
