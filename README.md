# Dashboard Karting

Dashboard privé de sessions karting, rendu d’incrustations GoPro et publication YouTube.

## Flux vidéo

1. Importer l’export CSV MyChron depuis l’interface pour créer le run.
2. Associer le ou les fichiers `.OSV` GoPro, puis choisir un fichier vidéo local ou coller l’URL YouTube de la vidéo source. Les vidéos privées ou non répertoriées nécessitent un export de cookies YouTube au format Netscape; les cookies sont chiffrés dans SQLite avec la clé `KARTING_JWT_SECRET`.
3. Lire la vidéo dans l’aperçu : l’overlay interpole les données MyChron sur la position du lecteur et affiche les mesures synchronisées. Ouvrir « Configurer le layout » pour déplacer et redimensionner les widgets sur l’image, ajouter ou retirer des mesures, régler leur style et visibilité, puis enregistrer le layout propre au run.
4. « Exporter et publier sur YouTube » compose la vidéo source avec les mesures et positions configurées, puis envoie le MP4 final sur la chaîne YouTube autorisée. Le layout de l’aperçu et celui du rendu sont générés depuis la même configuration enregistrée.

Les sources du NAS sont montées en lecture seule. Les CSV importés sont conservés dans le volume de données de l’application (`/data/imports`); la base SQLite karting et les rendus ont leurs propres dossiers. Le Redis et les réseaux Docker du dashboard parapente sont réutilisés, avec des files de travaux `karting_*` séparées.

## Déploiement

Le dépôt GitHub `capic2/dashboard-karting` publie l’image `ghcr.io/capic2/dashboard-karting` à chaque push sur `main`. Le workflow génère une version `AAAA.MM.JJ.N`, où `N` est le numéro du déploiement réussi dans la journée UTC (il repart à 1 chaque jour), puis l’intègre à l’image avec le lien vers le commit déployé. Cette version est disponible sur `/api/version` et dans le badge cliquable en bas à droite de l’application. Le workflow marque aussi l’image `main` et avec le SHA du commit, puis met à jour le stack Portainer existant (ID 57, endpoint 2) en conservant ses variables d’environnement et en repullant l’image. Les pull requests et les pushs sur `main` passent aussi par le workflow CI qui valide la construction Docker.

Le workflow de déploiement utilise le secret GitHub Actions `PORTAINER_API_KEY`. Il doit contenir une clé API Portainer autorisée à mettre à jour le stack `dashboard-karting`. Le package GHCR doit être public pour que le moteur Docker Portainer puisse tirer l’image sans identifiants de registre.

Dans Portainer, conserver le stack `dashboard-karting` et son endpoint 2. Le fichier `docker-compose.yml` utilise par défaut `ghcr.io/capic2/dashboard-karting:main`. Pour une installation locale construite manuellement, définir `KARTING_IMAGE=dashboard-karting:latest`, puis construire l’image :

```bash
docker build -t dashboard-karting:latest .
```

Créer le stack Portainer à partir de `docker-compose.yml` et renseigner ses variables d’environnement (voir `.env.example`). Le dashboard est aussi accessible sur le réseau local à `http://192.168.1.106:8002`; `KARTING_BIND_IP` permet d'adapter l'adresse LAN de l'hôte. Le port 8000 de l'hôte reste réservé à Portainer. Le stack reprend les mécanismes du dashboard parapente adaptés au karting : sauvegarde SQLite en ligne, contrôle d’intégrité, empreinte SHA-256, rétention locale et Google Drive, vérification de santé de chaque service, redémarrage automatique, rotation des journaux et workers séparés pour les rendus et YouTube. Il réutilise le dossier de configuration rclone du parapente, monté en écriture pour permettre le renouvellement OAuth, et enregistre ses sauvegardes dans `dashboard-karting/database-backups` sur Google Drive. Le stack rejoint les réseaux Docker existants `apps_default` et `dashboard-parapente_parapente-network`, sans créer un autre Redis ni une autre base de données. Dans Nginx Proxy Manager, créer un Proxy Host pour `karting.capic.ignorelist.com` vers `dashboard-karting:8000`. Déclarer la même URL `/api/youtube/callback` dans le client OAuth Google.

## Développement local

Le dépôt utilise Nx pour orchestrer les applications dans `apps/frontend` et `apps/backend`. Installer les dépendances Node avec `corepack pnpm install`, puis les dépendances Python avec `pip install -r apps/backend/requirements.txt`. Définir `DATABASE_URL`, `KARTING_MEDIA_ROOT`, `KARTING_OUTPUT_ROOT`, `REDIS_URL`, les variables d'authentification et `GOPRO_OVERLAY_ROOT`. Lancer chaque commande dans un terminal séparé :

```bash
corepack pnpm nx serve frontend
corepack pnpm nx serve backend
corepack pnpm nx video-worker backend
corepack pnpm nx youtube-worker backend
```

`corepack pnpm nx build` construit les applications et `corepack pnpm nx typecheck frontend` vérifie le frontend. Le serveur Vite relaie déjà les appels `/api` vers `http://localhost:8000`.

## Notes

- L’outil d’incrustation karting est épinglé à la révision `b4f0775c6e7e63b7ae2911ea08d8cd74b8dad268` du dépôt `capic2/gopro-dashboard-overlay`.
- Le CSV MyChron et un OSV sont requis pour générer un rendu. Quand plusieurs OSV sont associés, le premier sert d’ancre d’horodatage pour le convertisseur MyChron.
- Les rendus sont encodés en MP4 1080p avec le layout de télémétrie configuré dans l’espace vidéo.
- La configuration du layout et le décalage MyChron sont enregistrés pour chaque session.
- Le premier envoi YouTube doit autoriser l’application pour le compte/chaîne voulu; le jeton OAuth est chiffré dans SQLite avec la clé dérivée de `KARTING_JWT_SECRET`.
