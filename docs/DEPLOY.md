# Deploying French Setu

The app is a standard Next.js server. It needs a Node.js host and, online, Cloud Firestore. The local database file is only for running on one computer.

## Free option: Vercel + Firebase (Spark plan)

1. **Database.** Create a Firebase project at https://console.firebase.google.com on the free Spark plan. Open Build → Firestore Database → Create database, in Native mode, in a location near the host (for Vercel's default region, `us-east1`). Then open Project settings → Service accounts → Generate new private key, and keep the downloaded JSON file private.
2. **Code.** Put this folder in a GitHub repository.
3. **Host.** At https://vercel.com, choose Add New → Project and import the repository. Under Environment Variables add:
   - `FIREBASE_SERVICE_ACCOUNT`: the whole contents of the key file (JSON, or its base64). Mark it Sensitive.
   - AI chat (writing feedback, the tutor, the speaking partner, Hindi → French, lessons from a web page) uses `OPENAI_API_KEY` when that variable is set, and `SPEKO_API_KEY` when it is not. Do not rename either key and do not add a new one. Demo mode runs only when neither key is set.
4. Deploy. On the first request, the course is loaded into Firestore.

No Firestore indexes or security rules need to be set up: the app only reads and writes from the server with the service account, and only uses equality queries, which Firestore indexes automatically. Keep the default rules that deny all browser access.

## Free tier

The Spark plan includes 1 GiB of Firestore storage, 50,000 reads and 20,000 writes per day. The dictionary is searched from the copy bundled with the app, so a cold start reads about 120 lesson documents.

## Notes

- Content is written to Firestore when its hash changes, so redeploying with edited JSON updates lessons without touching learner data.
- Recordings are not stored on the server unless a learner opts in under Settings. Each recording must be under 950 KB (Firestore documents are capped at 1 MiB).
- API keys are read only on the server. Never prefix them with `NEXT_PUBLIC_`.
- Moving data from the earlier Postgres (Supabase) database: export each table to `<table>.json`, then run `FIREBASE_SERVICE_ACCOUNT="$(cat key.json)" npm run db:copy -- <export-dir>` and check it with `--verify`.
