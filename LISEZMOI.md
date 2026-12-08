# David Padel Académie

## Essayer sur un ordinateur
1. Installer Node.js (version 24 LTS conseillée).
2. Copier `.env.example` en `.env`, remplir ADMIN_EMAIL et ADMIN_PASSWORD.
3. Dans ce dossier : `node server.js`, puis ouvrir http://localhost:3000
4. Se connecter avec le compte coach et ouvrir des créneaux.

## Plusieurs coachs
Le compte principal ajoute les coachs dans l'espace coach. Chaque coach se connecte et gère ses disponibilités. Le club a 5 terrains ; les cours utilisent uniquement les 4 terrains classiques, pas le 1v1 (COURTS dans server.js). Les clients annulent jusqu'à 48 h avant.

## Horaires
Le premier départ peut être à n'importe quel quart d'heure ; les suivants s'enchaînent toutes les heures. chaque cours dure 1 h, sans chevauchement pour un coach et avec 4 terrains maximum.

## Supprimer un cours
Dans l'espace coach, « Supprimer » efface définitivement la réservation de la base, sans prévenir le client, et referme l'horaire. Les messages déjà envoyés, les paiements Stripe et les sauvegardes ne sont pas effacés.

## Confidentialité (RGPD)
La politique est dans public/app.js (constante POLICY). Avant l'ouverture : y ajouter votre dénomination légale et votre numéro d'entreprise (BCE), faire valider le texte, et prévoir qui traite les demandes de suppression de compte (par e-mail).

## Suppression de compte
Un client peut supprimer son compte depuis « Compte » (mot de passe demandé, cours à venir à annuler d'abord). Ses coordonnées sont effacées ; les cours payés restent, sans nom. Les coachs ne peuvent pas se supprimer eux-mêmes.

## Interclubs
Les clients connectés inscrivent une équipe (capitaine, catégorie, 8 joueurs max). Le responsable reçoit un message et voit la liste dans l'espace coach, où il peut supprimer une équipe.

## Modifier une équipe
Le capitaine qui a inscrit l'équipe peut la modifier ou la supprimer (« Mes équipes »). Le responsable peut modifier toutes les équipes, y compris celles ajoutées à la main.

## Mettre en ligne
- Hébergeur Node.js avec **disque persistant** (le fichier padel.db contient les réservations ; à sauvegarder régulièrement) et HTTPS.
- BASE_URL = l'adresse publique en https. Le serveur doit rester allumé pour envoyer les rappels.
- Derrière un proxy, la limite d'essais de connexion s'applique par e-mail pour tous les visiteurs.

## Paiement et rappels
- Stripe : créer un compte, activer Bancontact, mettre la clé secrète dans STRIPE_SECRET_KEY. Tester d'abord avec une clé de test (sk_test_...).
- Brevo : créer un compte, valider l'adresse MAIL_FROM, copier la clé API. SMS : acheter des crédits et mettre SMS_ENABLED=1.

## Application mobile
Android (Chrome) : menu puis « Ajouter à l'écran d'accueil ». iPhone (Safari) : Partager puis « Sur l'écran d'accueil ».

## Avant l'ouverture
Ajouter mentions légales, politique de confidentialité (RGPD), conditions d'annulation et adresse du club.
Pas encore inclus : mot de passe oublié, remboursement automatique.
