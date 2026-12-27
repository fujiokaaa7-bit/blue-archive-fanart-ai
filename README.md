# Blue Archive FanArt AI v0.5 — Render deployment starter

## Windows 11 local run
1. Install Node.js 22 LTS from https://nodejs.org/
2. Extract this folder.
3. In this folder, copy `.env.example` to `.env`.
4. Edit `.env` and add your OpenAI API key, Replicate API token, and a long random ADMIN_TOKEN.
5. Open PowerShell in the folder and run `npm install`, then `npm start`.
6. Visit http://localhost:3000

## Public deployment (Render + GitHub)
1. Create a GitHub account and a NEW private repository.
2. Upload the contents of this folder to the repository root. Do NOT upload `.env` or node_modules.
3. Create a Render account and connect GitHub.
4. Render Dashboard > New > Web Service > select the repository.
5. Use Node runtime, Build Command `npm install`, Start Command `npm start`.
6. Add Environment Variables: OPENAI_API_KEY, REPLICATE_API_TOKEN, ADMIN_TOKEN, OPENAI_IMAGE_MODEL=gpt-image-2.5-flare.
7. Deploy. Open the `onrender.com` URL after the service reports Live.

`render.yaml` contains the same settings for Render Blueprint deployment.
Free Render services may sleep after inactivity. Use a paid instance for an always-on public service. Persistent storage is not configured in this starter; local gallery is browser-local, server history is ephemeral. Add persistent storage/database before relying on server history.

## Security
- `.env` is excluded by `.gitignore`. Never commit or share API keys.
- Public image endpoints have a basic IP rate limit of 8 requests/hour. Admin requests with `x-admin-token` bypass this app-level limiter. This is only a basic guard, not a full user-account or billing system.
- Public unlimited usage is NOT safe: provider charges are billed to the owner. Never expose the admin token to visitors.
- App-level developer unlimited use does not override provider quotas, pricing, rate limits, or hosting limits.
- Add authentication, stronger abuse protection, persistent object storage, and content moderation before large-scale public launch.

## API providers
- OpenAI image model default: `gpt-image-2.5-flare`. Confirm availability and pricing in your OpenAI project.
- Replicate upscaler: `nightmareai/real-esrgan`, scale=4.
